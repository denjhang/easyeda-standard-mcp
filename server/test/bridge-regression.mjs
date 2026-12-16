import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {startWsBridge,isConnected,callEditor,WS_PATH} from '../dist/ws-bridge.js';
const source = readFileSync(new URL('../../extension/main.js',import.meta.url),'utf8');
const origin = 'https://lceda.cn';
const doc = {head:{uuid:'test',docType:'1'},shape:['A']};
const timers = {setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}};
test('standalone: origin, handshake, second client, getSource, disconnect',async t=>{
    const server = await startWsBridge(0);
    t.after(()=>{for(const ws of server.clients)ws.terminate();server.close()});
    const url = 'ws://127.0.0.1:'+server.address().port+WS_PATH;
    const bad = new WebSocket(url,{origin:'https://example.invalid'});
    assert.match((await once(bad,'error'))[0].message,/40[13]/);
    let first;
    class Client extends WebSocket {
        constructor(){super(url,{origin}); first=this;}
    }
    vm.runInNewContext(source,{...timers,WebSocket:Client,api:(cmd)=>cmd==='getSource'?doc:undefined});
    await once(first,'message');
    assert.equal(isConnected(),true);
    const other = new WebSocket(url,{origin});
    await once(other,'open');
    other.send(JSON.stringify({type:'bridge/hello',clientId:'second'}));
    assert.equal((await once(other,'close'))[0],4000);
    assert.deepEqual(await callEditor('getSource',{type:'json'},1000),doc);
    await assert.rejects(callEditor('applySource',{source:{head:{uuid:'other'}}},1000),/Wrong target/);
    const gone=once(server,'close');
    first.close();
    server.close();
    await gone;
    assert.equal(isConnected(),false);
});
test('paired package: stable files, automatic ID, handshake, get, apply and target guard', async t=>{
    const dir=mkdtempSync(join(tmpdir(),'std-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    writeFileSync(join(dir,'pair.key'),'a'.repeat(64));
    const pack=()=>execFileSync(process.execPath,[fileURLToPath(new URL('../pack.mjs',import.meta.url)),dir],{encoding:'utf8'}).trim();
    const path=join(pack(),'main.js');
    const mtime=statSync(path).mtimeMs;
    pack();
    assert.equal(statSync(path).mtimeMs,mtime);
    const js=readFileSync(path,'utf8');
    assert.equal(js.split('\n')[0],'// extension-mcpbridge-id');
    const sent=[];
    let client,writes=0;
    class Client {
        constructor(url){assert.equal(url,'ws://127.0.0.1:3579/editor/'+'a'.repeat(64)); client=this;this.readyState=1;}
        send(s){sent.push(JSON.parse(s))}
    }
    vm.runInNewContext(js,{...timers,WebSocket:Client,api:(cmd)=>{
        if(cmd==='getSource')return JSON.stringify(doc);
        if(cmd==='applySource')writes++;
    }});
    client.onopen();
    assert.deepEqual(sent.pop(),{hello:'easyeda-std-bridge/0.1'});
    const rpc=(method,params)=>{client.onmessage({data:JSON.stringify({id:1,method,params})});return sent.pop()};
    assert.deepEqual(rpc('getSource',{type:'json'}).result,doc);
    assert.equal(rpc('applySource',{source:JSON.stringify(doc)}).ok,true);
    assert.equal(rpc('applySource',{source:doc,createNew:true}).ok,false);
    assert.equal(rpc('applySource',{source:{head:{uuid:'wrong'}}}).ok,false);
    assert.equal(writes,1);
    const action=async params=>{
        client.onmessage({data:JSON.stringify({id:2,method:'stdAction',params})});
        await new Promise(resolve=>setImmediate(resolve));
        return sent.pop();
    };
    assert.equal((await action({action:'capabilities'})).result.version,'0.3.0');
    assert.equal((await action({action:'save',expectDocument:'test'})).ok,false);
    assert.equal((await action({action:'view',expectDocument:'test',command:'file_save'})).ok,false);
    assert.equal((await action({action:'newSheet',expectDocument:'other',apply:true})).ok,false);
    assert.equal((await action({action:'applyLibrary',expectDocument:'test',apply:true,source:doc})).ok,false);
    assert.equal(rpc('doCommand',{cmd:'file_save'}).ok,false);
    assert.equal(rpc('doCommand',{}).result.executed,false);
    assert.equal(writes,1);
});
