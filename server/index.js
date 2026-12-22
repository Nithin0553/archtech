'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {reviewDiagram, T} = require('../shared/engine');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SESSION_SECONDS = 60 * 60 * 24 * 90;
const MAX_BODY = 250000;
const MAX_PROJECTS = 50;
const LIMIT_PER_MINUTE = 180;
const bucket = new Map();
const headers = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

function openStore(dbPath = path.join(DATA_DIR,'app.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), {recursive:true});
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS sessions (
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
  return db;
}
function respond(res, status, body, extra = {}) {
  res.writeHead(status, {...headers,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...extra});
  res.end(JSON.stringify(body));
}
function fail(res,status,code,message) { respond(res,status,{error:{code,message}}); }
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size=0, parts=[];
    req.on('data',ch=>{size+=ch.length;if(size>MAX_BODY){reject(Object.assign(new Error('Request too large'),{status:413}));req.resume();return;}parts.push(ch);});
    req.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));}catch{reject(Object.assign(new Error('Invalid JSON'),{status:400}));}});
    req.on('error',reject);
  });
}
function parseCookies(raw=''){
  const out={};for(const part of raw.split(';')){const i=part.indexOf('=');if(i<0)continue;out[part.slice(0,i).trim()]=part.slice(i+1).trim();}return out;
}
function idHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function requireSession(req,res,db){
  const cookie=parseCookies(req.headers.cookie).sdc_sid;
  if(cookie && /^[a-f0-9]{64}$/.test(cookie)){
    const hash=idHash(cookie);
    if(db.prepare('SELECT id_hash FROM sessions WHERE id_hash=?').get(hash))return hash;
  }
  const token=crypto.randomBytes(32).toString('hex'),hash=idHash(token);
  db.prepare('INSERT INTO sessions(id_hash) VALUES (?)').run(hash);
  const proto = req.headers['x-forwarded-proto'] || (req.socket.encrypted?'https':'http');
  const secure=proto === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie',`sdc_sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}${secure}`);
  return hash;
}
function validOrigin(req){
  const origin=req.headers.origin;
  if(!origin)return true; // allow scripts and same-origin clients with no Origin header
  try {const u=new URL(origin);return u.host===req.headers.host && (u.protocol==='https:' || u.protocol==='http:');}catch{return false;}
}
function rateLimited(req) {
  // Prefer a session identity for ordinary users; fall back to the network address for guests.
  const sid=parseCookies(req.headers.cookie).sdc_sid;
  const ip=(sid && /^[a-f0-9]{64}$/.test(sid) ? 'sid:'+idHash(sid) : 'ip:'+(req.socket.remoteAddress||'unknown'));
  const now=Date.now();
  for(const [key,v] of bucket){if(now-v.start>60000)bucket.delete(key);}
  let b=bucket.get(ip);
  if(!b){b={start:now,count:0};bucket.set(ip,b);}
  b.count++;return b.count>LIMIT_PER_MINUTE;
}
function sanitizeDiagram(value){
  if(!value || typeof value!=='object' || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) throw Object.assign(new Error('Diagram must contain nodes and edges arrays'),{status:400});
  if(value.nodes.length>80 || value.edges.length>180)throw Object.assign(new Error('Maximum 80 components and 180 connections per design'),{status:400});
  const ids=new Set();
  const nodes=value.nodes.map(n=>{
    if(!n||typeof n!=='object'||typeof n.id!=='string'||!/^[a-zA-Z0-9_-]{1,40}$/.test(n.id)||ids.has(n.id))throw Object.assign(new Error('Invalid or duplicate component id'),{status:400});
    ids.add(n.id);
    if(n.type!=null && !Object.hasOwn(T,n.type))throw Object.assign(new Error('Unrecognized component type'),{status:400});
    if(typeof n.name!=='string'||n.name.length<1||n.name.length>80)throw Object.assign(new Error('Component name must be 1–80 characters'),{status:400});
    if(!Number.isFinite(n.x)||!Number.isFinite(n.y)||n.x<0||n.x>1||n.y<0||n.y>12000)throw Object.assign(new Error('Invalid component position'),{status:400});
    return {id:n.id,type:n.type||null,name:n.name,x:n.x,y:n.y,custom:n.custom===true,blocked:typeof n.blocked==='string'?n.blocked.slice(0,200):null};
  });
  const edges=value.edges.map(e=>{
    if(!e||typeof e!=='object'||!ids.has(e.from)||!ids.has(e.to)||e.from===e.to)throw Object.assign(new Error('Connections must reference distinct existing components'),{status:400});
    if(typeof e.label!=='string'||e.label.length>60)throw Object.assign(new Error('Connection labels must be strings up to 60 characters'),{status:400});
    return {from:e.from,to:e.to,label:e.label};
  });
  const seq=Number.isSafeInteger(value.n)&&value.n>=1?Math.min(value.n,1000000):nodes.length+1;
  return {nodes,edges,n:seq};
}
function publicProject(r){return {id:r.id,title:r.title,createdAt:r.created_at,updatedAt:r.updated_at,shared:!!r.share_token};}
function getOwned(db,id,owner){return db.prepare('SELECT * FROM projects WHERE id=? AND owner_hash=?').get(id,owner);}
function isUUID(s){return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);}
function titleOf(s){if(typeof s!=='string'||!(s=s.trim())||s.length>80)throw Object.assign(new Error('Title must contain 1–80 characters'),{status:400});return s;}
function staticFile(req,res,pathname){
  const file=pathname==='/'||/^\/s\/[a-zA-Z0-9_-]{20,64}$/.test(pathname)?'index.html':pathname==='/engine.js'?'../shared/engine.js':pathname.slice(1);
  if(!['index.html','styles.css','app.js','../shared/engine.js'].includes(file)){fail(res,404,'NOT_FOUND','Not found');return;}
  const full=file==='../shared/engine.js'?path.join(__dirname,'../shared/engine.js'):path.join(PUBLIC_DIR,file);
  const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
  res.writeHead(200,{...headers,'Content-Type':types[path.extname(full)],'Cache-Control':'public, max-age=60'});
  fs.createReadStream(full).pipe(res);
}
function createServer(options={}) {
  const db=options.db || openStore(options.dbPath);
  const server=http.createServer(async(req,res)=>{
    try{
      if(rateLimited(req))return fail(res,429,'RATE_LIMIT','Too many requests; try again shortly.');
      const pathname=new URL(req.url,'http://localhost').pathname;
      if(!pathname.startsWith('/api/')){
        if(req.method!=='GET'&&req.method!=='HEAD')return fail(res,405,'METHOD_NOT_ALLOWED','Method not allowed');
        return staticFile(req,res,pathname);
      }
      if(!validOrigin(req) && !['GET','HEAD'].includes(req.method))return fail(res,403,'ORIGIN_MISMATCH','Request origin was not accepted');
      if(pathname==='/api/health'&&req.method==='GET')return respond(res,200,{ok:true,service:'system-design-checker',version:'1.0.0'});
      if(pathname==='/api/validate'&&req.method==='POST'){
        const body=await readJson(req);const graph=sanitizeDiagram(body.diagram);
        return respond(res,200,reviewDiagram(graph));
      }
      if(pathname.match(/^\/api\/shared\/[a-zA-Z0-9_-]{20,64}$/)&&req.method==='GET'){
        const token=pathname.split('/')[3];
        const r=db.prepare('SELECT title, diagram_json, updated_at FROM projects WHERE share_token=?').get(token);
        if(!r)return fail(res,404,'NOT_FOUND','This shared design is unavailable.');
        return respond(res,200,{title:r.title,diagram:JSON.parse(r.diagram_json),updatedAt:r.updated_at,readOnly:true});
      }
      const owner=requireSession(req,res,db);
      if(pathname==='/api/session'&&req.method==='GET')return respond(res,200,{guest:true,persistence:'server',sharing:true});
      if(pathname==='/api/projects'&&req.method==='GET'){
        const rows=db.prepare('SELECT id,title,created_at,updated_at,share_token FROM projects WHERE owner_hash=? ORDER BY updated_at DESC LIMIT 50').all(owner);
        return respond(res,200,{projects:rows.map(publicProject)});
      }
      if(pathname==='/api/projects'&&req.method==='POST'){
        const input=await readJson(req);const title=titleOf(input.title),diagram=sanitizeDiagram(input.diagram);
        const count=db.prepare('SELECT COUNT(*) AS n FROM projects WHERE owner_hash=?').get(owner).n;
        if(count>=MAX_PROJECTS)return fail(res,403,'PROJECT_LIMIT','Guest limit is 50 saved projects.');
        const id=crypto.randomUUID();
        db.prepare('INSERT INTO projects(id,owner_hash,title,diagram_json) VALUES(?,?,?,?)').run(id,owner,title,JSON.stringify(diagram));
        const r=getOwned(db,id,owner);return respond(res,201,{project:publicProject(r),validation:reviewDiagram(diagram)});
      }
      const match=pathname.match(/^\/api\/projects\/([^/]+)(\/share)?$/);
      if(match && isUUID(match[1])){
        const id=match[1],sharing=!!match[2];
        const row=getOwned(db,id,owner);
        if(!row)return fail(res,404,'NOT_FOUND','Project was not found in this browser’s workspace.');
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
        }else if(req.method==='GET')return respond(res,200,{project:publicProject(row),diagram:JSON.parse(row.diagram_json)});
        else if(req.method==='PUT'){
          const input=await readJson(req),title=titleOf(input.title),diagram=sanitizeDiagram(input.diagram);
          db.prepare("UPDATE projects SET title=?,diagram_json=?,updated_at=datetime('now') WHERE id=? AND owner_hash=?").run(title,JSON.stringify(diagram),id,owner);
          const r=getOwned(db,id,owner);return respond(res,200,{project:publicProject(r),validation:reviewDiagram(diagram)});
        }else if(req.method==='DELETE'){
          db.prepare('DELETE FROM projects WHERE id=? AND owner_hash=?').run(id,owner);
          return respond(res,200,{deleted:true});
        }
      }
      fail(res,404,'NOT_FOUND','API route not found');
    }catch(err){
      if(!res.headersSent)fail(res,err.status||500,err.status?'INVALID_REQUEST':'INTERNAL_ERROR',err.status?err.message:'The server could not complete the request.');
      if(!err.status)console.error('Request failed:',err);
    }
  });
  server.on('close',()=>{db.close();});
  return server;
}
if(require.main===module){
  const s=createServer();s.listen(PORT,'0.0.0.0',()=>console.log(`System Design Checker at http://localhost:${PORT}`));
}
module.exports={createServer,openStore,sanitizeDiagram};
