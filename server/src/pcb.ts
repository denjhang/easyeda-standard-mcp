import {catalogBind,catalogPlan,inventory} from './catalog3d.js';
import {bindModels,bindSchema,modelReport} from './models.js';
import {z} from 'zod';
import {study,studySchema} from './study.js';
import {addArtwork,artworkSchema,addSilk,silkInfo,silkSchema} from './silk.js';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {digest} from './symbol.js';

type Editor={callEditor:(method:string,options:unknown)=>Promise<unknown>,backupDir?:URL};
type Board={head:{docType:string|number,uuid?:string},shape:string[],DRCRULE?:{Default?:Record<string,number>}};
type XY=[number,number];
const mm=(v:number)=>Number((v*.254).toFixed(6));
const raw=(v:number)=>Number((v/.254).toFixed(6));
const number=(s:string)=>{
 if(!s?.trim()||!Number.isFinite(+s))throw Error('Bad PCB coordinate');
 return +s;
};
const line=(s:string)=>{
 const a=s.trim().split(/\s+/).map(number);
 if(a.length<4||a.length%2)throw Error('Malformed TRACK');
 const pairs:XY[]=[];
 for(let i=0;i<a.length;i+=2)pairs.push([a[i],a[i+1]]);
 return pairs;
};
const point=z.tuple([z.number().finite(),z.number().finite()]);
const size=z.number().finite().positive().max(100);
const net=z.string().min(1).max(255).refine(s=>!/[~\x00-\x1f]|#@\$/.test(s));
const operation=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('via'),at:point,net,diameter:size,drill:size}).strict(),
 z.object({kind:z.literal('hole'),at:point,drill:size}).strict(),
 z.object({kind:z.literal('route'),layer:z.union([z.literal(1),z.literal(2)]),net,width:size,points:z.array(point).min(2).max(2048)}).strict()
]);
export const actions=z.array(operation).min(1).max(1000);
const parse=(x:unknown)=>typeof x==='string'?JSON.parse(x):x;
const text=(v:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(v)}]});
type Pad={ref:string,pin:string,net:string,layer:number,x:number,y:number,w:number,h:number};
export function inspectPcb(d:Board){
 if(String(d?.head?.docType)!=='3'||!Array.isArray(d.shape)||!d.shape.every(s=>typeof s==='string'))throw Error('Expected an active Standard PCB (docType 3)');
 const refs=new Set<string>(),pads:Pad[]=[],outline:XY[][]=[],parts:Record<string,unknown>[]=[],features:any[]=[];
 const count:Record<string,number>=Object.create(null);
 const pad=(p:string[],ref:string)=>{
  pads.push({ref,pin:p[8],net:p[7],layer:number(p[6]),x:number(p[2]),y:number(p[3]),w:number(p[4]),h:number(p[5])});
 };
 for(const s of d.shape){
  const [hdr,...items]=s.split('#@$'),a=hdr.split('~');
  count[a[0]]=(count[a[0]]||0)+1;
  switch(a[0]){
   case 'LIB':{
    const ref=items.find(t=>t.startsWith('TEXT~P~'))?.split('~')[10];
    if(!ref||refs.has(ref))throw Error('Missing or duplicate reference: '+ref);
    refs.add(ref);
    const pins=items.filter(t=>t.startsWith('PAD~'));
    for(const p of pins)pad(p.split('~'),ref);
    parts.push({ref,pads:pins.length,side:a[7],rotation:Number(a[4]||0),x:number(a[1]),y:number(a[2]),footprint:a[3].match(/(?:^|\x60)package\x60([^\x60]*)/)?.[1]});
    break;
   }
   case 'PAD':pad(a,'');break;
   case 'TRACK':{
    const points=line(a[4]),layer=number(a[2]);
    if(layer===10)outline.push(points);
    else if(layer===1||layer===2)features.push({kind:'route',layer,net:a[3],width:number(a[1]),points});
    break;
   }
   case 'VIA':features.push({kind:'via',x:number(a[1]),y:number(a[2]),diameter:number(a[3]),net:a[4],drill:number(a[5])*2});break;
   case 'HOLE':features.push({kind:'hole',x:number(a[1]),y:number(a[2]),drill:number(a[3])*2});break;
  }
 }
 const points=outline.flat(),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
 const x=Math.min(...xs),y=Math.min(...ys),r=Math.max(...xs),b=Math.max(...ys);
 const lines=outline.flatMap(t=>t.slice(1).map((p,i)=>[t[i],p]));
 const corners=new Set([x+','+y,x+','+b,r+','+y,r+','+b]);
 const rectangle=lines.length===4&&x<r&&y<b&&lines.every(([a,c])=>corners.has(a.join())&&corners.has(c.join())&&((a[0]===c[0])!==(a[1]===c[1])))&&
  new Set(lines.map(t=>t.map(p=>p.join()).sort().join('|'))).size===4&&
  !d.shape.some(t=>/^(ARC|CIRCLE|RECT)~/.test(t)&&t.split('~').includes('10'));
 return {digest:digest(d),uuid:d.head.uuid||null,count,parts,pads,features,rectangle,silk:silkInfo(d.shape),
  bounds:points.length?{x,y,r,b,widthMM:mm(r-x),heightMM:mm(b-y)}:null,
  content:digest(d.shape.filter(s=>/^(LIB|PAD)~/.test(s))),nets:[...new Set(pads.map(t=>t.net).filter(Boolean))].sort()};
}

