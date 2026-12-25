import {z} from 'zod';
import {existsSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {bindModels} from './models.js';
import {digest,fromCatalog} from './symbol.js';

const key=z.string().regex(/^(?:C[0-9]{1,12}|F[a-f0-9]{32})-[A-Za-z0-9_-]{6}$/);
const uid=z.string().regex(/^[a-f0-9]{32}$/);
const adjust=z.number().finite().min(-25).max(25);
export const catalogPlan=z.array(z.object({
 target:z.string().regex(/^[A-Za-z0-9_-]+$/),cache:key,model:uid,
 turn:z.union([z.literal(0),z.literal(180)]).default(0),
 reverseUnkeyedRow:z.boolean().default(false),
 dzMM:adjust.default(0),dxMM:adjust.default(0),dyMM:adjust.default(0)
}).strict()).min(1).max(50);

export function cached(root:string,name:string){
 key.parse(name);
 const dir=realpathSync(join(root,name));
 if(dirname(dir)!==realpathSync(root))throw Error('Invalid cache');
 const load=(file:string)=>{
  const p=realpathSync(join(dir,file));
  if(dirname(p)!==dir)throw Error('Invalid file');
  return readFileSync(p);
 };
 const m=JSON.parse(load('manifest.json').toString());
 const checked=(file:string)=>{
  const b=load(file);
  if(createHash('sha256').update(b).digest('hex')!==m.files[file].sha256)throw Error('Changed library file');
  return b;
 };
 const fp=JSON.parse(checked('footprint.json').toString());
 const obj=checked('model-0.obj');
 const shape:string[]=fp.shape;
 const nodes=shape.filter(t=>t.startsWith('SVGNODE~'));
 if(fp.head.docType!='4'||fp.head.uuid!==uid.parse(m.footprint)||m.id!==name.split('-')[0]||nodes.length!==1)throw Error('Wrong footprint');
 const n=JSON.parse(nodes[0].slice(8)),a=n.attrs;
 if(a.c_etype!=='outline3D'||a.uuid!==uid.parse(m.models[0].uuid)||a.title!==m.models[0].title||a.title!==fp.head.c_para['3DModel'])throw Error('Model mismatch');
 const pads=shape.filter(t=>t.startsWith('PAD~')).map(t=>t.split('~'));
 const symbol=m.symbol?JSON.parse(checked('symbol.json').toString()):null;
 if(symbol&&(symbol.head.uuid!==m.symbol||symbol.head.puuid!==m.footprint))throw Error('Symbol mismatch');
 return {obj,n,pads,symbol,manifest:m,info:{cache:name,part:m.id,model:a.uuid,title:a.title,symbol:m.symbol,footprint:m.footprint,pins:pads.length,origin:a.c_origin,zMM:+a.z*.254,rotation:a.c_rotation}};
}
export function offlineParts(root:string,id?:string){
 if(!existsSync(root))return [];
 return readdirSync(root).filter(k=>key.safeParse(k).success&&k.startsWith(id?id+'-':'C')).flatMap(k=>{
  try{
   const {manifest:m,symbol:s}=cached(root,k);
   if(!s||!m.pinNumbersMatch)return [];
   const template=fromCatalog({docType:'2',uuid:m.symbol,updateTime:s.head.utime,dataStr:s,lcsc:{number:m.id}},m.id);
   return [{template,cache:k,manifest:m,updated:Number(s.head.utime||0)}];
  }catch{return []}
 }).sort((a,b)=>b.updated-a.updated);
}
export function inventory(root:string){
 if(!existsSync(root))return [];
 return readdirSync(root).filter(k=>key.safeParse(k).success).flatMap(k=>{
  try{return [cached(root,k).info]}catch{return []}
 });
}
export function catalogBind<T extends {head:{docType:string|number},shape:string[]}>(d:T,root:string,input:unknown){
 const rows=catalogPlan.parse(input);
 const shape=rows.map(({cache,model,turn,reverseUnkeyedRow,dxMM,dyMM,dzMM},i)=>{
  const {n,pads,info}=cached(root,cache),a=n.attrs;
  if(info.model!==model||a.c_rotation!=='0,0,0'||pads.some(p=>p[6]!=='11'))throw Error('Expected unrotated through-hole model');
  if(reverseUnkeyedRow&&(!/^HDR-TH_/.test(a.title)||new Set(pads.map(p=>p[3])).size!==1))throw Error('Only unkeyed single row headers allow reversed model order');
  const sign=turn===180?-1:1;
  const xy=(s:string,sep:string)=>s.trim().split(/[,\s]+/).map((v,j)=>+(sign*Number(v)+(j%2?dyMM:dxMM)/.254).toFixed(6)).join(sep);
  a.c_origin=xy(a.c_origin,',');a.c_rotation='0,0,'+turn;a.z=String(+(Number(a.z)+dzMM/.254).toFixed(6));
  if(!Number.isFinite(+a.z))throw Error('Bad Z');
  for(const c of n.childNodes)c.attrs.points=xy(c.attrs.points,' ');
  // The transformed pad centers are alignment references only and are never copied to the PCB.
  for(const p of pads){
   p[2]=String(+p[2]*sign);p[3]=String(+p[3]*sign);
   if(reverseUnkeyedRow)p[8]=String(pads.length+1-Number(p[8]));
  }
  return ['LIB~0~0~3DModel\x60'+a.title+'~~~~1~'+info.footprint,'TEXT~P~0~0~1~0~0~3~~1~M'+i,...pads.map(p=>p.join('~')),'SVGNODE~'+JSON.stringify(n)].join('#@$');
 });
 const source={head:{docType:'3'},shape};
 return bindModels(d,source,{revision:digest(source),backupId:'0'.repeat(32),bindings:rows.map((b,i)=>({source:'M'+i,target:b.target,model:b.model}))});
}
