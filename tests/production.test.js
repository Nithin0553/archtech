'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {createServer,openStore}=require('../server/index');
const Exporter=require('../public/export');
const {backup}=require('../scripts/backup');

const diagram={nodes:[
  {id:'web',type:'web',name:'Web app',x:.15,y:45},
  {id:'api',type:'service',name:'API',x:.61,y:45},
  {id:'db',type:'sql',name:'SQL database',x:.86,y:45}
],edges:[{from:'web',to:'api',label:'HTTPS'},{from:'api',to:'db',label:'SQL'}],n:4};

async function serverInTemp(fn,options={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'archtech-test-'));
  const server=createServer({dbPath:path.join(dir,'test.sqlite'),...options});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  let cookie;
  async function request(method,route,body,headers={}){
    const response=await fetch(base+route,{method,headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{}),...headers},body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)});
    if(response.headers.get('set-cookie')&&!cookie)cookie=response.headers.get('set-cookie').split(';')[0];
    const data=await response.json();return {status:response.status,data,headers:response.headers};
  }
  try{await fn({dir,server,request,base,cookie:()=>cookie});}
  finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
}

test('additive migration preserves existing guest cookie, saved diagram, and share URL',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'archtech-migration-'));
  try{
    const filename=path.join(dir,'old.sqlite'),guest='1'.repeat(64),hash=crypto.createHash('sha256').update(guest).digest('hex');
    const db=new DatabaseSync(filename);
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE sessions(id_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')),last_seen_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE projects(id TEXT PRIMARY KEY,owner_hash TEXT NOT NULL REFERENCES sessions(id_hash) ON DELETE CASCADE,title TEXT NOT NULL,diagram_json TEXT NOT NULL,share_token TEXT UNIQUE,created_at TEXT NOT NULL DEFAULT (datetime('now')),updated_at TEXT NOT NULL DEFAULT (datetime('now')));`);
    const projectId=crypto.randomUUID(),share='beforemigration-shared-link-12345';
    db.prepare('INSERT INTO sessions(id_hash) VALUES(?)').run(hash);
    db.prepare('INSERT INTO projects(id,owner_hash,title,diagram_json,share_token) VALUES(?,?,?,?,?)').run(projectId,hash,'Legacy architecture',JSON.stringify(diagram),share);
    db.close();
    const migrated=openStore(filename);
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version,1);
    assert.equal(migrated.prepare('SELECT revision FROM projects WHERE id=?').get(projectId).revision,1);
    assert.equal(migrated.prepare('SELECT share_token FROM projects WHERE id=?').get(projectId).share_token,share);
    assert.equal(migrated.prepare('SELECT diagram_json FROM projects WHERE id=?').get(projectId).diagram_json,JSON.stringify(diagram));
    migrated.close();
    const migratedAgain=openStore(filename);
    assert.equal(migratedAgain.prepare('SELECT count(*) AS n FROM projects').get().n,1);
    migratedAgain.close();
    const oldServer=createServer({dbPath:filename});
    await new Promise(resolve=>oldServer.listen(0,'127.0.0.1',resolve));
    try {
      const base=`http://127.0.0.1:${oldServer.address().port}`;
      const mine=await fetch(`${base}/api/projects`,{headers:{cookie:'sdc_sid='+guest}});
      const projects=await mine.json();
      assert.equal(projects.projects[0].id,projectId);
      assert.equal(mine.headers.get('set-cookie'),null,'recognized guest cookie must not rotate');
      const shared=await fetch(`${base}/api/shared/${share}`);
      assert.equal((await shared.json()).title,'Legacy architecture');
    } finally {await new Promise(resolve=>oldServer.close(resolve));}
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('revisions retain previous designs and reject stale saves',async()=>{
  await serverInTemp(async({request})=>{
    const created=await request('POST','/api/projects',{title:'Initial',diagram});
    assert.equal(created.status,201);assert.equal(created.data.project.revision,1);
    const id=created.data.project.id;
    const changed=await request('PUT',`/api/projects/${id}`,{title:'Updated',diagram,expectedRevision:1});
    assert.equal(changed.status,200);assert.equal(changed.data.project.revision,2);
    const stale=await request('PUT',`/api/projects/${id}`,{title:'Stale update',diagram,expectedRevision:1});
    assert.equal(stale.status,409);assert.equal(stale.data.error.code,'REVISION_CONFLICT');
    const history=await request('GET',`/api/projects/${id}/revisions`);
    assert.equal(history.data.revisions.length,1);assert.equal(history.data.revisions[0].title,'Initial');
    const older=await request('GET',`/api/projects/${id}/revisions/1`);
    assert.equal(older.data.title,'Initial');assert.equal(older.data.diagram.edges.length,2);
    const current=await request('GET',`/api/projects/${id}`);
    assert.equal(current.data.project.title,'Updated');
    const compatibility=await request('PUT',`/api/projects/${id}`,{title:'Legacy client update',diagram});
    assert.equal(compatibility.status,200);assert.equal(compatibility.data.project.revision,3);
    const privateRead=await request('GET',`/api/projects/${id}/revisions/1`,undefined,{cookie:'sdc_sid='+'a'.repeat(64)});
    assert.equal(privateRead.status,404);
  });
});

test('forged cookies cannot evade connection-address rate limiting',async()=>{
  await serverInTemp(async({request})=>{
    for(let i=0;i<4;i++)assert.equal((await request('GET','/api/health',undefined,{cookie:`sdc_sid=${String(i).padStart(64,'0')}`,'x-forwarded-for':`198.51.100.${i+1}`})).status,200);
    assert.equal((await request('GET','/api/health',undefined,{cookie:'sdc_sid='+'f'.repeat(64)})).status,429);
  },{rateLimit:4});
});

test('origin protection, JSON input validation and health remain operational',async()=>{
  await serverInTemp(async({request})=>{
    assert.equal((await request('POST','/api/validate',{diagram},{origin:'https://attacker.example'})).status,403);
    assert.equal((await request('POST','/api/validate',{diagram},{'sec-fetch-site':'cross-site'})).status,403);
    assert.equal((await request('POST','/api/validate',{diagram},{'content-type':'text/plain'})).status,415);
    assert.equal((await request('POST','/api/validate','{')).status,400);
    assert.equal((await request('POST','/api/validate',{diagram,padding:'x'.repeat(250001)})).status,413);
    assert.equal((await request('GET','/api/health')).data.service,'archtech');
  });
});

test('backups snapshot all projects without modifying the active database',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'archtech-backup-'));
  try{
    const original=path.join(dir,'original.sqlite'),archive=path.join(dir,'backups','snapshot.sqlite');
    const db=openStore(original);
    db.prepare('INSERT INTO sessions(id_hash) VALUES (?)').run('e'.repeat(64));
    db.prepare('INSERT INTO projects(id,owner_hash,title,diagram_json) VALUES(?,?,?,?)')
      .run(crypto.randomUUID(),'e'.repeat(64),'Backup works',JSON.stringify(diagram));
    assert.equal(backup(original,archive),archive);
    assert.throws(()=>backup(original,archive),/overwrite/);
    const copy=openStore(archive);
    assert.equal(copy.prepare('SELECT title FROM projects').get().title,'Backup works');
    copy.close();db.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('JSON import-export roundtrip and safe standalone SVG',()=>{
  const malicious={...diagram,nodes:diagram.nodes.map(n=>({...n,name:n.id==='web'?'<script>&"':n.name}))};
  const text=Exporter.toJson(malicious,'Test architecture');
  assert.deepEqual(Exporter.importJson(text).diagram,malicious);
  assert.deepEqual(Exporter.importJson(JSON.stringify(diagram)).diagram,diagram);
  assert.throws(()=>Exporter.importJson('{bad'),/valid JSON/);
  assert.throws(()=>Exporter.importJson(JSON.stringify({...diagram,edges:[{from:'web',to:'missing',label:'x'}]})),/Invalid connection/);
  const svg=Exporter.toSvg(malicious,'<wrong> & title');
  assert.match(svg,/&lt;script&gt;&amp;&quot;/);
  assert.match(svg,/&lt;wrong&gt; &amp; title/);
  assert.doesNotMatch(svg,/<script>/);
  assert.match(svg,/xmlns="http:\/\/www.w3.org\/2000\/svg"/);
});

const templates=require('../shared/templates');
const engine=require('../shared/engine');
test('starter templates are valid and separate from original editor data',()=>{
  for(const {id} of templates.definitions){
    const graph=templates.createTemplate(id,engine);
    assert.equal(engine.reviewDiagram(graph).valid,true,id);
    assert.deepEqual(graph,templates.createTemplate(id,engine));
  }
});

test('production cookie is Secure and strict origin configuration is enforced',async()=>{
  await serverInTemp(async({request})=>{
    const session=await request('GET','/api/session');
    assert.match(session.headers.get('set-cookie'),/; Secure/);
    assert.match(session.headers.get('set-cookie'),/; HttpOnly/);
    assert.equal((await request('POST','/api/validate',{diagram},{origin:'https://different.example'})).status,403);
    assert.equal((await request('POST','/api/validate',{diagram},{origin:'https://archtech.example'})).status,200);
  },{production:true,publicOrigin:'https://archtech.example'});
});

test('new frontend helper resources are available without dependencies',async()=>{
  await serverInTemp(async({base})=>{
    const html=await (await fetch(base+'/')).text();
    assert.match(html,/Archtech/);
    assert.match(html,/src="templates.js"/);
    assert.match(html,/src="export.js"/);
    assert.equal((await fetch(base+'/templates.js')).status,200);
    assert.equal((await fetch(base+'/export.js')).status,200);
    assert.equal((await fetch(base+'/engine.js')).status,200);
    assert.equal((await fetch(base+'/../../server/index.js')).status,404);
  });
});
