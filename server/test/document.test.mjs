import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import vm from 'node:vm';
import {registerPcb} from '../dist/pcb.js';
import {registerDocument} from '../dist/document.js';
const main=readFileSync(new URL('../../extension/main.js',import.meta.url),'utf8').replace('__PAIR__','a'.repeat(64));
const lib=(ref,x)=>'LIB~'+x+'~40~package\`R0603\`~~~gge'+ref+'~1~id~~0#@$TEXT~P~'+x+'~38~0.6~0~~3~~4.5~'+ref+'~M '+x+' 38 L '+x+' 39~~~#@$PAD~RECT~'+x+'~40~3~3~1~/SS0~1~0~~0~g'+ref+'~0~~Y~0~0~0.4~'+x+',40';
const pcb=()=>({head:{docType:'3',editorVersion:'6.5.61'},shape:['TRACK~1~10~~0 0 100 0 100 80 0 80 0 0~gge10~0',lib('R1',10),lib('R2',90)]});
function harness(t,doc=pcb()){
 const dir=mkdtempSync(join(tmpdir(),'mcp-doc-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const client={tab:{getAttribute:()=> 'boardA'},title:'Board',writes:0,saves:0,doc};
 let ws,seq=0;
 const waiting=new Map();
 class Socket{
  readyState=1;
  constructor(){ws=this}
  send(raw){const r=JSON.parse(raw);waiting.get(r.id)?.(r)}
 }
 const document={querySelectorAll:()=>client.tab?[client.tab]:[]};
 function api(cmd,p){
  if(cmd==='getSource')return JSON.stringify(client.doc);
  if(cmd==='getActiveFileTitle')return client.title;
  if(cmd==='applySource'){
   assert.equal(p.createNew,false);client.writes++;
   if(!client.noop)client.doc=JSON.parse(p.source);
  }
  if(cmd==='doCommand'&&p.cmd==='file_save')client.saves++;
 }
 vm.runInNewContext(main,{api,document,WebSocket:Socket,clearInterval(){},clearTimeout(){},setTimeout(){},setInterval(){}});
 ws.onopen();
 client.reconnect=()=>ws.onopen();
 const editor={backupDir:pathToFileURL(dir+'/'),callEditor:async(method,params)=>{
  const id=++seq;
  const r=await new Promise(resolve=>{waiting.set(id,resolve);ws.onmessage({data:JSON.stringify({id,method,params})})});
  waiting.delete(id);
  if(!r.ok)throw Error(r.error);
  return r.result;
 }};
 client.action=p=>editor.callEditor('stdAction',p);
 const server={registerTool(name,def,handler){client[name]=async data=>JSON.parse((await handler(def.inputSchema.parse(data))).content[0].text)}};
 registerPcb(server,editor);registerDocument(server,editor);
 return client;
}
test('sheet comment changes only a unique unlocked label at a verified revision',async t=>{
 const label='T~L~1~2~0~#000~Arial~8pt~~~~comment~old~1~start~gge123~0~pinpart';
 const c=harness(t,{head:{docType:'1',uuid:'sheet'},shape:[label,'W~1 2 3 4']});
 const {identity,revision}=await c.lceda_document_state({});
 const change={identity,revision,id:'gge123',previous:'old',replacement:'updated'};
 assert.equal((await c.lceda_sheet_comment(change)).submitted,false);
 await assert.rejects(c.lceda_sheet_comment({...change,apply:true,replacement:'new~data'}));
 await assert.rejects(c.lceda_sheet_comment({...change,apply:true,previous:'unknown'}));
 assert.equal(c.writes,0);
 await c.lceda_sheet_comment({...change,apply:true});
 assert.deepEqual(c.doc.shape,[label.replace('old','updated'),'W~1 2 3 4']);
 await assert.rejects(c.lceda_sheet_comment({...change,apply:true}));
 assert.equal(c.writes,1);
});
test('adapter check with no project open',async t=>{
 const c=harness(t,null);
 c.tab=null;
 const caps=await c.lceda_bridge_capabilities({});
 assert.equal(caps.adapter,'0.4.0');
 assert.equal(caps.pcbProtocol,true);
 assert.equal(c.writes+c.saves,0);
});
test('guarded document API supports schematic, symbol, PCB, footprint and modules',async t=>{
 for(const kind of ['1','2','3','4','13','14']){
  const doc=pcb();doc.head.docType=kind;
  if(kind!=='3')doc.head.uuid='uuid'+kind;
  const c=harness(t,doc);
  const {target}=await c.action({action:'documentSnapshot'});
  assert.equal(target.id,doc.head.uuid||'boardA');
  const next=structuredClone(doc);next.shape.push('TRACK~1~1~/SS0~10 40 90 40~gge3~0');
  const q={action:'applyDocument',target,apply:true,createNew:false,before:JSON.stringify(doc),source:JSON.stringify(next)};
  for(const bad of [{apply:false},{target:{...target,id:'other'}},{createNew:true},{before:'{}'},{source:'{}'},{source:JSON.stringify({...next,head:{...next.head,uuid:'other'}})},{source:JSON.stringify({...next,head:{...next.head,docType:'9'}})}])await assert.rejects(c.action({...q,...bad}));
  assert.equal(c.writes,0);
  assert.equal((await c.action(q)).exactShapes,true);assert.equal(c.writes,1);
  assert.deepEqual(c.doc,next);
  await assert.rejects(c.action(q),/stale/);
  assert.equal(c.writes,1);
 }
});
test('in-memory preview through actual paired adapter, backup, apply, verify, guarded save, no replay',async t=>{
 const c=harness(t),before=structuredClone(c.doc),info=await c.lceda_pcb_inspect({});
 assert.equal(info.support.writable,true);assert.equal(info.uuid,null);
 const base={title:info.title,expected:info.digest};
 const plan=await c.lceda_pcb_draw({...base,operations:[{kind:'route',net:'/SS0',layer:1,width:.254,points:[[2.54,10.16],[22.86,10.16]]}]});
 const args={...base,previewToken:plan.previewToken};
 assert.equal((await c.lceda_pcb_apply(args)).submitted,false);assert.equal(c.writes,0);
 const result=await c.lceda_pcb_apply({...args,apply:true});
 assert.equal(result.saved,false);assert.equal(c.saves,0);
 assert.equal(c.doc.head.uuid,undefined);assert.equal(c.writes,1);
 assert.deepEqual(JSON.parse(readFileSync(result.backup)),before);
 assert.equal((await c.lceda_pcb_verify({title:'Board',expected:plan.preview.digest,footprintDigest:info.footprintDigest})).footprintMatch,true);
 await assert.rejects(c.lceda_pcb_apply({...args,apply:true}),/expired/);
 const {identity,revision}=await c.lceda_document_state({});
 await assert.rejects(c.lceda_document_save({identity,revision:info.digest,apply:true}),/changed/);
 assert.equal((await c.lceda_document_save({identity,revision})).submitted,false);
 assert.equal((await c.lceda_document_save({identity,revision,apply:true})).submitted,true);
 assert.equal(c.saves,1);
});
test('missing UUID: reject no tab, same-title other board, reused tab ID, reconnect and stale preview',async t=>{
 for(const mutate of [c=>c.tab=null,c=>c.tab={getAttribute:()=>'boardB'},c=>c.tab={getAttribute:()=>'boardA'},c=>c.reconnect(),c=>c.doc.shape.push('X'),c=>c.title='Other']){
  const c=harness(t),info=await c.lceda_pcb_inspect({});
  const base={title:info.title,expected:info.digest};
  const {previewToken}=await c.lceda_pcb_place({...base,moves:[{ref:'R1',at:[5.08,7.62]}]});
  mutate(c);
  await assert.rejects(c.lceda_pcb_apply({...base,previewToken,apply:true}));
  assert.equal(c.writes,0);
 }
});
test('no-op native write is not reported as success and cannot be replayed',async t=>{
 const c=harness(t),info=await c.lceda_pcb_inspect({});
 const base={title:info.title,expected:info.digest};
 const {previewToken}=await c.lceda_pcb_place({...base,moves:[{ref:'R1',at:[5.08,7.62]}]});
 c.noop=true;
 await assert.rejects(c.lceda_pcb_apply({...base,previewToken,apply:true}),/No observable/);
 await assert.rejects(c.lceda_pcb_apply({...base,previewToken,apply:true}),/expired/);
 assert.equal(c.writes,1);
});
