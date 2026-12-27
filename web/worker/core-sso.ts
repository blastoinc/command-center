// Browser sign-in through Blasto Core, the only account store. Core owns the sessions, so this Worker stores none.
// The program decides every step and reply. This file holds the credentials and calls Core with them.
import {bearerClaims,coreFetch,decode,envFacts,personFacts,project,requireValid,revoke,revoked,settings,verifyToken,
  type Claims,type SsoConfig} from './sso.ts'
import {decide,invokeProfile,isReply,json,names,send,type Reply} from './blasto-runtime'

const utf8=new TextEncoder()
type Step=Reply|null
const reason=(code:string)=>send(decide<Reply>('identity.outcome',{code}))
/** Carries the Core session ID to the tenant. */
export const sessionHeader='X-Blasto-Session'
const isBearer=(authorization:string)=>/^Bearer\b/i.test(authorization)

async function browserAuthFailure(request:Request,response:Response) {
  if(response.ok||request.method!=='GET') return response
  const body=await response.clone().json().catch(()=>({})) as {error?:unknown}
  const page=decide<{location:string}|null>('identity.browser',{status:response.status,method:request.method,
    accept:request.headers.get('accept')??'',error:body.error})
  return page?redirect(page.location):response
}
async function verifyTurnstile(request:Request,env:SsoConfig,token:string,hostname:string) {
  let ok=false
  let result:Claims={}
  try {
    const ip=request.headers.get('CF-Connecting-IP')
    const response=await fetch(names().identity.turnstile,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(names().identity.timeout_ms),headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({secret:env.TURNSTILE_SECRET_KEY!.trim(),response:token,...(ip&&{remoteip:ip})})})
    if(response.ok) {
      const {success,hostname:host,action}=await response.json() as Claims
      result={success,hostname:host,action}
      ok=true
    }
  } catch {}
  return decide<Step>('identity.challenge',{ok,result,hostname})
}
function redirect(location:string) {
  return new Response(null,{status:302,headers:{Location:location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}})
}
// The Worker adds Secure to every cookie except on local HTTP.
function setCookie(name:'session'|'state'|'cooldown',value:string,facts:object) {
  const rule=decide<{name:string,attributes:string}>('identity.cookie',{name,...facts})
  return rule.name+'='+value+rule.attributes
}
function readCookie(request:Request,name:string) {
  return request.headers.get('cookie')?.split(/; */).find(item=>item.startsWith(name+'='))?.slice(name.length+1)??''
}
const encode=(bytes:Uint8Array)=>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
const random=()=>encode(crypto.getRandomValues(new Uint8Array(32)))

/** Browser sign-in needs a confidential client, because only that may introspect sessions. */
export const ssoEnabled=(env:SsoConfig)=>settings(env).browser
function post(env:SsoConfig,path:string,data:Record<string,string>) {
  const {base,client}=settings(env)
  return coreFetch(env,new Request(base+path,{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(names().identity.timeout_ms),
    body:new URLSearchParams({...data,client_id:client,client_secret:env.CORE_SSO_CLIENT_SECRET!})}))
}

