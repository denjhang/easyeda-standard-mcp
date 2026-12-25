import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindModels,modelReport} from '../dist/models.js';
import {digest} from '../dist/symbol.js';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {cached,inventory} from '../dist/catalog3d.js';
const model='a'.repeat(32);
const group={nodeName:'g',layerid:'19',attrs:{uuid:model,title:'R0603',c_etype:'outline3D',c_origin:'1,2'},childNodes:[{nodeName:'polyline',attrs:{points:'0 0 2 4'}}]};
const pcb=s=>({head:{docType:'3'},shape:[s,'TRACK~1~2~VCC~0 1 0 2~gge1~0']});
const part=(ref,x,span)=>['LIB~'+x+'~2~package`R0603`~~~gge'+ref+'~1~foo~~0','TEXT~P~0~0~1~0~0~3~~1~'+ref,...[0,span].map((dx,i)=>'PAD~RECT~'+(x+dx)+'~2~1~1~1~VCC~'+(i+1)+'~0')].join('#@$');
const source=pcb(part('R1',0,2).replace('R0603`','R0603`3DModel`R0603`')+'#@$SVGNODE~'+JSON.stringify(group));
const plan={backupId:'0'.repeat(32),revision:digest(source),bindings:[{source:'R1',target:'R2',model}]};
test('offline inventory excludes altered models and rejects invalid paths',t=>{
 const root=mkdtempSync(join(tmpdir(),'catalog-test-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const name='C123-abcdef',dir=join(root,name),footprint='f'.repeat(32);
 mkdirSync(dir);
 const files={};
 const fp={head:{docType:'4',uuid:footprint,c_para:{'3DModel':'R0603'}},shape:['SVGNODE~'+JSON.stringify(group)]};
 for(const [file,body] of Object.entries({'footprint.json':JSON.stringify(fp),'model-0.obj':'v 0 0 0'})){
  files[file]={sha256:createHash('sha256').update(body).digest('hex')};
  writeFileSync(join(dir,file),body);
 }
 writeFileSync(join(dir,'manifest.json'),JSON.stringify({id:'C123',footprint,models:[{uuid:model,title:'R0603'}],files}));
 assert.deepEqual(inventory(root).map(x=>x.cache),[name]);
 assert.throws(()=>cached(root,'../'+name));
 writeFileSync(join(dir,'model-0.obj'),'changed');
 assert.throws(()=>cached(root,name),/Changed library file/);
 assert.deepEqual(inventory(root),[]);
});
test('translated model preserves all existing footprint properties and board primitives',()=>{
 const board=pcb(part('R2',10,2));
 const {result}=bindModels(board,source,plan);
 assert.equal(modelReport(result)[0].models[0].origin,'11,2');
 assert.equal(result.shape[0].split('#@$SVGNODE')[0].replace('3DModel`R0603`',''),board.shape[0]);
 assert.equal(result.shape[1],board.shape[1]);
 assert.throws(()=>bindModels(result,source,plan),/already bound/);
 assert.throws(()=>bindModels(pcb(part('R2',10,3)),source,plan),/spacing/);
 assert.throws(()=>bindModels(board,source,{...plan,revision:'0'.repeat(64)}),/revision/);
 assert.throws(()=>bindModels(board,source,{...plan,bindings:[...plan.bindings,...plan.bindings]}),/duplicate/);
});
