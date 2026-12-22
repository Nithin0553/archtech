'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {createServer, sanitizeDiagram} = require('../server/index');
const {T, RULES, checkConnection, reviewDiagram, guessType} = require('../shared/engine');
const example = {nodes:[
  {id:'web',type:'web',name:'Web app',x:.12,y:45},
  {id:'srv',type:'service',name:'Service',x:.62,y:45},
  {id:'db',type:'sql',name:'SQL database',x:.89,y:45}],
  edges:[{from:'web',to:'srv',label:'HTTPS'},{from:'srv',to:'db',label:'SQL'}],n:4};

test('shared rule engine recognizes supported pairs and blocks exposed databases',()=>{
  assert.equal(Object.keys(T).length,21);
  assert.ok(RULES.web.service);
  assert.equal(guessType('OpenAI API'),'external');
  assert.equal(guessType('Stripe API'),'external');
  assert.equal(guessType('Inventory API'),'service');
  assert.equal(checkConnection({nodes:example.nodes,edges:[]},example.nodes[0],example.nodes[2]).kind,'bad');
  assert.equal(reviewDiagram(example).valid,true);
  const bad={...example,edges:[{from:'web',to:'db',label:'SQL'}]};
  assert.equal(reviewDiagram(bad).valid,false);
});
test('diagram input is strict and preserves supported content',()=>{
  assert.deepEqual(sanitizeDiagram(example),{...example,n:4,nodes:example.nodes.map(n=>({...n,custom:false,blocked:null}))});
  assert.throws(()=>sanitizeDiagram({...example,nodes:[...example.nodes,example.nodes[0]]}),/duplicate/i);
  assert.throws(()=>sanitizeDiagram({...example,nodes:[{...example.nodes[0],type:'hacked'}]}),/type/i);
});
test('guest projects are private; saving, sharing, validation, and revocation work', async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sdc-test-'));
  const server=createServer({dbPath:path.join(dir,'test.sqlite')});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  let cookie='';
  async function req(method,route,body,visitorCookie=cookie,origin){
    const response=await fetch(base+route,{method,headers:{...(body?{'content-type':'application/json'}:{}),...(visitorCookie?{cookie:visitorCookie}:{}),...(origin?{origin}:{})},body:body?JSON.stringify(body):undefined});
    if(response.headers.get('set-cookie')&&!visitorCookie){cookie=response.headers.get('set-cookie').split(';')[0];}
    const data=await response.json();return {status:response.status,data,headers:response.headers};
  }
  try {
    let x=await req('GET','/api/health');assert.equal(x.status,200);
    x=await req('GET','/api/session');assert.equal(x.status,200);assert.match(cookie,/sdc_sid=/);
    x=await req('POST','/api/projects',{title:'First architecture',diagram:example});
    assert.equal(x.status,201);assert.equal(x.data.validation.valid,true);
    const id=x.data.project.id;
    x=await req('GET','/api/projects');assert.equal(x.data.projects.length,1);
    x=await req('GET','/api/projects/'+id);assert.equal(x.data.diagram.edges.length,2);
    const stranger=await req('GET','/api/projects/'+id,undefined,'sdc_sid='+('a'.repeat(64)));
    assert.equal(stranger.status,404);
    x=await req('PUT','/api/projects/'+id,{title:'Updated architecture',diagram:example});assert.equal(x.status,200);
    x=await req('POST','/api/projects/'+id+'/share');assert.equal(x.status,200);
    const share=x.data.path;
    x=await req('GET','/api/shared/'+share.split('/')[2],undefined,'');assert.equal(x.status,200);assert.equal(x.data.readOnly,true);
    x=await req('POST','/api/validate',{diagram:{...example,edges:[{from:'web',to:'db',label:'SQL'}]}});
    assert.equal(x.status,200);assert.equal(x.data.valid,false);
    x=await req('POST','/api/projects',{title:'Bad origin',diagram:example},cookie,'https://attacker.example');
    assert.equal(x.status,403);
    x=await req('DELETE','/api/projects/'+id+'/share');assert.equal(x.status,200);
    x=await req('GET','/api/shared/'+share.split('/')[2]);assert.equal(x.status,404);
    x=await req('DELETE','/api/projects/'+id);assert.equal(x.status,200);
    x=await req('GET','/api/projects');assert.equal(x.data.projects.length,0);
    const page=await fetch(base+'/');assert.match(await page.text(),/Save project/);
    const engine=await fetch(base+'/engine.js');assert.equal(engine.status,200);
  } finally {await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});}
});