// The cookie is "<sid>.<expires>.<HMAC>". Core still decides whether the session is good.
const hmacKey=(env:SsoConfig)=>crypto.subtle.importKey('raw',utf8.encode(env.CORE_SSO_CLIENT_SECRET),
  {name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
const signedText=(value:string)=>utf8.encode(names().identity.session_cookie+':'+value)
async function sessionCookie(env:SsoConfig,{sid,exp}:Claims) {
  const value=sid+'.'+exp
  const signature=await crypto.subtle.sign('HMAC',await hmacKey(env),signedText(value))
  return setCookie('session',value+'.'+encode(new Uint8Array(signature)),{exp,now:Math.floor(Date.now()/1000)})
}
/** Starts the browser session and ends any silent sign-in cooldown. */
async function signedIn(env:SsoConfig,claims:Claims,cookies:string[]) {
  cookies.push(await sessionCookie(env,claims),setCookie('cooldown','',{clear:true}))
}
async function cookieSid(request:Request,env:SsoConfig) {
  const [sid,exp,signature,extra]=readCookie(request,names().identity.session_cookie).split('.')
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
  const response=await post(env,'/introspect',{token:sid,app:names().identity.app})
  requireValid(response.ok)
  const claims=await response.json() as Claims
  // A logout can arrive while Core answers.
  if(!decide<boolean>('identity.lives',{active:claims.active,same:claims.sid===sid,ended:revoked(sid),
    claims:personFacts(claims)})) return null
  if(cache.size>=1000) cache.clear()
  cache.set(sid,{until:Date.now()+names().identity.check_ms,claims})
  return claims
}
async function browserClaims(request:Request,env:SsoConfig) {
  const sid=await cookieSid(request,env)
  return sid?await introspect(env,sid):null
}
/** The claims of the caller, or null if their credential is not good. Throws if Core cannot answer for a cookie. */
async function callerClaims(request:Request,env:SsoConfig):Promise<Claims|null> {
  const authorization=request.headers.get('authorization')??''
  if(!isBearer(authorization)) return browserClaims(request,env)
  try {
    const claims=await bearerClaims(authorization,env)
    project(claims)
    return claims
  } catch {
    return null
  }
}
/** The caller's Core session ID, or null. Never log it, store it or pass it to the program. */
export async function sessionId(request:Request,env:SsoConfig) {
  const sid=(await callerClaims(request,env))?.sid
  return typeof sid==='string'?sid:null
}
type TurnPlan={method:string,path:string,redirect:'error',authorization:string,session_header:string,content_type:string,
  api_version:string,task:string}
/** Asks Core to answer a Chief of Staff turn. The client secret proves this app and sid names the person. */
export async function coreTurn(env:SsoConfig,sid:string,payload:object,signal?:AbortSignal) {
  const {base,client}=settings(env)
  const plan=decide<TurnPlan>('edge.turn',{sso:ssoEnabled(env),session:Boolean(sid)})
  const {method,redirect,api_version,task}=plan
  const pair=[client,env.CORE_SSO_CLIENT_SECRET!].map(encodeURIComponent).join(':')
  return coreFetch(env,new Request(base+plan.path,{method,redirect,signal,
    headers:{authorization:plan.authorization+' '+btoa(pair),'content-type':plan.content_type,[plan.session_header]:sid},
    body:JSON.stringify({...payload,api_version,task})}))
}
export async function browserSession(request:Request,env:SsoConfig) {
  const claims=await browserClaims(request,env)
  return claims&&project(claims)
}
async function refusal(response:Response,password=false) {
  const {error}=await response.json().catch(()=>({})) as {error?:string}
  return send(decide<Reply>('identity.refusal',{error,password}))
}

async function start(url:URL,env:SsoConfig,cookies:string[]) {
  const state=random(),nonce=random(),verifier=random()
  const code_challenge=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(verifier))))
  cookies.push(setCookie('state',[state,nonce,verifier].join('.'),{}))
  return redirect(decide('identity.authorize',{env:envFacts(env),origin:url.origin,state,nonce,code_challenge,
    prompt:url.searchParams.get('prompt')??''}).location)
}
async function callback(request:Request,url:URL,env:SsoConfig,cookies:string[]) {
  const [state,nonce,verifier]=readCookie(request,names().identity.state_cookie).split('.')
  cookies.push(setCookie('state','',{clear:true}))
  const code=url.searchParams.get('code')
  const matched=Boolean(verifier)&&url.searchParams.get('state')===state
  const silent=decide<Reply|{location:string,cooldown:boolean}|null>('identity.silent',{state:matched,error:url.searchParams.get('error')})
  if(isReply(silent)) return send(silent)
  if(silent) {
    if(silent.cooldown) cookies.push(setCookie('cooldown','1',{}))
    return redirect(silent.location)
  }
  const refused=decide<Step>('identity.callback',{state:matched,error:url.searchParams.get('error'),code:Boolean(code)})
  if(refused) return send(refused)
  const response=await post(env,'/token',{grant_type:'authorization_code',code:code!,code_verifier:verifier,
    redirect_uri:url.origin+names().identity.callback})
  if(!response.ok) return refusal(response)
  const {id_token}=await response.json() as {id_token:string}
  const {sid,sub,nonce:returned}=await verifyToken(id_token,env)
  const mismatch=decide<Step>('identity.landed',{nonce:returned===nonce,sid:typeof sid==='string'})
  if(mismatch) return send(mismatch)
  const claims=await introspect(env,sid as string)
  const denied=decide<Step>('identity.admitted',{known:claims!==null,same:claims?.sub===sub})
  if(denied) return send(denied)
  await signedIn(env,claims!,cookies)
  return redirect('/')
}

