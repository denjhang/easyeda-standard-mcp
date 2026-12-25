import {z} from 'zod';
import {randomBytes} from 'node:crypto';
import type {inspectPcb} from './pcb.js';

type XY=[number,number];
type Box=[number,number,number,number];
type Model=ReturnType<typeof inspectPcb>;
const mm=(x:number)=>+(x*.254).toFixed(6);
const raw=(x:number)=>+(x/.254).toFixed(5);
// Single-line capitals in a 4 x 6 cell. Whitespace separates pen strokes.
// TEXT remains editable in Standard. Paths are computed here, never supplied by callers.
const glyph:Record<string,string>={
 A:'0602204246 0343',B:'06003041423303 3344453606',C:'4130100105163645',D:'06002041453606',
 E:'40000646 0333',F:'060040 0333',G:'41301001051636454323',H:'0006 4046 0343',
 I:'0040 2026 0646',J:'104045361605',K:'0006 4004 1346',L:'000646',M:'0600234046',
 N:'06004640',O:'103041453616050110',P:'06003041423303',Q:'103041453616050110 2446',
 R:'06003041423303 2346',S:'413010010213334445361605',T:'0040 2026',U:'000516364540',
 V:'0003264340',W:'00051623364540',X:'0046 4006',Y:'002340 2326',Z:'00400646',
 '0':'103041453616050110 0541','1':'112026 1636','2':'01103041420646','3':'004023334445361605',
 '4':'36300444','5':'40000313334445361605','6':'30200105163645443303','7':'004016',
 '8':'103041423313020110 133344453616050413','9':'4323130201103041453626',
 '+':'0343 2125','-':'0343','/':'0640','!':'2023 2526','.':'2526','_':'0646',
 '&':'463501102031320405163643','(':'302112142536',')':'102132342516',' ':''
};
const coord=z.tuple([z.number().finite(),z.number().finite()]);
const pin=z.object({ref:z.string().min(1),pin:z.string().min(1),net:z.string().min(1)}).strict();
export const silkSchema=z.array(z.object({
 text:z.string().min(1).max(64).refine(t=>t===t.trim()&&[...t].every(c=>Object.hasOwn(glyph,c)),'Use supported uppercase PCB text'),
 at:coord,anchor:pin.optional(),cw:z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)]).default(0),
 height:z.number().min(.8).max(10).default(1.1),stroke:z.number().min(.12).max(.6).default(.16),
 replace:z.object({id:z.string().regex(/^[\w-]+$/),text:z.string().min(1)}).strict().optional()
}).strict()).min(1).max(200);
function legend(row:z.infer<typeof silkSchema>[number],center:XY,origin:XY,id:string){
 const {height:h,stroke:w,text,cw}=row;
 if(w>h*.21)throw Error('Silk stroke too wide for height');
 const [cx,cy]=center,advance=.88*h,off=((text.length-1)*advance+.56*h)/2;
 const pos=(x:number,y:number):XY=>{
  for(let a=cw;a>0;a-=90)[x,y]=[-y,x];
  return [+(origin[0]+raw(cx+x)).toFixed(5),+(origin[1]+raw(cy+y)).toFixed(5)];
 };
 const points:string[]=[];
 [...text].forEach((c,i)=>{
  for(const line of glyph[c].split(' '))for(let j=0;j<line.length;j+=2){
   const [x,y]=pos(i*advance-off+Number(line[j])*.14*h,Number(line[j+1])*h/6-h/2);
   points.push(j?'L':'M',String(x),String(y));
  }
 });
 const [x,y]=pos(-off,h/2);
 return ['TEXT','L',x,y,raw(w),(360-cw)%360,0,3,'',raw(h),text,points.join(' '),'',id,'',0,''].join('~');
}
const nums=(s:string)=>(s.match(/[-+]?(?:\d*\.)?\d+/g)||[]).map(Number);
function bounds(a:number[],r:number):Box{
 if(!a.length||a.length%2||!a.every(Number.isFinite))throw Error('Invalid silk bounds');
 const x=a.filter((_,i)=>!(i%2)),y=a.filter((_,i)=>i%2);
 return [Math.min(...x)-r,Math.min(...y)-r,Math.max(...x)+r,Math.max(...y)+r];
}
export function silkInfo(shape:string[]){
 return shape.filter(s=>s.startsWith('TEXT~L~')).map(s=>{
  const a=s.split('~');
  return {id:a[13],text:a[10],layer:Number(a[7]),rotation:Number(a[5]),x:Number(a[2]),y:Number(a[3]),height:Number(a[9]),stroke:Number(a[4])};
 });
}
function silkObstacles(shape:string[],m:Model){
 const obstacles:{box:Box,name:string}[]=[];
 const protect=(box:Box,name:string)=>obstacles.push({box,name});
 const round=(x:number,y:number,r:number,name:string)=>protect([x-r,y-r,x+r,y+r],name);
 for(const p of m.pads)if(p.layer!==2)protect([p.x-p.w/2,p.y-p.h/2,p.x+p.w/2,p.y+p.h/2],p.ref+'.'+p.pin);
 for(const f of m.features)if(f.kind!=='route')round(f.x,f.y,(f.diameter??f.drill)/2,f.kind);
 for(const s of shape)for(const item of s.split('#@$')){
  const a=item.split('~');
  if(a[0]==='TEXT'&&a[7]==='3'&&a[12]!=='none'&&a[11])protect(bounds(nums(a[11]),+a[4]/2),a[10]);
  if(a[0]==='TRACK'&&a[2]==='3'){
   const v=nums(a[4]);
   for(let i=2;i<v.length;i+=2)protect(bounds(v.slice(i-2,i+2),+a[1]/2),'silk stroke');
  }
  if(a[0]==='CIRCLE'&&a[4]==='3')round(+a[1],+a[2],+a[3]+ +a[5]/2,'silk circle');
  if(a[0]==='HOLE')round(+a[1],+a[2],+a[3],'hole');
 }
 return {obstacles,protect};
}
export const artworkSchema=z.object({contours:z.array(z.array(coord).min(3).max(10000)).min(1).max(256)}).strict();
export function addArtwork<T extends {shape:string[]}>(d:T,m:Model,input:unknown){
 const {contours}=artworkSchema.parse(input);
 const b=m.bounds;
 if(!b||!m.rectangle||!m.parts.length)throw Error('Need converted components and a rectangular outline');
 if(contours.reduce((n,r)=>n+r.length,0)>20000)throw Error('Too many vertices');
 const path=contours.map(row=>{
  const pts=row.map(([x,y])=>[+(b.x+raw(x)).toFixed(6),+(b.y+raw(y)).toFixed(6)]);
  if(!pts.every(([x,y])=>x>=b.x+raw(.35)&&x<=b.r-raw(.35)&&y>=b.y+raw(.35)&&y<=b.b-raw(.35)))throw Error('Artwork at edge');
  const area=pts.reduce((a,[x,y],i)=>{const [u,v]=pts[(i+1)%pts.length];return a+x*v-y*u},0);
  if(Math.abs(area)<1e-8)throw Error('Degenerate contour');
  return [...pts,pts[0]].map(([x,y],i)=>[i?'L':'M',x,y].join(' ')).join(' ');
 }).join(' ');
 const {obstacles,protect}=silkObstacles(d.shape,m);
 for(const s of d.shape)if(s.startsWith('SVGNODE~')){
  const n=JSON.parse(s.slice(8));
  if(String(n.layerid??n.attrs?.layerid)==='3'){
   if(n.nodeName!=='path'||!n.attrs?.d||n.attrs.transform||/[^MLCQZ0-9., +\-]/.test(n.attrs.d))throw Error('Unsupported silk graphic');
   protect(bounds(nums(n.attrs.d),0),'silk graphic');
  }
 }
 const [l,u,r,v]=bounds(nums(path),0),g=raw(.15);
 for(const {box:[x0,y0,x1,y1],name} of obstacles)
  if(l<x1+g&&r>x0-g&&u<y1+g&&v>y0-g)throw Error('Artwork proximity: '+name);
 const id='gge'+randomBytes(8).toString('hex');
 const s='SVGNODE~'+JSON.stringify({gId:id,nodeName:'path',nodeType:1,layerid:'3',attrs:{d:path,stroke:'none',layerid:'3',id}});
 return {result:{...d,shape:d.shape.concat(s)},extra:[s]};
}
export function addSilk<T extends {shape:string[]}>(d:T,m:Model,input:unknown){
 const labels=silkSchema.parse(input);
 if(!m.bounds||!m.rectangle||!m.parts.length)throw Error('Need converted components and a rectangular outline');
 const b=m.bounds;
 const replace=new Map(labels.filter(l=>l.replace).map(l=>[l.replace!.id,l.replace!.text]));
 if(replace.size!==labels.filter(l=>l.replace).length)throw Error('Repeated silk target');
 const shape=d.shape.filter(s=>{
  if(!s.startsWith('TEXT~L~'))return true;
  const a=s.split('~');
  if(!replace.has(a[13]))return true;
  if(a[7]!=='3'||a[15]==='1'||replace.get(a[13])!==a[10])throw Error('Wrong or locked silk target');
  replace.delete(a[13]);return false;
 });
 if(replace.size)throw Error('Missing silk target');
 const {obstacles,protect}=silkObstacles(shape,m);
 const extra:string[]=[],conflicts:string[]=[];
 for(const row of labels){
  let [x,y]=row.at;
  if(row.anchor){
   const q=row.anchor,hits=m.pads.filter(p=>p.ref===q.ref&&p.pin===q.pin&&p.net===q.net);
   if(hits.length!==1)throw Error('Pin/net mismatch: '+q.ref+'.'+q.pin);
   x+=mm(hits[0].x-b.x);y+=mm(hits[0].y-b.y);
  }
  const t=legend(row,[x,y],[b.x,b.y],row.replace?.id??'gge'+randomBytes(8).toString('hex'));
  const area=bounds(nums(t.split('~')[11]),raw(row.stroke/2));
  const [l,u,r,v]=area,g=raw(.15);
  if(Math.min(l-b.x,u-b.y,b.r-r,b.b-v)<raw(.35))conflicts.push(row.text+' at edge');
  for(const {box:[x0,y0,x1,y1],name} of obstacles)
   if(l<x1+g&&r>x0-g&&u<y1+g&&v>y0-g)conflicts.push(row.text+' / '+name);
  protect(area,row.text);extra.push(t);
 }
 if(conflicts.length)throw Error('Silk proximity: '+conflicts.slice(0,24).join(', '));
 return {result:{...d,shape:shape.concat(extra)},extra};
}
