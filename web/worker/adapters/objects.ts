import {createHash} from 'node:crypto'
import {mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {Objects} from './bindings'
import {configure} from '../blasto-runtime'
import {call} from '../services'

export function disk(root:string):Objects{
  const file=(key:string)=>join(root,createHash('sha256').update(key).digest('hex'))
  return {
    async get(key){try{return await readFile(file(key))}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e}},
    async put(key,data){await mkdir(root,{recursive:true});await writeFile(file(key),data)},
    delete:key=>rm(file(key),{force:true})
  }
}
/** Files that web/blasto/files.blasto keeps in a bucket. */
export function s3(env:NodeJS.ProcessEnv):Objects{
  const {S3_ACCESS_KEY:access,S3_SECRET_KEY:secret,S3_BUCKET:bucket,S3_REGION:region='us-east-1',S3_ENDPOINT:endpoint}=env
  const settings={AWS_REGION:region,AWS_ACCESS_KEY_ID:access,AWS_SECRET_ACCESS_KEY:secret,
    ...(endpoint?{S3_ENDPOINT_URL:new URL(endpoint).origin}:{})}
  configure('adapter.bucket',{access:Boolean(access),secret:Boolean(secret),bucket:Boolean(bucket)})
  const go=<T=object>(op:string,key:string,facts:object={})=>{
    configure('adapter.key',{key})
    return call<T>(op,{bucket,key,...facts},settings)
  }
  // The program signs a link, so a file of any size goes straight to the server.
  const send=async(key:string,data?:Uint8Array)=>{
    const {link}=await go<{link:string}>('object.link',key,{save:data!==undefined})
    let status:number,body:Uint8Array
    // A stalled server cannot hold a transfer open. Each part gets 60 seconds and 1 more for every 100 KB.
    const stop=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined
    const allow=(bytes:number)=>{
      if(timer) clearTimeout(timer)
      timer=setTimeout(()=>stop.abort(),Math.min(60_000+bytes/100,2**31-1))
    }
    try{
      allow(data?.length??0)
      const response=await fetch(link,{method:data?'PUT':'GET',body:data&&Uint8Array.from(data),redirect:'manual',signal:stop.signal})
      allow(Number(response.headers.get('Content-Length'))||0)
      status=response.status
      body=new Uint8Array(await response.arrayBuffer())
    // The original error can hold the link, which works like a password.
    }catch{throw Error('Object storage: the transfer failed')}finally{if(timer) clearTimeout(timer)}
    const reply=status===200?'':new TextDecoder().decode(body.subarray(0,4096))
    const {state}=await go<{state:string}>('object.reply',key,{status,reply})
    if(state==='done') return body
    if(data) throw Error('Object storage: the file was not saved')
    return null
  }
  return {
    get:key=>send(key),
    async put(key,data){await send(key,data)},
    async delete(key){await go('object.delete',key)}
  }
}
export function objects(env:NodeJS.ProcessEnv){
  const {use}=configure('adapter.objects',{backend:env.OBJECT_STORAGE_BACKEND})
  return use==='s3'?s3(env):disk(env.OBJECT_PATH||'./objects')
}
