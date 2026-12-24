import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,cpSync,readFileSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {WebSocket} from 'ws';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import vm from 'node:vm';
import {serve} from '../hot/host.mjs';

const server=fileURLToPath(new URL('../',import.meta.url));
async function until(check) {
  for(let i=0;i<250;i++){if(await check())return;await delay(120);}
  throw Error('Timed out: '+check);
}
test('One import, one WebSocket, in-flight read, candidate rejection, new tool and verified write', {timeout:150000},async t=>{
  const root=mkdtempSync(join(server,'.hot-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  for (const p of ['src','tsconfig.json','package.json'])cpSync(join(server,p),join(root,p),{recursive:true});
  const script=join(root,'editor.js');
  cpSync(join(server,'../core/editor.js'),script);
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(r=>socket.close(r));
  const mode=process.env.EASYEDA_REQUIRE_PCB_BRIDGE;
  process.env.EASYEDA_REQUIRE_PCB_BRIDGE='1';
  t.after(()=>{if(mode===undefined)delete process.env.EASYEDA_REQUIRE_PCB_BRIDGE;else process.env.EASYEDA_REQUIRE_PCB_BRIDGE=mode});
  const service=await serve({root,script,wsPort:port,httpPort:0});
  const client=new Client({name:'test',version:'1'});
  t.after(async()=>{await client.close();await service.close()});
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+service.app.address().port+'/mcp')));
  const call=async(name,args={})=>{
    const r=await client.callTool({name,arguments:args});
    if(r.isError)throw Error(r.content[0].text);
    return r.content[0].text;
  };
  const status=async()=>JSON.parse(await call('lceda_hot_status'));
  const packed=execFileSync(process.execPath,[join(server,'pack.mjs'),join(root,'local')],{encoding:'utf8'}).trim();
  const main=join(packed,'main.js'), stamp=statSync(main).mtimeMs;
  // An old adapter still loaded in the editor can race the newly installed one.
  const key=readFileSync(join(root,'local','pair.key'),'utf8').trim();
  const legacy=new WebSocket('ws://127.0.0.1:'+port+'/editor/'+key,{origin:'https://lceda.cn'});
  await once(legacy,'open');
  legacy.send(JSON.stringify({hello:'easyeda-std-bridge/0.1'}));
  const probe=JSON.parse((await once(legacy,'message'))[0].toString());
  assert.equal(probe.params.action,'capabilities');
  assert.equal(service.hot.bridge.state,'awaiting-editor');
  legacy.send(JSON.stringify({id:probe.id,ok:true,result:{id:'mcpbridge',version:'0.3.0'}}));
  assert.equal((await once(legacy,'close'))[0],4000);
  assert.equal(service.hot.bridge.state,'awaiting-editor');
  let connects=0,writes=0,release,doc={head:{uuid:'test',docType:'1'},shape:['A']};
  class EditorSocket extends WebSocket {
    constructor(url){super(url.replace(':3579/',':'+port+'/'),{origin:'https://lceda.cn'});connects++;}
  }
  let hold=true;
  function api(cmd,opts) {
    if(cmd==='getSource'){
      if(hold){hold=false;return new Promise(r=>{release=()=>r(doc)})}
      return doc;
    }
    if(cmd==='applySource'){writes++;doc=JSON.parse(opts.source);}
  }
  // Load the extension exactly once. No second import or new socket during the test.
  vm.runInNewContext(readFileSync(main,'utf8'),{WebSocket:EditorSocket,api,
    clearTimeout(){},clearInterval(){},setTimeout(){},setInterval(){}});
  await until(()=>service.hot.bridge.state==='connected');
  const start=await status();
  assert.equal(start.generation,1);
  const pending=call('get_design_source').catch(e=>e);
  await until(()=>!!release);
  const file=join(root,'src/tools.ts'), saved=readFileSync(file,'utf8');
  const edit=rev=>saved.replace('const SOURCE_TYPE_NOTE =',"import {revision} from './revision.js';\nconst SOURCE_TYPE_NOTE =")
    .replace('registerQueries(server, editor);', "registerQueries(server, editor);server.registerTool('hot_probe', {inputSchema:z.object({})},async()=>({content:[{type:'text' as const,text:revision}]}));");
  const lib=join(root,'src/revision.ts');
  writeFileSync(lib,'export const revision="v2";');
  writeFileSync(file,edit());
  await until(()=>service.hot.number===2);
  assert.ok((await client.listTools()).tools.some(t=>t.name==='hot_probe'));
  assert.equal((await status()).busy,true);
  release();
  assert.deepEqual(JSON.parse(await pending),doc);
  assert.equal(await call('hot_probe'),'v2');
  assert.equal(await call('get_connection_status'),'connected: the editor extension is attached to this MCP server');
  writeFileSync(lib,'export const revision: string = 42;');
  await until(()=>service.hot.error?.includes('TS2322'));
  assert.equal(await call('hot_probe'),'v2');
  writeFileSync(lib,"throw Error('test-load-error');export const revision='bad';");
  await until(()=>service.hot.error?.includes('test-load-error'));
  assert.equal(await call('hot_probe'),'v2');
  writeFileSync(lib,'export const revision="v3";');
  await until(()=>service.hot.number===3);
  assert.equal(await call('hot_probe'),'v3');
  const source=JSON.stringify({...doc,shape:['B']});
  const applied=JSON.parse(await call('apply_design_source',{source}));
  assert.equal(applied.exactShapes,true);
  assert.deepEqual(JSON.parse(readFileSync(applied.backup,'utf8')).shape,['A']);
  assert.equal(writes,1);
  await assert.rejects(call('apply_design_source',{source:JSON.stringify({head:{uuid:'different'}})}),/different document/);
  assert.equal(writes,1);
  const end=await status();
  assert.equal(end.lastError,null);
  assert.equal(start.pid,end.pid);
  assert.equal(start.connectedAt,end.connectedAt);
  assert.equal(connects,1);
  assert.equal(statSync(main).mtimeMs,stamp);
  console.log('Generation 1 -> 2 -> rejected x2 -> 3. Imports 1, sockets',connects,'writes',writes);
});
