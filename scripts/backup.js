#!/usr/bin/env node
'use strict';
// SQLite's VACUUM INTO creates a consistent snapshot even with WAL enabled.
// No application files or existing backups are overwritten.
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
function backup(source, destination) {
  const from=path.resolve(source),to=path.resolve(destination);
  if (!fs.existsSync(from))throw new Error(`Database does not exist: ${from}`);
  if (fs.existsSync(to))throw new Error(`Refusing to overwrite an existing backup: ${to}`);
  if (from===to)throw new Error('Destination must differ from source.');
  fs.mkdirSync(path.dirname(to),{recursive:true});
  const db=new DatabaseSync(from,{readOnly:true});
  try {
    // Database paths are escaped as SQLite string literals, not shell commands.
    db.exec(`VACUUM main INTO '${to.replace(/'/g,"''")}'`);
  } finally { db.close(); }
  fs.chmodSync(to,0o600);
  return to;
}
if(require.main===module){
  const base=path.resolve(process.env.DATA_DIR||path.join(__dirname,'..','data'));
  const defaultName=`archtech-${new Date().toISOString().replace(/[:.]/g,'-')}.sqlite`;
  const source=path.join(base,'app.sqlite');
  const destination=process.argv[2]||path.join(__dirname,'..','backups',defaultName);
  try{console.log('Created SQLite backup:',backup(source,destination));}
  catch(err){console.error('Backup failed:',err.message);process.exitCode=1;}
}
module.exports={backup};