type Feature={a:XY,b:XY,rad:number,layer:number,net:string,drill:boolean,box?:XY};
function dist(a:XY,b:XY){return Math.hypot(a[0]-b[0],a[1]-b[1])}
function pt(p:XY,a:XY,b:XY){
 const dx=b[0]-a[0],dy=b[1]-a[1],q=dx*dx+dy*dy;
 if(!q)return dist(p,a);
 const k=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/q));
 return dist(p,[a[0]+dx*k,a[1]+dy*k]);
}
function gap(g:Feature,f:Feature):number{
 if(f.box&&!g.box)return gap(f,g);
 const {a,b}=g,{a:c,b:d}=f;
 if(g.box){
  const [w,h]=g.box;
  if(f.box)return Math.hypot(Math.max(0,Math.abs(a[0]-c[0])-w-f.box[0]),Math.max(0,Math.abs(a[1]-c[1])-h-f.box[1]));
  if([c,d].some(p=>Math.abs(p[0]-a[0])<=w&&Math.abs(p[1]-a[1])<=h))return 0;
  const q:XY[]=[[a[0]-w,a[1]-h],[a[0]+w,a[1]-h],[a[0]+w,a[1]+h],[a[0]-w,a[1]+h]];
  return Math.min(...q.map((p,i)=>gap({...g,box:undefined,a:p,b:q[(i+1)%4]},f)));
 }
 const cross=(p:XY,q:XY,r:XY)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
 if(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0)return 0;
 return Math.min(pt(a,c,d),pt(b,c,d),pt(c,a,b),pt(d,a,b));
}
const pourSchema=z.object({
 net:z.string().min(1).max(120).regex(/^[^~\r\n]+$/),
 layers:z.array(z.union([z.literal(1),z.literal(2)])).min(1).max(2),
 insetMM:z.number().min(.3).max(20),clearanceMM:z.number().min(.15).max(2)
}).strict();
// Standard 6.5.61 builds the polygons itself. Never reuse another board's fill cache.
export function pourPcb(d:Board,expected:string,input:unknown){
 const {net,layers,insetMM,clearanceMM}=pourSchema.parse(input);
 const m=inspectPcb(d),b=m.bounds;
 if(m.digest!==expected)throw Error('Board revision changed');
 if(!b||!m.rectangle||Math.min(b.widthMM,b.heightMM)<=2*insetMM)throw Error('Check rectangular outline and inset');
 if(m.count.COPPERAREA||new Set(layers).size!==layers.length)throw Error('Existing or duplicate copper areas');
 if(m.pads.some(p=>!p.ref)||layers.some(l=>!m.pads.some(p=>p.net===net&&(p.layer===l||p.layer===11))))throw Error('No converted pad for that net on each layer');
 const gap=raw(clearanceMM),limit=Number(d.DRCRULE?.Default?.clearance??.6);
 if(!Number.isFinite(limit)||gap<limit)throw Error('Check copper clearance against board rules');
 const offset=raw(insetMM),[x,y,r,v]=[b.x+offset,b.y+offset,b.r-offset,b.b-offset].map(a=>+a.toFixed(4));
 const path=['M',x,y,'L',r,y,'L',r,v,'L',x,v,'Z'].join(' ');
 const id=()=> 'gge'+randomBytes(8).toString('hex'),first=id();
 const extra=layers.map((layer,i)=>['COPPERAREA',1,layer,net,path,gap,'solid',i?id():first,'spoke','none','[[]]',0,first,i+1,1,2,1,'yes',0].join('~'));
 return {result:{...d,shape:d.shape.concat(extra)},extra};
}
export function drawPcb(d:Board,expected:string,input:unknown){
 const ops=actions.parse(input),m=inspectPcb(d);
 if(m.count.COPPERAREA)throw Error('Existing copper areas require a fresh routing and pour review');
 if(m.digest!==expected)throw Error('PCB changed. Inspect again.');
 if(!m.rectangle||!m.bounds)throw Error('Need an existing rectangular TRACK outline. No board creation or outline replacement.');
 if(!m.parts.length||m.pads.some(p=>!p.ref))throw Error('Convert the schematic first; loose pads are not supported.');
 const box=m.bounds,rule=d.DRCRULE?.Default||{};
 const clearance=Math.max(0,Number(rule.clearance??.6)),minWidth=Number(rule.trackWidth??1);
 if(!Number.isFinite(clearance+minWidth))throw Error('Invalid DRC rules');
 const xy=([x,y]:XY):XY=>[+(box.x+raw(x)).toFixed(6),+(box.y+raw(y)).toFixed(6)];
 const geometry:Feature[]=[],extra:string[]=[],pending:{p:XY,net:string,layer:number,id:string}[]=[];
 const holes:Feature[]=[];
 const pointObj=(x:number,y:number,rad:number,layer:number,net:string,drill:boolean):Feature=>({a:[x,y],b:[x,y],rad,net,layer,drill});
 for(const p of m.pads){
  const pad=pointObj(p.x,p.y,0,p.layer,p.net,true);
  pad.box=[p.w/2,p.h/2];geometry.push(pad);
 }
 const lineObj=(a:XY,b:XY,rad:number,layer:number,net:string):Feature=>({a,b,rad,layer,net,drill:false});
 for(const f of m.features){
  if(f.kind==='route'){
   for(let j=1;j<f.points.length;j++)geometry.push(lineObj(f.points[j-1],f.points[j],f.width/2,f.layer,f.net));
  }else geometry.push(pointObj(f.x,f.y,(f.diameter??f.drill)/2,11,f.net||'',true));
 }
 const oldLength=geometry.length;
 function add(g:Feature){
  const radius=g.rad+clearance;
  for(const [x,y] of [g.a,g.b])if(Math.min(x-box.x,box.r-x,y-box.y,box.b-y)<radius)throw Error('Outside board or too close to edge');
  for(const f of geometry){
   if(g.layer!==11&&f.layer!==11&&g.layer!==f.layer)continue;
   if(g.net&&f.net===g.net&&!(g.drill&&f.drill))continue;
   const lim=f.rad+radius;
   if(Math.max(f.a[0],f.b[0])+(f.box?.[0]||0)+lim<Math.min(g.a[0],g.b[0])||Math.min(f.a[0],f.b[0])-(f.box?.[0]||0)-lim>Math.max(g.a[0],g.b[0])||
      Math.max(f.a[1],f.b[1])+(f.box?.[1]||0)+lim<Math.min(g.a[1],g.b[1])||Math.min(f.a[1],f.b[1])-(f.box?.[1]||0)-lim>Math.max(g.a[1],g.b[1]))continue;
   if(gap(f,g)+1e-5<lim)throw Error('Clearance conflict near '+g.a.join(',')+' with '+(f.net||'hole or unassigned pad'));
  }
  geometry.push(g);
 }
 const routes=new Map<Feature,string>();
 for(const op of ops){
  const id='gge'+randomBytes(8).toString('hex');
  if(op.kind!=='hole'&&m.pads.filter(p=>p.net===op.net).length<2)throw Error('No such routed net on converted pads: '+op.net);
  if(op.kind==='route'){
   const p=op.points.map(xy),w=raw(op.width);
   if(!w||w+1e-6<minWidth)throw Error('Stroke below the default track width');
   for(let i=1;i<p.length;i++){
    const dx=Math.abs(p[i][0]-p[i-1][0]),dy=Math.abs(p[i][1]-p[i-1][1]);
    if(!dx&&!dy||dx&&dy&&Math.abs(dx-dy)>1e-5)throw Error('Only horizontal, vertical and 45-degree routes');
    const g=lineObj(p[i-1],p[i],w/2,op.layer,op.net);add(g);routes.set(g,id);
   }
   for(const q of [p[0],p[p.length-1]])pending.push({p:q,net:op.net,layer:op.layer,id});
   extra.push(['TRACK',w,op.layer,op.net,p.flat().join(' '),id,0].join('~'));
  }else{
   const [x,y]=xy(op.at),r=raw(op.drill/2);
   if(!r)throw Error('Invalid drill');
   if(op.kind==='via'){
    const dia=raw(op.diameter);
    if(dia<=2*r||dia+1e-4<Number(rule.viaHoleDiameter??0)||2*r+1e-4<Number(rule.viaHoleD??0))throw Error('Bad via size or drill');
    const g=pointObj(x,y,dia/2,11,op.net,true);add(g);holes.push(g);
    extra.push(['VIA',x,y,dia,op.net,r,id,0].join('~'));
   }else{
    add(pointObj(x,y,r,11,'',true));
    extra.push(['HOLE',x,y,r,id,0].join('~'));
   }
  }
 }
 for(const q of pending){
  if(!geometry.some(g=>g.net===q.net&&(g.layer===11||g.layer===q.layer)&&routes.get(g)!==q.id&&pt(q.p,g.a,g.b)<(g.box?Math.min(...g.box)*.65:.001)))
   throw Error('Route endpoints must land on same-net pads, vias or tracks');
 }
 for(const v of holes)for(const layer of [1,2])
  if(!geometry.some(g=>g.layer===layer&&g.net===v.net&&!g.drill&&pt(v.a,g.a,g.b)<.001))throw Error('Via needs same-net copper on both layers');
 const seeds=new Set(geometry.slice(0,oldLength));
 for(let progress=true;progress;){
  progress=false;
  for(const g of geometry.slice(oldLength))if(g.net&&!seeds.has(g)&&[...seeds].some(f=>g.net===f.net&&(g.layer===11||f.layer===11||g.layer===f.layer)&&gap(g,f)<.001)){
   seeds.add(g);progress=true;
  }
 }
 if(geometry.slice(oldLength).some(f=>f.net&&!seeds.has(f)))throw Error('Isolated copper');
 const result={...d,shape:d.shape.concat(extra)};
 if(inspectPcb(result).content!==m.content)throw Error('Footprint or pad changed');
 return {result,extra};
}

