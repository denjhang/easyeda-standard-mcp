import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
const client=new Client({name:'lceda-control',version:'1.0.0'})
const [name='easyeda_doctor',args='{}']=process.argv.slice(2)
try {
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3580/mcp')))
  if(name==='list')console.log((await client.listTools()).tools.map(t=>t.name).join('\n'))
  else {
    const result=await client.callTool({name,arguments:JSON.parse(args)})
    console.log(result.content.map(c=>c.text).join('\n'))
    if(result.isError)process.exitCode=1
  }
}finally{await client.close()}
