// License checks. The program reads the terms and decides. This file verifies the Ed25519
// signature, calls Blasto Admin and keeps the cache. The license key never reaches the program.
import {decide,isReply,send,type Reply} from './blasto-runtime'
import {site} from './local'
import type {StorageContext} from './index'

export type LicenseEnv={
  BLASTO_LICENSE_KEY?:string
  LICENSE_TENANT_ID?:string
  ADMIN?:{fetch(input:RequestInfo|URL,init?:RequestInit):Promise<Response>}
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
const graceOf=(env:LicenseEnv)=>Number(env.LICENSE_OFFLINE_GRACE_HOURS??72)
type LicenseState='active'|'grace'|'suspended_unpaid'
export type LicenseGrant={products:string[],instance_urls?:Record<string,string>,plan?:string,renewUrl?:string,
  permanent?:boolean,billed_separately?:boolean,max_users?:number,max_active_projects?:number,max_workers?:number}
export async function verify(env:LicenseEnv,tenant:string,signed:string){
  const parts=signed.split('.')
  if(parts.length!==2) throw Error()
  const [payload,signature]=parts
  const key=await crypto.subtle.importKey('spki',bytes(env.LICENSE_ED25519_PUBLIC_KEY||''),'Ed25519',false,['verify'])
  if(!await crypto.subtle.verify('Ed25519',key,bytes(signature),utf8.encode(payload))) throw Error()
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes(payload)))
  const {issuedAt,nextCheckInAt,expires_at}=m
  const facts={tenant,m,grace:graceOf(env),times:{issuedAt:Date.parse(issuedAt),nextCheckInAt:Date.parse(nextCheckInAt),
    expires_at:typeof expires_at==='string'?Date.parse(expires_at):undefined}}
  const terms=decide<LicenseGrant>('license.terms',facts)
  const evaluate=(now:number)=>decide<LicenseState>('license.state',{...facts,now})
  return Object.assign(evaluate,{renewUrl:terms.renewUrl,products:terms.products,instance_urls:terms.instance_urls,
    plan:terms.plan,permanent:terms.permanent,billed_separately:terms.billed_separately,max_users:terms.max_users,
    max_active_projects:terms.max_active_projects,max_workers:terms.max_workers})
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
export async function check(env:LicenseEnv,cache:LicenseCache,tenant:string,force=false,
  accepted?:(grant:LicenseGrant)=>void){
  // Hand the request its own verified grant on fresh, cached and offline success.
  function allow(grant:LicenseGrant):undefined {
    const {products,instance_urls,plan,renewUrl,permanent,billed_separately,max_users,max_active_projects,max_workers}=grant
    accepted?.({products,instance_urls,...(plan?{plan}:{}),...(typeof renewUrl==='string'?{renewUrl}:{}),
      ...(permanent?{permanent,billed_separately,max_users,max_active_projects,max_workers}:{})})
  }
  const configured=env.ADMIN_PUBLIC_URL
  const plan=decide<{checkin:string,renewUrl:string,tenant:string,offline:boolean}>('license.plan',{configured,
    admin:configured?site(new URL(configured)):undefined,tenant,license_tenant:env.LICENSE_TENANT_ID,grace:graceOf(env)})
  let renewUrl:unknown=plan.renewUrl
  const deny=()=>send(decide<Reply>('license.suspended',{renewUrl}))
  const cached=cache.get()
  const license_key=env.BLASTO_LICENSE_KEY
  if(!license_key) return deny()
  const digest=await crypto.subtle.digest('SHA-256',utf8.encode(JSON.stringify([plan.checkin,license_key])))
  const fingerprint=btoa(String.fromCharCode(...new Uint8Array(digest)))
  let previous:Awaited<ReturnType<typeof verify>>|undefined
  try{
    if(cached&&plan.offline){
      const entry=JSON.parse(cached)
      if(entry.fingerprint===fingerprint) previous=await verify(env,plan.tenant,entry.signed)
      const now=Date.now()
      if(previous&&decide('license.fresh',{force,state:previous(now),now,checked:entry.checkedAt})) return allow(previous)
    }
  }catch{}
  let response:Response|undefined
  try{
    const init:RequestInit={method:'POST',redirect:'manual',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({license_key,tenant_id:plan.tenant||undefined}),
      signal:AbortSignal.timeout(5000)}
    response=await (env.ADMIN?env.ADMIN.fetch(plan.checkin,init):fetch(plan.checkin,init))
  }catch{}
  const status=response?.status
  const next=decide<'read'|'previous'|Reply>('license.outage',{status,state:previous?.(Date.now())})
  if(isReply(next)) return send(next)
  if(next==='previous') return allow(previous!)
  let grant:string|undefined
  let approved:typeof previous
  try{
    const {signed}=await response!.json() as {signed:string}
    const evaluate=await verify(env,plan.tenant,signed)
    const checkedAt=Date.now()
    const link=evaluate.renewUrl
    const renew=typeof link==='string'&&URL.canParse(link)?new URL(link):undefined
    const answer=decide<{grant:boolean,renewUrl?:string}>('license.answer',{status,state:evaluate(checkedAt),
      renew:renew&&{...site(renew),href:renew.href}})
    if(answer.grant){
      grant=JSON.stringify({signed,fingerprint,checkedAt})
      approved=evaluate
    }
    renewUrl=answer.renewUrl??renewUrl
  }catch{}
  await cache.set(grant)
  return approved?allow(approved):deny()
}