export const refitSchema=z.object({
 ref:z.string().regex(/^[A-Za-z0-9_-]+$/),previous:z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).min(1).max(8),
 backupId:z.string().regex(/^[a-f0-9]{32}$/),revision:z.string().regex(/^[a-f0-9]{64}$/),
 footprint:z.string().regex(/^[a-f0-9]{32}$/),model:z.string().regex(/^[a-f0-9]{32}$/),
 zMM:z.number().min(-30).max(10),undersideSilk:z.boolean()
}).strict();
export function refitConnector(d:Board,before:Board,spec:unknown){
 const plan=refitSchema.parse(spec),old=inspectPcb(before),now=inspectPcb(d);
 if(old.digest!==plan.revision||!old.rectangle||!now.rectangle||digest(old.bounds)!==digest(now.bounds))throw Error('Reference changed');
 const sameCopper=(x:Board)=>digest(x.shape.filter(s=>/^(TRACK|VIA|HOLE|PAD)~/.test(s)).sort());
 if(sameCopper(before)!==sameCopper(d))throw Error('Routing changed after conversion');
 const byRef=(s:string,ref:string)=>s.startsWith('LIB~')&&s.split('#@$').some(t=>t.startsWith('TEXT~P~')&&t.split('~')[10]===ref);
 const src=before.shape.find(s=>byRef(s,plan.ref)),index=d.shape.findIndex(s=>byRef(s,plan.ref));
 if(!src||index<0)throw Error('Connector not found');
 const part=d.shape[index],h=part.split('#@$')[0].split('~');
 if(h[8]!==plan.footprint||h[7]!=='1'||h[10]==='1')throw Error('Unexpected or locked part');
 const pins=plan.previous.flatMap(ref=>old.pads.filter(p=>p.ref===ref).sort((a,b)=>+a.pin- +b.pin));
 const nowPins=now.pads.filter(p=>p.ref===plan.ref).sort((a,b)=>+a.pin- +b.pin);
 if(pins.length<2||pins.length!==nowPins.length||new Set(pins).size!==pins.length)throw Error('Pin count mismatch');
 const dx=pins[0].x-nowPins[0].x,dy=pins[0].y-nowPins[0].y;
 if(pins.some((p,i)=>!p.net||p.net!==nowPins[i].net||p.layer!==11||nowPins[i].layer!==11||
   nowPins[i].pin!==String(i+1)||mm(Math.hypot(p.x-nowPins[i].x-dx,p.y-nowPins[i].y-dy))>.002))throw Error('Pin mismatch');
 const oldText=src.split('#@$').find(t=>t.startsWith('TEXT~P~'))?.split('~');
 let count=0;
 const placed=shiftPart(part,dx,dy).split('#@$').map(t=>{
  const a=t.split('~');
  if(a[0]==='SVGNODE'){
   const n=JSON.parse(t.slice(8));
   if(n.attrs?.uuid!==plan.model||n.attrs.c_etype!=='outline3D')throw Error('Unexpected model');
   count++;n.attrs.z=String(raw(plan.zMM));return 'SVGNODE~'+JSON.stringify(n);
  }
  if(plan.undersideSilk){
   if(a[0]==='TEXT'&&a[1]==='P'){
    if(!oldText||oldText[7]!=='4'||oldText[6]!=='1'||oldText[10]!==plan.ref)throw Error('Expected original bottom legend');
    for(const j of [2,3,4,5,6,7,9,11,12])a[j]=oldText[j];
   }
   if(a[0]==='TEXT'&&a[1]==='N'){a[12]='none';a[6]='1';a[7]='4'}
   if(['ARC','TRACK'].includes(a[0])&&a[2]==='3')a[2]='4';
   if(a[0]==='CIRCLE'&&a[5]==='3')a[5]='4';
  }
  return a.join('~');
 }).join('#@$');
 if(count!==1)throw Error('Expected one model');
 const shape=d.shape.slice();shape[index]=placed;
 const result={...d,shape},check=inspectPcb(result);
 const all=(ps:typeof check.pads)=>ps.map(t=>[t.x.toFixed(3),t.y.toFixed(3),t.layer,t.net].join(':')).sort();
 if(digest(all(old.pads.filter(p=>!plan.previous.includes(p.ref))))!==digest(all(check.pads.filter(p=>p.ref!==plan.ref))))throw Error('Other footprints changed');
 const finalPins=check.pads.filter(p=>p.ref===plan.ref).sort((a,b)=>+a.pin- +b.pin);
 if(finalPins.length!==pins.length||pins.some((p,i)=>p.net!==finalPins[i].net||mm(Math.hypot(p.x-finalPins[i].x,p.y-finalPins[i].y))>.002))throw Error('PCB pin positions or connectivity changed');
 return {result,extra:[]};
}

