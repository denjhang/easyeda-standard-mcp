import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, mkdtempSync, rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {registerLibrary} from '../dist/library.js'
import {inspectPart} from '../dist/assets.js'
test('Catalog assets verify code, footprint identity and physical pads',()=>{
  const pkg='b'.repeat(32)
  const data={uuid:'a'.repeat(32),docType:'2',lcsc:{number:'C123'},dataStr:{
    head:{puuid:pkg,c_para:{'Manufacturer Part':'EXAMPLE'}},shape:['P~show~0~1~0~0^^0~0^^path^^1~0~0~0~B']},
    packageDetail:{uuid:pkg,docType:'4',dataStr:{shape:['PAD~RECT~0~0~2~2~1~~1']}}}
  assert.equal(inspectPart(data,'C123').pinNumbersMatch,true)
  assert.throws(()=>inspectPart(data,'C124'),/LCSC/)
  data.packageDetail.dataStr.shape[0]='PAD~RECT~0~0~2~2~1~~3'
  assert.deepEqual(inspectPart(data,'C123').missingPads,['1'])
  data.packageDetail.uuid='c'.repeat(32)
  assert.throws(()=>inspectPart(data,'C123'),/identity/)
})
import {describe,isComponent,translate,fromCatalog} from '../dist/symbol.js'
// Minimal synthetic Standard-format symbol. No editor snapshots are required.
const template=[
  ['LIB',640,-605,'package'+String.fromCharCode(96)+'R0603'+String.fromCharCode(96)+'spiceSymbolName'+String.fromCharCode(96)+'R_0603_EU','','0','gge100','1'.repeat(32),'2'.repeat(32),0,'','yes','yes'].join('~'),
  'T~P~640~-630~0~#000080~Arial~~~~~comment~1R10~1~start~gge101~0',
  'T~N~640~-620~0~#000080~Arial~~~~~comment~750r~1~start~gge102~0',
  ...[620,660].map((x,i)=>'P~show~0~'+(i+1)+'~'+x+'~-605~0~gge10'+(3+i)+'~0^^'+x+'~-605^^M '+x+' -605 h 10~#800^^1~'+x+'~-605~0~'+(i+1)+'^^1~'+x+'~-605~0~'+(i+1)+'^^0~'+x+'~-605^^0~')
].join('#@$')
const source={head:{uuid:'f'.repeat(32),docType:'1'},shape:['LIB~0~-806~~~~frame_lib_1~',template]}
test('Translate library component, preserve pin number and library links',()=>{
  const a=describe(template)
  const b=describe(translate(template,250,-180,'R99','10k'))
  assert.equal(b.value,'10k')
  assert.equal(b.ref,'R99')
  assert.ok(a.symbol && b.symbol===a.symbol && b.footprint===a.footprint)
  assert.deepEqual(b.pins,a.pins.map(p=>({...p,x:p.x-a.x+250,y:p.y-a.y-180})))
  assert.throws(()=>translate(template,200,200,'R1','bad~name'),/Invalid symbol/)
  assert.throws(()=>fromCatalog({docType:'2',dataStr:{head:{c_para:{}},shape:[]}},'C123'),/mismatched/)
})
test('Search / read / open check / guarded preview / backed-up placement',async t=>{
  const tmp=mkdtempSync(join(tmpdir(),'lceda-parts-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const all=new Map()
  let doc=structuredClone(source),writes=0
  registerLibrary({registerTool:(name,_,fn)=>all.set(name,fn)},{
    isConnected:()=>true,backupDir:pathToFileURL(tmp+'/'),
    callEditor:async (method,params)=>{
      if(method==='getSource')return JSON.stringify(doc)
      assert.equal(method,'applySource')
      assert.equal(params.createNew,false)
      doc=JSON.parse(params.source)
      writes++
    }
  })
  const call=async (name,opts={})=>JSON.parse((await all.get('lceda_'+name)(opts)).content[0].text)
  const found=await call('search_parts',{keyword:'R_0603_EU',limit:10,page:1})
  assert.ok(found.items.length)
  const id=found.items[0].id
  const part=await call('read_part',{id})
  assert.equal(part.pins.length,2)
  assert.equal((await call('inspect_sheet')).frames,1)
  assert.equal((await call('open_schematic',{uuid:doc.head.uuid})).opened,true)
  assert.equal((await call('open_schematic',{uuid:'a'.repeat(32)})).navigationRequired,true)
  const place={id,x:450,y:-150,ref:'R99'}
  await assert.rejects(call('place_part',{...place,ref:'1R10'}),/Duplicate/)
  await assert.rejects(call('place_part',{...place,x:640,y:-605}),/Component/)
  const preview=await call('place_part',place)
  const apply={...place,apply:true,expectDocument:preview.uuid,expectedHash:preview.hash}
  await assert.rejects(call('place_part',{...apply,expectedHash:'stale'}),/Preview changed/)
  await assert.rejects(call('place_part',{...apply,expectDocument:'a'.repeat(32)}),/Preview changed/)
  assert.equal(writes,0)
  const result=await call('place_part',apply)
  assert.equal(result.verified,true)
  assert.equal(writes,1)
  assert.equal(readdirSync(tmp).length,1)
  assert.deepEqual(JSON.parse(readFileSync(result.backup)),source)
  assert.deepEqual(doc.shape.slice(0,-1),source.shape)
  assert.equal((await call('inspect_sheet')).parts,2)
})
