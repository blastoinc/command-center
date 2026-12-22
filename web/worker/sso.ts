import access from '../../shared/rbac.js'
import entitlements from '../../shared/entitlements.js'

export type SsoConfig = {SSO_CLIENT_ID?:string, SSO_ISSUER_URL?:string}
type Claims = Record<string,unknown>
type SigningKey = JsonWebKey & {kid?:string}
const skew=30

function requireValid(condition:unknown):asserts condition {
  if(!condition) throw new Error('Invalid SSO session')
}

function decode(segment:string) {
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

async function metadata(url:string) {
  const response=await fetch(url,{redirect:'error'})
  requireValid(response.ok)
  return await response.json() as Claims
}

async function verifySignature(issuer:string,token:string) {
  const parts=token.split('.')
  requireValid(parts.length===3)
  const [header,payload,signature]=parts
  const {alg,kid,crit,b64}=parse(header)
  requireValid((alg==='RS256'||alg==='ES256') && typeof kid==='string' && kid.length &&
    crit===undefined && b64===undefined)
  const rsa=alg==='RS256'
  const bytes=decode(signature)
  const base=issuer.replace(/\/$/,'')+'/.well-known/'
  const discovery=await metadata(base+'openid-configuration')
  const jwks=base+'jwks.json'
  // Neither token headers nor discovery can redirect key retrieval to another host.
  requireValid(discovery.issuer===issuer && discovery.jwks_uri===jwks)
  const {keys}=await metadata(jwks)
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

export async function verifyBearer(authorization:string,config:SsoConfig) {
  const issuer=config.SSO_ISSUER_URL??'https://auth.blasto.dev'
  const client=config.SSO_CLIENT_ID
  const url=new URL(issuer)
  const bearer=/^Bearer +([^\s,]+)$/i.exec(authorization)
  requireValid(bearer && client?.trim() && url.protocol==='https:' && !url.username &&
    !url.password && !url.search && !url.hash)
  const claims=await verifySignature(issuer,bearer[1])
  const {iss,aud,azp,exp,nbf,iat,tenant_id,sub,role,store_ids,team_ids,product_scopes}=claims
  const audiences=Array.isArray(aud)?aud:[aud]
  requireValid(iss===issuer && audiences.every(x=>typeof x==='string' && x.length) &&
    audiences.includes(client) && (azp===client || (azp===undefined && audiences.length===1)))
  const now=Math.floor(Date.now()/1000)
  requireValid(timestamp(exp) && exp>now-skew && timestamp(iat) && iat<=now+skew && iat<exp &&
    (nbf===undefined || (timestamp(nbf) && nbf<=now+skew && nbf<exp)))
  const identity={tenant_id,user_id:sub,role,store_ids,team_ids,product_scopes}
  access.principal(identity)
  const manifest=entitlements.validateManifest(claims.manifest)
  requireValid(manifest.tenant_id===tenant_id)
  const {surface,cc_surface}=claims
  requireValid(surface===undefined || cc_surface===undefined || surface===cc_surface)
  return {identity,manifest,surface:surface===undefined?cc_surface:surface,adapter:claims.adapter===true}
}
