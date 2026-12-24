import {z} from 'zod';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {digest} from './symbol.js';

type Editor={callEditor:(method:string,options:unknown)=>Promise<unknown>};
const txt=(v:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(v)}]});
const stamp=z.string().regex(/^[0-9a-f]{64}$/);
export function registerDocument(server:McpServer,editor:Editor){
 const call=async(action:string,params:Record<string,unknown>={})=>{
  const r=await editor.callEditor('stdAction',{action,...params});
  return typeof r==='string'?JSON.parse(r):r;
 };
 server.registerTool('lceda_bridge_capabilities',{
  description:'Check the connected editor adapter version and document operations. Works with no project open. Never touches a design.',
  inputSchema:z.object({}).strict()
 },async()=>{
  const caps=await call('capabilities');
  const ops=Array.isArray(caps?.operations)?caps.operations:[];
  const pcbProtocol=caps?.id==='mcpbridge'&&caps.documentProtocol===1&&caps.guarded===true&&
   caps.documentTypes?.includes('3')===true&&['documentSnapshot','applyDocument','saveDocument'].every(op=>ops.includes(op));
  return txt({adapter:caps?.version,id:caps?.id,pcbProtocol,documentProtocol:caps?.documentProtocol??0,
    documentTypes:caps?.documentTypes??[],operations:ops});
 });
 async function snapshot(){
  const caps=await call('capabilities');
  if(caps?.documentProtocol!==1||!caps?.operations?.includes('documentSnapshot'))throw Error('Requires paired document bridge 0.4.0 or later');
  const {target,doc}=await call('documentSnapshot');
  if(!target?.id||!target.session||target.type!==String(doc?.head?.docType)||!Array.isArray(doc.shape))throw Error('Unverified active document');
  return {target,doc,state:{adapter:caps.version,target,identity:digest(target),revision:digest(doc),shapes:doc.shape.length}};
 }
 server.registerTool('lceda_document_state',{
  description:'Identify the active Standard shape document by tab, session, type and revision, including PCBs without a native UUID. Does not edit.',
  inputSchema:z.object({}).strict()
 },async()=>txt((await snapshot()).state));
 server.registerTool('lceda_document_save',{
  description:'Save a previously verified active PCB, symbol or footprint. Requires the exact identity and revision from lceda_document_state. Use lceda_save for complete schematic projects.',
  inputSchema:z.object({identity:stamp,revision:stamp,apply:z.boolean().default(false)}).strict()
 },async({identity,revision,apply})=>{
  const {target,doc,state}=await snapshot();
  if(!['2','3','4','13','14'].includes(target.type))throw Error('Use lceda_save for schematic projects');
  if(identity!==state.identity||revision!==state.revision)throw Error('Document or revision changed');
  if(!apply)return txt({...state,submitted:false});
  const result=await call('saveDocument',{target,before:JSON.stringify(doc),apply:true});
  if(!result?.submitted)throw Error('Save not acknowledged');
  return txt({...state,submitted:true,cloudSaveConfirmed:false});
 });
}
