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
 const comment=z.string().min(1).max(512).regex(/^[^~\x00-\x1f]+$/).refine(s=>!s.includes('#@$')&&!s.includes('^^'));
 server.registerTool('lceda_sheet_comment',{
  description:'Preview or replace one matching plain schematic comment, preserving its style and all electrical objects. Capture the project first. Does not save.',
  inputSchema:z.object({identity:stamp,revision:stamp,id:z.string().regex(/^gge[\w-]+$/),
   previous:comment,replacement:comment,apply:z.boolean().default(false)}).strict()
 },async({identity,revision,id,previous,replacement,apply})=>{
  const {target,doc,state}=await snapshot();
  if(target.type!=='1'||!target.uuid||identity!==state.identity||revision!==state.revision)
   throw Error('Wrong sheet or stale revision');
  let hits=0;
  const shape=doc.shape.map((s:string)=>{
   if(!s.startsWith('T~L~'))return s;
   const a=s.split('~');
   if(a[15]!==id)return s;
   if(a[11]!=='comment'||a[12]!==previous||a[16]!=='0'||previous===replacement)
    throw Error('Expected unlocked plain comment with exact previous text');
   hits++;a[12]=replacement;
   return a.join('~');
  });
  if(hits!==1)throw Error('Missing or ambiguous comment');
  const next={...doc,shape};
  if(!apply)return txt({id,previous,replacement,submitted:false});
  const result=await call('applyDocument',{target,before:JSON.stringify(doc),source:JSON.stringify(next),createNew:false,apply:true});
  const after=await snapshot();
  // Standard regenerates the display string ID on flags during a native redraw.
  const comparable=(items:string[])=>items.map(s=>s.startsWith('F~')?
    s.replace(/~(?:flag_)?gge\d+\^\^PL~/,'~display-id^^PL~'):s).sort();
  if(!result?.submitted||after.state.identity!==identity||digest(comparable(after.doc.shape))!==digest(comparable(shape)))
   throw Error('Uncertain result. Read back before retrying.');
  return txt({...after.state,submitted:true,saved:false});
 });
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
