import {z} from 'zod';
import type {inspectPcb} from './pcb.js';
import {digest} from './symbol.js';
type Model=ReturnType<typeof inspectPcb>;
type XY=[number,number];
const pt=z.tuple([z.number().finite(),z.number().finite()]);
const wire=z.object({net:z.string().min(1),layer:z.union([z.literal(1),z.literal(2)]),width:z.number().min(.15).max(2),points:z.array(pt).min(2).max(200)}).strict();
export const specSchema=z.object({
 width:z.number().min(.15).max(2).default(.254),clearance:z.number().min(.15).max(2).default(.16),
 via:z.number().min(.5).max(2).default(.66),drill:z.number().min(.25).max(1).default(.33),
 power:z.array(z.string()).max(12).default([]),powerWidth:z.number().min(.15).max(2).default(.3556),
 fixed:z.array(wire).max(500).default([])
}).strict();
const layers=['F.Cu','B.Cu'];
const um=(n:number)=>+(1000*n).toFixed(1);
function ident(s:string){
 if(!s||/["\\\x00-\x1f]/.test(s))throw Error('Unsupported Specctra identifier');
 return '"'+s+'"';
}
export function exportDsn(m:Model,input:unknown){
 const opts=specSchema.parse(input),b=m.bounds;
 if(!b||!m.rectangle||!m.parts.length||m.pads.some(p=>!p.ref)||m.features.some(f=>f.kind==='hole')||m.count.COPPERAREA)throw Error('Requires a rectangular converted two-layer board without mechanical holes or pours');
 if(opts.via-opts.drill<.2||opts.power.some(n=>!m.nets.includes(n)))throw Error('Invalid via or power rule');
 const basename='board-'+digest([m.digest,opts]).slice(0,16)+'.dsn';
 const viaName='Via_'+um(opts.via)+'_'+um(opts.drill);
 const names=m.nets.map(ident),width=um(opts.width),gap=um(opts.clearance);
 const place:string[]=[],lib:string[]=[],pads=new Map<string,string>();
 const coord=(x:number,y:number)=>um((x-b.x)*.254)+' '+um((b.b-y)*.254);
 for(const p of m.parts){
  const name=String(p.ref),x=Number(p.x),y=Number(p.y);
  if(!/^[A-Za-z0-9_]+$/.test(name))throw Error('Unsupported reference');
  // Geometry is already in top-view board coordinates, including back-side headers.
  place.push('(component PKG_'+name+' (place '+name+' '+coord(x,y)+' front 0))');
  const pins:string[]=[];
  for(const pin of m.pads.filter(t=>t.ref===name)){
   if(!/^[A-Za-z0-9_]+$/.test(pin.pin)||![1,2,11].includes(pin.layer))throw Error('Unsupported pin or layer');
   const w=Math.ceil(pin.w*.254*500)*2,h=Math.ceil(pin.h*.254*500)*2;
   const pad='Pad_'+pin.layer+'_'+w+'_'+h;
   const shape=(pin.layer===11?layers:[layers[pin.layer-1]]).map(l=>'(shape (rect '+l+' '+[-w/2,-h/2,w/2,h/2].join(' ')+'))').join(' ');
   pads.set(pad,'(padstack '+pad+' '+shape+' (attach off))');
   pins.push('(pin '+pad+' '+pin.pin+' '+um((pin.x-x)*.254)+' '+um((y-pin.y)*.254)+')');
  }
  lib.push('(image PKG_'+name+' '+pins.join(' ')+')');
 }
 const fixed=opts.fixed.map(t=>{
  if(!m.nets.includes(t.net))throw Error('Unknown locked net');
  return '(wire (path '+layers[t.layer-1]+' '+um(t.width)+' '+t.points.map(([x,y])=>um(x)+' '+um(b.heightMM-y)).join(' ')+') (net '+ident(t.net)+') (type protect))';
 });
 const spec=['(pcb '+basename,'(parser (string_quote ") (space_in_quoted_tokens on) (host_cad "Standard MCP") (host_version "0.5.0"))',
 '(resolution um 10)','(unit um)','(structure','(layer F.Cu (type signal) (property (index 0)))','(layer B.Cu (type signal) (property (index 1)))',
 '(boundary (rect pcb 0 0 '+um(b.widthMM)+' '+um(b.heightMM)+'))','(via '+viaName+')','(rule (width '+width+') (clearance '+gap+'))',')',
 '(placement',...place,')','(library',...lib,...pads.values(),'(padstack '+viaName+' '+layers.map(l=>'(shape (circle '+l+' '+um(opts.via)+'))').join(' ')+' (attach off))',')','(network',
 ...m.nets.map((n,i)=>'(net '+names[i]+' (pins '+m.pads.filter(t=>t.net===n).map(t=>t.ref+'-'+t.pin).join(' ')+'))'),
 '(class default '+m.nets.filter(n=>!opts.power.includes(n)).map(ident).join(' ')+' (circuit (use_via '+viaName+')) (rule (width '+width+') (clearance '+gap+')))',
 ...(opts.power.length?['(class power '+opts.power.map(ident).join(' ')+' (circuit (use_via '+viaName+')) (rule (width '+um(opts.powerWidth)+') (clearance '+gap+')))']:[]),
 ')','(wiring',...fixed,')',')',''].join('\n');
 return {basename,viaName,spec};
}
