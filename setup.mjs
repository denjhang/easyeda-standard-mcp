import {existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
const root=fileURLToPath(new URL('.',import.meta.url))
const config=new URL('./local/profile.json',import.meta.url)
const existing=existsSync(config)?JSON.parse(readFileSync(config,'utf8')).pairDirectory:null
const local=existing?pathToFileURL(existing+'/'):new URL('./core/local/',import.meta.url)
if(existing&&!existsSync(new URL('pair.key',local)))throw Error('Cannot find existing pairing directory')
mkdirSync(local,{recursive:true})
const key=new URL('pair.key',local)
if(!existsSync(key))writeFileSync(key,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})
execFileSync(process.execPath,['server/pack.mjs',fileURLToPath(local)],{cwd:root,stdio:'inherit'})
