#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createMcp } from './registry.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Bridge } from './bridge.js';
const here = dirname(fileURLToPath(import.meta.url));

import {createServer} from 'node:http';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const root=resolve(here,'../../..');
const bridgeScript = resolve(root,'editor.js');

const bridge = new Bridge(bridgeScript);
await bridge.start();

if(process.argv.includes('--http')){
  if (bridge.listenError) throw Error(bridge.listenError);
  let busy=false;
  const app=createServer(async(req,res)=>{
    if(req.headers.host!=='127.0.0.1:3580'||req.headers.origin||req.url!=='/mcp'||req.method!=='POST'){
      res.writeHead(403);res.end();return;
    }
    if(busy){res.writeHead(409);res.end();return;}
    busy=true;
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    const server=createMcp(bridge, root);
    res.on('close',()=>{void server.close()});
    try{await server.connect(transport);await transport.handleRequest(req,res);}
    catch(e){if(!res.headersSent)res.writeHead(500);res.end();}
    finally{busy=false;}
  });
  app.listen(3580,'127.0.0.1');
}else{
  const server=createMcp(bridge, root);
  await server.connect(new StdioServerTransport());
  process.stdin.on('end',()=>void bridge.stop());
}

// stdout is the MCP channel — diagnostics must go to stderr only.
process.stderr.write(
  bridge.listenError
    ? `[easyeda-std-mcp] WARNING: ${bridge.listenError}\n`
    : `[easyeda-std-mcp] bridge listening on 127.0.0.1:3579\n`,
);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void bridge.stop().then(() => process.exit(0));
  });
}