type Pose={cw?:number,flip?:boolean,label?:XY};
export function shiftPart(s:string,dx:number,dy:number,pose:Pose={}){
 const fmt=(n:number)=>String(+n.toFixed(6));
 const hdr=s.split('~',4),ox=number(hdr[1]),oy=number(hdr[2]);
 const cw=pose.cw||0,flip=!!pose.flip;
 const rot=(s:string)=>String(((flip?-1:1)*Number(s||0)-cw+720)%360);
 const layer=(a:string[],i:number)=>{
  if(!flip)return;
  const id=number(a[i]);
  if([1,2,3,4,5,6,7,8].includes(id))a[i]=String(id%2?id+1:id-1);
  else if(![11,15,99,100,101].includes(id))throw Error('Unsupported layer on reverse side');
 };
 let labelOffset:XY|undefined;
 const xy=(a:string[],i:number)=>{
  let x=number(a[i])-ox,y=number(a[i+1])-oy;
  if(flip)x=-x;
  if(!labelOffset)for(let j=0;j<cw;j+=90)[x,y]=[-y,x];
  a[i]=fmt(x+ox+dx+(labelOffset?.[0]||0));a[i+1]=fmt(y+oy+dy+(labelOffset?.[1]||0));
 };
 const pairs=(v:string)=>{
  if(!v)return v;
  const z=v.trim().split(/[,\s]+/);
  if(z.length%2)throw Error('Missing point');
  for(let i=0;i<z.length;i+=2)xy(z,i);
  return z.join(v.includes(',')?',':' ');
 };
 const path=(v:string)=>{
  if(!v)return v;
  if(/[^MLAZ0-9.,\s+-]/.test(v))throw Error('Unsupported absolute PCB path');
  const parts=v.match(/[MLAZ]|[-+]?(?:\d*\.)?\d+/g)||[];
  for(let i=0;i<parts.length;){
   const op=parts[i++];
   if(op==='Z')continue;
   if(op==='A'){
    if((cw||flip)&&number(parts[i])!==number(parts[i+1]))throw Error('Non-circular arc cannot rotate');
    if(flip)parts[i+4]=String(1-number(parts[i+4]));
    i+=5;
   }
   else if(op!=='M'&&op!=='L')throw Error('Path command required');
   xy(parts,i);i+=2;
  }
  return parts.join(' ');
 };
 return s.split('#@$').map((t,index)=>{
  const a=t.split('~');
  switch(a[0]){
   case 'LIB':
    if(index||a[10]==='1')throw Error('Nested or locked component');
    if((flip||cw)&&(a[7]!=='1'||Number(a[4]||0)))throw Error('Expected unrotated top-side part');
    xy(a,1);if(cw)a[4]=rot(a[4]);if(flip)a[7]='2';break;
   case 'TEXT':{
    if(a[1]==='P'&&pose.label){
     // Keep upside-down reference text readable when explicitly relocating it.
     // Invert both its baseline and its absolute stroke path, never the footprint.
     if(Number(a[5])===180&&a[6]!=='1'&&/^[ML0-9.,\s+-]+$/.test(a[11])){
      const invert=(v:string,k:number)=>fmt(2*(k%2?oy:ox)-number(v));
      let i=0;
      a[2]=invert(a[2],0);a[3]=invert(a[3],1);
      a[11]=a[11].replace(/[-+]?(?:\d*\.)?\d+/g,v=>invert(v,i++));
      a[5]='0';
     }
     const v=a[11].match(/[-+]?(?:\d*\.)?\d+/g)?.map(Number)||[];
     const mid=(k:number)=>{const p=v.filter((_,i)=>i%2===k);return (Math.min(...p)+Math.max(...p))/2};
     if(!v.length||v.length%2||Number(a[5]||0))throw Error('Cannot place rotated or missing reference text');
     labelOffset=[raw(pose.label[0])-(flip?-1:1)*(mid(0)-ox),raw(pose.label[1])-(mid(1)-oy)];
    }
    xy(a,2);a[11]=path(a[11]);layer(a,7);
    if(flip)a[6]='1';
    if(cw&&!labelOffset)a[5]=rot(a[5]);
    labelOffset=undefined;break;
   }
   case 'PAD':
    if(flip&&!cw&&a[6]==='1'&&a[1]==='RECT'&&number(a[9])===0&&Number(a[11]||0)===0)layer(a,6);
    else if((cw||flip)&&(a[6]!=='11'||a[4]!==a[5]||!['RECT','ELLIPSE'].includes(a[1])))throw Error('Unsupported pad orientation or layer');
    xy(a,2);for(const i of [10,14,19])if(a[i])a[i]=pairs(a[i]);
    if(flip||cw)a[11]=rot(a[11]);break;
   case 'TRACK':a[4]=pairs(a[4]);layer(a,2);break;
   case 'ARC':a[4]=path(a[4]);layer(a,2);break;
   case 'CIRCLE':layer(a,5);xy(a,1);break;
   case 'HOLE':xy(a,1);break;
   case 'SOLIDREGION':a[3]=path(a[3]);layer(a,1);break;
   case 'SVGNODE':{
    if(cw)throw Error('Unsupported 3D rotation');
    const n=JSON.parse(t.slice(8));
    if(n.attrs?.c_etype!=='outline3D'||!n.attrs.c_origin)throw Error('Unknown 3D group');
    if(flip&&(!/^0,0,(0|90|180|270)$/.test(n.attrs.c_rotation)||number(n.attrs.z)!==0||!/^([RC]0603)(_|$)/.test(n.attrs.title)))throw Error('Unsupported 3D mirror');
    n.attrs.c_origin=pairs(n.attrs.c_origin);
    for(const c of n.childNodes){
     if(c.nodeName!=='polyline'||!c.attrs?.points)throw Error('Unknown 3D child');
     c.attrs.points=pairs(c.attrs.points);
    }
    return 'SVGNODE~'+JSON.stringify(n);
   }
   default:throw Error('Unsupported footprint primitive: '+a[0]);
  }
  return a.join('~');
 }).join('#@$');
}
const moves=z.array(z.object({ref:z.string().min(1),at:point,cw:z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)]).optional(),flip:z.boolean().optional(),label:point.optional()}).strict()).min(1).max(1000);
export function placePcb(d:Board,expected:string,input:unknown){
 const m=inspectPcb(d),list=moves.parse(input),remaining=new Map(list.map(p=>[p.ref,p]));
 if(m.digest!==expected)throw Error('PCB changed. Inspect again.');
 const box=m.bounds;
 const supported=(t:string)=>{
  if(t.startsWith('LIB~')||/^TRACK~[^~]+~10~/.test(t))return true;
  if(t.startsWith('TEXT~L~'))return ['3','4'].includes(t.split('~')[7]);
  if(!t.startsWith('SVGNODE~'))return false;
  const n=JSON.parse(t.slice(8));
  return n?.nodeName==='path'&&['3','4'].includes(n.layerid)&&n.attrs?.layerid===n.layerid;
 };
 if(!box||!m.rectangle||m.features.length||remaining.size!==list.length||!d.shape.every(supported))throw Error('Placement requires an unrouted converted board with a rectangular outline and unique references');
 const shape=d.shape.map(t=>{
  if(!t.startsWith('LIB~'))return t;
  const ref=t.split('#@$').find(s=>s.startsWith('TEXT~P~'))!.split('~')[10];
  const dest=remaining.get(ref);
  if(!dest)return t;
  remaining.delete(ref);
  const h=t.split('~');
  return shiftPart(t,box.x+raw(dest.at[0])-number(h[1]),box.y+raw(dest.at[1])-number(h[2]),dest);
 });
 if(remaining.size)throw Error('Unknown reference: '+[...remaining.keys()].join(','));
 const result={...d,shape},after=inspectPcb(result);
 const flipped=new Set(list.filter(x=>x.flip).map(x=>x.ref));
 const signature=(p:Pad)=>[p.ref,p.pin,p.net,p.layer,p.w,p.h];
 const wanted=m.pads.map(p=>signature(flipped.has(p.ref)&&p.layer===1?{...p,layer:2}:p));
 if(digest(after.pads.map(signature))!==digest(wanted))throw Error('Pad identity changed');
 const changed=new Set(list.map(p=>p.ref));
 const c=Number(d.DRCRULE?.Default?.clearance??.6);
 for(const p of after.pads)if(changed.has(p.ref)){
  const rad=Math.hypot(p.w,p.h)/2;
  if(Math.min(p.x-box.x,box.r-p.x,p.y-box.y,box.b-p.y)<rad+c)throw Error('Pad outside board or near edge: '+p.ref);
  for(const q of after.pads)if(q.ref!==p.ref&&Math.hypot(q.x-p.x,q.y-p.y)<rad+Math.hypot(q.w,q.h)/2+c)throw Error('Pad proximity: '+p.ref+' / '+q.ref);
 }
 return {result,extra:[] as string[]};
}

