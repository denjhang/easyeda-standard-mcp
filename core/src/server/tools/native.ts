import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import type {Bridge} from '../bridge.js';

const text=(obj:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(obj)}]});
const id=z.string().regex(/^[a-f0-9]{32}$/i);
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const parse=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
const docId=z.string().regex(/^[\w-]{1,100}$/);
function save(root:string,name:string,data:string) {
  const dir=join(root,'local','exports');
  mkdirSync(dir,{recursive:true});
  const path=join(mkdtempSync(join(dir,'std-')),name);
  writeFileSync(path,data,{flag:'wx',mode:0o600});
  if(readFileSync(path,'utf8')!==data)throw Error('File readback mismatch');
  return {path,sha256:hash(data)};
}
export function registerNative(server:McpServer,bridge:Pick<Bridge,'call'>,root:string){
  async function rpc(method:string,params:Record<string,unknown>){
    const r=await bridge.call(method,params,48000);
    if(!r.ok)throw Error(r.error||'Native operation failed');
    return r.result;
  }
  const invoke=(action:string,args:Record<string,unknown>={})=>rpc('stdAction',{...args,action});
  const read=async()=>parse(await rpc('getSource',{type:'compress'}));
  async function saveProject(expectDocument:string,apply:boolean){
    const inspect=async()=>{
      const tabs:any=await invoke('tabs');
      const active=tabs.projects.filter((p:any)=>p.active);
      if(active.length!==1 || !active[0].pages.some((s:any)=>s.selected&&s.uuid===expectDocument))
        throw Error('Expected active schematic and project. No additional action taken.');
      const project=active[0];
      return {project:project.title,projectId:project.uuid,dirty:project.dirty||project.pages.some((s:any)=>s.dirty),
        changed:project.pages.filter((s:any)=>s.dirty).map((s:any)=>s.title)};
    };
    const before=await inspect();
    if(!before.dirty||!apply)return text({...before,submitted:false,cloudSaveConfirmed:false});
    const data=parse(await invoke('project',{expectDocument}));
    if(data.uuid!==before.projectId)throw Error('Target project changed');
    const backup=save(root,'before-save.json',JSON.stringify(data));
    try{
      await invoke('save',{expectDocument,apply:true});
      const end=Date.now()+15000;
      let after;
      do{
        await delay(320);
        after=await inspect();
        if(after.projectId!==before.projectId)throw Error('Changed project after save');
        if(!after.dirty)break;
      }while(Date.now()<end);
      const doc=await read();
      if(doc.head.uuid!==expectDocument)throw Error('Changed sheet after save');
      return text({...after,backup,submitted:true,editorClean:!after.dirty,cloudSaveConfirmed:false});
    }catch(e){throw Error('Save uncertain. Check before retry. Backup '+backup.path+' / '+String(e));}
  }
  server.registerTool('lceda_save',{
    description:'Inspect unsaved project and page markers. Set apply=true to back up and save a dirty active schematic project. A clean editor is not cloud readback.',
    inputSchema:{expectDocument:id,apply:z.boolean().default(false)},
  },async args=>saveProject(args.expectDocument,args.apply));

  server.registerTool('lceda_workspace',{
    description:'Inspect the installed adapter, open projects and sheet UUIDs, current selection or full project. Project snapshots stay local.',
    inputSchema:{action:z.enum(['capabilities','tabs','selection','project']).default('capabilities'),expectDocument:docId.optional()},
  },async({action,expectDocument})=>{
    if(action!=='project')return text(await invoke(action));
    const current=await read();
    const uuid=id.parse(current?.head?.uuid);
    if(expectDocument && expectDocument!==uuid)throw Error('Wrong project sheet');
    const data=parse(await invoke('project',{expectDocument:uuid}));
    const pages=data.schematics.map((s:any)=>{
      const src=parse(s.dataStr);
      if(!Array.isArray(src.shape)||String(src.head?.docType)!=='1'||(src.head.uuid && src.head.uuid!==s.uuid))
        throw Error('Incomplete or mismatched sheet '+s.title);
      return {title:s.title,uuid:s.uuid,shapes:src.shape.length};
    });
    if(!pages.some((p:any)=>p.uuid===uuid)||JSON.stringify(current)!==JSON.stringify(await read()))
      throw Error('Sheet changed during project capture');
    return text({title:data.title,uuid:data.uuid,pages,...save(root,'project.json',JSON.stringify(data))});
  });
  server.registerTool('lceda_library',{
    description:'Search the native symbol/footprint library. easyeda=system, lcsc=official parts, extended/basic filter the JLCPCB class, user=contributed, shop=LCSC catalog. Sends keyword. Select previews only.',
    inputSchema:{action:z.enum(['open','state','search','select','page','close']),keyword:z.string().trim().min(2).max(100).optional(),
      source:z.enum(['lcsc','easyeda','SMT','user','mine','following','shop','extended','basic']).default('lcsc'),
      kind:z.enum(['symbol','footprint','spice','schematicModule','pcbModule','model3d']).default('symbol'),
      target:id.optional(),page:z.number().int().min(1).max(9999).optional()},
  },async({action,kind,...args})=>{
    if(action==='search'&&!args.keyword||action==='select'&&!args.target||action==='page'&&!args.page)
      throw Error('Missing keyword, target or page');
    const operation={open:'libraryOpen',state:'libraryState',close:'libraryClose',select:'librarySelect',search:'librarySearch',page:'shopPage'}[action];
    const types={symbol:'2',footprint:'4',spice:'7',schematicModule:'13',pcbModule:'14',model3d:'16'};
    if(action!=='search')return text(await invoke(operation,{...args,kind:types[kind]}));
    const grade=args.source==='extended'?/^(扩展库|Extended Part|expand)$/i:
      args.source==='basic'?/^(基础库|Basic Part|base)$/i:null;
    const source=grade?'lcsc':args.source;
    const request={...args,kind:types[kind],source};
    const normalize=(s:string)=>s.toLowerCase().replace(/[\s._-]+/g,'');
    const query=normalize(args.keyword!);
    if(!query)throw Error('Enter a model, code or package');
    // The editor often omits the supplier code from the rendered columns.
    // Only accept an exact catalog UUID for code searches, never a similar product title.
    const code=/^C\d{1,12}$/i.test(args.keyword!) ? args.keyword!.toUpperCase() : undefined;
    let symbol:string|undefined;
    if(code && kind==='symbol' && (source==='lcsc'||source==='SMT')){
      const response=await fetch('https://easyeda.com/api/products/'+code+'/components',{
        redirect:'error',signal:AbortSignal.timeout(12000)});
      if(!response.ok)throw Error('Catalog HTTP '+response.status);
      const data=(await response.json() as any)?.result;
      if((data?.lcsc?.number||data?.szlcsc?.number)!==code||String(data?.docType)!=='2')
        throw Error('LCSC symbol identity mismatch');
      symbol=id.parse(data.uuid);
    }
    // Changing the engine can start a default search that finishes after the keyword search.
    // Re-read the actual results, never present a fallback class or unrelated rows as matches.
    for(let i=0;i<2;i++){
      let state:any=await invoke(operation,request);
      for(let poll=0;poll<5;poll++){
        await delay(400);
        const after:any=await invoke('libraryState');
        if(!after.open || after.keyword!==args.keyword)throw Error('Library closed or keyword changed');
        const same=JSON.stringify(state.items)===JSON.stringify(after.items);
        state=after;
        if(state.source!==source || (source!=='shop' && state.docType!==types[kind]))
          return text({matched:false,requested:args.source,actual:state.source,label:state.label,items:[]});
        if(!same||state.loading)continue;
        const matches=state.items.filter((item:any)=>symbol ? item.uuid===symbol :
          (code && source==='shop') ? item.code===code : normalize(JSON.stringify(
          [item.title,item.code,item.name,item.manufacturer,item.footprint,...Object.values(item.fields||{})])).includes(query));
        if(matches.length){
          if(symbol)for(const item of matches)item.code=code;
          const items=grade?matches.filter((it:any)=>grade.test(it.fields?.['JLCPCB Part Class']||'')):matches;
          return text({source,requested:args.source,label:state.label,keyword:args.keyword,kind:state.docType,
            matched:items.length>0,scope:'loaded rows only',rows:state.items.length,items});
        }
      }
    }
    return text({source,keyword:args.keyword,matched:false,items:[],reason:'No stable matching row in the loaded results'});
  });
  server.registerTool('lceda_native_export',{
    description:'Request native project downloads from the editor. Wait for the files and check them separately. No cloud save.',
    inputSchema:{expectDocument:id,formats:z.array(z.enum(['json','protel','pdf'])).min(1).max(3)},
  },async args=>text(await invoke('export',args)));
  server.registerTool('lceda_sheet_action',{
    description:'Switch to a sheet in an open project, or explicitly apply a sheet/library action. Save submission requires independent confirmation. New tabs are unsaved.',
    inputSchema:{action:z.enum(['switch','save','newSheet','rename','earlier','later','newSymbol','newFootprint']),
      expectDocument:docId,target:id.optional(),title:z.string().trim().min(2).max(128).optional(),apply:z.boolean().default(false)},
  },async({action,...args})=>{
    if(action==='save')return saveProject(args.expectDocument,args.apply);
    if(action==='switch'&&!args.target||action==='rename'&&!args.title)throw Error('Missing target or title');
    if(action!=='switch'&&!args.apply)throw Error('Explicit apply required');
    return text(await invoke(action,args));
  });
  server.registerTool('lceda_view',{
    description:'Open a fixed native view or change the selection on the expected document. No generic command execution.',
    inputSchema:{expectDocument:docId, command:z.enum(['select','zoom(in)','zoom(out)','zoom(100)','fitview','findComponent','checkDRC','export_bom',
      'Netlist(spiceDoc)','Netlist(protelPrj)','export(filePdf)','export(fileSVG)','source(easyEDA)','footprintManager']),
      ids:z.array(docId).max(500).optional()},
  },async args=>{
    if(args.command==='select'&&!args.ids)throw Error('Provide ids or [] to clear');
    return text(await invoke(args.command==='select'?'select':'view',args));
  });
  server.registerTool('lceda_library_document',{
    description:'Snapshot or preview a full symbol (2) or footprint (4) source in its own editor. Only apply after identity, current hash and preview hash match. Does not save.',
    inputSchema:{source:z.string().min(1).optional(),expectDocument:docId.optional(),expectedHash:z.string().optional(),
      previewHash:z.string().optional(),apply:z.boolean().default(false)},
  },async({source,expectDocument,expectedHash,previewHash,apply})=>{
    const now=await read(), before=JSON.stringify(now), type=String(now?.head?.docType);
    if(!['2','4'].includes(type)||!Array.isArray(now.shape))throw Error('Open a symbol or footprint editor first');
    const uuid=now.head.uuid;
    if(expectDocument && uuid!==expectDocument)throw Error('Wrong library target');
    const next=source?JSON.parse(source):now;
    if(!next?.head||next.head.uuid!==uuid||String(next.head.docType)!==type||!Array.isArray(next.shape)||
       !next.shape.every((s:unknown)=>typeof s==='string'))throw Error('Library source identity or shape mismatch');
    const numbers=next.shape.filter((s:string)=>s.startsWith(type==='2'?'P~':'PAD~')).map((s:string)=>s.split('~')[type==='2'?3:8]);
    const result={uuid,type,shapes:next.shape.length,numbers,expectedHash:hash(before),previewHash:hash(JSON.stringify(next))};
    if(!apply)return text({...result,...(source?{}:save(root,'library.json',before))});
    if(!source||!uuid||expectDocument!==uuid||expectedHash!==result.expectedHash||previewHash!==result.previewHash||
        !numbers.length||numbers.some((n:string)=>!n))throw Error('Preview changed, no pin/pad numbers, or missing identity');
    const backup=save(root,'before.json',before);
    try{
      await invoke('applyLibrary',{expectDocument,apply,source,before});
      const after=await read();
      if(after.head.uuid!==uuid||String(after.head.docType)!==type||JSON.stringify(after.shape)!==JSON.stringify(next.shape))
        throw Error('Library readback mismatch');
      return text({...result,backup,verified:true,saved:false});
    }catch(e){throw Error('Inspect before retry. Backup '+backup.path+' / '+String(e));}
  });
}
