// A fresh ESM graph per generation. Nothing in this worker owns a listening socket.
import {parentPort as port, workerData as cfg} from 'node:worker_threads';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';

const load = file => import(pathToFileURL(file).href);
const {createMcp} = await load(join(cfg.coreOut, 'src/server/registry.js'));
const {Bridge} = await load(join(cfg.coreOut, 'src/server/bridge.js'));
const {registerTools} = await load(join(cfg.out, 'tools.js'));
const requests = new Map();
let invocation = null, serial = 0;

class EditorProxy extends Bridge {
  get state() { return invocation?.state ?? 'awaiting-editor'; }
  call(method, params = {}, timeout) {
    if (!invocation) return Promise.reject(Error('No editor access during initialization'));
    const seq = ++serial;
    return new Promise((resolve, reject) => {
      requests.set(seq, {resolve, reject});
      port.postMessage({type:'rpc', seq, id:invocation.id, method, params, timeout});
    });
  }
}
const proxy = new EditorProxy();
const server = createMcp(proxy, cfg.core);
registerTools(server, {
  backupDir:pathToFileURL(join(cfg.root,'backups')+'/'),
  isConnected:()=>proxy.state === 'connected',
  async callEditor(method, params) {
    const reply = await proxy.call(method, params, 60000);
    if (!reply.ok) throw Error(reply.error ?? 'Editor request failed');
    return reply.result;
  }
});
const [a,b] = InMemoryTransport.createLinkedPair();
const client = new Client({name:'generation',version:'1'});
await server.connect(a);
await client.connect(b);
const {tools} = await client.listTools();
const required = ['easyeda_doctor','lceda_inspect_sheet','get_design_source','get_document_info','unit_convert'];
if (required.some(name=>!tools.some(t=>t.name===name)) || tools.some(t=>t.name==='lceda_hot_status'))
  throw Error('Required tools missing or reserved tool name used');
// No live editor is reachable from this smoke test.
const check = await client.callTool({name:'unit_convert',arguments:{value:1,from:'px',to:'mm'}});
if (check.isError || !check.content[0]?.text?.includes('0.254')) throw Error('Unit conversion smoke test failed');

port.on('message', async msg=>{
  if (msg.type==='reply') {
    const waiter = requests.get(msg.seq);
    if (!waiter) return;
    requests.delete(msg.seq);
    if (msg.error) waiter.reject(Error(msg.error)); else waiter.resolve(msg.result);
    return;
  }
  if (msg.type!=='call') return;
  invocation = msg;
  proxy.editorHello = msg.protocol;
  try {
    const result = await client.callTool(msg.params, undefined, {timeout:300000});
    port.postMessage({type:'result', id:msg.id, result});
  } catch (error) {
    port.postMessage({type:'result', id:msg.id, error:String(error)});
  } finally {
    invocation = null;
  }
});
port.postMessage({type:'ready', tools});
