import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectPcb,drawPcb,placePcb,registerPcb,layoutPcb,sameBoardShapes,reframePcb,editPcbSilk} from '../dist/pcb.js';
import {addArtwork,addSilk} from '../dist/silk.js';
import {trimSilkArtifact,alignExistingSilk,pourPcb} from '../dist/pcb.js';
import {studySchema,study} from '../dist/study.js';
const part=(r,x)=>'LIB~'+x+'~40~package\`R0603\`~~~gge'+r+'~1~id~~0#@$TEXT~P~'+x+'~38~0.6~0~~3~~4.5~'+r+'~M '+x+' 38 L '+x+' 39~~~#@$PAD~RECT~'+x+'~40~3~3~1~/SS0~1~0~~0~g'+r+'~0~~Y~0~0~0.4~'+x+',40';
const board={head:{docType:'3'},shape:['TRACK~1~10~~0 0 100 0 100 80 0 80 0 0~gge10~0',part('R1',10),part('R2',90)]};
import {exportDsn} from '../dist/specctra.js';
const m=inspectPcb(board);
test('offline DSN preserves named net, dimensions and layer rules',()=>{
 const {spec}=exportDsn(m,{});
 assert.ok(spec.includes('(net "/SS0" (pins R1-1 R2-1))'));
 assert.ok(spec.includes('(boundary (rect pcb 0 0 25400 20320))'));
 assert.ok(spec.includes('(shape (circle B.Cu 660))'));
 assert.throws(()=>exportDsn(m,{power:['unknown']}),/power rule/);
});
test('hand lettering is one top graphic and cannot touch existing pads, graphics or board edge',()=>{
 const spec={contours:[[[5,5],[7,5],[7,7]],[[10,5],[11,5],[11,6]]]};
 const {result,extra}=addArtwork(board,m,spec);
 assert.equal(extra.length,1);
 assert.deepEqual(result.shape.slice(0,-1),board.shape);
 const n=JSON.parse(extra[0].slice(8));
 assert.equal(n.layerid,'3');
 assert.equal(n.attrs.d.split('M').length,3);
 assert.throws(()=>addArtwork(result,inspectPcb(result),spec),/proximity/);
 assert.throws(()=>addArtwork(board,m,{contours:[[[0,0],[7,5],[7,7]]]}),/edge/);
 assert.throws(()=>addArtwork(board,m,{contours:[[[2,10],[3,10],[3,11]]]}),/proximity/);
 assert.throws(()=>addArtwork(board,m,{...spec,layer:1}));
});
test('copper areas use the converted net, keep all existing shapes and start without cached geometry',()=>{
 const src={...board,shape:board.shape.map(s=>s.replace('~1~/SS0~','~11~GND~'))};
 const hash=inspectPcb(src).digest;
 const spec={net:'GND',layers:[1,2],insetMM:.508,clearanceMM:.254};
 const {result,extra}=pourPcb(src,hash,spec);
 assert.deepEqual(result.shape.slice(0,-2),src.shape);
 const [a,b]=extra.map(s=>s.split('~'));
 assert.deepEqual(a.slice(0,7),['COPPERAREA','1','1','GND','M 2 2 L 98 2 L 98 78 L 2 78 Z','1','solid']);
 assert.equal(b[2],'2');assert.notEqual(a[7],b[7]);assert.equal(a[7],b[12]);
 for(const row of [a,b])assert.deepEqual(row.slice(8,11),['spoke','none','[[]]']);
 assert.throws(()=>pourPcb(src,hash,{...spec,clearanceMM:.15}),/clearance/);
 assert.throws(()=>pourPcb(src,hash,{...spec,net:'unassigned'}),/pad/);
 assert.throws(()=>pourPcb(result,inspectPcb(result).digest,spec),/Existing/);
 assert.throws(()=>pourPcb(src,hash,{...spec,layers:[2,2]}),/duplicate/);
 assert.throws(()=>pourPcb(src,'old',spec),/changed/);
});
test('placement retains independent silk and can restore an upside-down reference',()=>{
 const art='SVGNODE~'+JSON.stringify({nodeName:'path',layerid:'3',attrs:{layerid:'3',d:'M 1 1 L 2 2'}});
 const label='TEXT~L~10~10~0.6~0~0~3~~4.5~TEST~M 10 10 L 12 12~~gge5~~0~';
 const d={...board,shape:[board.shape[0],board.shape[1].replace('~0.6~0~~3','~0.6~180~~3'),board.shape[2],label,art]};
 const move=b=>placePcb(b,inspectPcb(b).digest,[{ref:'R2',at:[20.32,10.16]}]).result;
 const result=alignExistingSilk(move(d),{ids:[],refs:[{ref:'R1',offset:[3,0]}]}).result;
 assert.deepEqual(result.shape.slice(-2),[label,art]);
 assert.equal(result.shape[1].split('#@$')[1].split('~')[5],'0');
 assert.equal(inspectPcb(result).pads[1].x,80);
 assert.throws(()=>move({...d,shape:[...d.shape,label.replace('~3~~','~1~~')]}),/Placement/);
});
test('remove only an isolated standalone silk hairline with preserved artwork',()=>{
 const mark=(d,other={})=>'SVGNODE~'+JSON.stringify({gId:'gge1',layerid:'3',nodeName:'path',attrs:{id:'gge1',layerid:'3',stroke:'none',d,...other}});
 const line='M 1 1 L 50 1 L 1 1.02 ',art='M 8 6 C 20 6 20 30 8 6 M 25 9 L 26 10 L 25 9';
 const run=(v,index=0)=>trimSilkArtifact({...board,shape:[...board.shape,v]},{id:'gge1',index});
 assert.deepEqual(run(mark(line+art)).result.shape,[...board.shape,mark(art)]);
 assert.throws(()=>run(mark(line+art),1));
 assert.throws(()=>run(mark(line+art,{locked:true})));
 assert.throws(()=>run(mark('M 2 8 L 90 8 '+art)));
 assert.throws(()=>run(mark(line.trim())));
});
test('bottom passive keeps its network and moves silk, paste, pad and marking correctly',()=>{
 const smd=part('R1',10).replace('PAD~RECT~10~40~3~3','PAD~RECT~12~40~3~4')+
  '#@$SOLIDREGION~5~~M 11 38 L 13 38 L 13 42 Z~solid~gge1~~~~0#@$CIRCLE~9~40~0.1~0.2~101~gge2~0';
 const d={...board,shape:[board.shape[0],smd]};
 const p=placePcb(d,inspectPcb(d).digest,[{ref:'R1',at:[5.08,10.16],flip:true,label:[3,0]}]).result;
 const [pad]=inspectPcb(p).pads;
 assert.equal(pad.layer,2);assert.equal(pad.x,18);assert.equal(pad.net,'/SS0');
 assert.ok(p.shape[1].includes('SOLIDREGION~6~~M 19 38 L 17 38 L 17 42 Z'));
 assert.ok(p.shape[1].includes('CIRCLE~21~40~0.1~0.2~101'));
 assert.ok(p.shape[1].includes('~1~4~~4.5~R1'));
});
test('moving an existing reference only changes the requested text, never pads',()=>{
 const labels=[{text:'BANK',at:[13,4]}],refs=[{ref:'R1',offset:[4,0]}];
 const updated=editPcbSilk(board,{labels,refs}).result;
 assert.deepEqual(inspectPcb(updated).pads,m.pads);
 assert.equal(updated.shape[2],board.shape[2]);
 assert.notEqual(updated.shape[1],board.shape[1]);
 assert.throws(()=>editPcbSilk(board,{labels,refs:[...refs,...refs]}),/Duplicate/);
 assert.throws(()=>editPcbSilk(board,{labels,refs:[{ref:'X1',offset:[0,0]}]}),/Unknown/);
});
test('route study uses only the converted pad set and leaves the document untouched',()=>{
 const layout=[{ref:'R1',x:2.54,y:10.16},{ref:'R2',x:22.86,y:10.16}];
 const result=study(m,studySchema.parse({layout}));
 assert.equal(result.routed,1);assert.equal(result.vias.length,0);
 assert.equal(result.segments[0].net,'/SS0');assert.equal(result.pads.length,2);
 assert.equal(inspectPcb(board).digest,m.digest);
 assert.throws(()=>study(m,studySchema.parse({layout:[layout[0],layout[0]]})),/pose/);
 assert.throws(()=>study(m,studySchema.parse({layout:[layout[0],{ref:'EXTRA',x:5,y:10}]})),/Unknown/);
});
const route={kind:'route',layer:1,net:'/SS0',width:.254,points:[[2.54,10.16],[22.86,10.16]]};
const hole={kind:'hole',at:[5.08,5.08],drill:1.2};
const via={kind:'via',at:[7.62,10.16],net:'/SS0',diameter:.7,drill:.32};
const draw=ops=>drawPcb(board,m.digest,ops);
test('reframe clears only verified routing and preserves every converted part and legend',()=>{
 const th={...board,shape:board.shape.map(s=>s.replace('~3~3~1~/SS0','~3~3~11~/SS0'))};
 const copper=drawPcb(th,inspectPcb(th).digest,[route,{...route,layer:2},via]).result;
 const d=addSilk(copper,inspectPcb(copper),[{text:'SD',at:[10,4]}]).result;
 const old=inspectPcb(d),replace={id:old.silk[0].id,text:'SD'};
 const spec={widthMM:21,heightMM:15,clearRoutes:true,moves:[{ref:'R1',at:[3,8]},{ref:'R2',at:[16,8]}],labels:[{text:'SD',at:[7,3],replace}]};
 const after=inspectPcb(reframePcb(d,old.digest,spec).result);
 assert.equal(after.bounds.widthMM,21);
 assert.equal(after.bounds.heightMM,15);
 assert.equal(after.features.length,0);
 assert.equal(after.parts.length,2);
 assert.equal(after.silk[0].id,replace.id);
 assert.deepEqual(after.nets,old.nets);
 assert.equal(inspectPcb(d).digest,old.digest);
 for(const patch of [{clearRoutes:false},{moves:spec.moves.slice(1)},{labels:undefined},{labels:[{...spec.labels[0],text:'CLK'}]}])
  assert.throws(()=>reframePcb(d,old.digest,{...spec,...patch}));
 assert.throws(()=>reframePcb(d,'stale',spec));
 for(const item of ['TRACK~1~1~/SS0~2 3 4 5~ggelocked~1','HOLE~30~40~2~ggekeep~0']){
  const extended={...d,shape:[...d.shape,item]};
  assert.throws(()=>reframePcb(extended,inspectPcb(extended).digest,spec),/locked/);
 }
});
test('editable silk uses guarded anchors and preserves copper and components',()=>{
 const label={text:'!SS0',at:[0,-4],cw:90,anchor:{ref:'R1',pin:'1',net:'/SS0'}};
 const {result,extra}=addSilk(board,m,[label]);
 const after=inspectPcb(result);
 assert.equal(after.content,m.content);
 assert.equal(after.silk[0].rotation,270);
 assert.equal(after.silk[0].text,'!SS0');
 assert.deepEqual(result.shape.slice(0,board.shape.length),board.shape);
 assert.throws(()=>addSilk(board,m,[{...label,anchor:{...label.anchor,net:'WRONG'}}]),/mismatch/);
 assert.throws(()=>addSilk(board,m,[{...label,at:[0,0]}]),/proximity/);
 assert.throws(()=>addSilk(board,m,[label,label]),/proximity/);
 assert.throws(()=>addSilk(board,m,[{...label,text:'A~B'}]));
 const replacement={...label,text:'CLK',replace:{id:after.silk[0].id,text:'!SS0'}};
 assert.equal(inspectPcb(addSilk(result,after,[replacement]).result).silk.length,1);
 assert.throws(()=>addSilk(result,after,[{...replacement,replace:{...replacement.replace,text:'BAD'}}]),/Wrong/);
 const rounded=extra[0].split('~');
 rounded[2]=Number(rounded[2]).toFixed(3);
 const actual=[...board.shape,rounded.join('~')].reverse();
 assert.ok(sameBoardShapes(result.shape,actual));
 assert.ok(!sameBoardShapes(result.shape,actual.map(t=>t.replace('!SS0','!SS1'))));
 assert.ok(!sameBoardShapes(result.shape,actual.map(t=>t.replace('/SS0','/SS1'))));
 assert.ok(!sameBoardShapes(result.shape,actual.map(t=>t.replace('PAD~RECT~10','PAD~RECT~11'))));
});
test('whole layout checks every pin group including power and supports a mirrored header',()=>{
 const d={...board,shape:board.shape.map(s=>s.replace('~3~3~1~/SS0','~3~3~11~/SS0'))};
 const moves=[{ref:'R1',at:[2.54,10.16],flip:true},{ref:'R2',at:[22.86,10.16],cw:90}];
 const run=operations=>layoutPcb(d,inspectPcb(d).digest,{moves,operations});
 assert.throws(()=>run([hole]),/Unconnected/);
 const placed=inspectPcb(run([route]).result);
 assert.equal(placed.parts[0].side,'2');assert.equal(placed.parts[1].rotation,270);
 assert.equal(placed.pads.length,2);
});
test('existing component translation, frozen connectivity and revision check',()=>{
 const p=placePcb(board,m.digest,[{ref:'R1',at:[5.08,7.62]}]);
 const result=inspectPcb(p.result);
 assert.equal(result.parts.length,2);
 assert.equal(result.pads[0].x,20);assert.equal(result.pads[0].net,'/SS0');
 assert.throws(()=>placePcb(board,m.digest,[{ref:'R9',at:[4,4]}]),/Unknown reference/);
 assert.throws(()=>placePcb(board,'stale',[{ref:'R1',at:[4,4]}]),/changed/);
 assert.throws(()=>placePcb(board,m.digest,[{ref:'R1',at:[22.86,10.16]}]),/proximity/);
 assert.throws(()=>inspectPcb({...board,head:{docType:1}}),/PCB/);
});
test('only existing nets, attached vias and mechanical holes, no new pads or LIB',()=>{
 const via2={...via,at:[17.78,10.16]};
 const batch=[{...route,points:[route.points[0],via.at]},via,{...route,layer:2,points:[via.at,via2.at]},via2,{...route,points:[via2.at,route.points[1]]},hole];
 const p=draw(batch);
 assert.equal(inspectPcb(p.result).content,m.content);
 assert.deepEqual(p.extra.map(x=>x.split('~')[0]),['TRACK','VIA','TRACK','VIA','TRACK','HOLE']);
 assert.equal(p.extra[5].split('~')[3],'2.362205');
 for(const kind of ['pad','lib','text','outline','copper','graphic'])assert.throws(()=>draw([{...hole,kind}]));
 assert.throws(()=>draw([{...hole,net:'VCC'}]));
 assert.throws(()=>draw([via]),/both layers/);
 assert.throws(()=>draw([{...route,net:'extra'}]),/net/);
 assert.throws(()=>draw([{...route,points:[[2.54,10.16],[12,10.16]]}]),/endpoints/);
 assert.throws(()=>draw([{...hole,at:[0,0]}]),/edge/);
 assert.throws(()=>draw([{...hole,at:route.points[0]}]),/Clearance/);
});
test('0.3.0 protects active PCB, revision and target; no mutation calls',async()=>{
 const calls=[],tools={};let current=board;
 const editor={async callEditor(cmd,opt){
  calls.push([cmd,opt.action]);
  if(cmd==='getSource')return current;
  if(opt.action==='selection')return {title:'Test'};
  if(opt.action==='capabilities')return {version:'0.3.0',operations:['tabs','selection']};
  throw Error('No write expected');
 }};
 registerPcb({registerTool(name,def,handler){tools[name]=async args=>JSON.parse((await handler(def.inputSchema.parse(args))).content[0].text)}},editor);
 const a={title:'Test',expected:m.digest};
 const p=await tools.lceda_pcb_draw({...a,operations:[route]});
 assert.equal(p.added,1);assert.equal(p.submitted,false);
 const confirm={...a,previewToken:p.previewToken,apply:true};
 assert.equal((await tools.lceda_pcb_apply(confirm)).submitted,false);
 current={...board,shape:[...board.shape,'HOLE~2~2~1~g0~0']};
 await assert.rejects(tools.lceda_pcb_apply(confirm),/changed/);
 assert.ok(calls.every(([c,t])=>c==='getSource'||['selection','capabilities'].includes(t)));
});
