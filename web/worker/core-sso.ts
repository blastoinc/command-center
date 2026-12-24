// Browser sign-in through Blasto Core, the only account store. Core owns the sessions, so this Worker stores none.
import {bearerClaims,clientOf,coreFetch,decode,issuerOf,project,requireValid,revoke,revoked,verifyToken,
  type Claims,type SsoConfig} from './sso.ts'

export const backchannel='/api/auth/sso/backchannel-logout'
const LOGIN='/api/auth/sso/login'
const CALLBACK='/api/auth/sso/callback'
const LOGOUT_EVENT='http://schemas.openid.net/event/backchannel-logout'
const SCOPE='openid profile email'
const SESSION='cc_session'
const STATE='blasto_sso_state'
const CACHE_MS=15000
const utf8=new TextEncoder()

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
const fail=(error:string,status:number)=>json({error},status)
const AUTH_ERRORS=new Set(['invalid_request','invalid_credentials','invalid_state','sign_in_failed',
  'access_denied','mfa_required','identity_unavailable','sso_not_configured','turnstile_failed'])
const wantsHtml=(request:Request)=>/\btext\/html\b/i.test(request.headers.get('accept')||'')
async function browserAuthFailure(request:Request,response:Response) {
  if(response.ok||response.status===302||request.method!=='GET'||!wantsHtml(request)) return response
  const body=await response.clone().json().catch(()=>({})) as {error?:unknown}
  const error=typeof body.error==='string'&&AUTH_ERRORS.has(body.error)?body.error:'sign_in_failed'
  return redirect('/?signin_error='+error)
}
const TURNSTILE='https://challenges.cloudflare.com/turnstile/v0/siteverify'
const ACTION='login'
const trim=(value?:string)=>value?.trim()||''
/** Off when neither key is set. Both keys, or TURNSTILE_REQUIRED=true, enforce verification. */
function turnstileMode(env:SsoConfig) {
  const site=trim(env.TURNSTILE_SITE_KEY),secret=trim(env.TURNSTILE_SECRET_KEY)
  if(!site&&!secret&&env.TURNSTILE_REQUIRED!=='true') return 'off'
  return site&&secret?'on':'broken'
}
async function verifyTurnstile(request:Request,env:SsoConfig,token:unknown,hostname:string) {
  if(typeof token!=='string'||!token||token.length>2048) return fail('turnstile_failed',403)
  try {
    const ip=request.headers.get('CF-Connecting-IP')
    const response=await fetch(TURNSTILE,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({secret:trim(env.TURNSTILE_SECRET_KEY),response:token,...(ip&&{remoteip:ip})})})
    if(!response.ok) return fail('turnstile_failed',503)
    const result=await response.json() as {success?:unknown,hostname?:unknown,action?:unknown}
    if(result.success===true&&result.hostname===hostname&&result.action===ACTION) return null
    return fail('turnstile_failed',403)
  } catch {
    return fail('turnstile_failed',503)
  }
}
function redirect(location:string) {
  return new Response(null,{status:302,headers:{Location:location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}})
}
// The Worker adds Secure to every cookie except on local HTTP.
const setCookie=(name:string,value:string,path:string,age:number)=>
  `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${age}`
function readCookie(request:Request,name:string) {
  return request.headers.get('cookie')?.split(/; */).find(item=>item.startsWith(name+'='))?.slice(name.length+1)??''
}
const encode=(bytes:Uint8Array)=>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
const random=()=>encode(crypto.getRandomValues(new Uint8Array(32)))

/** Browser sign-in needs a confidential client, because only that may introspect sessions. */
export const ssoEnabled=(env:SsoConfig)=>
  Boolean(env.CORE_SSO_CLIENT_SECRET&&(env.CORE_SSO_URL||env.SSO_ISSUER_URL))
const coreUrl=(env:SsoConfig,path:string)=>issuerOf(env).replace(/\/$/,'')+path
function post(env:SsoConfig,path:string,data:Record<string,string>) {
  return coreFetch(env,new Request(coreUrl(env,path),{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    body:new URLSearchParams({...data,client_id:clientOf(env)!,client_secret:env.CORE_SSO_CLIENT_SECRET!})}))
}

