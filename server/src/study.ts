// Read-only placement and two-layer routing experiment. No document serialization or writes.
import {z} from 'zod';
import type {inspectPcb} from './pcb.js';
export const studySchema=z.object({
 layout:z.array(z.object({ref:z.string().min(1),x:z.number().finite(),y:z.number().finite(),
   cw:z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)]).default(0),
   flip:z.boolean().default(false)}).strict()).min(1).max(100),
 viaCost:z.number().min(30).max(500).default(105),
 width:z.number().min(0.2).max(0.6).default(.254),gap:z.number().min(.15).max(1).default(.17),
 planes:z.array(z.string()).max(2).default([]),first:z.array(z.string()).max(100).default([]),
 maxVias:z.number().int().min(0).max(200).default(100)
}).strict();
type XY=[number,number];
type Pin={id:string,ref:string,net:string,layer:number,x:number,y:number,w:number,h:number};
const pitch=.254,round=(x:number)=>+x.toFixed(5);
class Queue{
 k:number[]=[];v:number[]=[];
 add(key:number,val:number){
  let n=this.k.length;
  while(n){const p=(n-1)>>1;if(this.k[p]<=key)break;this.k[n]=this.k[p];this.v[n]=this.v[p];n=p}
  this.k[n]=key;this.v[n]=val;
 }
 take(){
  const id=this.v[0],k=this.k.pop()!,v=this.v.pop()!;
  if(this.k.length){
   let i=0;
   while(2*i+1<this.k.length){
    let c=2*i+1;if(c+1<this.k.length&&this.k[c+1]<this.k[c])c++;
    if(this.k[c]>=k)break;this.k[i]=this.k[c];this.v[i]=this.v[c];i=c;
   }
   this.k[i]=k;this.v[i]=v;
  }
  return id;
 }
}
export function study(m:ReturnType<typeof inspectPcb>,args:z.infer<typeof studySchema>){
 if(!m.bounds||!m.rectangle||m.features.length||m.count.COPPERAREA||m.pads.some(p=>!p.ref))throw Error('Need an unrouted rectangular PCB converted from schematic');
 const parts=new Map(m.parts.map(p=>[String(p.ref),p]));
 const b=m.bounds,w=Math.floor(b.widthMM/pitch)+1,h=Math.floor(b.heightMM/pitch)+1,L=w*h;
 if(args.layout.length!==parts.size||new Set(args.layout.map(l=>l.ref)).size!==parts.size||L>500000||m.pads.length>600)throw Error('One pose per existing footprint; limited board size');
 const pads:Pin[]=[];
 for(const o of args.layout){
  const k=parts.get(o.ref);
  if(!k)throw Error('Unknown component '+o.ref);
  for(const p of m.pads.filter(a=>a.ref===o.ref)){
   let x=(p.x-Number(k.x))*pitch,y=(p.y-Number(k.y))*pitch;
   if(o.flip)x=-x;
   for(let a=o.cw;a>0;a-=90)[x,y]=[-y,x];
   const t={id:o.ref+'.'+p.pin,ref:o.ref,net:p.net,layer:o.flip&&p.layer!==11?3-p.layer:p.layer,
     x:round(o.x+x),y:round(o.y+y),w:round((o.cw%180?p.h:p.w)*pitch),h:round((o.cw%180?p.w:p.h)*pitch)};
   if(Math.min(t.x-t.w/2,t.y-t.h/2,b.widthMM-t.x-t.w/2,b.heightMM-t.y-t.h/2)<.35)throw Error('Edge: '+t.id);
   for(const q of pads)if((q.layer===t.layer||t.layer===11||q.layer===11)&&q.ref!==t.ref&&Math.abs(q.x-t.x)<(q.w+t.w)/2+args.gap&&Math.abs(q.y-t.y)<(q.h+t.h)/2+args.gap)throw Error('Pads too close '+q.id+' '+t.id);
   pads.push(t);
  }
 }
 const nets=m.nets.filter(k=>!args.planes.includes(k)),nums=new Map(nets.map((k,i)=>[k,i+1]));
 const deny=new Int32Array(L*2),noVia=new Uint8Array(L),targets=new Uint8Array(L*2);
 const viaD=.66,drill=.33,guard=args.gap+.035;
 function block(x:number,y:number,layer:number,n:number,rx:number,ry:number,isPad=false){
  const a=guard+args.width/2+(isPad?.045:0),c=guard+viaD/2;
  const dx=Math.ceil((rx+c)/pitch),dy=Math.ceil((ry+c)/pitch);
  for(let yy=Math.max(0,Math.floor(y/pitch)-dy);yy<=Math.min(h-1,Math.ceil(y/pitch)+dy);yy++)
   for(let xx=Math.max(0,Math.floor(x/pitch)-dx);xx<=Math.min(w-1,Math.ceil(x/pitch)+dx);xx++){
    const ix=yy*w+xx;
    const dist=isPad?Math.hypot(Math.max(0,Math.abs(xx*pitch-x)-rx),Math.max(0,Math.abs(yy*pitch-y)-ry)):Math.hypot(xx*pitch-x,yy*pitch-y)-rx;
    if(dist<c)noVia[ix]=1;
    if(dist<a)for(const l of (layer===11?[0,1]:[layer-1])){
     const i=ix+l*L;
     deny[i]=deny[i]&&deny[i]!==n?-1:n;
    }
   }
 }
 for(const p of pads)block(p.x,p.y,p.layer,nums.get(p.net)??-1,p.w/2,p.h/2,true);
 const dist=new Float64Array(L*2),last=new Int32Array(L*2),visited=new Int32Array(L*2);
 const segments:{net:string,layer:number,xy:XY[]}[]=[],vias:{net:string,at:XY}[]=[],failed:string[]=[];
 const offset=[1,-1,w,-w,w+1,w-1,-w+1,-w-1];
 const ix=(p:Pin)=>Math.round(p.x/pitch)+Math.round(p.y/pitch)*w;
 const contact=(p:Pin)=>p.layer===11?[ix(p),ix(p)+L]:[ix(p)+(p.layer-1)*L];
 const xy=(j:number):XY=>[round(j%L%w*pitch),round(Math.floor(j%L/w)*pitch)];
 const metric=(a:Pin,b:Pin)=>Math.hypot(a.x-b.x,a.y-b.y);
 let seq=0,edges=0,length=0;
 const pinset=(k:string)=>pads.filter(t=>t.net===k);
 const span=(k:string)=>{const v=pinset(k);return Math.max(...v.map(p=>metric(v[0],p)))};
 const ordered=[...new Set([...args.first.filter(n=>nums.has(n)),...nets.sort((a,b)=>span(a)-span(b))])];
 const connected:string[][]=[];
 for(const net of ordered){
  const id=nums.get(net)!,todo=pinset(net),tree=[todo.shift()!];
  const joined:number[]=[];
  const mark=(j:number)=>{if(!targets[j]){targets[j]=1;joined.push(j)}};
  contact(tree[0]).forEach(mark);
  const links:string[]=[tree[0].id];
  while(todo.length){
   let best=Infinity,index=0;
   for(let i=0;i<todo.length;i++)for(const q of tree){const d=metric(q,todo[i]);if(d<best){best=d;index=i}}
   const p=todo.splice(index,1)[0],q=new Queue();seq++;
   let left=w,right=0,top=h,bottom=0;
   for(const j of joined){const x=j%L%w,y=Math.floor(j%L/w);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)}
   function put(j:number,parent:number,value:number){
    if(visited[j]===seq&&value>=dist[j])return;
    const x=j%L%w,y=Math.floor(j%L/w);
    if(x<3||y<3||x>=w-3||y>=h-3||deny[j]&&deny[j]!==id)return;
    const dx=Math.max(left-x,0,x-right),dy=Math.max(top-y,0,y-bottom);
    visited[j]=seq;last[j]=parent;dist[j]=value;
    q.add(value+Math.max(dx,dy)+.41421*Math.min(dx,dy),j);
   }
   contact(p).forEach(j=>put(j,-1,0));let end=-1;
   while(q.k.length){
    const j=q.take();
    if(visited[j]===-seq)continue;
    visited[j]=-seq;
    if(targets[j]){end=j;break}
    for(const d of offset){
     const k=j+d;
     if(visited[k]===-seq)continue;
     const turn=last[j]===-1||Math.abs(j-last[j])===L||j-last[j]===d?0:3;
     put(k,j,dist[j]+(Math.abs(d)===1||Math.abs(d)===w?1:1.414214)+turn);
    }
    if(vias.length<args.maxVias&&!noVia[j%L]){
     const k=j<L?j+L:j-L;
     if(visited[k]!==-seq)put(k,j,dist[j]+args.viaCost);
    }
   }
   if(end<0){failed.push(p.id+' '+net);continue}
   const path:number[]=[];
   for(let j=end;j!==-1;j=last[j])path.push(j);
   const needs=path.filter((j,i)=>i&&Math.abs(j-path[i-1])===L);
   if(vias.length+needs.length>args.maxVias){failed.push(p.id+' '+net);continue}
   let chain:XY[]=[xy(path[0])];
   const emit=(j:number)=>{if(chain.length>1)segments.push({net,layer:j<L?1:2,xy:chain})};
   for(let i=0;i<path.length;i++){
    const j=path[i],prev=path[i-1],pos=xy(j);mark(j);
    if(i&&Math.abs(j-prev)===L){
     emit(prev);chain=[pos];vias.push({net,at:pos});block(pos[0],pos[1],11,id,viaD/2,viaD/2);
    }else if(i){
     const d=j-prev;
     if(i>1&&prev-path[i-2]===d)chain.pop();
     chain.push(pos);length+=Math.abs(d)===1||Math.abs(d)===w?pitch:Math.SQRT2*pitch;
    }
    block(pos[0],pos[1],j<L?1:2,id,args.width/2,args.width/2);
   }
   emit(path[path.length-1]);tree.push(p);contact(p).forEach(mark);edges++;links.push(p.id);
  }
  for(const j of joined)targets[j]=0;
  connected.push(links);
 }
 return {previewOnly:true,board:[b.widthMM,b.heightMM],units:'mm',pitch,viaD,drill,layout:args.layout,pads,
   width:args.width,gap:args.gap,viaCost:args.viaCost,planesDeferred:args.planes,routed:edges,failed,lengthMM:round(length),viaCount:vias.length,vias,segments,connected};
}