const kindOf=(value:unknown)=>value===undefined?'missing':typeof value!=='string'?'other':value?'text':'blank'
// Password sign-in for clients released before single sign-on. Core checks the password.
async function login(request:Request,url:URL,env:SsoConfig,cookies:string[]) {
  const raw=await request.text()
  let body:Record<string,string>={}
  let parsed=true
  try{body={...JSON.parse(raw)}}catch{parsed=false}
  const token:unknown=body['cf-turnstile-response']
  const step=decide<Reply|{do:string}>('identity.login',{length:raw.length,parsed,token:typeof token==='string'?token.length:0,
    env:{TURNSTILE_SITE_KEY:env.TURNSTILE_SITE_KEY,TURNSTILE_REQUIRED:env.TURNSTILE_REQUIRED,
      turnstile_secret:Boolean(env.TURNSTILE_SECRET_KEY?.trim())}})
  if(isReply(step)) return send(step)
  if(step.do==='challenge') {
    const blocked=await verifyTurnstile(request,env,token as string,url.hostname)
    if(blocked) return send(blocked)
  }
  const {password,surface,mfa_code}=body
  const username=body.username||body.email
  const invalid=decide<Step>('identity.fields',{fields:{username:kindOf(username),password:kindOf(password),
    surface:kindOf(surface),mfa_code:kindOf(mfa_code)}})
  if(invalid) return send(invalid)
  const response=await post(env,'/token',{grant_type:'password',scope:names().identity.scope,username,password,
    ...(surface&&{surface}),...(mfa_code&&{mfa_code})})
  if(!response.ok) return refusal(response,true)
  const {sid,access_token}=await response.json() as {sid:string,access_token:string}
  const claims=await introspect(env,sid)
  if(!claims) {
    await post(env,'/revoke',{token:sid}).catch(()=>{})
    return reason('access_denied')
  }
  const {cookie,body:reply}=decide<{cookie:boolean,body:object}>('identity.signedin',{surface,claims:personFacts(claims)})
  if(cookie) await signedIn(env,claims,cookies)
  return json({...reply,token:access_token})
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
  cookies.push(setCookie('session','',{clear:true}))
  return send(decide<Reply>('identity.logout',{env:envFacts(env),origin:url.origin}))
}
async function backchannelLogout(request:Request,env:SsoConfig) {
  const raw=await request.text()
  if(raw.length>names().identity.body_limit) return reason('too_large')
  try {
    const {events,sid,nonce}=await verifyToken(new URLSearchParams(raw).get('logout_token')??'',env,'logout+jwt')
    const reply=decide<Reply>('identity.backchannel',{sid:typeof sid==='string',claims:{events,nonce:nonce===undefined?undefined:true}})
    if(reply.status===200) revoke(sid as string)
    return send(reply)
  } catch {
    return reason('invalid_request')
  }
}

const themeField=(value:unknown)=>typeof value==='string'?JSON.stringify(value):'null'
/** Reads or saves theme_preference on the caller's Core profile, using their own Core session.
 * An older, refusing or unreachable Core returns synced false, so the browser keeps its own copy. */
export async function profileTheme(route:'theme-read'|'theme-write',request:Request,env:SsoConfig,legacy:()=>Promise<unknown>) {
  let sid:unknown
  const {browser,base}=settings(env)
  if(browser) {
    try {
      const claims=await callerClaims(request,env)
      if(!claims) return reason('signed_out')
      sid=claims.sid
    } catch {
      return reason('identity_unavailable')
    }
  } else if(!await legacy()) return reason('signed_out')
  const write=route==='theme-write'
  let theme='null'
  if(write) {
    const raw=await request.text()
    if(raw.length>names().identity.body_limit) return reason('too_large')
    let field:unknown
    try{field=JSON.parse(raw)?.theme_preference}catch{return reason('invalid_request')}
    theme=invokeProfile('preference',themeField(field))
    if(theme==='null') return reason('invalid_request')
  }
  let saved='null'
  if(typeof sid==='string') try {
    const response=await coreFetch(env,new Request(base+'/api/profile/theme',{method:request.method,redirect:'error',
      headers:{authorization:'Bearer '+sid,...(write&&{'content-type':'application/json'})},
      body:write?JSON.stringify({theme_preference:JSON.parse(theme)}):undefined,
      signal:AbortSignal.timeout(names().identity.timeout_ms)}))
    if(response.ok) saved=themeField((await response.json() as Claims|null)?.theme_preference)
  } catch {}
  return json(JSON.parse(invokeProfile('result',theme,saved)))
}

type AuthRoute='session'|'backchannel'|'start'|'callback'|'login'|'logout'
/** The public /api/auth routes. legacy resolves a session when browser sign-in through Core is off. */
export async function handleAuth(route:AuthRoute,request:Request,url:URL,env:SsoConfig,cookies:string[],
  legacy:()=>Promise<Record<string,any>|null>) {
  const enabled=ssoEnabled(env)
  try {
    if(route==='backchannel') return await backchannelLogout(request,env)
    if(route==='session') {
      const session=enabled?null:await legacy()
      const claims=enabled?await callerClaims(request,env):session&&{...session.identity,sub:session.identity.user_id}
      return send(decide<Reply>('identity.session',{enabled,claims:claims&&personFacts(claims),
        cooldown:readCookie(request,names().identity.cooldown_cookie)!==''}))
    }
    if(!enabled) return await browserAuthFailure(request,reason('sso_not_configured'))
    if(route==='start') return await browserAuthFailure(request,await start(url,env,cookies))
    if(route==='callback') return await browserAuthFailure(request,await callback(request,url,env,cookies))
    return await (route==='login'?login(request,url,env,cookies):logout(request,url,env,cookies))
  } catch {
    return await browserAuthFailure(request,reason('identity_unavailable'))
  }
}
