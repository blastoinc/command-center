import {objects} from './adapters/objects'
import {smtp} from './adapters/smtp'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {resolve,extname} from 'node:path'
import {Readable} from 'node:stream'
import {nativeState} from './adapters/state'
import worker from './index'
import {local} from './local'
import {configure,decide,names} from './blasto-runtime'
import {connect} from '../generated/blasto/services/node.mjs'
import {useConnect} from '../generated/blasto/services/host.mjs'

// Blasto opens its connections to other servers through Node.
useConnect(connect)

const config=process.env
const storage=await nativeState(config)
const identity=config.IDENTITY_URL?new URL(config.IDENTITY_URL):null
if(identity) configure('adapter.identity',{protocol:identity.protocol})
const env=storage.bind({...config,OBJECTS:objects(config),SEND:smtp(config),ASTRA_MODEL_ID:config.ASTRA_MODEL_ID??names().model,
  IDENTITY:identity?{fetch:req=>fetch(new URL('/session',identity),{headers:req.headers,redirect:'error'})}:undefined})
type Step={do:'health'|'api'|'missing'|'file',path:string,type:string,cache:string,limit:number}
const server=createServer(async(req,res)=>{
  try{
    const host=req.headers.host||''
    decide('adapter.open',{host,target:req.url})
    const url=new URL('https://'+host+req.url)
    if(local(url,config.BLASTO_LOCAL_MODE)) url.protocol='http:'
    const step=decide<Step>('adapter.route',{path:url.pathname,extension:extname(url.pathname)})
    if(step.do==='health'){res.end('ok');return}
    if(step.do==='missing'){res.writeHead(404).end();return}
    if(step.do==='file'){
      const file=await readFile(resolve('dist','.'+step.path)).catch(()=>null)
      // A page that is older than this release may ask for a file that is gone. Nobody may keep that answer.
      if(!file){res.writeHead(404,{'Cache-Control':'no-store'}).end();return}
      const etag='"'+createHash('sha256').update(file).digest('base64url')+'"'
      const headers={'Content-Type':step.type,'Cache-Control':step.cache,ETag:etag}
      const reply=decide<{do:'send'|'unchanged'}>('adapter.reply',{cache:step.cache,etag,seen:req.headers['if-none-match']??''})
      if(reply.do==='unchanged') res.writeHead(304,headers).end()
      else res.writeHead(200,headers).end(file)
      return
    }
    const chunks:Buffer[]=[]
    let size=0
    for await(const chunk of req){
      size+=chunk.length
      if(size>step.limit){res.writeHead(413).end();return}
      chunks.push(chunk)
    }
    const headers=new Headers()
    for(const [name,value] of Object.entries(req.headers)) if(value) headers.set(name,String(value))
    const response=await worker.fetch(new Request(url,{headers,method:req.method,
      body:size?Buffer.concat(chunks):undefined}),env)
    response.headers.forEach((value,key)=>res.setHeader(key,value))
    if(response.headers.has('set-cookie')) res.setHeader('set-cookie',response.headers.getSetCookie())
    res.writeHead(response.status)
    if(!response.body){res.end();return}
    const stream=Readable.from(response.body as unknown as AsyncIterable<Uint8Array>)
    res.on('close',()=>stream.destroy())
    stream.on('error',()=>res.destroy()).pipe(res)
  }catch{res.writeHead(500).end()}
})
server.listen(Number(config.PORT||8080),config.HOST||'127.0.0.1')
for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>server.close(()=>void storage.close()))