const frameSchema=z.object({widthMM:z.number().positive().max(2000),heightMM:z.number().positive().max(2000),clearRoutes:z.literal(true),moves,labels:silkSchema.optional()}).strict();
export function reframePcb(d:Board,expected:string,input:unknown){
 const m=inspectPcb(d),spec=frameSchema.parse(input),b=m.bounds;
 if(m.digest!==expected||!b||!m.rectangle||spec.moves.length!==m.parts.length)throw Error('Require the current rectangular board and all placements');
 const shape:string[]=[],ids=new Map<string,string>();
 let frame=0;
 for(const s of d.shape){
  const a=s.split('~');
  if(a[0]==='LIB'){shape.push(s);continue}
  if(a[0]==='TRACK'&&a[6]==='0'){
   if(a[2]==='1'||a[2]==='2')continue;
   if(a[2]==='10'&&!a[3]){
    frame++;
    const x=b.x,y=b.y,r=+(x+raw(spec.widthMM)).toFixed(6),v=+(y+raw(spec.heightMM)).toFixed(6);
    a[4]=[x,y,r,y,r,v,x,v,x,y].join(' ');
    shape.push(a.join('~'));continue;
   }
  }
  if(a[0]==='VIA'&&a[7]==='0')continue;
  if(a[0]==='TEXT'&&a[1]==='L'&&a[7]==='3'&&a[15]==='0'&&a[13]&&!ids.has(a[13])){
   ids.set(a[13],a[10]);continue;
  }
  throw Error('Unsupported or locked board item: '+a[0]);
 }
 if(frame!==1)throw Error('Expected one outline');
 for(const row of spec.labels??[]){
  if(!row.replace||ids.get(row.replace.id)!==row.text||row.replace.text!==row.text)throw Error('Require original silk text and unique id');
  ids.delete(row.replace.id);
 }
 if(ids.size)throw Error('Missing original legends');
 const bare={...d,shape};
 const placed=placePcb(bare,inspectPcb(bare).digest,spec.moves);
 if(!spec.labels)return placed;
 const withText={...placed.result,shape:placed.result.shape.concat(d.shape.filter(s=>s.startsWith('TEXT~')))};
 return addSilk(withText,inspectPcb(withText),spec.labels);
}
const refsSchema=z.array(z.object({ref:z.string().min(1),offset:point}).strict()).max(1000);
export function editPcbSilk(d:Board,input:unknown){
 const {labels,refs}=z.object({labels:silkSchema,refs:refsSchema.default([])}).strict().parse(input);
 const todo=new Map(refs.map(v=>[v.ref,v.offset]));
 if(todo.size!==refs.length)throw Error('Duplicate reference move');
 const shape=d.shape.map(t=>{
  if(!t.startsWith('LIB~')||!todo.size)return t;
  const items=t.split('#@$'),index=items.findIndex(v=>v.startsWith('TEXT~P~'));
  if(index<1)return t;
  const a=items[index].split('~'),ref=a[10],label=todo.get(ref);
  if(!label)return t;
  if(a[7]!=='3'||a[12]==='none'||a[15]==='1')throw Error('Expected unlocked visible front reference');
  items[index]=shiftPart(items[0]+'#@$'+items[index],0,0,{label}).split('#@$')[1];
  todo.delete(ref);
  return items.join('#@$');
 });
 if(todo.size)throw Error('Unknown reference');
 const updated={...d,shape};
 return addSilk(updated,inspectPcb(updated),labels);
}
const layoutSchema=z.object({moves,operations:actions}).strict();
export function layoutPcb(d:Board,expected:string,spec:unknown){
 const {moves,operations}=layoutSchema.parse(spec);
 const posed=placePcb(d,expected,moves).result;
 const m=inspectPcb(posed);
 if(m.parts.length!==moves.length)throw Error('Provide all converted footprints');
 const out=drawPcb(posed,m.digest,operations);
 const joined=inspectPcb(out.result);
 const wires:Feature[]=[];
 for(const p of joined.pads)if(p.net)wires.push({a:[p.x,p.y],b:[p.x,p.y],rad:Math.min(p.w,p.h)*.33,layer:p.layer,net:p.net,drill:false});
 for(const f of joined.features){
  if(f.kind==='via')wires.push({a:[f.x,f.y],b:[f.x,f.y],rad:0,layer:11,net:f.net,drill:true});
  if(f.kind==='route')for(let i=1;i<f.points.length;i++)wires.push({a:f.points[i-1],b:f.points[i],rad:0,layer:f.layer,net:f.net,drill:false});
 }
 for(const net of joined.nets){
  const group=wires.filter(w=>w.net===net),ids=group.map((_,i)=>i);
  const root=(i:number):number=>ids[i]===i?i:ids[i]=root(ids[i]);
  group.forEach((a,i)=>{
   for(let j=0;j<i;j++){
    const b=group[j];
    if((a.layer===b.layer||a.layer===11||b.layer===11)&&gap(a,b)<=a.rad+b.rad+.001)ids[root(i)]=root(j);
   }
  });
  if(new Set(ids.map((_,i)=>root(i))).size>1)throw Error('Unconnected net: '+net);
 }
 return out;
}
const silkCopySchema=z.object({
 backupId:z.string().regex(/^[a-f0-9]{32}$/),revision:z.string().regex(/^[a-f0-9]{64}$/),
 graphics:z.array(z.object({id:z.string().regex(/^[\w-]+$/),at:point}).strict()).min(1).max(16)
}).strict();
export function copySilkPaths(d:Board,source:Board,input:unknown){
 const spec=silkCopySchema.parse(input),m=inspectPcb(d),b=m.bounds;
 if(!b||!m.rectangle||inspectPcb(source).digest!==spec.revision)throw Error('Check outline and source revision');
 const ids=new Set<string>();
 const extra=spec.graphics.map(({id,at})=>{
  if(ids.has(id))throw Error('Repeated artwork');
  ids.add(id);
  const found=source.shape.filter(s=>s.startsWith('SVGNODE~')).map(s=>JSON.parse(s.slice(8))).filter(n=>n.gId===id);
  if(found.length!==1)throw Error('Expected one source graphic');
  const node=found[0],a=node.attrs;
  if(node.nodeName!=='path'||node.nodeType!==1||node.layerid!=='3'||a?.layerid!=='3'||a.id!==id||a.stroke!=='none'||
   Object.keys(node).some(k=>!['gId','nodeName','nodeType','layerid','attrs'].includes(k))||
   Object.keys(a).some(k=>!['id','layerid','d','stroke'].includes(k))||
   typeof a.d!=='string'||!/^M[MLC0-9.\s+-]+$/.test(a.d))throw Error('Expected plain top silk path');
  const v:string[]=a.d.trim().split(/\s+/),coords:number[]=[];
  let x=Infinity,y=Infinity;
  for(let i=0;i<v.length;){
   const op=v[i++];
   if(!['M','L','C'].includes(op))throw Error('Invalid path');
   for(let j=0;j<(op==='C'?3:1);j++,i+=2){
    coords.push(i);x=Math.min(x,number(v[i]));y=Math.min(y,number(v[i+1]));
   }
  }
  const dx=b.x+raw(at[0])-x,dy=b.y+raw(at[1])-y;
  for(const k of coords){
   v[k]=String(+(number(v[k])+dx).toFixed(6));
   v[k+1]=String(+(number(v[k+1])+dy).toFixed(6));
  }
  node.gId=a.id='gge'+randomBytes(8).toString('hex');
  a.d=v.join(' ');
  return 'SVGNODE~'+JSON.stringify(node);
 });
 return {result:{...d,shape:d.shape.concat(extra)},extra};
}
const silkAlignment=z.object({
 ids:z.array(z.object({id:z.string().regex(/^[\w-]+$/),center:point,scale:z.number().min(.1).max(5).default(1)}).strict()).max(200),
 refs:refsSchema.default([])
}).strict();
export function alignExistingSilk(d:Board,input:unknown){
 const spec=silkAlignment.parse(input),box=inspectPcb(d).bounds;
 if(!box)throw Error('No board bounds');
 const ids=new Map(spec.ids.map(o=>[o.id,o])),refs=new Map(spec.refs.map(o=>[o.ref,o.offset]));
 if(ids.size!==spec.ids.length||refs.size!==spec.refs.length)throw Error('Duplicate target');
 const fmt=(x:number)=>String(+x.toFixed(6));
 const shape=d.shape.map(s=>{
  if(s.startsWith('LIB~')){
   const items=s.split('#@$'),k=items.findIndex(t=>t.startsWith('TEXT~P~'));
   if(k<1)return s;
   const a=items[k].split('~'),label=refs.get(a[10]);
   if(!label)return s;
   if(a[7]!=='3'||a[12]==='none'||a[15]==='1'||![0,180].includes(Number(a[5]||0)))throw Error('Expected horizontal unlocked front reference');
   items[k]=shiftPart(items[0]+'#@$'+items[k],0,0,{label}).split('#@$')[1];
   refs.delete(a[10]);return items.join('#@$');
  }
  if(!s.startsWith('TEXT~L~')&&!s.startsWith('SVGNODE~'))return s;
  const a=s.split('~'),n=a[0]==='SVGNODE'?JSON.parse(s.slice(8)):null;
  const id=n?n.gId:a[13],dest=ids.get(id);
  if(!dest)return s;
  ids.delete(id);
  if(n?(n.nodeName!=='path'||n.layerid!=='3'||n.attrs?.layerid!=='3'||n.attrs.id!==id||
    Object.keys(n).some(k=>!['gId','nodeName','nodeType','layerid','attrs'].includes(k))||
    Object.keys(n.attrs).some(k=>!['id','layerid','d','stroke'].includes(k))||n.attrs.stroke!=='none'):
    (a[7]!=='3'||a[12]==='none'||a[15]==='1'||dest.scale!==1))throw Error('Unsupported or locked silk');
  const path:string=n?n.attrs.d:a[11];
  if(!/^M[MLC0-9.\s+-]+$/.test(path))throw Error('Expected absolute path');
  const v=path.trim().split(/\s+/),points:number[]=[];
  let l=Infinity,r=-Infinity,u=Infinity,b=-Infinity;
  for(let i=0;i<v.length;){
   const op=v[i++];
   if(!['M','L','C'].includes(op))throw Error('Invalid path');
   for(let j=0;j<(op==='C'?3:1);j++,i+=2){
    const x=number(v[i]),y=number(v[i+1]);l=Math.min(l,x);r=Math.max(r,x);u=Math.min(u,y);b=Math.max(b,y);points.push(i);
   }
  }
  const move=(arr:string[],i:number)=>{
   arr[i]=fmt(box.x+raw(dest.center[0])+(number(arr[i])-(l+r)/2)*dest.scale);
   arr[i+1]=fmt(box.y+raw(dest.center[1])+(number(arr[i+1])-(u+b)/2)*dest.scale);
  };
  for(const i of points)move(v,i);
  if(n){n.attrs.d=v.join(' ');return 'SVGNODE~'+JSON.stringify(n)}
  move(a,2);a[11]=v.join(' ');return a.join('~');
 });
 if(ids.size||refs.size)throw Error('Missing silk target');
 return {result:{...d,shape},extra:[] as string[]};
}
const trimSchema=z.object({id:z.string().regex(/^[\w-]+$/),index:z.number().int().nonnegative()}).strict();
export function trimSilkArtifact(d:Board,input:unknown){
 const {id,index}=trimSchema.parse(input);
 let hits=0;
 const shape=d.shape.map(t=>{
  if(!t.startsWith('SVGNODE~'))return t;
  const node=JSON.parse(t.slice(8)),a=node.attrs;
  if(node.gId!==id)return t;
  hits++;
  if(node.nodeName!=='path'||node.layerid!=='3'||a?.layerid!=='3'||a.id!==id||a.stroke!=='none'||
    Object.keys(node).some(k=>!['gId','nodeName','nodeType','layerid','attrs'].includes(k))||
    Object.keys(a).some(k=>!['id','layerid','d','stroke'].includes(k))||
    typeof a.d!=='string'||!/^M[MLC0-9.\s+-]+$/.test(a.d))throw Error('Expected plain untransformed front silk path');
  const pieces:string[]=a.d.split(/(?=M)/);
  if(index>=pieces.length||pieces.length<2)throw Error('Missing or sole subpath');
  const bounds=(v:string)=>{
   const p=v.trim().split(/\s+/);
   let l=Infinity,r=-Infinity,u=Infinity,b=-Infinity;
   for(let i=0;i<p.length;){
    const op=p[i++];
    if(!['M','C','L'].includes(op))throw Error('Unexpected path command');
    for(let j=0;j<(op==='C'?3:1);j++){
     const x=number(p[i++]),y=number(p[i++]);
     l=Math.min(l,x);r=Math.max(r,x);u=Math.min(u,y);b=Math.max(b,y);
    }
   }
   return {l,r,u,b};
  };
  const [removed]=pieces.splice(index,1),box=bounds(removed),rest=bounds(pieces.join(''));
  if(mm(box.r-box.l)<2||mm(box.b-box.u)>.03||mm(Math.max(rest.u-box.b,box.u-rest.b))<.15)
   throw Error('Only isolated horizontal hairlines outside artwork are supported');
  const path=pieces.join('');
  if(!t.includes(JSON.stringify(a.d)))throw Error('Cannot preserve path formatting');
  return t.replace(JSON.stringify(a.d),()=>JSON.stringify(path));
 });
 if(hits!==1)throw Error('Expected exactly one silk graphic');
 return {result:{...d,shape},extra:[] as string[]};
}
const args={title:z.string().min(1).max(300),expected:z.string().regex(/^[0-9a-f]{64}$/)};
const same=(a:string,b:string)=>{if(a!==b)throw Error('Target or revision changed. Inspect again.')};
const summary=(m:ReturnType<typeof inspectPcb>)=>({digest:m.digest,uuid:m.uuid,count:m.count,parts:m.parts.length,pads:m.pads.length,
 nets:m.nets.length,bounds:m.bounds,rectangular:m.rectangle,footprintDigest:m.content});