// The cookie is "<sid>.<expires>.<HMAC>". Core still decides whether the session is good.
const hmacKey=(env:SsoConfig)=>crypto.subtle.importKey('raw',utf8.encode(env.CORE_SSO_CLIENT_SECRET),
  {name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
const signedText=(value:string)=>utf8.encode(SESSION+':'+value)
async function sessionCookie(env:SsoConfig,{sid,exp}:Claims) {
  requireValid(typeof exp==='number')
  const value=sid+'.'+exp
  const signature=await crypto.subtle.sign('HMAC',await hmacKey(env),signedText(value))
  return setCookie(SESSION,value+'.'+encode(new Uint8Array(signature)),'/',Math.max(0,exp-Math.floor(Date.now()/1000)))
}
async function cookieSid(request:Request,env:SsoConfig) {
  const [sid,exp,signature,extra]=readCookie(request,SESSION).split('.')
  if(!signature||extra!==undefined||!(Number(exp)*1000>Date.now())) return null
  try {
    return await crypto.subtle.verify('HMAC',await hmacKey(env),decode(signature),signedText(sid+'.'+exp))?sid:null
  } catch {
    return null
  }
}

const cache=new Map<string,{until:number,claims:Claims}>()
/** What Core says about a session now, or null if it ended or may not use Command Center. Throws if Core cannot answer. */
async function introspect(env:SsoConfig,sid:string):Promise<Claims|null> {
  if(revoked(sid)) return null
  const saved=cache.get(sid)
  if(saved&&saved.until>Date.now()) return saved.claims
  cache.delete(sid)
  const response=await post(env,'/introspect',{token:sid,app:'command_center'})
  requireValid(response.ok)
  const claims=await response.json() as Claims
  // A logout can arrive while Core answers.
  if(claims.active!==true||claims.sid!==sid||revoked(sid)) return null
  try{project(claims)}catch{return null}
  if(cache.size>=1000) cache.clear()
  cache.set(sid,{until:Date.now()+CACHE_MS,claims})
  return claims
}
async function browserClaims(request:Request,env:SsoConfig) {
  const sid=await cookieSid(request,env)
  return sid?await introspect(env,sid):null
}
export async function browserSession(request:Request,env:SsoConfig) {
  const claims=await browserClaims(request,env)
  return claims&&project(claims)
}

function account({sub,username,preferred_username,email,role,permissions}:Claims) {
  return {id:sub,username:username??preferred_username??null,email:email??null,role,permissions:permissions??[]}
}
async function refusal(response:Response,rejected:Response) {
  const {error}=await response.json().catch(()=>({})) as {error?:string}
  if(error==='invalid_grant') return rejected
  if(error==='access_denied'||error==='mfa_required') return fail(error,403)
  return error==='invalid_request'?fail(error,400):fail('identity_unavailable',503)
}

async function start(url:URL,env:SsoConfig,cookies:string[]) {
  const state=random(),nonce=random(),verifier=random()
  const challenge=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(verifier))))
  cookies.push(setCookie(STATE,[state,nonce,verifier].join('.'),'/api/auth/sso',600))
  return redirect(coreUrl(env,'/authorize?')+new URLSearchParams({response_type:'code',client_id:clientOf(env)!,
    redirect_uri:url.origin+CALLBACK,scope:SCOPE,state,nonce,code_challenge:challenge,code_challenge_method:'S256'}))
}
async function callback(request:Request,url:URL,env:SsoConfig,cookies:string[]) {
  const [state,nonce,verifier]=readCookie(request,STATE).split('.')
  cookies.push(setCookie(STATE,'','/api/auth/sso',0))
  if(!verifier||url.searchParams.get('state')!==state) return fail('invalid_state',400)
  const code=url.searchParams.get('code')
  if(url.searchParams.get('error')==='access_denied') return fail('access_denied',403)
  if(!code) return fail('sign_in_failed',400)
  const response=await post(env,'/token',{grant_type:'authorization_code',code,code_verifier:verifier,
    redirect_uri:url.origin+CALLBACK})
  if(!response.ok) return refusal(response,fail('sign_in_failed',400))
  const {id_token}=await response.json() as {id_token:string}
  const {sid,sub,nonce:returned}=await verifyToken(id_token,env)
  if(returned!==nonce||typeof sid!=='string') return fail('sign_in_failed',400)
  const claims=await introspect(env,sid)
  if(!claims||claims.sub!==sub) return fail('access_denied',403)
  cookies.push(await sessionCookie(env,claims))
  return redirect('/')
}

// Password sign-in for clients released before single sign-on. Core checks the password.
async function login(request:Request,url:URL,env:SsoConfig,cookies:string[]) {
  const raw=await request.text()
  if(raw.length>65536) return json({},413)
  let body:Record<string,string>
  try{body={...JSON.parse(raw)}}catch{return fail('invalid_request',400)}
  const mode=turnstileMode(env)
  if(mode==='broken') return fail('turnstile_failed',503)
  if(mode==='on') {
    const blocked=await verifyTurnstile(request,env,body['cf-turnstile-response'],url.hostname)
    if(blocked) return blocked
  }
  const {password,surface,mfa_code}=body
  const username=body.username||body.email
  if(!username||!password||[username,password,surface,mfa_code].some(x=>x!==undefined&&typeof x!=='string'))
    return fail('invalid_request',400)
  const response=await post(env,'/token',{grant_type:'password',scope:SCOPE,username,password,
    ...(surface&&{surface}),...(mfa_code&&{mfa_code})})
  if(!response.ok) return refusal(response,fail('invalid_credentials',401))
  const {sid,access_token}=await response.json() as {sid:string,access_token:string}
  const claims=await introspect(env,sid)
  if(!claims) {
    await post(env,'/revoke',{token:sid}).catch(()=>{})
    return fail('access_denied',403)
  }
  // The cookie is always a web session. Other surfaces must use the token, which carries the signed surface.
  if(!surface||surface==='web') cookies.push(await sessionCookie(env,claims))
  return json({ok:true,user:account(claims),token:access_token})
}
async function logout(request:Request,url:URL,env:SsoConfig,cookies:string[]) {
  const authorization=request.headers.get('authorization')
  const sids=[await cookieSid(request,env),
    authorization&&(await bearerClaims(authorization,env).catch(()=>null))?.sid]
  await Promise.all(sids.map(async sid=>{
    if(typeof sid!=='string') return
    revoke(sid)
    // Best effort. The browser also ends its Core session at logout_url.
    await post(env,'/revoke',{token:sid}).catch(()=>{})
  }))
  cookies.push(setCookie(SESSION,'','/',0))
  return json({ok:true,logout_url:coreUrl(env,'/logout?post_logout_redirect_uri=')+encodeURIComponent(url.origin+'/')})
}
async function backchannelLogout(request:Request,env:SsoConfig) {
  const raw=await request.text()
  if(raw.length>65536) return json({},413)
  try {
    const claims=await verifyToken(new URLSearchParams(raw).get('logout_token')??'',env,'logout+jwt')
    const event=(claims.events as Claims|undefined)?.[LOGOUT_EVENT]
    requireValid(event && typeof event==='object' && typeof claims.sid==='string' && claims.nonce===undefined)
    revoke(claims.sid)
    return json({ok:true})
  } catch {
    return fail('invalid_request',400)
  }
}

