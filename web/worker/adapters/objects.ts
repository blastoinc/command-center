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
  const go=(op:string,key:string,data?:Uint8Array)=>{
    configure('adapter.key',{key,bytes:data?.length})
    return call<{state?:string,file?:string}>(op,{bucket,key},settings,data&&Buffer.from(data).toString('base64'))
  }
  return {
    async get(key){
      const {state,file=''}=await go('object.get',key)
      return state==='missing'?null:new Uint8Array(Buffer.from(file,'base64'))
    },
    async put(key,data){await go('object.put',key,data)},
    async delete(key){await go('object.delete',key)}
  }
}
export function objects(env:NodeJS.ProcessEnv){
  const {use}=configure('adapter.objects',{backend:env.OBJECT_STORAGE_BACKEND})
  return use==='s3'?s3(env):disk(env.OBJECT_PATH||'./objects')
}
