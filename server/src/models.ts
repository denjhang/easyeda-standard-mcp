import {z} from 'zod';
import {randomBytes} from 'node:crypto';
import {digest} from './symbol.js';

type Pcb={head:{docType:string|number},shape:string[]};
const uid=z.string().regex(/^[a-f0-9]{32}$/i);
const ref=z.string().min(1).max(100);
export const bindSchema=z.object({
 backupId:z.string().regex(/^[a-f0-9]{32}$/),revision:z.string().regex(/^[a-f0-9]{64}$/),
 bindings:z.array(z.object({source:ref,target:ref,model:uid}).strict()).min(1).max(100)
}).strict();
const attr=(s:string,key:string)=>{
 const a=s.split('\x60');
 for(let i=0;i<a.length;i+=2)if(a[i]===key)return a[i+1];
};
function parts(board:Pcb){
 if(String(board.head.docType)!=='3')throw Error('Expected a PCB backup');
 return board.shape.flatMap((row,index)=>{
  if(!row.startsWith('LIB~'))return [];
  const [hdr,...items]=row.split('#@$'),h=hdr.split('~');
  const name=items.find(x=>x.startsWith('TEXT~P~'))?.split('~')[10];
  const graphics=items.filter(x=>x.startsWith('SVGNODE~')).map(x=>JSON.parse(x.slice(8)));
  const models=graphics.filter(x=>x.attrs?.c_etype==='outline3D');
  const pins=items.filter(x=>x.startsWith('PAD~')).map(x=>x.split('~'));
  return [{index,h,items,name,graphics,models,pins}];
 });
}
export function modelReport(board:Pcb){
 return parts(board).map(({h,name,models})=>({
  ref:name,side:h[7],package:attr(h[3],'package'),footprint:h[8],
  contributor:attr(h[3],'Contributor'),label:attr(h[3],'3DModel'),
  models:models.map(({attrs:a})=>({uuid:a.uuid,title:a.title,rotation:a.c_rotation,origin:a.c_origin,validId:uid.safeParse(a.uuid).success}))
 }));
}
const number=(x:string)=>{if(!x?.trim()||!Number.isFinite(+x))throw Error('Invalid model coordinate');return +x};
const gid=()=>'gge'+randomBytes(8).toString('hex');
export function bindModels<T extends Pcb>(board:T,source:Pcb,input:unknown){
 const {revision,bindings}=bindSchema.parse(input);
 if(digest(source)!==revision)throw Error('Source revision changed');
 const from=parts(source),to=parts(board),shape=board.shape.slice(),extra:string[]=[];
 const used=new Set<string>();
 for(const b of bindings){
  const src=from.filter(p=>p.name===b.source),dst=to.filter(p=>p.name===b.target);
  if(src.length!==1||dst.length!==1||used.has(b.target))throw Error('Missing or duplicate reference');
  used.add(b.target);
  const s=src[0],t=dst[0],h=t.h.slice();
  if(h[10]==='1'||t.graphics.length||attr(h[3],'3DModel')!==undefined)throw Error('Locked, annotated or already bound');
  if(!['1','2'].includes(h[7])||s.h[7]!==h[7])throw Error('Mounting side mismatch');
  const n=s.models[0],a=n?.attrs;
  if(s.models.length!==1||n.nodeName!=='g'||n.layerid!=='19'||a.uuid!==b.model||
   !a.title||a.title!==attr(s.h[3],'3DModel')||/[\x00-\x1f\x60~]|#@\$/.test(a.title)||
   !Array.isArray(n.childNodes)||!n.childNodes.length)throw Error('Invalid donor model');
  // Translation only. All pad numbers, drill classes and relative centers must correspond.
  const pins=new Map(s.pins.map(p=>[p[8],p]));
  if(!pins.size||pins.size!==s.pins.length||pins.size!==t.pins.length)throw Error('Pad count mismatch');
  if(pins.size===1&&(!uid.safeParse(h[8]).success||s.h[8]!==h[8]||s.h[4]!==h[4]))throw Error('Single pin requires identical footprint and angle');
  const offset=t.pins.map(p=>{
   const q=pins.get(p[8]);pins.delete(p[8]);
   if(!q||q[6]!==p[6]||(+q[9]>0)!==(+p[9]>0))throw Error('Pad mismatch');
   return [number(p[2])-number(q[2]),number(p[3])-number(q[3])];
  });
  const delta=offset[0];
  if(offset.some(v=>Math.hypot(v[0]-delta[0],v[1]-delta[1])*.254>.01))throw Error('Pad spacing or orientation mismatch');
  const shift=(points:string,origin=false)=>{
   const values=points.trim().split(/[,\s]+/);
   if(origin?values.length!==2:values.length<4||values.length%2)throw Error('Bad model outline');
   return values.map((v,i)=>+(number(v)+delta[i%2]).toFixed(6)).join(origin?',':' ');
  };
  const model=structuredClone(n);
  model.attrs.id=model.gId=gid();
  model.attrs.c_origin=shift(a.c_origin,true);
  for(const c of model.childNodes){
   if(c.nodeName!=='polyline'||!c.attrs?.points||c.childNodes?.length)throw Error('Unsupported model outline');
   c.attrs.id=c.gId=gid();
   c.attrs.points=shift(c.attrs.points);
  }
  const fields=h[3].split('\x60');
  const trailing=fields.length%2&&fields.at(-1)==='';
  if(trailing)fields.pop();
  if(fields.length%2)throw Error('Invalid footprint properties');
  h[3]=[...fields,'3DModel',a.title].join('\x60')+(trailing?'\x60':'');
  const node='SVGNODE~'+JSON.stringify(model);
  shape[t.index]=[h.join('~'),...t.items,node].join('#@$');
  extra.push(node);
 }
 return {result:{...board,shape},extra};
}
