import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,copyFileSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Bridge} from '../src/server/bridge.js';
import {BackupStore} from '../src/server/backup.js';

import {WebSocket} from 'ws';
import vm from 'node:vm';
const root=fileURLToPath(new URL('../../',import.meta.url));
test('Isolated local WebSocket: authenticated script, backup and read back a synthetic document',async t=>{
  const dir=mkdtempSync(resolve(tmpdir(),'std-rpc-'));
  const path=resolve(dir,'editor.js');
  const port=45000+Math.floor(Math.random()*10000);
  copyFileSync(resolve(root,'editor.js'),path);
  copyFileSync(resolve(root,'pack-extension.mjs'),resolve(dir,'pack-extension.mjs'));
  const bridge=new Bridge(path,port);
  t.after(async()=>{await bridge.stop();rmSync(dir,{recursive:true,force:true})});
  await bridge.start();
  assert.equal(bridge.listenError,null);
  const summary={uuid:'a'.repeat(32)};
  const out=execFileSync(process.execPath,['pack-extension.mjs'],{cwd:dir,encoding:'utf8'}).trim();
  let current:any={head:{uuid:summary.uuid,docType:'1'}};
  function api(method:string,p:any){
    if(method==='createCommand'||method==='createExtensionMenu')return;
    if(method==='getSource')return p.type==='json'?current:JSON.stringify(current);
    if(method==='applySource'){current=JSON.parse(p.source);return;}
    throw Error(method);
  }
  class EditorSocket extends WebSocket{
    constructor(url:string){super(url.replace(':3579/',':'+port+'/'),{origin:'https://lceda.cn'})}
  }
  vm.runInNewContext(readFileSync(resolve(out,'main.js'),'utf8'),{WebSocket:EditorSocket,api,setTimeout:()=>{}});
  for(let i=0;i<100&&bridge.state!=='connected';i++)await new Promise(r=>setTimeout(r,20));
  assert.equal(bridge.state,'connected');
  const before=await bridge.getSource() as import('../src/server/model/types.js').StdDocument;
  const backups=new BackupStore(dir);
  backups.save(before,'before-test');
  const after={head:current.head,shape:[]};
  await bridge.applySource(JSON.stringify(after));
  assert.deepEqual(await bridge.getSource(),after);
  assert.equal(backups.list().length,1);
});
