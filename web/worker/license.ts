import contract from '../../shared/license.js'
import type {StorageContext} from './index'

export type LicenseEnv={
  BLASTO_LICENSE_KEY?:string
  LICENSE_TENANT_ID?:string
  ADMIN_PUBLIC_URL?:string
  LICENSE_ED25519_PUBLIC_KEY?:string
  LICENSE_OFFLINE_GRACE_HOURS?:string
}
const utf8=new TextEncoder()
function bytes(value:string){
  if(!/^[\w-]+$/.test(value)) throw Error()
  const base64=value.replace(/-/g,'+').replace(/_/g,'/')
  const decoded=atob(base64)
  if(btoa(decoded).replace(/=+$/,'')!==base64) throw Error()
  return Uint8Array.from(decoded,c=>c.charCodeAt(0))
}
function timestamp(value:unknown){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(value)) throw Error()
  const time=Date.parse(value)
  if(!Number.isFinite(time)) throw Error()
  return time
}
export async function verify(env:LicenseEnv,tenant:string,signed:string){
  const parts=signed.split('.')
  if(parts.length!==2) throw Error()
  const [payload,signature]=parts
  const key=await crypto.subtle.importKey('spki',bytes(env.LICENSE_ED25519_PUBLIC_KEY||''),'Ed25519',false,['verify'])
  if(!await crypto.subtle.verify('Ed25519',key,bytes(signature),utf8.encode(payload))) throw Error()
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes(payload)))
  const products=m.entitlements?.products
  if((tenant&&m.tenant_id!==tenant)||!Array.isArray(products)||
    (!products.includes('command-center')&&!products.includes('*'))||
    !Number.isFinite(m.offlineGraceHours)||m.offlineGraceHours<0) throw Error()
  const issued=timestamp(m.issuedAt)
  const due=timestamp(m.nextCheckInAt)
  const expiry=m.expires_at===null?Infinity:timestamp(m.expires_at)
  const hours=Math.min(m.offlineGraceHours,Number(env.LICENSE_OFFLINE_GRACE_HOURS??72))
  const evaluate=(now:number)=>{
    if(m.access!=='active'||!['active','grace'].includes(m.state)||issued>now||
      now>=expiry||!(now<due+hours*3600000)) return 'suspended_unpaid'
    return now<due?'active':'grace'
  }
  return Object.assign(evaluate,{renewUrl:m.renewUrl as unknown,products,instance_urls:m.instance_urls??m.entitlements.instance_urls})
}
export type LicenseCache={get():string|undefined,set(value?:string):void|Promise<void>}
export function localCache({sql}:StorageContext['storage']):LicenseCache{
  return {
    get(){
      sql.exec('CREATE TABLE IF NOT EXISTS license(id INTEGER PRIMARY KEY, value TEXT)')
      return Array.from(sql.exec('SELECT value FROM license WHERE id=1'))[0]?.value
    },
    set(value){
      if(value===undefined) sql.exec('DELETE FROM license')
      else sql.exec('INSERT OR REPLACE INTO license VALUES (1,?)',value)
    }
  }
}
export type LicenseGrant={products:string[],instance_urls?:Record<string,string>}
export async function check(env:LicenseEnv,cache:LicenseCache,tenant:string,force=false,
  accepted?:(grant:LicenseGrant)=>void){
  // Hand the request its own verified grant on fresh, cached and offline success.
  function allow({products,instance_urls}:LicenseGrant):undefined {
    accepted?.({products,instance_urls})
  }
  const admin=new URL(env.ADMIN_PUBLIC_URL||'https://admin.blasto.dev')
  if(admin.protocol!=='https:'||admin.username||admin.password) throw Error()
  let renewUrl=admin.origin+'/billing'
  const deny=()=>Response.json(contract.suspended(renewUrl),{
    status:402,headers:{'Cache-Control':'no-store'}})
  const cached=cache.get()
  const license_key=env.BLASTO_LICENSE_KEY
  // A single-tenant installation can hold a license for a tenant that its sessions do not name.
  const licenseTenant=env.LICENSE_TENANT_ID?.trim()||tenant
  if(!license_key) return deny()
  const fingerprint=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(license_key)))))
  let previous:Awaited<ReturnType<typeof verify>>|undefined
  try{
    if(cached&&Number(env.LICENSE_OFFLINE_GRACE_HOURS??72)>0){
      const entry=JSON.parse(cached)
      if(entry.fingerprint===fingerprint) previous=await verify(env,licenseTenant,entry.signed)
      if(!force&&previous?.(Date.now())==='active'&&Date.now()-entry.checkedAt<60000) return allow(previous)
    }
  }catch{}
  let response
  try{
    response=await fetch(admin.origin+'/api/v1/licenses/checkin',{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({license_key,tenant_id:licenseTenant||undefined}),
      signal:AbortSignal.timeout(5000)})
  }catch{}
  if(!response||response.status>=500)
    return previous&&previous(Date.now())!=='suspended_unpaid'?allow(previous):deny()
  let grant:string|undefined
  let approved:typeof previous
  try{
    if(response.status!==200&&response.status!==402) throw Error()
    const {signed}=await response.json() as {signed:string}
    const evaluate=await verify(env,licenseTenant,signed)
    const checkedAt=Date.now()
    const state=evaluate(checkedAt)
    if(response.status===200&&state!=='suspended_unpaid'){
      grant=JSON.stringify({signed,fingerprint,checkedAt})
      approved=evaluate
    }
    else if(typeof evaluate.renewUrl==='string'){
      const url=new URL(evaluate.renewUrl)
      if(url.protocol==='https:'&&!url.username&&!url.password) renewUrl=url.href
    }
  }catch{}
  await cache.set(grant)
  return approved?allow(approved):deny()
}
