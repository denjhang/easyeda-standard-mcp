// Offline only. Run after a build to index verified MCP parts and native model downloads.
import {readdirSync,readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {inventory,cached} from './dist/catalog3d.js'
const dir=fileURLToPath(new URL('local/',import.meta.url)),root=join(dir,'parts'),meshes=join(dir,'meshes')
mkdirSync(dir,{recursive:true})
const list=[],raw={},index={}
function add(info,obj){
 const key=createHash('sha256').update(obj).digest('hex')
 raw[key]??=obj.toString('base64')
 list.push({...info,key})
}
for (const info of inventory(root)){
 const {obj,manifest:m}=cached(root,info.cache)
 index[info.part]={...info,files:m.files}
 add({...info,name:m.model},obj)
}
if(existsSync(meshes))for(const folder of readdirSync(meshes)){
 if(!/^[a-f0-9]{32}-[\w-]{6}$/.test(folder))continue
 const d=join(meshes,folder),m=JSON.parse(readFileSync(join(d,'manifest.json')))
 const obj=readFileSync(join(d,'model-0.obj'))
 if(createHash('sha256').update(obj).digest('hex')!==m.sha256)throw Error('Mesh hash mismatch')
 add({...m,part:'3D',cache:folder,title:m.title||m.model},obj)
}
const assemblies=join(dir,'assemblies')
if(existsSync(assemblies))for(const project of readdirSync(assemblies)){
 const manifest=join(assemblies,project,'index.json')
 if(!existsSync(manifest))continue
 for(const row of JSON.parse(readFileSync(manifest))){
  if(!/^[A-Za-z0-9_.-]+$/.test(row.ref))throw Error('Invalid assembly reference')
  const data=readFileSync(join(assemblies,project,row.ref+'.json'))
  if(createHash('sha256').update(data).digest('hex')!==row.sha256)throw Error('Changed assembly '+row.ref)
  const {ref,object,model,modelTitle,rotation,zMM,symbol,footprint}=JSON.parse(data)
  if(!object)continue
  const entry=list.find(t=>t.cache===object.split('/')[1]&&t.model===model)
  if(!entry)throw Error('Missing model '+ref)
  if(entry.title===model&&modelTitle)entry.title=modelTitle
  ;(entry.uses??=[]).push({project,ref,zMM,rotation,symbol,footprint})
 }
}
const j=x=>JSON.stringify(x).replaceAll('<','\\u003c')
writeFileSync(join(dir,'model-index.json'),JSON.stringify({parts:index,items:list},null,2))
const page='<!doctype html><meta charset="utf-8"><title>立创标准版 · 本地 3D 库</title><style>body{margin:0;background:#0b1926;color:#daf2f6;font:15px system-ui;display:grid;grid-template-columns:300px 1fr;height:100vh}aside,main{padding:20px;overflow:auto}aside{background:#102638}h2{margin:4px 0 16px}input,button{font:inherit;background:#163548;border:1px solid #386277;border-radius:7px;padding:9px;color:inherit}button{cursor:pointer}input{width:91%}#items button{display:block;width:100%;text-align:left;overflow-wrap:anywhere;margin-top:7px;font-size:12px}button:hover,button.active{background:#136858}canvas{width:100%;height:62vh;touch-action:none;cursor:grab}pre{white-space:pre-wrap;color:#9bded0;font-size:13px}</style><aside><h2>本地器件与模型</h2><input id="q" placeholder="料号、脚数、封装或 UUID"><div id="items"></div></aside><main><h2 id="name"></h2><button id="topview">顶视</button> <button id="angle">斜视</button> <button id="side">侧视</button> <button id="bottom">底视</button>　拖动旋转 · 滚轮缩放<canvas id="view"></canvas><pre id="meta"></pre></main><script>const list='+j(list)+',raw='+j(raw)+';('+viewer.toString()+')()</script>'
writeFileSync(join(dir,'model-library.html'),page)
console.log('Models',list.length,'unique meshes',Object.keys(raw).length)
function viewer(){
 const el=id=>document.getElementById(id)
 const cv=el('view'),ctx=cv.getContext('2d')
 let v=[],faces=[],colors=[],spin=.12,tilt=.68,zoom=1,diam=1,active
 function choose(item,button){
  active?.classList.remove('active');active=button;button.classList.add('active')
  el('name').textContent=item.part+'   '+item.title
  const mats=new Map();let mat,cur
  v=[];faces=[];colors=[]
  for(const line of atob(raw[item.key]).split('\n')){
   const [tag,...args]=line.trim().split(/\s+/)
   if(tag==='v')v.push(args.slice(0,3).map(Number))
   if(tag==='newmtl')mat=args[0]
   if(tag==='Kd')mats.set(mat,args.map(c=>+c*255))
   if(tag==='usemtl')cur=mats.get(args[0])
   if(tag==='f'){
    const a=args.map(p=>parseInt(p)-1)
    for(let i=2;i<a.length;i++){faces.push([a[0],a[i-1],a[i]]);colors.push(cur||[170,170,170])}
   }
  }
  const min=[Infinity,Infinity,Infinity],max=min.map(x=>-x)
  for(const p of v)p.forEach((x,j)=>{min[j]=Math.min(min[j],x);max[j]=Math.max(max[j],x)})
  const size=max.map((x,i)=>x-min[i]);diam=Math.hypot(...size)
  for(const p of v)p.forEach((x,j)=>p[j]=x-(max[j]+min[j])/2)
  el('meta').textContent='模型包围盒   '+size.map(x=>x.toFixed(2)).join(' × ')+' mm     '+(item.pins?item.pins+' 脚':'仅模型')+'\n模型   '+item.model+'\n符号   '+(item.symbol||'—')+'\n封装   '+(item.footprint||'—')+'\n缓存   '+item.cache
  for(const u of item.uses||[])el('meta').textContent+='\n装配实例   '+u.project+' / '+u.ref+'    Z '+u.zMM+' mm    旋转 '+u.rotation+'°'
  zoom=1;draw()
 }
 function draw(){
  if(!v.length)return
  const w=cv.width=cv.clientWidth*devicePixelRatio,h=cv.height=cv.clientHeight*devicePixelRatio,k=.92*Math.min(w,h*1.45)*zoom/diam
  const a=Math.cos(spin),b=Math.sin(spin),c=Math.cos(tilt),s=Math.sin(tilt)
  const p=v.map(([x,y,z])=>[w/2+k*(x*a-y*b),h/2-k*((x*b+y*a)*c+z*s),k*(z*c-(x*b+y*a)*s)])
  const order=faces.map(([i,j,l],n)=>[p[i][2]+p[j][2]+p[l][2],n]).sort((x,y)=>x[0]-y[0])
  for(const [,i] of order){
   let [x,y,z]=faces[i].map(j=>p[j])
   const u=y.map((d,t)=>d-x[t]),r=z.map((d,t)=>d-x[t])
   const A=u[1]*r[2]-r[1]*u[2],B=u[2]*r[0]-r[2]*u[0],C=u[0]*r[1]-r[0]*u[1]
   const shade=.45+.6*Math.abs(.31*A+.43*B+.84*C)/(Math.hypot(A,B,C)||1)
   ctx.fillStyle=ctx.strokeStyle='rgb('+colors[i].map(j=>Math.round(8+j*shade)).join(',')+')'
   ctx.beginPath();ctx.moveTo(...x.slice(0,2));ctx.lineTo(...y.slice(0,2));ctx.lineTo(...z.slice(0,2));ctx.closePath();ctx.fill();ctx.lineWidth=.5;ctx.stroke()
  }
 }
 function filter(){
  const query=el('q').value.trim().toLowerCase()
  const exact=list.filter(item=>item.part.toLowerCase()===query||item.uses?.some(u=>u.ref.toLowerCase()===query))
  const results=exact.length?exact:list.filter(item=>[item.name,item.title,item.part,item.pins,item.model,item.footprint,item.symbol,...(item.uses||[]).flatMap(u=>[u.project,u.ref,u.symbol,u.footprint])].join(' ').toLowerCase().includes(query))
  el('items').replaceChildren()
  for(const item of results){const btn=document.createElement('button');btn.textContent=item.part+' · '+item.title;btn.onclick=()=>choose(item,btn);el('items').append(btn)}
  if(results.length)el('items').firstChild.click()
  else{el('name').textContent='没有匹配的本地模型';v=[];cv.width=cv.width;el('meta').textContent=''}
 }
 el('q').oninput=filter
 for(const [id,t] of Object.entries({topview:0,angle:.72,side:Math.PI/2,bottom:Math.PI}))el(id).onclick=()=>{spin=0;tilt=t;draw()}
 cv.onpointerdown=e=>cv.setPointerCapture(e.pointerId)
 cv.onpointermove=e=>{if(cv.hasPointerCapture(e.pointerId)){spin+=e.movementX*.012;tilt+=e.movementY*.012;draw()}}
 cv.onwheel=e=>{e.preventDefault();zoom=Math.max(.25,Math.min(5,zoom*Math.exp(-e.deltaY*.001)));draw()}
 window.onresize=draw;filter()
}
