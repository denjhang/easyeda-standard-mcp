import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync,utimesSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
const root = fileURLToPath(new URL('../../',import.meta.url));
function fixture(t:import('node:test').TestContext) {
  const dir = mkdtempSync(resolve(tmpdir(),'std-ext-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const path of ['editor.js','pack-extension.mjs']) copyFileSync(resolve(root,path),resolve(dir,path));
  mkdirSync(resolve(dir,'local'));
  writeFileSync(resolve(dir,'local/pair.key'),'7'.repeat(64));
  const build = ()=>execFileSync(process.execPath,['pack-extension.mjs'],{cwd:dir,encoding:'utf8',stdio:'pipe'}).trim();
  const out = build();
  return {dir,build,out,js:readFileSync(resolve(out,'main.js'),'utf8')};
}
test('Extension: four validated files, automatic ID, repeat build retains browser file snapshots',t=>{
  const {dir,build,out,js} = fixture(t);
  const files = readdirSync(out).sort();
  assert.deepEqual(files,['icon.svg','locale.txt','main.js','manifest.json']);
  const manifest = JSON.parse(readFileSync(resolve(out,'manifest.json'),'utf8'));
  assert.equal(js.split('\n')[0],'// extension-'+manifest.id+'-id');
  assert.equal(manifest.id,'lcedamcp');
  assert.deepEqual(manifest.scripts,['main.js']);
  assert.ok(!js.includes('__PAIR__') && !js.includes('__EXTENSION_ID__'));
  for(const f of files)utimesSync(resolve(out,f),1000,1000);
  const times=()=>files.map(f=>statSync(resolve(out,f)).mtimeMs);
  const before=times();
  assert.equal(build(),out);
  assert.deepEqual(times(),before);
  writeFileSync(resolve(dir,'local/pair.key'),'8'.repeat(64));
  assert.throws(build,/Refusing to overwrite/);
  assert.deepEqual(times(),before);
  assert.equal(readFileSync(resolve(out,'main.js'),'utf8'),js);
});
test('Extension: commands survive blocked WebSocket, retry is cancellable, one socket at a time', t=>{
  const {js}=fixture(t);
  const order:string[]=[],sent:any[]=[];
  let commands:any, menu:any, socket:any, pending:any;
  function api(method:string,args:any) {
    order.push(method);
    if(method==='createCommand')commands=args;
    if(method==='createExtensionMenu')menu=args;
  }
  class Socket {
    readyState=0;
    constructor(url:string) {
      order.push('connect');
      if(order.length===3)throw Error('blocked');
      socket=this;
    }
    send(s:string){sent.push(JSON.parse(s))}
  }
  vm.runInNewContext(js,{WebSocket:Socket,api,setTimeout:(fn:any)=>{pending=fn;return 1},
    clearTimeout:()=>{pending=undefined}});
  assert.deepEqual(order,['createCommand','createExtensionMenu','connect']);
  assert.equal(typeof pending,'function');
  const command=menu[0].submenu[0].cmd;
  assert.equal(command,'extension-lcedamcp-reconnect');
  commands[command]();
  assert.equal(pending,undefined);
  commands[command]();
  socket.readyState=1;
  socket.onopen();
  commands[command]();
  assert.equal(order.length,4);
  assert.deepEqual(sent,[{hello:'easyeda-std-bridge/0.1'}]);
  socket.onclose({code:1008});
  assert.equal(pending,undefined);
});
