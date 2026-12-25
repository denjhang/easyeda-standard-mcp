import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {registerAssets} from './assets.js';
import {offlineParts} from './catalog3d.js';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {describe,digest,fromCatalog,isComponent,summary,translate} from './symbol.js';

type Editor={callEditor:(method:string,options:unknown)=>Promise<unknown>,isConnected:()=>boolean,backupDir?:URL};
type Sheet={head:{uuid:string,docType:string,editorVersion:string},shape:string[]};
const text=(obj:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(obj)}]});
const id=z.string().regex(/^[a-f0-9]{32}$/i);
const code=z.string().regex(/^(C\d{1,12}|local-[a-f0-9]{20})$/i);
const parse=(v:unknown)=>(typeof v==='string'?JSON.parse(v):v) as Sheet;
const load=(path:URL)=>existsSync(path)?JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')):[];
async function json(url:string,opts:RequestInit={}) {
  const res=await fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res.ok)throw Error('Library HTTP '+res.status);
  const data=await res.json() as any;
  if(data.success===false)throw Error('Component lookup failed');
  return data;
}
async function online(keyword:string,page:number,limit:number){
  const data=await json('https://jlcpcb.com/api/overseas-pcb-order/v1/shoppingCart/smtGood/selectSmtComponentList',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':'https://jlcpcb.com','Referer':'https://jlcpcb.com/parts'},
    body:JSON.stringify({keyword,currentPage:page,pageSize:limit})});
  const info=data.data?.componentPageInfo;
  if(!Array.isArray(info?.list))throw Error('Unexpected library search response');
  return {total:info.total,items:info.list.map((q:any)=>({id:q.componentCode,model:q.componentModelEn,
    name:q.componentName,brand:q.componentBrandEn,package:q.componentSpecificationEn,stock:q.stockCount}))};
}
function clearPosition(sheet:Sheet,component:ReturnType<typeof describe>){
  const parts=sheet.shape.filter(isComponent).map(describe);
  if(parts.some(p=>p.ref.toLowerCase()===component.ref.toLowerCase()))throw Error('Duplicate reference');
  const points=[component,...component.pins];
  const xmin=Math.min(...points.map(p=>p.x))-5,xmax=Math.max(...points.map(p=>p.x))+5;
  const ymin=Math.min(...points.map(p=>p.y))-5,ymax=Math.max(...points.map(p=>p.y))+5;
  const inside=(x:number,y:number)=>x>=xmin&&x<=xmax&&y>=ymin&&y<=ymax;
  for(const p of parts)if([p,...p.pins].some(q=>inside(q.x,q.y)))throw Error('Component or pin in proposed area');
  for(const s of sheet.shape){
    const f=s.split('~');
    if(['J','O'].includes(f[0])&&inside(+f[1],+f[2]))throw Error('Junction or no-connect conflict');
    if(f[0]==='F'&&inside(+f[2],+f[3]))throw Error('Net flag conflict');
    if(f[0]!=='W')continue;
    const a=f[1].trim().split(/\s+/).map(Number);
    for(let i=0;i+3<a.length;i+=2){
      if(Math.max(a[i],a[i+2])>=xmin&&Math.min(a[i],a[i+2])<=xmax&&
         Math.max(a[i+1],a[i+3])>=ymin&&Math.min(a[i+1],a[i+3])<=ymax)throw Error('Wire in proposed area');
    }
  }
}
export function registerLibrary(server:McpServer,editor:Editor){
  const base=editor.backupDir??new URL('../backups/',import.meta.url);
  registerAssets(server,base,json);
  const read=async()=>{
    const doc=parse(await editor.callEditor('getSource',{type:'compress'}));
    if(!doc?.head?.uuid || String(doc.head.docType)!=='1'||!Array.isArray(doc.shape))throw Error('Open an existing Standard schematic');
    return doc;
  };
  const local=async()=>{
    const records=new Map<string,{template:string,origin:string}>();
    const add=(arr:string[],origin:string)=>{
      for(const template of arr.filter(isComponent)){
        const p=describe(template);
        if(!p.symbol||!p.pins.length)continue;
        const key='local-'+digest([p.symbol,p.footprint,p.name,p.value,p.part,template.split('~')[4],p.pins.map(t=>[t.number,t.x-p.x,t.y-p.y])]).slice(0,20);
        if(!records.has(key))records.set(key,{template,origin});
      }
    };
    add(load(new URL('../local/library.json',base)),'standard');
    for(const entry of offlineParts(fileURLToPath(new URL('../local/parts/',base))))add([entry.template],'verified-cache');
    if(editor.isConnected()){
      const doc=parse(await editor.callEditor('getSource',{type:'compress'}));
      if(String(doc?.head?.docType)==='1')add(doc.shape,'active');
    }
    for(const group of load(new URL('../local/cache-docs.json',base)))
      for(const item of group.docs)if(String(item.doc?.head?.docType)==='1')add(item.doc.shape,'saved');
    return records;
  };
  const lookup=async(key:string)=>{
    if(/^C\d+$/i.test(key)){
      const c=key.toUpperCase();
      const hit=offlineParts(fileURLToPath(new URL('../local/parts/',base)),c)[0];
      if(hit)return hit.template;
      const data=await json('https://easyeda.com/api/products/'+c+'/components');
      return fromCatalog(data.result,c);
    }
    const match=(await local()).get(key.toLowerCase());
    if(!match)throw Error('Unknown local part. Refresh search.');
    return match.template;
  };
  server.registerTool('lceda_search_parts',{
    description:'Search local Standard symbols, saved library instances and this sheet. Online mode sends only the keyword and page to JLCPCB component search.',
    inputSchema:z.object({keyword:z.string().trim().max(120).default(''),online:z.boolean().default(false),
      page:z.number().int().min(1).max(500).default(1),limit:z.number().int().min(1).max(50).default(12)})
  },async({keyword,online:remote,page,limit})=>{
    if(remote){
      if(!keyword)throw Error('Online search needs a keyword');
      return text(await online(keyword,page,limit));
    }
    const items=[...(await local())].map(([id,{template,origin}])=>{
      const {name,value,part,package:pkg,pins}=describe(template);
      return {id,origin,name,value,part,package:pkg,pins:pins.length};
    }).filter(p=>[p.name,p.part,p.value,p.package,p.id].join(' ').toLowerCase().includes(keyword.toLowerCase()));
    return text({total:items.length,items:items.slice((page-1)*limit,page*limit)});
  });
  server.registerTool('lceda_read_part',{
    description:'Retrieve pins, symbol and footprint UUIDs. C-numbers prefer verified offline library kits. Local IDs stay offline.',
    inputSchema:z.object({id:code})
  },async({id})=>{
    const {ref,x,y,pins,...attrs}=describe(await lookup(id));
    return text({id,...attrs,pins:pins.map(p=>({...p,x:p.x-x,y:p.y-y}))});
  });
  server.registerTool('lceda_inspect_sheet',{
    description:'Read active Standard schematic counts and identity. No writes. Frame symbols are excluded.',
    inputSchema:z.object({})
  },async()=>{const doc=await read();return text({uuid:doc.head.uuid,version:doc.head.editorVersion,hash:digest(doc),...summary(doc.shape)})});
  server.registerTool('lceda_open_schematic',{
    description:'Resolve a Standard sheet UUID to its editor link and check the current document. If navigationRequired, the browser agent must open the link in the same editor after checking for unsaved edits, then call again. Never overwrites a sheet.',
    inputSchema:z.object({uuid:id})
  },async({uuid})=>{
    const target=uuid.toLowerCase();
    const active=editor.isConnected()?parse(await editor.callEditor('getSource',{type:'json'}))?.head:undefined;
    const opened=active?.uuid===target&&String(active.docType)==='1';
    const uri='https://lceda.cn/editor#id='+target;
    return {content:[{type:'text' as const,text:JSON.stringify({uri,active:active?.uuid??null,opened,navigationRequired:!opened})},
      {type:'resource_link' as const,name:'EasyEDA Standard schematic',uri,mimeType:'text/html'}]};
  });
  server.registerTool('lceda_place_part',{
    description:'Place one library part on the 5 px grid. Default preview returns document and symbol hashes. Apply requires matching preview and backs up the current sheet. No cloud save.',
    inputSchema:z.object({id:code,x:z.number().int().multipleOf(5),y:z.number().int().multipleOf(5),
      ref:z.string().regex(/^[0-9]*[a-z]+[0-9]+$/i),value:z.string().min(1).max(80).optional(),
      apply:z.boolean().default(false),expectDocument:id.optional(),expectedHash:z.string().optional()})
  },async({id,x,y,ref,value,apply,expectDocument,expectedHash})=>{
    const template=await lookup(id);
    const doc=await read(), uuid=doc.head.uuid;
    const placed=translate(template,x,y,ref,value);
    const component=describe(placed);
    clearPosition(doc,component);
    const hash=digest([doc,component,id,template.split('#@$').slice(3)]);
    if(!apply)return text({uuid,hash,component,applied:false});
    if(uuid!==expectDocument||hash!==expectedHash)throw Error('Preview changed. No write.');
    mkdirSync(base,{recursive:true});
    const backup=fileURLToPath(new URL(randomUUID()+'.json',base));
    writeFileSync(backup,JSON.stringify(doc),{flag:'wx',mode:0o600});
    const next={...doc,shape:[...doc.shape,placed]};
    if(digest(await read())!==digest(doc))throw Error('Active sheet changed. No write.');
    try{
      await editor.callEditor('applySource',{source:JSON.stringify(next),createNew:false});
      const after=await read();
      const hits=after.shape.filter(isComponent).map(describe).filter(p=>p.ref===ref);
      const oldParts=(s:string[])=>s.filter(isComponent).map(describe).filter(p=>p.ref!==ref).map(digest).sort();
      const wires=(s:string[])=>s.filter(v=>/^(W|J|F|O)~/.test(v)).sort();
      if(after.head.uuid!==uuid||after.shape.length!==next.shape.length||hits.length!==1||
        digest(hits[0])!==digest(component)||digest(oldParts(doc.shape))!==digest(oldParts(after.shape))||
        digest(wires(doc.shape))!==digest(wires(after.shape)))throw Error('Readback mismatch');
      return text({uuid,backup,applied:true,verified:true,component,cloudSaveConfirmed:false});
    }catch(e){throw Error('Write uncertain. Do not save. Backup '+backup+' '+String(e));}
  });
}
