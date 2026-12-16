import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {exportSheet, probeExports, menuInfo} from '../src/server/tools/export-sheet.js';

const uuid = '1'.repeat(32);
function fixture(change = '', svg = '<svg><title>01 Test</title></svg>') {
  const calls: string[] = [];
  const call = async (method:string, params: Record<string,unknown> = {}) => {
    calls.push(method);
    const id = calls.length;
    if (method !== 'getSource') {
      if (method === 'doCommand') assert.deepEqual(params, {});
      return {id, ok:false, error:'Unsupported editor command'};
    }
    const head = {docType:'1', editorVersion:'6.5.61', uuid:change === 'switch' && id === 2 ? '2'.repeat(32) : uuid};
    if (params.type === 'svg') return {id, ok:true, result:svg};
    if (params.type === 'json') return {id, ok:true, result:{head,schlib:{}}};
    const shape = change === 'edit' && id === 4 ? ['changed'] : [];
    return {id,ok:true,result:JSON.stringify({head,shape})};
  };
  return {call,calls};
}

test('Sheet export reads only, confirms file hashes and never overwrites snapshots', async t => {
  const dir = mkdtempSync(join(tmpdir(),'std-export-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const editor = fixture();
  const result = await exportSheet(editor,dir,uuid);
  assert.deepEqual(editor.calls,Array(4).fill('getSource'));
  assert.equal(result.scope,'active-sheet');
  assert.equal(Object.keys(result.sha256).length,4);
  for (const [name,digest] of Object.entries(result.sha256))
    assert.equal(createHash('sha256').update(readFileSync(join(result.directory,name))).digest('hex'),digest);
  assert.notEqual((await exportSheet(editor,dir)).directory,result.directory);
});

test('Wrong UUID, tab changes, edits and missing SVG all stop before local publication', async t => {
  const dir = mkdtempSync(join(tmpdir(),'std-export-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  await assert.rejects(exportSheet(fixture(),dir,'0'.repeat(32)), /UUID mismatch/);
  await assert.rejects(exportSheet(fixture('switch'),dir), /UUID mismatch/);
  await assert.rejects(exportSheet(fixture('edit'),dir), /changed/);
  await assert.rejects(exportSheet(fixture('', 'error'),dir), /SVG/);
  assert.equal(existsSync(join(dir,'local')),false);
});

test('Probe checks the transport without a menu command or mouse fallback', async () => {
  const editor = fixture();
  const result = await probeExports(editor);
  assert.equal(result.project.accepted,false);
  assert.equal(result.dispatch.accepted,false);
  assert.equal(result.dispatch.reason,'Unsupported editor command');
  assert.equal(result.menuExecuted,false);
  assert.deepEqual(editor.calls,['getSource','getActiveProjectSchCompressStr','doCommand','getSource']);
});

test('Menu discovery guards the editor version and never dispatches the search string', async t => {
  const root = mkdtempSync(join(tmpdir(),'std-menu-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const editor = fixture();
  await assert.rejects(menuInfo(editor,root,'',0,10),/No offline index/);
  mkdirSync(join(root,'local'));
  const index = (version:string) => writeFileSync(join(root,'local','menu-index.json'),JSON.stringify({
    version, apis:['getSource'], entries:[{command:'file_save',route:'direct'}],
  }));
  index('6.5.61');
  const info = await menuInfo(editor,root,'SAVE',0,1);
  assert.equal(info.commandCount,1);
  assert.equal(info.apiCount,0);
  assert.equal(info.transport.dispatch.reason,'Unsupported editor command');
  assert.deepEqual(editor.calls,['getSource','getActiveProjectSchCompressStr','doCommand','getSource']);
  index('6.5.62');
  await assert.rejects(menuInfo(editor,root,'',0,1),/does not match/);
});
