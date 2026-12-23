import {objects} from './adapters/objects'
import {smtp} from './adapters/smtp'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {resolve,extname} from 'node:path'
import {Readable} from 'node:stream'
import {nativeState} from './adapters/state'
import worker from './index'
import {local} from './local'

const config=process.env
const storage=await nativeState(config)
const identity=config.IDENTITY_URL?new URL(config.IDENTITY_URL):null
if(identity&&identity.protocol!=='https:') throw Error('HTTPS required for identity')
const env=storage.bind({...config,OBJECTS:objects(config),SEND:smtp(config),ASTRA_MODEL_ID:config.ASTRA_MODEL_ID??'astra-6.3-ultra',
  IDENTITY:identity?{fetch:async req=>fetch(new URL(new URL(req.url).pathname,identity),{
    method:req.method,headers:req.headers,redirect:'error',body:req.method==='POST'?await req.text():undefined})}:undefined})
const mime:Record<string,string>={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'}
const server=createServer(async(req,res)=>{
  try{
    const host=req.headers.host||''
    if(!/^[a-z0-9.\-\[\]:]+$/i.test(host)||!req.url?.startsWith('/')) throw Error()
    const url=new URL('https://'+host+req.url)
    if(local(url,config.BLASTO_LOCAL_MODE)) url.protocol='http:'
    if(url.pathname==='/healthz'){res.end('ok');return}
    if(!url.pathname.startsWith('/api/')){
      const path=extname(url.pathname)?url.pathname:'/index.html'
      const type=mime[extname(path)]
      if(!type){res.writeHead(404).end();return}
      const file=await readFile(resolve('dist','.'+path)).catch(()=>null)
      if(!file){res.writeHead(404).end();return}
      res.writeHead(200,{'Content-Type':type}).end(file)
      return
    }
    const chunks:Buffer[]=[]
    let size=0
    for await(const chunk of req){
      size+=chunk.length
      if(size>262144){res.writeHead(413).end();return}
      chunks.push(chunk)
    }
    const headers=new Headers()
    for(const [name,value] of Object.entries(req.headers)) if(value) headers.set(name,String(value))
    const response=await worker.fetch(new Request(url,{headers,method:req.method,
      body:size?Buffer.concat(chunks).toString():undefined}),env)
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
