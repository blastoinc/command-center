import navigation from '../../shared/app-switcher.js'
import access from '../../shared/rbac.js'
import entitlements from '../../shared/entitlements.js'

export type Binding = {fetch(request:Request):Promise<Response>}
export type SsoConfig = {
  SSO_CLIENT_ID?:string, SSO_ISSUER_URL?:string
  CORE_SSO_URL?:string, CORE_SSO_CLIENT_ID?:string, CORE_SSO_CLIENT_SECRET?:string
  TURNSTILE_SITE_KEY?:string, TURNSTILE_SECRET_KEY?:string, TURNSTILE_REQUIRED?:string
  CORE?:Binding
}
export type Claims = Record<string,unknown>
type SigningKey = JsonWebKey & {kid?:string}
const skew=30
// Public client IDs of the desktop and mobile apps in Core. Only bearer checks accept them.
export const nativeClients:readonly string[]=['command-center-desktop','command-center-mobile']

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

export function issuerOf(config:SsoConfig) {
  return config.CORE_SSO_URL?.replace(/\/+$/,'')||(config.SSO_ISSUER_URL??'https://auth.blasto.dev')
}
export function clientOf(config:SsoConfig) {
  return config.CORE_SSO_CLIENT_ID||config.SSO_CLIENT_ID||
    (config.CORE_SSO_URL||config.CORE_SSO_CLIENT_SECRET?'command-center':undefined)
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
  ended.set(sid,now+600000)
}
export const revoked=(sid:unknown)=>typeof sid==='string' && ended.has(sid)

async function metadata(config:SsoConfig,url:string) {
  const response=await coreFetch(config,new Request(url,{redirect:'error',signal:AbortSignal.timeout(10000)}))
  requireValid(response.ok)
  return await response.json() as Claims
}

async function verifySignature(config:SsoConfig,issuer:string,token:string,type?:string) {
  const parts=token.split('.')
  requireValid(parts.length===3)
  const [header,payload,signature]=parts
  const {alg,kid,crit,b64,typ}=parse(header)
  requireValid((alg==='RS256'||alg==='ES256') && typeof kid==='string' && kid.length &&
    crit===undefined && b64===undefined && (type===undefined||typ===type))
  const rsa=alg==='RS256'
  const bytes=decode(signature)
  const base=issuer.replace(/\/$/,'')+'/.well-known/'
  const discovery=await metadata(config,base+'openid-configuration')
  const jwks=base+'jwks.json'
  // Neither token headers nor discovery can redirect key retrieval to another host.
  requireValid(discovery.issuer===issuer && discovery.jwks_uri===jwks)
  const {keys}=await metadata(config,jwks)
  requireValid(Array.isArray(keys))
  const matches=keys.filter((key:SigningKey)=>key.kid===kid)
  requireValid(matches.length===1)
  const jwk:SigningKey=matches[0]
  requireValid((jwk.use===undefined||jwk.use==='sig') && (jwk.alg===undefined||jwk.alg===alg) &&
    (rsa?jwk.kty==='RSA':jwk.kty==='EC'&&jwk.crv==='P-256'))
  const key=await crypto.subtle.importKey('jwk',jwk,rsa?
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}:{name:'ECDSA',namedCurve:'P-256'},false,['verify'])
  if(rsa) requireValid((key.algorithm as RsaKeyAlgorithm).modulusLength>=2048)
  const algorithm=rsa?'RSASSA-PKCS1-v1_5':{name:'ECDSA',hash:'SHA-256'}
  requireValid(await crypto.subtle.verify(algorithm,key,bytes,new TextEncoder().encode(header+'.'+payload)))
  return parse(payload)
}

function timestamp(value:unknown):value is number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0
}

/** The claims of a current token that the issuer signed for this app or one of the extra clients. */
export async function verifyToken(token:string,config:SsoConfig,type?:string,extra:readonly string[]=[]) {
  const issuer=issuerOf(config)
  // SSO_CLIENT_ID can name one more client next to the browser's client.
  const clients=[config.SSO_CLIENT_ID,clientOf(config),...extra].filter(client=>client?.trim())
  const url=new URL(issuer)
  requireValid(clients.length && url.protocol==='https:' && !url.username &&
    !url.password && !url.search && !url.hash)
  const claims=await verifySignature(config,issuer,token,type)
  const {iss,aud,azp,exp,nbf,iat}=claims
  const audiences=Array.isArray(aud)?aud:[aud]
  requireValid(iss===issuer && audiences.every(x=>typeof x==='string' && x.length) &&
    clients.some(client=>audiences.includes(client) && (azp===client || (azp===undefined && audiences.length===1))))
  const now=Math.floor(Date.now()/1000)
  requireValid(timestamp(exp) && exp>now-skew && timestamp(iat) && iat<=now+skew && iat<exp &&
    (nbf===undefined || (timestamp(nbf) && nbf<=now+skew && nbf<exp)))
  return claims
}

/** The Command Center session in claims that Core signed or returned from introspection. */
export function project(claims:Claims) {
  const {tenant_id,sub,role,store_ids,team_ids,product_scopes}=claims
  const permissions=claims.permissions===undefined?undefined:access.fromCore(claims.permissions)
  const identity={tenant_id,user_id:sub,role,store_ids,team_ids,product_scopes,permissions}
  access.principal(identity)
  const manifest=entitlements.validateManifest(claims.manifest)
  requireValid(manifest.tenant_id===tenant_id)
  const {surface,cc_surface}=claims
  requireValid(surface===undefined || cc_surface===undefined || surface===cc_surface)
  return {identity,manifest,adminOperator:navigation.adminPermission(claims.permissions),surface:surface===undefined?cc_surface:surface,adapter:claims.adapter===true}
}

export async function bearerClaims(authorization:string,config:SsoConfig) {
  const bearer=/^Bearer +([^\s,]+)$/i.exec(authorization)
  requireValid(bearer)
  const claims=await verifyToken(bearer[1],config,undefined,nativeClients)
  requireValid(!revoked(claims.sid))
  return claims
}

export async function verifyBearer(authorization:string,config:SsoConfig) {
  return project(await bearerClaims(authorization,config))
}
