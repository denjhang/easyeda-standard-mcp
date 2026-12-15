import {randomBytes,createHash} from 'node:crypto';

export const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const gid=()=> 'gge'+randomBytes(8).toString('hex');
const num=(v:string|number)=>{
  if(String(v).trim()==='' || !Number.isFinite(+v))throw Error('Missing or invalid coordinate');
  return +v;
};
function safe(v:string){
  if(!v || /[~`\r\n<>]|#@\$|\^\^/.test(v))throw Error('Invalid symbol field');
  return v;
}
export function isComponent(s:string){
  return s.startsWith('LIB~') && !s.split('~')[6]?.startsWith('frame') && !s.includes('frame_title');
}
export function describe(s:string){
  const [lib,...items]=s.split('#@$'), h=lib.split('~'), kv=h[3].split('`');
  const attrs:Record<string,string>=Object.create(null);
  for(let i=0;i<kv.length-1;i+=2)attrs[kv[i]]=kv[i+1];
  const text=(mark:string)=>items.find(t=>t.startsWith('T~'+mark+'~'))?.split('~')[12]||'';
  const pins=items.filter(t=>t.startsWith('P~')).map(t=>{
    const p=t.split('^^'),f=p[0].split('~');
    return {number:f[3],name:p[3]?.split('~')[4],x:num(f[4]),y:num(f[5])};
  });
  return {ref:text('P'),value:text('N'),name:attrs.spiceSymbolName||attrs['Manufacturer Part']||text('N'),
    part:attrs['Supplier Part']||'',package:attrs.package||'',symbol:h[8],footprint:h[7],
    x:num(h[1]),y:num(h[2]),pins};
}
export function fromCatalog(d:any,code:string) {
  const h=d.dataStr?.head,a=h?.c_para;
  if(String(d.docType)!=='2'||!a||!Array.isArray(d.dataStr.shape)||!d.dataStr.shape.every((s:unknown)=>typeof s==='string'&&!s.includes('#@$'))||
    (d.lcsc?.number || d.szlcsc?.number || a['Supplier Part'])!==code || !/^[a-f0-9]{32}$/i.test(d.uuid) ||
    !/^[a-f0-9]{32}$/i.test(h.puuid||d.packageDetail?.uuid))throw Error('Missing or mismatched Standard symbol and footprint');
  const {pre,name,...props}=a;
  props['Supplier Part']=code;
  props.spicePre=String(pre||'U').replace(/\?+$/,'');
  props.spiceSymbolName=name||d.title;
  const fields=Object.entries(props).map(([k,v])=>safe(k)+'`'+(v?safe(String(v)):'')+'`').join('');
  const x=num(h.x),y=num(h.y);
  const label=(m:string,v:string,at:number)=>['T',m,x+4,at,0,'#000080','Arial','','','','','comment',safe(v),1,'start',gid(),0,'pinpart'].join('~');
  const lib=['LIB',x,y,fields,'',0,gid(),h.puuid||d.packageDetail.uuid,d.uuid,0,'','yes','yes','',Number(d.updateTime)||0,''].join('~');
  const pins=d.dataStr.shape.filter((s:string)=>s.startsWith('P~'));
  if(!pins.length)throw Error('Symbol has no pins');
  const top=Math.min(y,...pins.map((p:string)=>num(p.split('~')[5])));
  return [lib,label('N',props[props.nameAlias]||name||d.title,top-10),label('P',props.spicePre+'1',top-20),
    ...d.dataStr.shape.filter((s:string)=>!/^T~[NP]~/.test(s))].join('#@$');
}

// Shift only absolute coordinates. In particular, do not translate length, radius, flags or relative SVG operators.
function path(input:string,dx:number,dy:number) {
  const parts=input.match(/[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if(!parts||parts.join('')!==input.replace(/[\s,]/g,''))throw Error('Unsupported path');
  const axes:Record<string,string>={M:'xy',L:'xy',T:'xy',H:'x',V:'y',C:'xyxyxy',Q:'xyxy',S:'xyxy',A:'-----xy',Z:''};
  let cmd='',pos=0,pattern='';
  for(let i=0;i<parts.length;i++){
    if(/^[a-z]$/i.test(parts[i])){
      cmd=parts[i];pattern=axes[cmd.toUpperCase()];pos=0;
      if(pattern===undefined)throw Error('Invalid SVG operator');
    } else {
      if(!pattern)throw Error('Unsupported SVG coordinates');
      const axis=pattern[pos++%pattern.length];
      if(cmd===cmd.toUpperCase()&&axis!=='-')parts[i]=String(num(parts[i])+(axis==='x'?dx:dy));
    }
  }
  return parts.join(' ');
}
export function translate(template:string,x:number,y:number,ref:string,value?:string){
  const [lib,...items]=template.split('#@$'), h=lib.split('~');
  const dx=x-num(h[1]),dy=y-num(h[2]);
  function xy(f:string[],i:number){
    f[i]=String(num(f[i])+dx); f[i+1]=String(num(f[i+1])+dy);
  }
  xy(h,1);h[6]=gid();h[10]=randomBytes(8).toString('hex');
  const result=[h.join('~')];
  for(const item of items){
    if(!item)continue;
    const f=item.split('~');
    switch(f[0]){
      case 'T':
        xy(f,2);f[15]=gid();
        if(f[1]==='P')f[12]=safe(ref);
        if(f[1]==='N'&&value)f[12]=safe(value);
        break;
      case 'P': {
        const groups=item.split('^^').map(v=>v.split('~'));
        for(const [i,j] of [[0,4],[1,0],[3,1],[4,1],[5,1]])xy(groups[i],j);
        groups[0][7]=gid();
        groups[2][0]=path(groups[2][0],dx,dy);
        if(groups[6]?.[1])groups[6][1]=path(groups[6][1],dx,dy);
        result.push(groups.map(v=>v.join('~')).join('^^'));continue;
      }
      case 'R':xy(f,1);f[11]=gid();break;
      case 'E':xy(f,1);f[8]=gid();break;
      case 'PL':case 'PG':{
        const points=f[1].trim().split(/\s+/);
        for(let i=0;i<points.length;i+=2)xy(points,i);
        f[1]=points.join(' ');f[6]=gid();break;
      }
      case 'A': case 'PT':
        if(f[0]==='A' && f[2])throw Error('Unsupported arc metadata');
        f[1]=path(f[1],dx,dy);f[f[0]==='A'?7:6]=gid();break;
      default:throw Error('Unsupported shape '+f[0]+'. Placement stopped before write.');
    }
    result.push(f.join('~'));
  }
  const placed=result.join('#@$'),p=describe(placed),base=describe(template);
  if(p.ref!==ref||!p.pins.length||p.pins.some((pin,i)=>pin.x!==base.pins[i].x+dx||pin.y!==base.pins[i].y+dy))
    throw Error('Missing designator or pin translation mismatch');
  return placed;
}

export function summary(shape:string[]) {
  const parts=shape.filter(isComponent).map(describe);
  const count=(prefix:string)=>shape.filter(l=>l.startsWith(prefix+'~')).length;
  return {parts:parts.length,pins:parts.reduce((n,c)=>n+c.pins.length,0),frames:count('LIB')-parts.length,
    wires:count('W'),junctions:count('J'),netFlags:count('F'),noConnects:count('O'),references:parts.map(p=>p.ref)};
}
