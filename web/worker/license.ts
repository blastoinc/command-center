import contract from '../../shared/license.js'
import type {StorageContext} from './index'

export type LicenseEnv={
  ADMIN_PUBLIC_URL?:string
  LICENSE_ED25519_PUBLIC_KEY?:string
  LICENSE_OFFLINE_GRACE_HOURS?:string
}
type Envelope={payload:string,signature:string}
const bytes=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0))
export async function verify(env:LicenseEnv,tenant:string,envelope:Envelope){
  const key=await crypto.subtle.importKey('raw',bytes(env.LICENSE_ED25519_PUBLIC_KEY||''),'Ed25519',false,['verify'])
  const data=bytes(envelope.payload)
  if(!await crypto.subtle.verify('Ed25519',key,bytes(envelope.signature),data)) throw Error()
  const m=JSON.parse(new TextDecoder().decode(data))
  if(m.tenant_id!==tenant||!Number.isSafeInteger(m.issuedAt)||m.issuedAt>Date.now()||
    !Number.isSafeInteger(m.expiresAt)) throw Error()
  return m
}
export async function check(env:LicenseEnv,db:StorageContext['storage'],tenant:string,force=false){
  const admin=new URL(env.ADMIN_PUBLIC_URL||'https://admin.blasto.dev')
  if(admin.protocol!=='https:'||admin.username||admin.password) throw Error()
  const deny=()=>Response.json(contract.suspended(admin.origin+'/billing'),{
    status:402,headers:{'Cache-Control':'no-store'}})
  const sql=db.sql
  sql.exec('CREATE TABLE IF NOT EXISTS license(id INTEGER PRIMARY KEY, value TEXT)')
  const cached=Array.from(sql.exec('SELECT value FROM license WHERE id=1'))[0]?.value
  let previous: any
  try{if(cached) previous=await verify(env,tenant,JSON.parse(cached))}catch{}
  const active=(m:any)=>m?.status==='active'&&m.expiresAt>Date.now()
  const grace=Number(env.LICENSE_OFFLINE_GRACE_HOURS??72)*3600000
  const allowed=()=>active(previous)&&Number.isFinite(grace)&&Date.now()-previous.issuedAt<grace
  if(!force&&allowed()&&Date.now()-previous.issuedAt<60000) return
  const nonce=crypto.randomUUID()
  let response
  try{
    response=await fetch(admin.origin+'/api/licenses/check-in',{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({tenant_id:tenant,nonce}),
      signal:AbortSignal.timeout(5000)})
  }catch{}
  if(!response||response.status>=500) return allowed()?undefined:deny()
  try{
    const envelope=await response.json() as Envelope
    const m=await verify(env,tenant,envelope)
    if(m.nonce!==nonce||Date.now()-m.issuedAt>60000||(!response.ok&&active(m))) throw Error()
    sql.exec('INSERT OR REPLACE INTO license VALUES (1,?)',JSON.stringify(envelope))
    return active(m)?undefined:deny()
  }catch{
    sql.exec('DELETE FROM license')
    return deny()
  }
}
