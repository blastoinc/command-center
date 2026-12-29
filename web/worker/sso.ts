// Token checks for Blasto Core. The program fetches the public keys and judges every header, key
// and claim. This file runs WebCrypto, because a token, session ID or secret never reaches the program.
import {decide,names} from './blasto-runtime'
import {site} from './local'
import {call} from './services'

export type Binding = {fetch(request:Request):Promise<Response>}
export type SsoConfig = {
  SSO_CLIENT_ID?:string, SSO_ISSUER_URL?:string
  CORE_SSO_URL?:string, CORE_SSO_CLIENT_ID?:string, CORE_SSO_CLIENT_SECRET?:string
  TURNSTILE_SITE_KEY?:string, TURNSTILE_SECRET_KEY?:string, TURNSTILE_REQUIRED?:string
  // The program calls Core with an address and options, as fetch allows.
  CORE?:{fetch(input:RequestInfo|URL,init?:RequestInit):Promise<Response>}
}
export type Claims = Record<string,unknown>
// Public client IDs of the desktop and mobile apps in Core. Only bearer checks accept them.
export const nativeClients:readonly string[]=names().identity.native_clients

export function requireValid(condition:unknown):asserts condition {
  if(!condition) throw new Error('Invalid SSO session')
}

export function decode(segment:string) {
  requireValid(/^[A-Za-z0-9_-]+$/.test(segment))
  const bytes=atob(segment.replace(/-/g,'+').replace(/_/g,'/'))
  // Reject noncanonical encodings, including unused bits in a signature.
  requireValid(btoa(bytes).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_')===segment)
  return Uint8Array.from(bytes,c=>c.charCodeAt(0))
}

function parse(segment:string):Claims {
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decode(segment)))
  requireValid(value && typeof value==='object' && !Array.isArray(value))
  return value
}

/** The settings that the program may read. For secrets it learns only whether they are set. */
export const envFacts=({CORE_SSO_URL,CORE_SSO_CLIENT_ID,SSO_CLIENT_ID,SSO_ISSUER_URL,CORE_SSO_CLIENT_SECRET}:SsoConfig)=>
  ({CORE_SSO_URL,CORE_SSO_CLIENT_ID,SSO_CLIENT_ID,SSO_ISSUER_URL,secret:Boolean(CORE_SSO_CLIENT_SECRET)})
export type Settings={issuer:string,base:string,client:string,core:boolean,browser:boolean,bearer:boolean}
// One request asks several times. The same facts always give the same answer.
let known:{facts:string,answer:Settings}|undefined
export function settings(config:SsoConfig) {
  const env=envFacts(config)
  const facts=JSON.stringify(env)
  if(known?.facts!==facts) known={facts,answer:decide<Settings>('identity.settings',{env})}
  return known.answer
}
// CORE can also be bound for Trust while another issuer signs tokens, so it needs CORE_SSO_URL here.
export function coreFetch(config:SsoConfig,request:Request) {
  return config.CORE_SSO_URL&&config.CORE?config.CORE.fetch(request):fetch(request)
}

// Sessions that Core reported as ended. Entries outlive every token and cached check of the session.
const ended=new Map<string,number>()
export function revoke(sid:string) {
  const now=Date.now()
  for(const [key,until] of ended) if(until<=now) ended.delete(key)
  ended.set(sid,now+names().identity.ended_ms)
}
export const revoked=(sid:unknown)=>typeof sid==='string' && ended.has(sid)

/** One call to Core by the program. Session IDs and secrets go in secrets, which only the host reads. */
export async function coreCall<T=Claims>(config:SsoConfig,op:string,facts:object={},secrets:object={}) {
  const {base,client}=settings(config)
  const bound=Boolean(config.CORE_SSO_URL&&config.CORE)
  return (await call<{data:T}>(op,{base,client,bound,...facts},{...secrets,CORE:config.CORE})).data
}

/** The claims of a current token that the issuer signed for this app, or for a native app if allowed. */
export async function verifyToken(token:string,config:SsoConfig,type?:string,native=false) {
  const env=envFacts(config)
  const {issuer}=settings(config)
  decide('identity.issuer',{env,native,url:site(new URL(issuer))})
  const parts=token.split('.')
  requireValid(parts.length===3)
  const {alg,kid,crit,b64,typ}=parse(parts[0])
  const header={alg,kid,crit,b64,typ}
  decide('identity.header',{header,type})
  const signature=decode(parts[2])
  const {issuer:named,jwks_uri}=await coreCall(config,'core.discovery')
  decide('identity.discovery',{env,discovery:{issuer:named,jwks_uri}})
  const {keys}=await coreCall(config,'core.keys')
  const jwk=(keys as JsonWebKey[])[decide<number>('identity.key',{header,keys:Array.isArray(keys)?
    keys.map(key=>key&&{kid:key.kid,use:key.use,alg:key.alg,kty:key.kty,crv:key.crv}):undefined})]
  const rsa=alg==='RS256'
  const key=await crypto.subtle.importKey('jwk',jwk,rsa?
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}:{name:'ECDSA',namedCurve:'P-256'},false,['verify'])
  requireValid(await crypto.subtle.verify(rsa?'RSASSA-PKCS1-v1_5':{name:'ECDSA',hash:'SHA-256'},key,signature,
    new TextEncoder().encode(parts[0]+'.'+parts[1])))
  const claims=parse(parts[1])
  const {iss,aud,azp,exp,nbf,iat}=claims
  decide('identity.claims',{env,native,header:{alg},bits:(key.algorithm as RsaKeyAlgorithm).modulusLength,
    now:Math.floor(Date.now()/1000),claims:{iss,aud,azp,exp,nbf,iat}})
  return claims
}

/** The claims that describe a person. Session IDs and tokens stay out. */
export const personFacts=({tenant_id,sub,role,store_ids,team_ids,product_scopes,permissions,manifest,surface,cc_surface,
  adapter,username,preferred_username,email}:Claims)=>({tenant_id,user_id:sub,role,store_ids,team_ids,product_scopes,permissions,
  manifest,surface,cc_surface,adapter,username,preferred_username,email})
export type CoreSession={identity:Claims,manifest:Claims,adminOperator:boolean,surface?:unknown,adapter:boolean}
/** The Command Center session in claims that Core signed or returned from introspection. */
export const project=(claims:Claims)=>decide<CoreSession>('identity.project',{claims:personFacts(claims)})

export async function bearerClaims(authorization:string,config:SsoConfig) {
  const bearer=/^Bearer +([^\s,]+)$/i.exec(authorization)
  requireValid(bearer)
  const claims=await verifyToken(bearer[1],config,undefined,true)
  requireValid(!revoked(claims.sid))
  return claims
}

export async function verifyBearer(authorization:string,config:SsoConfig) {
  return project(await bearerClaims(authorization,config))
}
