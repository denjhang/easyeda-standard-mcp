import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditSheet} from '../src/server/model/sheet-audit.js';
import {buildNetlist} from '../src/server/model/nets.js';
import {registerExports} from '../src/server/tools/export-sheet.js';

const pin = 'LIB~0~0~~~~id#@$T~P~a~b~c~d~e~f~g~h~i~j~U1#@$P~show~0~3~0~0^^0~0^^M 0 0 h 20^^a^^1~0~0~0~7';
const flag = (name:string) => 'F~port~10~10^^0~0^^'+name+'~blue';
const cross = 'O~0~0~id~M -4 -4 L 4 4 M 4 -4 L -4 4~#33cc33~0';
const dot = 'J~0~0~2.5~#CC0000~j~0';
const wire = 'W~-10 0 0 0 10 0';

test('Only count branches, review unmatched wire ends and interior taps',()=>{
  const ends = ['F~port^^-10~0^^X','F~port^^10~0^^X'];
  assert.equal(auditSheet([...ends,wire]).total,0);
  assert.equal(auditSheet([...ends,wire,pin,dot]).total,0);
  const missing = auditSheet([...ends,wire,pin]);
  assert.deepEqual(missing.counts,{missingJunction:1});
  assert.deepEqual(missing.issues[0].pins,['U1-7']);
  assert.equal(auditSheet([wire,pin,dot,dot]).counts.duplicateJunction,1);
  assert.equal(auditSheet(['W~-10 0 10 0',pin]).counts.unsplitTap,1);
  assert.deepEqual(auditSheet(['W~-10 0 10 0','W~0 -10 0 10']).counts,{openWire:4});
  assert.equal(auditSheet(['W~0 0 10']).counts.unparsedRecord,1);
});

test('Validate NC against actual pin anchor, both strokes, and other connections',()=>{
  assert.equal(auditSheet([pin,cross]).total,0);
  assert.equal(auditSheet([pin]).counts.barePin,1);
  assert.equal(auditSheet([pin,cross.replace('L 4 4','L 4 2')]).counts.reviewCrossStyle,1);
  for (const shapes of [[cross],[pin,cross,cross],[pin,cross,flag('D0')],[pin,cross,wire]])
    assert.equal(auditSheet(shapes).counts.invalidNC,1);
  const brief = auditSheet([pin,flag('D0'),flag('D1'),wire],1);
  assert.equal(brief.counts.conflictingLabels,1);
  assert.equal(brief.issues.length,1);
  assert.ok(brief.truncated);
});

test('Overlapping flags preserve both names in the derived netlist',()=>{
  const f = (x:number,name:string) => ({pinDot:{x,y:0},mark:{netFlagString:name}});
  const {diagnostics,nets} = buildNetlist({netflag:{a:f(0,'A'),b:f(0,'B'),c:f(9,'A'),d:f(8,'B')}});
  assert.deepEqual(diagnostics.nameConflicts,['A | B']);
  assert.equal(nets.length,1);
});

test('Check reads only the expected active schematic',async()=>{
  const handlers = new Map();
  const id='a'.repeat(32);
  registerExports({registerTool:(n:string,_spec:unknown,fn:unknown)=>handlers.set(n,fn)} as any,
    {call:async(method,params)=>{
      assert.equal(method,'getSource');
      assert.deepEqual(params,{type:'compress'});
      return {id:1,ok:true,result:{head:{uuid:id,docType:1},shape:[pin]}};
    }},'');
  const run=handlers.get('lceda_check_sheet_wiring');
  await assert.rejects(run({expectDocument:'b'.repeat(32)}),/UUID mismatch/);
  assert.equal(JSON.parse((await run({expectDocument:id})).content[0].text).counts.barePin,1);
});