export const themePath='/api/profile/theme'
const themeOf=(value:unknown)=>value==='system'||value==='light'||value==='dark'?value:null
/** Reads or saves theme_preference on the caller's Core profile, using their own Core session.
 * An older, refusing or unreachable Core returns synced false, so the browser keeps its own copy. */
export async function profileTheme(request:Request,env:SsoConfig,legacy:()=>Promise<unknown>) {
  const saving=request.method==='PUT'
  if(!saving&&request.method!=='GET') return json({},404)
  let sid:unknown
  if(ssoEnabled(env)) {
    const authorization=request.headers.get('authorization')??''
    try {
      const claims=/^Bearer\b/i.test(authorization)?
        await bearerClaims(authorization,env).then(found=>{project(found);return found}).catch(()=>null):
        await browserClaims(request,env)
      if(!claims) return json({},401)
      sid=claims.sid
    } catch {
      return fail('identity_unavailable',503)
    }
  } else if(!await legacy()) return json({},401)
  let theme:ReturnType<typeof themeOf>=null
  if(saving) {
    const raw=await request.text()
    if(raw.length>65536) return json({},413)
    try{theme=themeOf(JSON.parse(raw)?.theme_preference)}catch{}
    if(!theme) return fail('invalid_request',400)
  }
  let saved:ReturnType<typeof themeOf>=null
  if(typeof sid==='string') try {
    const response=await coreFetch(env,new Request(coreUrl(env,themePath),{method:request.method,redirect:'error',
      headers:{authorization:'Bearer '+sid,...(theme&&{'content-type':'application/json'})},
      body:theme?JSON.stringify({theme_preference:theme}):undefined,signal:AbortSignal.timeout(10000)}))
    if(response.ok) saved=themeOf((await response.json() as Claims|null)?.theme_preference)
  } catch {}
  return json({theme_preference:theme??saved,synced:saved!==null&&(!theme||saved===theme)})
}

type Session={identity:Claims}
/** The public /api/auth routes. legacy resolves a session when browser sign-in through Core is off. */
export async function handleAuth(request:Request,url:URL,env:SsoConfig,cookies:string[],
  legacy:()=>Promise<Record<string,any>|null>) {
  const enabled=ssoEnabled(env)
  const route=request.method+' '+url.pathname
  try {
    if(route==='POST '+backchannel) return await backchannelLogout(request,env)
    if(route==='GET /api/auth/session') {
      const authorization=request.headers.get('authorization')??''
      let claims:Claims|null
      if(!enabled) {
        const session=await legacy() as Session|null
        claims=session&&{...session.identity,sub:session.identity.user_id}
      } else if(/^Bearer\b/i.test(authorization)) {
        claims=await bearerClaims(authorization,env).then(found=>{project(found);return found}).catch(()=>null)
      } else claims=await browserClaims(request,env)
      return json({authenticated:Boolean(claims),sso_enabled:enabled,sso_login_url:LOGIN,user:claims&&account(claims)})
    }
    const known=['GET '+LOGIN,'GET '+CALLBACK,'POST /api/auth/login','POST /api/auth/logout'].includes(route)
    if(!known) return json({},404)
    if(!enabled) return await browserAuthFailure(request,fail('sso_not_configured',503))
    if(route==='GET '+LOGIN) return await browserAuthFailure(request,await start(url,env,cookies))
    if(route==='GET '+CALLBACK) return await browserAuthFailure(request,await callback(request,url,env,cookies))
    return await (url.pathname==='/api/auth/login'?login(request,url,env,cookies):logout(request,url,env,cookies))
  } catch {
    return await browserAuthFailure(request,fail('identity_unavailable',503))
  }
}
