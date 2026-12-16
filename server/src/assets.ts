import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';

const uuid=/^[a-f0-9]{32}$/i;
export function inspectPart(data:any,id:string){
  const pkg=data.packageDetail, h=data.dataStr?.head, a=h?.c_para;
  if(!uuid.test(data.uuid)||String(data.docType)!=='2'||!a||!Array.isArray(data.dataStr.shape)||
    (data.lcsc?.number||data.szlcsc?.number||a['Supplier Part'])!==id||
    (a['Supplier Part']&&a['Supplier Part']!==id))throw Error('Unexpected symbol or LCSC code');
  if(!pkg||!uuid.test(pkg.uuid)||String(pkg.docType)!=='4'||!Array.isArray(pkg.dataStr?.shape)||
    (h.puuid&&h.puuid!==pkg.uuid))throw Error('Footprint identity mismatch');
  const pins:{number:string,name:string}[]=[],pads:string[]=[],models:{uuid:string,title:string}[]=[];
  for(const row of data.dataStr.shape)if(row.startsWith('P~')){
    const fields=row.split('^^');
    pins.push({number:fields[0].split('~')[3],name:fields[3]?.split('~')[4]});
  }
  for(const row of pkg.dataStr.shape){
    if(row.startsWith('PAD~'))pads.push(row.split('~')[8]);
    if(row.startsWith('SVGNODE~')){
      const m=JSON.parse(row.slice(8)).attrs;
      if(m?.c_etype==='outline3D'&&uuid.test(m.uuid))models.push({uuid:m.uuid,title:m.title});
    }
  }
  const missingPads=pins.filter(p=>!p.number||!pads.includes(p.number)).map(p=>p.number);
  const extraPads=pads.filter(p=>!p||!pins.some(pin=>pin.number===p));
  return {id,model:a['Manufacturer Part'],manufacturer:a.Manufacturer,partClass:a['JLCPCB Part Class'],
    symbol:data.uuid,footprint:pkg.uuid,package:a.package,pins,pads,missingPads,extraPads,models,
    pinNumbersMatch:!!pins.length&&!missingPads.length&&!extraPads.length};
}
async function asset(url:string,format:string){
  const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!r.ok||!r.body)throw Error('Asset HTTP '+r.status);
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of r.body as any){
    if((size+=chunk.length)>32*1024*1024)throw Error('Asset exceeds 32 MiB');
    chunks.push(Buffer.from(chunk));
  }
  const b=Buffer.concat(chunks);
  if(format==='pdf' ? b.toString('latin1',0,5)!=='%PDF-'||!b.subarray(-2048).includes('%%EOF') :
    format==='step' ? !b.subarray(0,150).includes('ISO-10303-21')||!b.subarray(-200).includes('END-ISO-10303-21') :
    !/^v\s+[-+.\d]/m.test(b.toString())||!/^f\s+\d/m.test(b.toString()))throw Error('Invalid '+format);
  return b;
}
export function registerAssets(server:McpServer,base:URL,json:(url:string,opts?:RequestInit)=>Promise<any>){
  server.registerTool('lceda_part_assets',{
    description:'Resolve one LCSC code to its Standard symbol, matching footprint, pads, datasheet and 3D references. Optionally download verified files locally. Never places parts.',
    inputSchema:z.object({id:z.string().regex(/^C\d{1,12}$/i),download:z.boolean().default(false)})
  },async({id,download})=>{
    id=id.toUpperCase();
    const data=(await json('https://easyeda.com/api/products/'+id+'/components')).result;
    const info=inspectPart(data,id);
    const errors:Record<string,string>={};
    let datasheet:string|undefined,temporary:string|undefined;
    try{
      const shop=await json('https://jlcpcb.com/api/overseas-pcb-order/v1/shoppingCart/smtGood/selectSmtComponentList',{
        method:'POST',headers:{'Content-Type':'application/json','Origin':'https://jlcpcb.com','Referer':'https://jlcpcb.com/parts'},
        body:JSON.stringify({keyword:id,currentPage:1,pageSize:10})});
      const item=shop.data.componentPageInfo.list.find((v:any)=>v.componentCode===id);
      // Use the catalog's short-lived file link only in memory. Never return it or log it.
      if(item?.dataManualFileAccessIdUrl){
        const u=new URL(item.dataManualFileAccessIdUrl);
        if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
          /^jlc-prod-smt\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(u.hostname)&&
          u.pathname.startsWith('/smtDataManualFile/')&&u.pathname.endsWith('-'+id+'.pdf'))temporary=u.href;
      }
      if(item?.dataManualUrl){
        const u=new URL(item.dataManualUrl);
        if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&
          ['wmsc.lcsc.com','datasheet.lcsc.com','www.lcsc.com'].includes(u.hostname))datasheet=u.href;
      }
    }catch{errors.datasheet='Catalog lookup unavailable';}
    const files:Record<string,unknown>={};
    let directory:string|undefined;
    if(download){
      const root=fileURLToPath(new URL('../local/parts/',base));
      mkdirSync(root,{recursive:true});
      const dir=directory=mkdtempSync(join(root,id+'-'));
      function store(name:string,b:Buffer){
        writeFileSync(join(dir,name),b,{flag:'wx',mode:0o600});
        files[name]={bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')};
      }
      store('symbol.json',Buffer.from(JSON.stringify(data.dataStr)));
      store('footprint.json',Buffer.from(JSON.stringify(data.packageDetail.dataStr)));
      async function fetchFile(name:string,url:string,format:string){
        try{store(name,await asset(url,format));}catch(e){errors[name]=String(e);}
      }
      const tasks=[];
      if(datasheet||temporary)tasks.push((async()=>{
        for(const url of [datasheet,temporary]){
          if(!url)continue;
          try{
            const pdf=await asset(url,'pdf');
            store(id+'.pdf',pdf);
            return;
          }catch{ /* Some public manual URLs return an HTML landing page. */ }
        }
        errors[id+'.pdf']='No validated PDF from catalog links';
      })());
      for(const [i,m] of info.models.slice(0,3).entries()){
        tasks.push(fetchFile('model-'+i+'.step','https://modules.easyeda.com/qAxj6KHrDKw4blvCG8QJPs7Y/'+m.uuid,'step'));
        tasks.push(fetchFile('model-'+i+'.obj','https://modules.easyeda.com/3dmodel/'+m.uuid,'obj'));
      }
      await Promise.all(tasks);
      store('manifest.json',Buffer.from(JSON.stringify({...info,datasheet,files,errors},null,2)));
    }
    return {content:[{type:'text' as const,text:JSON.stringify({...info,datasheet,directory,files,errors})}]};
  });
}
