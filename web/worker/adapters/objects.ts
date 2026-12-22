import {createHash,createHmac} from 'node:crypto'
import {mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {Objects} from './bindings'

export function disk(root:string):Objects{
  const file=(key:string)=>join(root,createHash('sha256').update(key).digest('hex'))
  return {
    async get(key){try{return await readFile(file(key))}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e}},
    async put(key,data){await mkdir(root,{recursive:true});await writeFile(file(key),data)},
    delete:key=>rm(file(key),{force:true})
  }
}
const encode=(s:string)=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
const mac=(key:string|Buffer,value:string)=>createHmac('sha256',key).update(value).digest()
export function s3(env:NodeJS.ProcessEnv):Objects{
  const {S3_ACCESS_KEY:access,S3_SECRET_KEY:secret,S3_BUCKET:bucket,S3_REGION:region='us-east-1'}=env
  const base=new URL(env.S3_ENDPOINT||`https://s3.${region}.amazonaws.com`)
  if(!access||!secret||!bucket) throw Error('Missing S3 configuration')
  async function request(method:string,key:string,data?:Uint8Array){
    if(key.split('/').some(p=>p==='.'||p==='..')) throw Error('Invalid object key')
    const path='/'+encode(bucket!)+'/'+key.split('/').map(encode).join('/')
    const date=new Date().toISOString().replace(/[-:]|\.\d{3}/g,'')
    const day=date.slice(0,8)
    const hash=createHash('sha256').update(data??'').digest('hex')
    const headers={'x-amz-content-sha256':hash,'x-amz-date':date}
    const names='host;x-amz-content-sha256;x-amz-date'
    const canonical=[method,path,'','host:'+base.host,'x-amz-content-sha256:'+hash,'x-amz-date:'+date,'',names,hash].join('\n')
    const scope=day+'/'+region+'/s3/aws4_request'
    const input=['AWS4-HMAC-SHA256',date,scope,createHash('sha256').update(canonical).digest('hex')].join('\n')
    const signing=mac(mac(mac(mac('AWS4'+secret,day),region),'s3'),'aws4_request')
    const authorization=`AWS4-HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${names}, Signature=${mac(signing,input).toString('hex')}`
    const res=await fetch(base.origin+path,{method,headers:{...headers,authorization},redirect:'error',
      body:data?Uint8Array.from(data):undefined})
    if(method==='GET'&&res.status===404)return null
    if(!res.ok) throw Error('Object storage failed')
    return new Uint8Array(await res.arrayBuffer())
  }
  return {get:key=>request('GET',key),async put(k,d){await request('PUT',k,d)},async delete(k){await request('DELETE',k)}}
}
export function objects(env:NodeJS.ProcessEnv){
  switch(env.OBJECT_STORAGE_BACKEND||'local'){
    case 's3':return s3(env)
    case 'local':return disk(env.OBJECT_PATH||'./objects')
    default:throw Error('Invalid native object backend')
  }
}
