import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
const version=JSON.parse(readFileSync('package.json')).version
if(git('status','--porcelain'))throw Error('Commit or review working tree changes first')
const files=git('ls-tree','-r','--name-only','HEAD').split('\n')
if(files.some(f=>/(^|\/)(local|backups|node_modules|\.hot|private|dist)\/|\.(key|pem|env|log)$|cache-docs\.json/.test(f)))throw Error('Private or generated content detected')
const name='easyeda-standard-mcp-v'+version
mkdirSync('release',{recursive:true})
const zip='release/'+name+'.zip'
git('archive','--format=zip','--prefix='+name+'/','-o',zip,'HEAD')
const sha=createHash('sha256').update(readFileSync(zip)).digest('hex')
writeFileSync(zip+'.sha256',sha+'  '+name+'.zip\n')
console.log(zip,sha)
