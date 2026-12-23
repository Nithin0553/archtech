'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const {DatabaseSync} = require('node:sqlite');
const {reviewDiagram, T} = require('../shared/engine');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SESSION_SECONDS = 60 * 60 * 24 * 90;
const MAX_BODY = 250000;
const MAX_PROJECTS = 50;
const LIMIT_PER_MINUTE = 180;
const EXPECTED_SCHEMA_VERSION = 1;
const headers = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer', // avoid leaking read-only share tokens
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

// Existing sessions/projects remain intact. This is an additive migration, not a reset.
function openStore(dbPath = path.join(DATA_DIR,'app.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), {recursive:true});
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > EXPECTED_SCHEMA_VERSION) throw new Error(`Database schema ${version} is newer than this application`);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS sessions (
        id_hash TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        owner_hash TEXT NOT NULL REFERENCES sessions(id_hash) ON DELETE CASCADE,
        title TEXT NOT NULL,
        diagram_json TEXT NOT NULL,
        share_token TEXT UNIQUE,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_hash,updated_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_share ON projects(share_token);`);
      const columns = db.prepare('PRAGMA table_info(projects)').all().map(c => c.name);
      if (!columns.includes('revision')) db.exec('ALTER TABLE projects ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
      db.exec(`CREATE TABLE IF NOT EXISTS project_revisions (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        title TEXT NOT NULL,
        diagram_json TEXT NOT NULL,
        saved_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY(project_id,revision)
      );
      CREATE INDEX IF NOT EXISTS idx_revisions_project ON project_revisions(project_id,revision DESC);
      PRAGMA user_version=1;`);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return db;
  } catch (err) { db.close(); throw err; }
}
function respond(res, status, body, extra = {}) {
  res.writeHead(status, {...headers,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...extra});
  res.end(JSON.stringify(body));
}
function fail(res,status,code,message) { respond(res,status,{error:{code,message}}); }
function badRequest(message, status = 400, code = 'INVALID_REQUEST') {
  return Object.assign(new Error(message), {status, code});
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers['content-type'] || ''))
      return reject(badRequest('Content-Type must be application/json',415));
    let size = 0, chunks = [], failed = false;
    req.on('data', chunk => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        failed = true;
        chunks = []; // never retain an oversized body in memory
        reject(badRequest('Request too large',413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(badRequest('Invalid JSON')); }
    });
    req.on('aborted', () => { if (!failed) reject(badRequest('Request aborted')); });
    req.on('error', reject);
  });
}
function parseCookies(raw='') {
  const out={};for(const part of raw.split(';')){const i=part.indexOf('=');if(i<0)continue;out[part.slice(0,i).trim()]=part.slice(i+1).trim();}return out;
}
function idHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function sessionHash(req, db) {
  const token = parseCookies(req.headers.cookie).sdc_sid;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const hash = idHash(token);
  return db.prepare('SELECT id_hash FROM sessions WHERE id_hash=?').get(hash) ? hash : null;
}
function requireSession(req,res,db,settings) {
  const known = sessionHash(req, db);
  if (known) return known;
  const token=crypto.randomBytes(32).toString('hex'),hash=idHash(token);
  db.prepare('INSERT INTO sessions(id_hash) VALUES (?)').run(hash);
  // Never trust an arbitrary X-Forwarded-Proto header from a direct client.
  const secure = settings.production || !!req.socket.encrypted ||
    (settings.trustProxy && req.headers['x-forwarded-proto'] === 'https');
  res.setHeader('Set-Cookie',`sdc_sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}${secure?'; Secure':''}`);
  return hash;
}
function validOrigin(req, settings) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin=req.headers.origin;
  if (!origin) return true; // API clients without browser Origin remain supported
  try {
    const provided = new URL(origin);
    if (!['http:','https:'].includes(provided.protocol) || provided.origin !== origin) return false;
    if (settings.publicOrigin) return provided.origin === settings.publicOrigin;
    return provided.host === req.headers.host;
  } catch { return false; }
}
function rateLimited(req, buckets, limit, settings) {
  // All requests are limited by the real connection address. A fabricated cookie
  // can no longer create a fresh bucket. Also enforce limits at the public edge.
  let key=req.socket.remoteAddress || 'unknown';
  // Only honor forwarded IPs when access is restricted to a controlled reverse proxy.
  if (settings.trustProxy && typeof req.headers['x-forwarded-for']==='string') {
    const last=req.headers['x-forwarded-for'].split(',').at(-1).trim();
    if(net.isIP(last))key=last;
  }
  const now=Date.now(), b=buckets.get(key);
  if (b && now-b.start < 60000) { b.count++; return b.count>limit; }
  buckets.set(key,{start:now,count:1});
  if (buckets.size>10000) for (const [k,v] of buckets) if (now-v.start>=60000) buckets.delete(k);
  return false;
}
function sanitizeDiagram(value) {
  if(!value || typeof value!=='object' || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) throw badRequest('Diagram must contain nodes and edges arrays');
  if(value.nodes.length>80 || value.edges.length>180)throw badRequest('Maximum 80 components and 180 connections per design');
  const ids=new Set();
  const nodes=value.nodes.map(n=>{
    if(!n||typeof n!=='object'||typeof n.id!=='string'||!/^[a-zA-Z0-9_-]{1,40}$/.test(n.id)||ids.has(n.id))throw badRequest('Invalid or duplicate component id');
    ids.add(n.id);
    if(n.type!=null && !Object.hasOwn(T,n.type))throw badRequest('Unrecognized component type');
    if(typeof n.name!=='string'||n.name.length<1||n.name.length>80)throw badRequest('Component name must be 1–80 characters');
    if(!Number.isFinite(n.x)||!Number.isFinite(n.y)||n.x<0||n.x>1||n.y<0||n.y>12000)throw badRequest('Invalid component position');
    return {id:n.id,type:n.type||null,name:n.name,x:n.x,y:n.y,custom:n.custom===true,blocked:typeof n.blocked==='string'?n.blocked.slice(0,200):null};
  });
  const edges=value.edges.map(e=>{
    if(!e||typeof e!=='object'||!ids.has(e.from)||!ids.has(e.to)||e.from===e.to)throw badRequest('Connections must reference distinct existing components');
    if(typeof e.label!=='string'||e.label.length>60)throw badRequest('Connection labels must be strings up to 60 characters');
    return {from:e.from,to:e.to,label:e.label};
  });
  const seq=Number.isSafeInteger(value.n)&&value.n>=1?Math.min(value.n,1000000):nodes.length+1;
  return {nodes,edges,n:seq};
}
function publicProject(r){return {id:r.id,title:r.title,createdAt:r.created_at,updatedAt:r.updated_at,shared:!!r.share_token,revision:r.revision};}
function getOwned(db,id,owner){return db.prepare('SELECT * FROM projects WHERE id=? AND owner_hash=?').get(id,owner);}
function isUUID(s){return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);}
function titleOf(s){if(typeof s!=='string'||!(s=s.trim())||s.length>80)throw badRequest('Title must contain 1–80 characters');return s;}
function expectedRevision(input, current) {
  if(input.expectedRevision === undefined) return current; // backwards compatible with original clients
  if(!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)throw badRequest('Invalid expected revision');
  if(input.expectedRevision !== current)throw badRequest('Project changed in another tab. Reopen it before saving.',409,'REVISION_CONFLICT');
  return current;
}
function updateProject(db,row,owner,input) {
  const title=titleOf(input.title), diagram=sanitizeDiagram(input.diagram);
  expectedRevision(input,row.revision);
  db.exec('BEGIN IMMEDIATE');
  try {
    const latest=getOwned(db,row.id,owner);
    if (!latest || latest.revision !== row.revision) throw badRequest('Project changed in another tab. Reopen it before saving.',409,'REVISION_CONFLICT');
    db.prepare('INSERT INTO project_revisions(project_id,revision,title,diagram_json) VALUES(?,?,?,?)')
      .run(row.id,latest.revision,latest.title,latest.diagram_json);
    db.prepare("UPDATE projects SET title=?,diagram_json=?,revision=revision+1,updated_at=datetime('now') WHERE id=? AND owner_hash=?")
      .run(title,JSON.stringify(diagram),row.id,owner);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return {project:publicProject(getOwned(db,row.id,owner)),validation:reviewDiagram(diagram)};
}
function staticFile(req,res,pathname){
  const file=pathname==='/'||/^\/s\/[a-zA-Z0-9_-]{20,64}$/.test(pathname)?'index.html':pathname==='/engine.js'?'../shared/engine.js':pathname==='/templates.js'?'../shared/templates.js':pathname.slice(1);
  if(!['index.html','styles.css','app.js','export.js','../shared/engine.js','../shared/templates.js'].includes(file)){fail(res,404,'NOT_FOUND','Not found');return;}
  const full=file==='../shared/engine.js'?path.join(__dirname,'../shared/engine.js'):file==='../shared/templates.js'?path.join(__dirname,'../shared/templates.js'):path.join(PUBLIC_DIR,file);
  const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
  res.writeHead(200,{...headers,'Content-Type':types[path.extname(full)],'Cache-Control':file==='index.html'?'no-cache':'public, max-age=60'});
  if(req.method==='HEAD')return res.end();
  fs.createReadStream(full).pipe(res);
}
function createServer(options={}) {
  const settings={
    production:options.production ?? process.env.NODE_ENV==='production',
    trustProxy:options.trustProxy ?? process.env.TRUST_PROXY==='1',
    publicOrigin:options.publicOrigin ?? process.env.APP_ORIGIN ?? null,
  };
  if (settings.publicOrigin) {
    const url=new URL(settings.publicOrigin);
    if(url.origin!==settings.publicOrigin || !['http:','https:'].includes(url.protocol)) throw new Error('APP_ORIGIN must be a URL origin');
    if(settings.production && url.protocol!=='https:') throw new Error('APP_ORIGIN must be HTTPS in production');
  }
  const db=options.db || openStore(options.dbPath);
  const buckets=new Map();
  const server=http.createServer(async(req,res)=>{
    try{
      if(rateLimited(req,buckets,options.rateLimit || LIMIT_PER_MINUTE,settings))return fail(res,429,'RATE_LIMIT','Too many requests; try again shortly.');
      const pathname=new URL(req.url,'http://localhost').pathname;
      if(!pathname.startsWith('/api/')){
        if(req.method!=='GET'&&req.method!=='HEAD')return fail(res,405,'METHOD_NOT_ALLOWED','Method not allowed');
        return staticFile(req,res,pathname);
      }
      if(!validOrigin(req,settings) && !['GET','HEAD'].includes(req.method))return fail(res,403,'ORIGIN_MISMATCH','Request origin was not accepted');
      if(pathname==='/api/health'&&req.method==='GET')return respond(res,200,{ok:true,service:'archtech',version:'1.1.0'});
      if(pathname==='/api/validate'&&req.method==='POST'){
        const body=await readJson(req);const graph=sanitizeDiagram(body.diagram);
        return respond(res,200,reviewDiagram(graph));
      }
      if(/^\/api\/shared\/[a-zA-Z0-9_-]{20,64}$/.test(pathname)&&req.method==='GET'){
        const token=pathname.split('/')[3];
        const r=db.prepare('SELECT title, diagram_json, updated_at FROM projects WHERE share_token=?').get(token);
        if(!r)return fail(res,404,'NOT_FOUND','This shared design is unavailable.');
        return respond(res,200,{title:r.title,diagram:JSON.parse(r.diagram_json),updatedAt:r.updated_at,readOnly:true});
      }
      // Unrecognized endpoints never create guest sessions.
      const projectRoot = pathname==='/api/projects';
      const match=pathname.match(/^\/api\/projects\/([^/]+)(?:\/revisions(?:\/([0-9]+))?|\/share)?$/);
      if (pathname !== '/api/session' && !projectRoot && !(match && isUUID(match[1]))) return fail(res,404,'NOT_FOUND','API route not found');
      const owner=requireSession(req,res,db,settings);
      if(pathname==='/api/session'&&req.method==='GET')return respond(res,200,{guest:true,persistence:'server',sharing:true});
      if(projectRoot&&req.method==='GET'){
        const rows=db.prepare('SELECT id,title,created_at,updated_at,share_token,revision FROM projects WHERE owner_hash=? ORDER BY updated_at DESC LIMIT 50').all(owner);
        return respond(res,200,{projects:rows.map(publicProject)});
      }
      if(projectRoot&&req.method==='POST'){
        const input=await readJson(req);const title=titleOf(input.title),diagram=sanitizeDiagram(input.diagram);
        const count=db.prepare('SELECT COUNT(*) AS n FROM projects WHERE owner_hash=?').get(owner).n;
        if(count>=MAX_PROJECTS)return fail(res,403,'PROJECT_LIMIT','Guest limit is 50 saved projects.');
        const id=crypto.randomUUID();
        db.prepare('INSERT INTO projects(id,owner_hash,title,diagram_json) VALUES(?,?,?,?)').run(id,owner,title,JSON.stringify(diagram));
        return respond(res,201,{project:publicProject(getOwned(db,id,owner)),validation:reviewDiagram(diagram)});
      }
      if(match && isUUID(match[1])){
        const id=match[1],sharing=pathname.endsWith('/share'),revisions=pathname.includes('/revisions');
        const row=getOwned(db,id,owner);
        if(!row)return fail(res,404,'NOT_FOUND','Project was not found in this browser’s workspace.');
        if(revisions && req.method==='GET'){
          if(match[2]){
            const n=Number(match[2]);
            if(!Number.isSafeInteger(n)||n<1)return fail(res,404,'NOT_FOUND','Revision not found');
            const revision=db.prepare('SELECT revision,title,diagram_json,saved_at FROM project_revisions WHERE project_id=? AND revision=?').get(id,n);
            if(!revision)return fail(res,404,'NOT_FOUND','Revision not found');
            return respond(res,200,{revision:revision.revision,title:revision.title,diagram:JSON.parse(revision.diagram_json),savedAt:revision.saved_at});
          }
          const rows=db.prepare('SELECT revision,title,saved_at FROM project_revisions WHERE project_id=? ORDER BY revision DESC LIMIT 100').all(id);
          return respond(res,200,{currentRevision:row.revision,revisions:rows});
        }
        if(sharing){
          if(req.method==='POST'){
            const token=row.share_token||crypto.randomBytes(24).toString('base64url');
            db.prepare('UPDATE projects SET share_token=? WHERE id=? AND owner_hash=?').run(token,id,owner);
            return respond(res,200,{path:'/s/'+token});
          }
          if(req.method==='DELETE'){
            db.prepare('UPDATE projects SET share_token=NULL WHERE id=? AND owner_hash=?').run(id,owner);
            return respond(res,200,{revoked:true});
          }
        } else if(!revisions && req.method==='GET')return respond(res,200,{project:publicProject(row),diagram:JSON.parse(row.diagram_json)});
        else if(!revisions && req.method==='PUT'){
          const input=await readJson(req);
          return respond(res,200,updateProject(db,row,owner,input));
        }else if(!revisions && req.method==='DELETE'){
          db.prepare('DELETE FROM projects WHERE id=? AND owner_hash=?').run(id,owner);
          return respond(res,200,{deleted:true});
        }
      }
      return fail(res,405,'METHOD_NOT_ALLOWED','Method not allowed');
    }catch(err){
      if(!res.headersSent) fail(res,err.status||500,err.code|| (err.status?'INVALID_REQUEST':'INTERNAL_ERROR'),err.status?err.message:'The server could not complete the request.');
      if(!err.status)console.error('Request failed:',err);
    }
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  server.on('close',()=>{db.close();});
  return server;
}
if(require.main===module){
  const s=createServer();s.listen(PORT,'0.0.0.0',()=>console.log(`Archtech at http://localhost:${PORT}`));
}
module.exports={createServer,openStore,sanitizeDiagram};
