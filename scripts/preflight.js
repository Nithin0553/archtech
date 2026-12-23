#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const checks=[];
function report(ok,description){checks.push({ok,description});console.log((ok?'PASS ':'ACTION NEEDED ')+description);}
const [major,minor]=process.versions.node.split('.').map(Number);
report(major>22||(major===22&&minor>=13),'Node.js 22.13+ required');
report(fs.existsSync(path.join(__dirname,'..','public','index.html')),'Frontend files present');
report(fs.existsSync(path.join(__dirname,'..','shared','engine.js')),'Shared architecture engine present');
if(process.env.NODE_ENV==='production'){
  report(!!process.env.APP_ORIGIN && /^https:\/\/[^/]+$/.test(process.env.APP_ORIGIN),'APP_ORIGIN is an HTTPS origin');
  report(!!process.env.DATA_DIR && path.isAbsolute(process.env.DATA_DIR),'DATA_DIR set to an absolute persistent volume path');
  report(process.env.TRUST_PROXY==='1','TRUST_PROXY=1 only when the app is private behind a reverse proxy that overwrites X-Forwarded-*');
}
console.log('Note: This script cannot verify real backups, TLS termination, DNS, monitoring, authentication, or a security review.');
if(checks.some(c=>!c.ok))process.exitCode=1;
