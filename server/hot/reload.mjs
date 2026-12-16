import {Worker} from 'node:worker_threads';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {readdirSync,readFileSync,mkdirSync,rmSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const run = promisify(execFile);
function fingerprint(roots) {
  const hash = createHash('sha256');
  for (const root of roots) {
    const names = readdirSync(join(root,'src'),{recursive:true})
      .filter(n=>n.endsWith('.ts')).sort().map(n=>join('src',n));
    for (const file of ['tsconfig.json',...names]) hash.update(file+'\0').update(readFileSync(join(root,file))).update('\0');
  }
  return hash.digest('hex');
}
async function compile(root,out) {
  const req = createRequire(join(root,'package.json'));
  const tsc = join(dirname(req.resolve('typescript/package.json')),'bin/tsc');
  try {
    await run(process.execPath,[tsc,'--project','tsconfig.json','--noEmitOnError','--pretty','false','--outDir',out],
      {cwd:root,windowsHide:true,timeout:90000});
  } catch (e) { throw Error((e.stdout || e.stderr || e.message).slice(0,1600)); }
}

class Generation {
  constructor(owner,hash) {
    this.owner=owner;
    this.hash=hash;
    this.id=randomUUID();
    this.dirs=owner.roots.map(root=>join(root,'.hot',this.id));
  }
  async build() {
    const [root,core]=this.owner.roots;
    const [out,coreOut]=this.dirs;
    const compiled=await Promise.allSettled(this.dirs.map((dir,i)=>compile(this.owner.roots[i],dir)));
    for(const r of compiled) if(r.status==='rejected') throw r.reason;
    await new Promise((resolveReady,reject)=>{
      const worker=this.worker=new Worker(new URL('./worker.mjs',import.meta.url),{
        workerData:{root,core,out,coreOut},stdout:true,stderr:true
      });
      worker.stdout.pipe(process.stderr,{end:false});
      worker.stderr.pipe(process.stderr,{end:false});
      const timeout=setTimeout(()=>reject(Error('Candidate failed to initialize in 20s')),20000);
      const failed=err=>{
        clearTimeout(timeout);
        if (this.stopped || this.failure) return;
        this.failure=err;
        reject(err);
        this.pending?.reject(err);
        this.owner.failed(this,err);
      };
      worker.on('error',failed);
      worker.on('exit',code=>failed(Error('Worker exited '+code)));
      worker.on('message',msg=>{
        if(msg.type==='ready'){
          this.tools=msg.tools;
          clearTimeout(timeout);
          resolveReady();
        } else if(msg.id===this.pending?.id && this.pending) {
          if(msg.type==='rpc') void this.rpc(msg);
          if(msg.type==='result') {
            if(msg.error)this.pending.reject(Error(msg.error));
            else this.pending.resolve(msg.result);
          }
        }
      });
    });
  }
  async rpc(msg) {
    const bridge=this.owner.bridge;
    const reply={type:'reply',seq:msg.seq};
    try {
      const emptyProbe = msg.method==='doCommand' && msg.params && !Object.keys(msg.params).length;
      if(!emptyProbe && !['__ping','getSource','applySource','getActiveProjectSchCompressStr','stdAction'].includes(msg.method))
        throw Error('Unsupported editor command');
      if(this.pending.connection!==bridge.connectedAt || !bridge.connectedAt)throw Error('Editor connection changed');
      reply.result=await bridge.call(msg.method,msg.params,msg.timeout);
    } catch(e){reply.error=String(e);}
    if(!this.stopped)this.worker.postMessage(reply);
  }
  async call(params) {
    if(this.failure)throw this.failure;
    const id=randomUUID(), bridge=this.owner.bridge;
    try {
      return await new Promise((resolve,reject)=>{
        this.pending={id,resolve,reject,connection:bridge.connectedAt};
        this.worker.postMessage({type:'call',id,params,state:bridge.state,protocol:bridge.editorHello});
      });
    } finally {
      this.pending=null;
      if(this.retired)void this.dispose();
    }
  }
  async dispose() {
    this.retired=true;
    if(this.pending || this.stopped)return;
    this.stopped=true;
    if(this.worker)await this.worker.terminate();
    for(const dir of this.dirs) {
      try { rmSync(dir,{recursive:true,force:true,maxRetries:2}); }
      catch(e){console.error('Staging cleanup:',String(e));}
    }
  }
}

export class HotTools {
  constructor({root,core,onChange=()=>{}}) {
    this.roots=[resolve(root),resolve(core)];
    this.onChange=onChange;
    this.number=0;
    this.busy=false;
    this.error=null;
  }
  async start(script,port) {
    for(const root of this.roots) mkdirSync(join(root,'.hot'),{recursive:true});
    await this.reload();
    if(!this.active)throw Error(this.error || 'Sources changed during startup');
    const {Bridge}=await import(pathToFileURL(join(this.active.dirs[1],'src/server/bridge.js')).href);
    this.bridge=new Bridge(script,port);
    await this.bridge.start();
    if(this.bridge.listenError)throw Error(this.bridge.listenError);
    // Poll content, not mtimes. Handles atomic saves, renames and lost fs.watch events on Windows.
    this.timer=setInterval(()=>{
      if(this.building || this.closed)return;
      try {
        const hash=fingerprint(this.roots);
        if(hash!==this.seen){this.seen=hash;return;}
        if(hash!==this.attempted)void this.reload();
      } catch(e){this.error=String(e);}
    },350);
  }
  async reload() {
    if(this.building || this.closed)return;
    this.building=true;
    let candidate;
    try {
      const hash=fingerprint(this.roots);
      this.seen=this.attempted=hash;
      if(this.active?.hash===hash){this.error=null;return;}
      candidate=new Generation(this,hash);
      await candidate.build();
      if(this.closed || fingerprint(this.roots)!==hash){
        this.attempted=null;
        await candidate.dispose();
        return;
      }
      if(candidate.failure)throw candidate.failure;
      const stale=this.previous;
      this.previous=this.active;
      this.active=candidate;
      this.number++;
      this.error=null;
      console.error('[hot] ready',this.number,hash.slice(0,12),candidate.tools.length,'tools');
      if(stale)void stale.dispose();
      if(this.previous)this.onChange();
    } catch(e) {
      this.error=String(e).slice(0,1600);
      console.error('[hot] rejected',this.error);
      if(candidate && candidate!==this.active)await candidate.dispose();
    } finally {this.building=false;}
  }
  failed(generation,err) {
    if(this.previous===generation){this.previous=null;void generation.dispose();}
    if(this.active!==generation)return;
    this.error=String(err);
    this.active=this.previous;
    this.previous=null;
    void generation.dispose();
    this.onChange();
  }
  status() {
    return {pid:process.pid,generation:this.number,hash:this.active?.hash??null,building:this.building,
      busy:this.busy,editor:this.bridge?.state,connectedAt:this.bridge?.connectedAt,
      tools:this.active?.tools.length??0,lastError:this.error};
  }
  async call(params) {
    if(this.busy)throw Error('Another tool is running. Wait for completion.');
    if(!this.active)throw Error('No usable generation. '+this.error);
    this.busy=true;
    try {return await this.active.call(params);}
    finally {this.busy=false;}
  }
  async close() {
    this.closed=true;
    clearInterval(this.timer);
    await this.bridge?.stop();
    await Promise.all([this.active?.dispose(),this.previous?.dispose()]);
  }
}
