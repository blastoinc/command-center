// License checks. web/blasto/licenses.blasto calls Blasto Admin and verifies the Ed25519 signature,
// and billing.blasto reads the terms and decides. This file keeps the cache and passes the license
// key to the compiled host, which adds it to the check-in. The key never reaches the program.
import {decide,isReply,send,type Reply} from './blasto-runtime'
import {site} from './local'
import {call} from './services'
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
// A program that stopped or gave a broken answer is an outage of this service, not a bad license.
const stopped=(error:unknown)=>{if((error as {status?:number}|undefined)?.status===503) throw error}
const graceOf=(env:LicenseEnv)=>Number(env.LICENSE_OFFLINE_GRACE_HOURS??72)
type LicenseState='active'|'grace'|'suspended_unpaid'
export type LicenseGrant={products:string[],instance_urls?:Record<string,string>}
export async function verify(env:LicenseEnv,tenant:string,signed:string){
  const {manifest}=await call<{manifest:string}>('license.open',{signed,public_key:env.LICENSE_ED25519_PUBLIC_KEY},{})
  const m=JSON.parse(manifest)
  const {issuedAt,nextCheckInAt,expires_at}=m
  const facts={tenant,m,grace:graceOf(env),times:{issuedAt:Date.parse(issuedAt),nextCheckInAt:Date.parse(nextCheckInAt),
    expires_at:typeof expires_at==='string'?Date.parse(expires_at):undefined}}
  const terms=decide<LicenseGrant&{renewUrl?:unknown}>('license.terms',facts)
  const evaluate=(now:number)=>decide<LicenseState>('license.state',{...facts,now})
  return Object.assign(evaluate,{renewUrl:terms.renewUrl,products:terms.products,instance_urls:terms.instance_urls})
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
  function allow({products,instance_urls}:LicenseGrant):undefined {
    accepted?.({products,instance_urls})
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
  }catch(error){stopped(error)}
  let answer:{status?:number,signed?:string}={}
  try{
    answer=await call('admin.checkin',{checkin:plan.checkin,tenant:plan.tenant,bound:Boolean(env.ADMIN)},
      {BLASTO_LICENSE_KEY:license_key,ADMIN:env.ADMIN})
  }catch(error){
    // Only a missing answer from Admin counts as an outage.
    stopped(error)
  }
  const {status,signed}=answer
  const next=decide<'read'|'previous'|Reply>('license.outage',{status,state:previous?.(Date.now())})
  if(isReply(next)) return send(next)
  if(next==='previous') return allow(previous!)
  let grant:string|undefined
  let approved:typeof previous
  try{
    if(!signed) throw Error()
    const evaluate=await verify(env,plan.tenant,signed)
    const checkedAt=Date.now()
    const link=evaluate.renewUrl
    const renew=typeof link==='string'&&URL.canParse(link)?new URL(link):undefined
    const terms=decide<{grant:boolean,renewUrl?:string}>('license.answer',{status,state:evaluate(checkedAt),
      renew:renew&&{...site(renew),href:renew.href}})
    if(terms.grant){
      grant=JSON.stringify({signed,fingerprint,checkedAt})
      approved=evaluate
    }
    renewUrl=terms.renewUrl??renewUrl
  }catch(error){stopped(error)}
  await cache.set(grant)
  return approved?allow(approved):deny()
}