type Target={id:string,type:string,session:string,uuid:string|null,title:string,tabId:string|null};
type Plan={token:string,title:string,source:string,draft:Board,after:string,expires:number,target:Target|null};
// Standard groups shapes by type on a round trip and quantizes coordinates.
// Match by stable IDs. Never coerce pin numbers, net names, strings or layers.
export function sameBoardShapes(want:string[],got:string[]){
 if(want.length!==got.length)return false;
 const ids:Record<string,number>={LIB:6,TRACK:5,VIA:6,HOLE:4,TEXT:13,PAD:12};
 const numeric:Record<string,number[]>={LIB:[1,2],TRACK:[1,4],TEXT:[2,3],CIRCLE:[1,2],PAD:[2,3,10,14,19],VIA:[1,2,3,5],HOLE:[1,2,3]};
 const key=(s:string)=>{const a=s.split('~',14);return ids[a[0]]&&a[ids[a[0]]]?a[0]+'~'+a[ids[a[0]]]:s};
 const map=new Map(got.map(s=>[key(s),s]));
 if(map.size!==got.length)return digest([...want].sort())===digest([...got].sort());
 const close=(a:string,b:string)=>{
  if(!a||!b||!/^[\d,.\s+-]+$/.test(a)||!/^[\d,.\s+-]+$/.test(b))return false;
  const x=a.split(/[,\s]+/),y=b.split(/[,\s]+/);
  return x.length===y.length&&x.every((v,i)=>!!v&&!!y[i]&&Math.abs(+v-Number(y[i]))<=.001001);
 };
 return want.every(s=>{
  const id=key(s),other=map.get(id);map.delete(id);
  if(!other)return false;
  if(other===s)return true;
  const before=s.split('#@$'),after=other.split('#@$');
  return before.length===after.length&&before.every((item,i)=>{
   if(item===after[i])return true;
   const a=item.split('~'),b=after[i].split('~');
   if(a.length!==b.length||a[0]!==b[0])return false;
   return a.every((v,j)=>v===b[j]||(a[0]==='TEXT'&&j===6&&!v&&b[j]==='0')||
      (numeric[a[0]]?.includes(j)&&close(v,b[j])));
  });
 });
}
export function registerPcb(server:McpServer,editor:Editor){
 let pending:Plan|undefined;
 const title=async()=>{
  const r=parse(await editor.callEditor('stdAction',{action:'selection'}));
  if(!r?.title||typeof r.title!=='string')throw Error('No active PCB title');
  return r.title as string;
 };
 const invoke=async(action:string,fields:Record<string,unknown>={})=>parse(await editor.callEditor('stdAction',{action,...fields}));
 const read=async (expectedTitle?:string,expectedTarget?:Target|null)=>{
  const caps=await invoke('capabilities');
  if(caps?.documentProtocol===1&&caps.operations?.includes('documentSnapshot')){
   const {target,doc}=await invoke('documentSnapshot',{target:expectedTarget??undefined}) as {target:Target,doc:Board};
   if(!target?.id||target.type!=='3'||!target.title||!target.session||target.uuid!==(doc.head.uuid||null))throw Error('Unidentified PCB');
   if(expectedTitle)same(target.title,expectedTitle);
   if(expectedTarget)same(digest(expectedTarget),digest(target));
   return {t:target.title,d:doc,model:inspectPcb(doc),target,caps};
  }
  if(expectedTarget)throw Error('Bridge changed after preview');
  const t=await title();
  if(expectedTitle)same(t,expectedTitle);
  const d:Board=parse(await editor.callEditor('getSource',{type:'compress'}));
  same(t,await title());
  const model=inspectPcb(d);
  return {t,d,model,target:null,caps};
 };
 const support=({caps,target}:Awaited<ReturnType<typeof read>>)=>{
  const pcbApply=caps?.documentProtocol===1&&caps?.operations?.includes('applyDocument')===true&&caps?.documentTypes?.includes('3')===true;
  const identity=!!target?.id;
  return {adapter:caps?.version,identity,pcbApply,writable:identity&&pcbApply,
   reasons:[...(!identity?['No verified active document identity']:[]),...(!pcbApply?['Paired adapter does not advertise PCB writes']:[])]};
 };
 server.registerTool('lceda_pcb_inspect',{description:'Read active Standard PCB, adapter write support, board size, footprints, pads, nets and copper. Detail coordinates use native units (0.254 mm).',inputSchema:z.object({title:z.string().optional(),detail:z.boolean().default(false)}).strict()},async({title,detail})=>{
  const s=await read(title);
  return text({title:s.t,...summary(s.model),target:s.target,support:support(s),detail:detail?s.model:undefined});
 });
 server.registerTool('lceda_pcb_backup',{description:'Back up the verified active PCB in the local MCP backup directory, without editing the design. Returns the local path and revision.',inputSchema:z.object(args).strict()},async({title,expected})=>{
  const {d,model,target}=await read(title);
  same(model.digest,expected);
  if(!editor.backupDir||!target)throw Error('No verified target or local backup directory');
  const dir=fileURLToPath(editor.backupDir);
  mkdirSync(dir,{recursive:true});
  const backup=join(dir,randomBytes(16).toString('hex')+'.json');
  writeFileSync(backup,JSON.stringify(d),{flag:'wx',mode:0o600});
  same(digest(JSON.parse(readFileSync(backup,'utf8'))),expected);
  return text({backup,target,revision:expected});
 });
 server.registerTool('lceda_pcb_route_study',{description:'Read-only two-layer routing study from converted components. Poses in mm from board top left. flip mirrors X before clockwise rotation. No board writes or extra components. Native DRC still needed.',inputSchema:z.object({...args,plan:studySchema}).strict()},async({title,expected,plan})=>{
  const {model,target}=await read(title);same(expected,model.digest);
  const result=study(model,plan);same(expected,(await read(title,target)).model.digest);
  return text(result);
 });
 const cacheDir=()=>{
  if(!editor.backupDir)throw Error('Missing server directory');
  return join(fileURLToPath(editor.backupDir),'..','local','parts');
 };
 const stage=async(t:string,rev:string,mode:'route'|'place'|'layout'|'silk'|'reframe'|'trim'|'copySilk'|'alignSilk'|'pour'|'artwork'|'model3d'|'catalog'|'refit',spec:unknown)=>{
  pending=undefined;
  const {d,model,target}=await read(t);
  same(model.digest,rev);
  const bind=()=>{
   if(!editor.backupDir)throw Error('No PCB backup directory');
   if(mode==='catalog')return catalogBind(d,cacheDir(),spec);
   const {backupId}=(mode==='refit'?refitSchema:bindSchema).parse(spec);
   const src=JSON.parse(readFileSync(join(fileURLToPath(editor.backupDir),backupId+'.json'),'utf8'));
   if(mode==='refit')return refitConnector(d,src,spec);
   const change=bindModels(d,src,spec);
   const preview=inspectPcb(change.result);
   if(digest([preview.parts,preview.pads,preview.features])!==digest([model.parts,model.pads,model.features]))throw Error('Model binding changed geometry');
   return change;
  };
  const copy=()=>{
   if(!editor.backupDir)throw Error('No PCB backup directory');
   const {backupId}=silkCopySchema.parse(spec);
   const src=JSON.parse(readFileSync(join(fileURLToPath(editor.backupDir),backupId+'.json'),'utf8'));
   return copySilkPaths(d,src,spec);
  };
  const place=()=>{
   const plan=z.object({moves,alignment:silkAlignment.optional()}).strict().parse(spec);
   const placed=placePcb(d,rev,plan.moves);
   return plan.alignment?alignExistingSilk(placed.result,plan.alignment):placed;
  };
  const {result,extra}=(mode==='model3d'||mode==='catalog'||mode==='refit')?bind():mode==='artwork'?addArtwork(d,model,spec):mode==='pour'?pourPcb(d,rev,spec):mode==='alignSilk'?alignExistingSilk(d,spec):mode==='copySilk'?copy():mode==='trim'?trimSilkArtifact(d,spec):mode==='reframe'?reframePcb(d,rev,spec):mode==='silk'?editPcbSilk(d,spec):mode==='layout'?layoutPcb(d,rev,spec):mode==='place'?place():drawPcb(d,rev,spec);
  const next=inspectPcb(result);
  const current=await read(t,target);
  same(digest(current.target),digest(target));
  same(current.model.digest,rev);
  if(next.digest===rev)throw Error('No change');
  const supportInfo=support(current);
  const token=randomBytes(24).toString('hex');
  pending={token,title:t,source:rev,draft:result,after:next.digest,expires:Date.now()+600000,target};
  return text({title:t,mode,source:summary(model),preview:summary(next),changes:spec,added:extra.length,
    support:supportInfo,previewToken:token,submitted:false,checks:'In-memory preview only. Native DRC and mechanical review still required.'});
 };
 server.registerTool('lceda_pcb_reframe',{description:'Preview clearing all unlocked top/bottom tracks and vias, resizing one rectangular outline and placing all existing parts in mm. Relocate every existing top legend by ID without changing its text. No new parts.',inputSchema:z.object({...args,frame:frameSchema}).strict()},async({title,expected,frame})=>stage(title,expected,'reframe',frame));
 server.registerTool('lceda_pcb_copy_silk',{description:'Preview copies of selected existing top silk vector paths from a revision-verified local PCB backup. Place by top-left of control bounds, mm relative to board. Off-board staging allowed. No geometry input or resizing.',inputSchema:z.object({...args,source:silkCopySchema}).strict()},async({title,expected,source})=>stage(title,expected,'copySilk',source));
 server.registerTool('lceda_pcb_align_silk',{description:'Preview existing top silk alignment. Center of control bounds in mm from board top left. Uniform scale for plain SVG only. Optional front reference offsets from component origins. No text substitutions or copper changes.',inputSchema:z.object({...args,alignment:silkAlignment}).strict()},async({title,expected,alignment})=>stage(title,expected,'alignSilk',alignment));
 server.registerTool('lceda_pcb_trim_silk',{description:'Preview removal of one isolated horizontal hairline above or below a front silk SVG. Zero-based subpath index. No new objects or user-provided paths.',inputSchema:z.object({...args,artifact:trimSchema}).strict()},async({title,expected,artifact})=>stage(title,expected,'trim',artifact));
 server.registerTool('lceda_pcb_place',{description:'Preview placement on an unrouted rectangular PCB. Origin from top left in mm, Y down. Round or square through-hole parts without 3D models can mirror X before clockwise rotation. Label offset in mm. Optional alignment adjusts existing silk after placement.',inputSchema:z.object({...args,moves,alignment:silkAlignment.optional()}).strict()},async({title,expected,moves,alignment})=>stage(title,expected,'place',{moves,alignment}));
 server.registerTool('lceda_pcb_layout',{description:'Preview one placement and complete point-to-point routing on a converted PCB. Requires every existing footprint and checks all pad networks. No new parts or pads. Use native DRC before manufacture.',inputSchema:z.object({...args,layout:layoutSchema}).strict()},async({title,expected,layout})=>stage(title,expected,'layout',layout));
 server.registerTool('lceda_pcb_pour',{description:'Preview native solid copper areas on an existing pad net, layers 1 top and/or 2 bottom, thermal spokes. Rectangular boards without existing areas only. Rebuild in Standard with Shift+B after apply and verify polygons and DRC before saving.',inputSchema:z.object({...args,pour:pourSchema}).strict()},async({title,expected,pour})=>stage(title,expected,'pour',pour));
 server.registerTool('lceda_pcb_draw',{description:'Preview connected routes on existing pad nets (1 top / 2 bottom), vias and NPTH holes. Lengths and diameters in mm, XY from rectangular outline top left, Y down. No new pads, footprints or graphics.',inputSchema:z.object({...args,operations:actions}).strict()},async({title,expected,operations})=>stage(title,expected,'route',operations));
 server.registerTool('lceda_pcb_refit_connector',{description:'Align a newly converted through-hole connector against previous rows in order. Preserve all pad centers and nets, routing and vias. Optionally restore underside reference and set model Z.',inputSchema:z.object({...args,plan:refitSchema}).strict()},async({title,expected,plan})=>stage(title,expected,'refit',plan));
 server.registerTool('lceda_local_models',{description:'Browse locally cached 3D models by keyword and pin count without opening any windows.',inputSchema:z.object({query:z.string().max(120).default(''),pins:z.number().int().positive().optional()}).strict()},async({query,pins})=>text(inventory(cacheDir()).filter(x=>(!pins||x.pins===pins)&&[x.title,x.part,x.model].join(' ').toLowerCase().includes(query.toLowerCase()))));
 server.registerTool('lceda_pcb_bind_catalog',{description:'Preview attaching verified library models to unbound top-side components. Confirm row orientation and offsets in mm. No changes to pads, connectivity or copper.',inputSchema:z.object({...args,plan:catalogPlan}).strict()},async({title,expected,plan})=>stage(title,expected,'catalog',plan));
 server.registerTool('lceda_pcb_models',{description:'Read component-level 3D references. Presence of an ID does not prove the mesh loads.',inputSchema:z.object({title:z.string().optional()}).strict()},async({title})=>{
  const {model,d,target}=await read(title);
  return text({target,revision:model.digest,parts:modelReport(d)});
 });
 server.registerTool('lceda_pcb_bind_3d',{description:'Preview attaching missing model groups from a verified local PCB backup. Match model UUID, mounting side and all numbered pad positions by translation. Check body, orientation and connector type before pcb_apply. No footprint replacements.',inputSchema:z.object({...args,plan:bindSchema}).strict()},async({title,expected,plan})=>stage(title,expected,'model3d',plan));
 server.registerTool('lceda_pcb_artwork',{description:'Preview one movable top silk graphic from closed contours in mm from board top left. No components or copper.',inputSchema:z.object({...args,artwork:artworkSchema}).strict()},async({title,expected,artwork})=>stage(title,expected,'artwork',artwork));
 server.registerTool('lceda_pcb_silkscreen',{description:'Preview editable top silk labels. at is the text center in mm from the top left or offset from a verified anchor pad. Optional refs move existing front reference centers in mm relative to the footprint origin. No copper or placement changes.',inputSchema:z.object({...args,labels:silkSchema,refs:refsSchema.optional()}).strict()},async({title,expected,labels,refs})=>stage(title,expected,'silk',{labels,refs}));
 server.registerTool('lceda_pcb_apply',{description:'Apply one reviewed, in-memory PCB preview in place using the guarded document protocol. Requires the same session, tab, title and revision. Saves a backup, not the online board.',inputSchema:z.object({...args,previewToken:z.string().length(48),apply:z.boolean().default(false)}).strict()},async({title,expected,previewToken,apply})=>{
  const plan=pending;
  if(!plan||plan.expires<Date.now()||previewToken!==plan.token)throw Error('Missing, invalid or expired preview');
  same(plan.title,title);same(plan.source,expected);
  const active=await read(title,plan.target);
  const {d,model,target}=active;same(expected,model.digest);
  same(digest(target),digest(plan.target));
  const status=support(active);
  if(!apply||!status.writable)return text({support:status,submitted:false,previewOnly:!apply});
  if(!editor.backupDir)throw Error('Missing MCP backup directory');
  if(!target||target.uuid!==(plan.draft.head.uuid||null))throw Error('PCB identity changed');
  const dir=fileURLToPath(editor.backupDir);
  mkdirSync(dir,{recursive:true});
  const backup=join(dir,randomBytes(16).toString('hex')+'.json');
  const before=JSON.stringify(d);
  writeFileSync(backup,before,{flag:'wx',mode:0o600});
  same(readFileSync(backup,'utf8'),before);
  same((await read(title,target)).model.digest,expected);
  pending=undefined;
  try{
   const res=await invoke('applyDocument',{target,apply:true,before,source:JSON.stringify(plan.draft),createNew:false});
   if(!res?.submitted)throw Error('Adapter did not acknowledge submission');
   const after=await read(title,target);
   if(after.model.digest!==plan.after&&!sameBoardShapes(plan.draft.shape,after.d.shape))throw Error('PCB shape readback differs');
   return text({submitted:true,saved:false,backup,target,...summary(after.model)});
  }catch(err){throw Error('Write uncertain, inspect before retrying. Backup '+backup+' '+String(err))}
 });
 server.registerTool('lceda_pcb_verify',{description:'Read back the active PCB and check its revision and optional frozen footprint data.',inputSchema:z.object({...args,footprintDigest:z.string().optional()}).strict()},async({title,expected,footprintDigest})=>{
  const {model}=await read(title);
  return text({...summary(model),sourceMatches:model.digest===expected,footprintMatch:footprintDigest?model.content===footprintDigest:undefined});
 });
}
