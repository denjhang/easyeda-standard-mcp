import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerNative} from '../src/server/tools/native.js';

test('Save previews and clean checks never write, a dirty project is backed up first',async t=>{
  const root=mkdtempSync(join(tmpdir(),'std-save-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id='a'.repeat(32);
  let dirty=true, writes=0;
  const mock={call:async(method:string,q:Record<string,unknown>={})=>{
    const page={uuid:id,selected:true,dirty,title:'01 Test'};
    const project={uuid:'project',active:true,dirty,pages:[page]};
    const reply=(result:unknown)=>({id:1,ok:true,result});
    if(method==='getSource')return reply({head:{uuid:id}});
    if(q.action==='tabs')return reply({projects:[project]});
    if(q.action==='project')return reply(project);
    if(q.action==='save'){writes++;dirty=false;return reply({submitted:true});}
    throw Error('Unexpected action');
  }};
  const handlers=new Map();
  registerNative({registerTool:(name:string,_config:unknown,fn:unknown)=>handlers.set(name,fn)} as any,mock,root);
  const save=async(apply:boolean,expectDocument=id)=>JSON.parse((await handlers.get('lceda_save')({apply,expectDocument})).content[0].text);
  await assert.rejects(save(true,'b'.repeat(32)),/Expected active/);
  assert.equal((await save(false)).dirty,true);
  assert.equal(writes,0);
  const result=await save(true);
  assert.equal(result.editorClean,true);
  assert.equal(result.cloudSaveConfirmed,false);
  assert.equal(JSON.parse(readFileSync(result.backup.path,'utf8')).dirty,true);
  assert.equal((await save(true)).submitted,false);
  assert.equal(writes,1);
});
