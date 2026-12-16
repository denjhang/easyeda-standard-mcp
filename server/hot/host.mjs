import {createServer} from 'node:http';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {HotTools} from './reload.mjs';

const base=fileURLToPath(new URL('../',import.meta.url));
const standard=resolve(base,'../core');
import {readFileSync,existsSync} from 'node:fs';
const profile=resolve(base,'../local/profile.json');
const version=JSON.parse(readFileSync(resolve(base,'../package.json'),'utf8')).version;
if(existsSync(profile))process.env.EASYEDA_PAIR_DIR=JSON.parse(readFileSync(profile,'utf8')).pairDirectory;
const statusTool={name:'lceda_hot_status',description:'Read generation, build error and editor connection. Does not edit the document.',
  inputSchema:{type:'object',properties:{},additionalProperties:false}};

export async function serve({root=base,core=standard,script=join(core,'editor.js'),wsPort=3579,httpPort=3580,stdio=false}={}) {
  let persistent,app;
  const hot=new HotTools({root,core,onChange:()=>{
    if(persistent)void persistent.sendToolListChanged().catch(e=>console.error(String(e)));
  }});
  function endpoint() {
    const server=new Server({name:'lceda-std-hot',version},{capabilities:{tools:{listChanged:stdio}}});
    server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[...(hot.active?.tools??[]),statusTool]}));
    server.setRequestHandler(CallToolRequestSchema,async({params})=>{
      if(params.name===statusTool.name)return {content:[{type:'text',text:JSON.stringify(hot.status())}]};
      try{return await hot.call(params);}
      catch(e){return {isError:true,content:[{type:'text',text:String(e)}]};}
    });
    return server;
  }
  async function close(){
    app?.close();
    await persistent?.close();
    await hot.close();
  }
  try {
    await hot.start(script,wsPort);
    if(stdio){
      persistent=endpoint();
      await persistent.connect(new StdioServerTransport());
      process.stdin.once('end',()=>void close());
    } else {
      app=createServer(async(req,res)=>{
        if(req.headers.host!=='127.0.0.1:'+app.address().port || req.headers.origin ||
           req.url!=='/mcp' || req.method!=='POST'){res.writeHead(403);res.end();return;}
        const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
        const server=endpoint();
        res.on('close',()=>void server.close());
        try{await server.connect(transport);await transport.handleRequest(req,res);}
        catch(e){if(!res.headersSent)res.writeHead(500);res.end();}
      });
      app.listen(httpPort,'127.0.0.1');
      await once(app,'listening');
      console.error('[hot] listening on 127.0.0.1:'+app.address().port);
    }
    return {hot,app,close};
  } catch(e){await close();throw e;}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv.includes('--check')){
    const hot=new HotTools({root:base,core:standard});
    await hot.reload();
    console.log(hot.status());
    if(!hot.active)process.exitCode=1;
    await hot.close();
  } else {
    const {close}=await serve({stdio:process.argv.includes('--stdio')});
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>void close().then(()=>process.exit(0)));
  }
}
