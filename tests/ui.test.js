'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname,'..');
const html = fs.readFileSync(path.join(root,'public/index.html'),'utf8');
const app = fs.readFileSync(path.join(root,'public/app.js'),'utf8');
const styles = fs.readFileSync(path.join(root,'public/styles.css'),'utf8');

test('redesigned UI retains existing project, editor, review and export controls',()=>{
  const ids=['project-title','project-list','history-list','new-project','save-project',
    'share-project','unshare-project','delete-project','import-trigger','import-file',
    'export-json','export-svg','export-png','copy','clear','template-picker','undo',
    'review','review-details','review-report','download-review','canvas','wires',
    'palette','custom','cname','verdict','summary','cloud-status','share-result','theme'];
  for(const id of ids)assert.match(html,new RegExp(`id="${id}"`),`missing existing #${id}`);
  assert.deepEqual((html.match(/id="[a-z-]+"/g)||[]).filter((id,i,all)=>all.indexOf(id)!==i),[]);
});

test('component search, rename, grid and mobile library controls are wired',()=>{
  for(const id of ['component-search','component-count','palette-empty','rename-form',
    'node-name','grid-toggle','center-view','toggle-library','component-sidebar']){
    assert.match(html,new RegExp(`id="${id}"`),`missing #${id}`);
  }
  assert.match(app,/function filterPalette\(\)/);
  assert.match(app,/\$\('rename-form'\)\.addEventListener\('submit'/);
  assert.match(app,/\$\('grid-toggle'\)\.addEventListener\('click'/);
  assert.match(app,/\$\('center-view'\)\.addEventListener\('click'/);
  assert.match(app,/\$\('toggle-library'\)\.addEventListener\('click'/);
  assert.match(app,/ev\.key\.toLowerCase\(\)==='s'/);
  assert.match(app,/ev\.key\.toLowerCase\(\)==='z'/);
  assert.match(app,/ev\.key==='Escape'/);
  assert.match(styles,/body\.readonly #canvas \{pointer-events:none\}/);
  assert.match(styles,/prefers-reduced-motion/);
});

test('legacy draft and server session identity remain intact',()=>{
  assert.match(app,/const KEY = 'system-design-checker-v1'/);
  assert.match(app,/const ACTIVE_PROJECT_KEY = 'archtech-active-project-id'/);
  assert.match(app,/await api\('GET','\/api\/session'\)/);
  assert.match(html,/<script src="engine\.js"><\/script>/);
  assert.match(html,/<script src="app\.js"><\/script>/);
});
