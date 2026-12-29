import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {renderToStaticMarkup} from 'react-dom/server'
import worker from '../worker'
import {nativeClients} from '../worker/sso'
import {SignIn,SignInErrorBanner,shouldAutoSignIn,silentLoginUrl,takeSignInError,takeSilentCheck} from '../src/signin'
import {admin,coreFixture} from './core-fixture'

const core='https://core.example.test'
const origin='https://example.test'
const client='command-center'
const event='http://schemas.openid.net/event/backchannel-logout'
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})

// A Core that follows cloudflare/src/idp.ts in blastoinc/core.
async function setup(){
  const fixture=await coreFixture('RS256',core)
  const {env,sign,manifest,now}=fixture
  const secret=crypto.randomUUID(),password=crypto.randomUUID(),sid=crypto.randomUUID()
  delete env.SSO_CLIENT_ID
  Object.assign(env,{CORE_SSO_URL:core+'/',CORE_SSO_CLIENT_SECRET:secret})
  const user={sub:'x',sid,username:'pat',email:'pat@example.test',tenant_id:'a',role:'owner',store_ids:[] as string[],
    team_ids:[],product_scopes:['pulse'],permissions:['command_center:read'],surface:'web',manifest}
  const state={live:true,allowed:true,down:false,nonce:'',challenge:'',code:crypto.randomUUID()}
  const turnstile={ok:true,success:true,hostname:'example.test',action:'login'}
  const calls:{path:string,data:Record<string,string>}[]=[]
  const answer=async(request:Request)=>{
    const {pathname}=new URL(request.url)
    if(request.method==='GET') return fixture.mockFetch(request)
    const data=Object.fromEntries(new URLSearchParams(await request.text()))
    calls.push({path:pathname,data})
    if(state.down) return Response.json({},{status:503})
    if(pathname==='/revoke'){
      if(data.token===sid) state.live=false
      return Response.json({ok:true})
    }
    if(data.client_id!==client||data.client_secret!==secret) return Response.json({error:'invalid_client'},{status:401})
    if(pathname==='/introspect') return Response.json(state.live&&state.allowed&&data.token===sid&&data.app==='command_center'?
      {active:true,...user,exp:now+86400}:{active:false})
    if(pathname!=='/token') throw Error('Unexpected request')
    const token=(extra:object)=>sign({...user,aud:client,azp:client,...extra})
    if(data.grant_type==='password'){
      if(data.password!==password||![user.username,user.email].includes(data.username))
        return Response.json({error:'invalid_grant'},{status:400})
      return state.allowed?Response.json({sid,access_token:await token({token_use:'access',surface:data.surface||'web'})}):
        Response.json({error:'access_denied'},{status:403})
    }
    const challenge=createHash('sha256').update(data.code_verifier).digest('base64url')
    if(data.code!==state.code||challenge!==state.challenge||data.redirect_uri!==origin+'/api/auth/sso/callback')
      return Response.json({error:'invalid_grant'},{status:400})
    return Response.json({id_token:await token({token_use:'id',nonce:state.nonce})})
  }
  const network=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const request=new Request(input,init)
    if(request.url==='https://challenges.cloudflare.com/turnstile/v0/siteverify'){
      const data=Object.fromEntries(new URLSearchParams(await request.text()))
      calls.push({path:'/turnstile',data})
      if(!turnstile.ok) return Response.json({},{status:503})
      return Response.json({success:turnstile.success,hostname:turnstile.hostname,action:turnstile.action})
    }
    return request.url.startsWith(core)?answer(request):admin(request)
  })
  vi.stubGlobal('fetch',network)
  const send=(path:string,body?:unknown,headers:Record<string,string>={})=>
    worker.fetch(new Request(origin+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',...headers},
      body:body?JSON.stringify(body):undefined}),env)
  const start=async()=>{
    const response=await send('/api/auth/sso/login')
    const target=new URL(response.headers.get('location')!)
    state.nonce=target.searchParams.get('nonce')!
    state.challenge=target.searchParams.get('code_challenge')!
    return {response,target,cookie:response.headers.get('set-cookie')!.split(';')[0]}
  }
  const finish=(started:Awaited<ReturnType<typeof start>>,query:Record<string,string>={},cookie=started.cookie)=>
    send('/api/auth/sso/callback?'+new URLSearchParams({code:state.code,
      state:started.target.searchParams.get('state')!,...query}),undefined,{cookie})
  const signIn=async()=>cookieOf(await finish(await start()))
  const backchannel=(token:string)=>worker.fetch(new Request(origin+'/api/auth/sso/backchannel-logout',{method:'POST',
    body:new URLSearchParams({logout_token:token})}),env)
  const logoutToken=(claims:object={},typ='logout+jwt')=>sign({aud:client,azp:client,sid,surface:undefined,
    tenant_id:undefined,role:undefined,manifest:undefined,events:{[event]:{}},...claims},{typ})
  return {env,sign,state,user,sid,secret,password,calls,network,answer,send,start,finish,signIn,backchannel,logoutToken,turnstile}
}
const cookieOf=(response:Response)=>response.headers.getSetCookie().find(x=>/^cc_session=[^;]/.test(x))?.split(';')[0]??''
const account={id:'x',username:'pat',email:'pat@example.test',role:'owner',permissions:['command_center:read']}
let sso:Awaited<ReturnType<typeof setup>>
beforeEach(async()=>{sso=await setup()})

describe('Chief of Staff through Core',()=>{
  const turn=(headers:Record<string,string>,prompt='Brief me')=>sso.send('/api/chief-of-staff/turn',{prompt},headers)
  function answerTurns(reply:()=>Response){
    const seen:Request[]=[]
    const {network}=sso,other=network.getMockImplementation()!
    network.mockImplementation(async(input,init)=>{
      const request=new Request(input,init)
      if(request.url!==core+'/api/v1/ai/route') return other(request)
      seen.push(request)
      return reply()
    })
    return seen
  }
  const summary=()=>Response.json({ok:true,model:'provider-model',model_id:'astra-6.3-ultra',text:'Summary'})
  it('asks as the signed-in person with the client secret',async()=>{
    const cookie=await sso.signIn(),seen=answerTurns(summary)
    const response=await turn({cookie})
    expect(await response.json()).toMatchObject({text:'Summary'})
    const native=await sso.sign({...sso.user,aud:'command-center-desktop',azp:'command-center-desktop',surface:'desktop'})
    expect(await (await turn({authorization:'Bearer '+native})).json()).toMatchObject({text:'Summary'})
    expect(seen).toHaveLength(2)
    for(const request of seen){
      expect(request.headers.get('authorization')).toBe('Basic '+btoa(client+':'+sso.secret))
      expect(request.headers.get('x-blasto-session')).toBe(sso.sid)
      expect(request.headers.get('cookie')).toBeNull()
      expect(request.redirect).toBe('error')
    }
    const sent=await seen[0].text()
    expect(JSON.parse(sent)).toMatchObject({api_version:'1',task:'command_center.turn',model_id:'astra-6.3-ultra',
      locale:'en',prompt:'Brief me',max_output_tokens:640})
    expect(sent).not.toContain(sso.sid)
    expect(sent).not.toContain(sso.secret)
  })
  it('reports an outage when Core refuses and rejects another model',async()=>{
    const cookie=await sso.signIn()
    answerTurns(()=>Response.json({code:'AI_NOT_CONFIGURED'},{status:503}))
    expect(await (await turn({cookie})).json()).toMatchObject({error:'outage'})
    answerTurns(()=>Response.json({model_id:'other',text:'Summary'}))
    expect((await turn({cookie})).status).toBe(503)
  })
  it('keeps a configured ASTRA service and refuses signed-out callers',async()=>{
    const cookie=await sso.signIn(),seen=answerTurns(summary)
    sso.env.ASTRA={fetch:async()=>Response.json({model_id:'astra-6.3-ultra',text:'Binding'})}
    expect(await (await turn({cookie})).json()).toMatchObject({text:'Binding'})
    delete sso.env.ASTRA
    sso.state.live=false
    expect((await turn({})).status).toBe(401)
    expect(seen).toHaveLength(0)
  })
})

describe('browser sign-in through Core',()=>{
  it('starts an authorization code flow with S256',async()=>{
    const {response,target}=await sso.start()
    expect(response.status).toBe(302)
    expect(target.origin+target.pathname).toBe(core+'/authorize')
    expect(Object.fromEntries(target.searchParams)).toMatchObject({response_type:'code',client_id:client,
      redirect_uri:origin+'/api/auth/sso/callback',scope:'openid profile email',code_challenge_method:'S256'})
    expect(target.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/)
    expect(target.searchParams.get('prompt')).toBeNull()
    const cookie=response.headers.get('set-cookie')!
    expect(cookie).toMatch(/^blasto_sso_state=.+; Path=\/api\/auth\/sso; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/)
    // The verifier must never leave the cookie.
    expect(target.href).not.toContain(cookie.split(';')[0].split('.')[2])
  })
  it('exchanges the code, introspects the session and opens home',async()=>{
    const {start,finish,send,calls,sid,secret}=sso
    const response=await finish(await start())
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/')
    const cookies=response.headers.getSetCookie()
    expect(cookies).toHaveLength(3)
    expect(cookies[0]).toMatch(/^blasto_sso_state=; .*Max-Age=0/)
    expect(cookies[1]).toMatch(/^cc_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/)
    expect(cookies[2]).toMatch(/^blasto_sso_cooldown=; Path=\/; .*Max-Age=0/)
    expect(calls.map(x=>x.path)).toEqual(['/token','/introspect'])
    expect(calls[1].data).toEqual({token:sid,app:'command_center',client_id:client,client_secret:secret})
    const cookie=cookieOf(response)
    const home=await send('/api/home',undefined,{cookie})
    expect(home.status).toBe(200)
    expect(await home.json()).toMatchObject({me:{tenant_id:'a',user_id:'x',role:'owner'}})
    expect(await (await send('/api/auth/session',undefined,{cookie})).json()).toEqual(
      {authenticated:true,sso_enabled:true,sso_login_url:'/api/auth/sso/login',sso_silent_check:false,user:account})
  })
  it('passes only the verified browser credential and bound surface to Core intake',async()=>{
    const {env,signIn,user,send}=sso
    user.permissions=['command_center:operate']
    const cookie=await signIn()
    const calls:Request[]=[]
    env.CORE={fetch:async request=>{
      calls.push(request as Request)
      return Response.json({ok:true,tenant_id:'a'})
    }}
    const body={title:'Report',description:'No results',target_repo:'a/b'}
    const response=await send('/api/intake/bugs',body,{cookie:'other=1; '+cookie+'; extra=2',
      authorization:'Basic ignored','x-blasto-surface':'mobile','accept-language':'es'})
    expect(response.status).toBe(200)
    expect(calls).toHaveLength(1)
    const headers=calls[0].headers
    expect(headers.get('cookie')===cookie).toBe(true)
    expect(headers.has('authorization')).toBe(false)
    expect(headers.get('x-blasto-surface')).toBe('web')
    expect(headers.get('accept-language')).toBe('es')
    expect((await send('/api/intake/bugs',body,{cookie:cookie+'bad'})).status).toBe(401)
    expect(calls).toHaveLength(1)
  })
  it('rejects a wrong state, code, nonce or missing cookie without a session',async()=>{
    const {start,finish,state}=sso
    const attempt=async(query:Record<string,string>,error:string,cookie?:string)=>{
      const response=await finish(await start(),query,cookie)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({error})
      expect(cookieOf(response)).toBe('')
    }
    await attempt({state:'other'},'invalid_state')
    await attempt({},'invalid_state','')
    await attempt({code:'other'},'sign_in_failed')
    const started=await start()
    state.nonce='other'
    expect((await finish(started)).status).toBe(400)
  })
  it('returns 403 when Core denies Command Center',async()=>{
    const {start,finish,state,user}=sso
    const denied=async(query={})=>{
      const response=await finish(await start(),query)
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({error:'access_denied'})
      expect(cookieOf(response)).toBe('')
    }
    await denied({error:'access_denied'})
    state.allowed=false
    await denied()
    state.allowed=true
    // An owner whose permissions were all denied.
    user.permissions=[]
    await denied()
    expect((await sso.send('/api/auth/login',{username:'pat',password:sso.password})).status).toBe(403)
    // The refused password sign-in also revoked the session.
    Object.assign(state,{live:true})
    user.permissions=['command_center:read']
    // Core sends "*" for a manager without a store list. Command Center needs explicit stores.
    Object.assign(user,{role:'store_manager',store_ids:['*']})
    await denied()
  })
  it('follows changed permissions within 15 seconds',async()=>{
    vi.useFakeTimers({toFake:['Date']})
    const {signIn,send,user}=sso
    user.permissions=['command_center:read','command_center:admin']
    const cookie=await signIn()
    const sync=async()=>(await send('/api/entitlements/sync',{},{cookie})).status
    expect(await sync()).toBe(200)
    user.permissions=['command_center:read']
    vi.setSystemTime(Date.now()+15001)
    expect(await sync()).toBe(403)
    expect(await (await send('/api/auth/session',undefined,{cookie})).json()).toMatchObject({user:{permissions:user.permissions}})
    user.permissions=[]
    vi.setSystemTime(Date.now()+15001)
    expect((await send('/api/home',undefined,{cookie})).status).toBe(401)
    expect(await (await send('/api/auth/session',undefined,{cookie})).json()).toMatchObject({authenticated:false,user:null})
  })
  it('rejects forged cookies before it asks Core',async()=>{
    const {signIn,send,calls,sid}=sso
    const cookie=await signIn()
    const count=calls.length
    const [,exp,signature]=cookie.split('.')
    for(const value of [`cc_session=${sid}`,`cc_session=${sid}.${exp}.`,`cc_session=${sid}.${Number(exp)+1}.${signature}`,
      `cc_session=other.${exp}.${signature}`,cookie+'.x'])
      expect((await send('/api/home',undefined,{cookie:value})).status).toBe(401)
    expect(calls).toHaveLength(count)
  })
  it('caches introspection for 15 seconds, then follows Core and fails closed',async()=>{
    vi.useFakeTimers({toFake:['Date']})
    const {signIn,send,calls,state}=sso
    const cookie=await signIn()
    const checks=()=>calls.filter(x=>x.path==='/introspect').length
    await send('/api/home',undefined,{cookie})
    expect(checks()).toBe(1)
    vi.setSystemTime(Date.now()+15001)
    state.down=true
    expect((await send('/api/home',undefined,{cookie})).status).toBe(401)
    const session=await send('/api/auth/session',undefined,{cookie})
    expect(session.status).toBe(503)
    expect(await session.json()).toEqual({error:'identity_unavailable'})
    state.down=false
    expect((await send('/api/home',undefined,{cookie})).status).toBe(200)
    vi.setSystemTime(Date.now()+15001)
    state.allowed=false
    expect((await send('/api/home',undefined,{cookie})).status).toBe(401)
  })
  it('uses the CORE binding instead of the network',async()=>{
    const {env,signIn,network,answer}=sso
    const paths:string[]=[]
    env.CORE={fetch:async(input,init)=>{
      const request=new Request(input,init)
      paths.push(new URL(request.url).pathname)
      return answer(request)
    }}
    const cookie=await signIn()
    expect(cookie).not.toBe('')
    expect(paths).toEqual(['/token','/.well-known/openid-configuration','/.well-known/jwks.json','/introspect'])
    expect((await sso.send('/api/auth/logout',{},{cookie})).status).toBe(200)
    expect(paths.at(-1)).toBe('/revoke')
    expect(sso.calls.at(-1)?.data).toEqual({client_id:client,token:sso.sid,client_secret:sso.secret})
    expect(network).not.toHaveBeenCalled()
  })
})

describe('password sign-in for existing clients',()=>{
  it('delegates to Core and returns a usable token and cookie',async()=>{
    const {send,password,calls}=sso
    const response=await send('/api/auth/login',{email:'pat@example.test',password})
    expect(response.status).toBe(200)
    const {token,...body}=await response.json() as {token:string}
    expect(body).toEqual({ok:true,user:account})
    expect(calls[0].data).toMatchObject({grant_type:'password',username:'pat@example.test',scope:'openid profile email'})
    expect((await send('/api/home',undefined,{cookie:cookieOf(response)})).status).toBe(200)
    const Authorization='Bearer '+token
    expect((await send('/api/home',undefined,{Authorization})).status).toBe(200)
    expect(await (await send('/api/auth/session',undefined,{Authorization})).json()).toMatchObject({authenticated:true,user:account})
  })
  it('signs a native surface into the token and sets no web cookie',async()=>{
    const {send,password,calls}=sso
    const response=await send('/api/auth/login',{username:'pat',password,surface:'carplay'})
    expect(response.status).toBe(200)
    expect(calls[0].data.surface).toBe('carplay')
    expect(response.headers.has('set-cookie')).toBe(false)
  })
  it('reports refusals without a session',async()=>{
    const {send,password,state}=sso
    const attempt=async(body:unknown,status:number,error:string)=>{
      const response=await send('/api/auth/login',body)
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({error})
      expect(response.headers.has('set-cookie')).toBe(false)
    }
    await attempt({username:'pat',password:password+'x'},401,'invalid_credentials')
    await attempt({username:'pat'},400,'invalid_request')
    await attempt({username:'pat',password:1},400,'invalid_request')
    state.allowed=false
    await attempt({username:'pat',password},403,'access_denied')
    state.down=true
    await attempt({username:'pat',password},503,'identity_unavailable')
  })
})

describe('optional Turnstile for password login',()=>{
  const keys=()=>({TURNSTILE_SITE_KEY:crypto.randomUUID(),TURNSTILE_SECRET_KEY:crypto.randomUUID()})
  const token='turnstile-token'
  it('leaves password login, PKCE and bearer checks unchanged when Turnstile is off',async()=>{
    const {send,password,start,finish,sign,user,calls}=sso
    expect((await send('/api/auth/login',{username:'pat',password,'cf-turnstile-response':token})).status).toBe(200)
    expect(calls.some(x=>x.path==='/turnstile')).toBe(false)
    expect((await finish(await start())).status).toBe(302)
    expect((await send('/api/home',undefined,{Authorization:'Bearer '+await sign({...user,aud:client,azp:client})})).status).toBe(200)
  })
  it('accepts a valid token and refuses a missing or invalid one before Core',async()=>{
    const {env,send,password,calls,turnstile}=sso
    Object.assign(env,keys())
    const body={username:'pat',password}
    const refused=async(payload:unknown)=>{
      const before=calls.length
      const response=await send('/api/auth/login',payload)
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({error:'turnstile_failed'})
      expect(calls.slice(before).some(x=>x.path==='/token')).toBe(false)
    }
    await refused(body)
    turnstile.success=false
    await refused({...body,'cf-turnstile-response':token})
    turnstile.success=true
    turnstile.hostname='other.test'
    await refused({...body,'cf-turnstile-response':token})
    turnstile.hostname='example.test'
    turnstile.action='signup'
    await refused({...body,'cf-turnstile-response':token})
    turnstile.action='login'
    const response=await send('/api/auth/login',{...body,'cf-turnstile-response':token})
    expect(response.status).toBe(200)
    expect(calls.find(x=>x.path==='/turnstile')?.data).toMatchObject({secret:env.TURNSTILE_SECRET_KEY,response:token})
    expect(calls.some(x=>x.path==='/token')).toBe(true)
  })
  it('fails closed when Turnstile is only partly configured',async()=>{
    const {env,send,password,calls,start,finish,sign,user}=sso
    const blocked=async()=>{
      const before=calls.length
      const response=await send('/api/auth/login',{username:'pat',password,'cf-turnstile-response':token})
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({error:'turnstile_failed'})
      expect(calls.slice(before).some(x=>x.path==='/token'||x.path==='/turnstile')).toBe(false)
    }
    env.TURNSTILE_SITE_KEY=crypto.randomUUID()
    await blocked()
    delete env.TURNSTILE_SITE_KEY
    env.TURNSTILE_SECRET_KEY=crypto.randomUUID()
    await blocked()
    delete env.TURNSTILE_SECRET_KEY
    env.TURNSTILE_REQUIRED='true'
    await blocked()
    expect((await finish(await start())).status).toBe(302)
    expect((await send('/api/home',undefined,{Authorization:'Bearer '+await sign({...user,aud:client,azp:client})})).status).toBe(200)
  })
  it('keeps PKCE and bearer flows working when Turnstile is enabled',async()=>{
    const {env,start,finish,send,sign,user}=sso
    Object.assign(env,keys(),{TURNSTILE_REQUIRED:'true'})
    expect((await finish(await start())).status).toBe(302)
    expect((await send('/api/home',undefined,{Authorization:'Bearer '+await sign({...user,aud:client,azp:client})})).status).toBe(200)
  })
})

describe('sign-out',()=>{
  it('revokes the Core session and returns the global sign-out URL',async()=>{
    const {signIn,send,calls,sid}=sso
    const cookie=await signIn()
    const response=await send('/api/auth/logout',{},{cookie})
    expect(await response.json()).toEqual({ok:true,
      logout_url:core+'/logout?post_logout_redirect_uri='+encodeURIComponent(origin+'/')})
    expect(response.headers.get('set-cookie')).toMatch(/^cc_session=; .*Max-Age=0/)
    expect(calls.at(-1)).toMatchObject({path:'/revoke',data:{token:sid}})
    expect((await send('/api/home',undefined,{cookie})).status).toBe(401)
    expect(await (await send('/api/auth/session',undefined,{cookie})).json()).toMatchObject({authenticated:false,user:null})
  })
  it('still signs out here when Core cannot be reached',async()=>{
    const {signIn,send,state}=sso
    const cookie=await signIn()
    state.down=true
    expect((await send('/api/auth/logout',{},{cookie})).status).toBe(200)
    expect((await send('/api/home',undefined,{cookie})).status).toBe(401)
  })
  it('ends cookies and bearers at once on a signed backchannel logout',async()=>{
    const {signIn,send,sign,backchannel,logoutToken,sid}=sso
    const cookie=await signIn()
    const Authorization='Bearer '+await sign({aud:client,sid})
    const status=async(headers:Record<string,string>)=>(await send('/api/home',undefined,headers)).status
    const token=await logoutToken()
    for(const invalid of ['',token.slice(0,-8)+'AAAAAAAA',await logoutToken({},'JWT'),await logoutToken({events:{}}),
      await logoutToken({aud:'other',azp:'other'}),...await Promise.all(nativeClients.map(aud=>logoutToken({aud,azp:aud}))),await logoutToken({sid:undefined}),await logoutToken({nonce:'n'})])
      expect((await backchannel(invalid)).status).toBe(400)
    expect(await status({cookie})).toBe(200)
    expect(await status({Authorization})).toBe(200)
    const response=await backchannel(token)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ok:true})
    expect(await status({cookie})).toBe(401)
    expect(await status({Authorization})).toBe(401)
  })
})

describe('theme_preference on the Core profile',()=>{
  const path='/api/profile/theme'
  async function themed(){
    const cookie=await sso.signIn()
    const profile={theme_preference:'dark' as unknown,status:200}
    const seen:Request[]=[]
    const network=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const request=new Request(input,init)
      if(request.url!==core+path) return sso.network(input,init)
      seen.push(request.clone())
      if(request.method==='PUT'&&profile.status===200) Object.assign(profile,await request.json())
      return Response.json({theme_preference:profile.theme_preference},{status:profile.status,
        headers:{'set-cookie':'blasto_theme_preference=dark'}})
    })
    vi.stubGlobal('fetch',network)
    const theme=(value?:unknown,headers:Record<string,string>={cookie})=>worker.fetch(new Request(origin+path,{
      method:value===undefined?'GET':'PUT',headers:{'content-type':'application/json',...headers},
      body:value===undefined?undefined:JSON.stringify({theme_preference:value})}),sso.env)
    return {profile,seen,theme}
  }
  it('relays reads and writes with the Core session of the caller and nothing else',async()=>{
    const {seen,theme}=await themed()
    const read=await theme()
    expect(await read.json()).toEqual({theme_preference:'dark',synced:true})
    expect(read.headers.has('set-cookie')).toBe(false)
    expect(await (await theme('light')).json()).toEqual({theme_preference:'light',synced:true})
    expect(await (await theme()).json()).toEqual({theme_preference:'light',synced:true})
    expect(seen.map(x=>x.method)).toEqual(['GET','PUT','GET'])
    for(const request of seen){
      expect(request.headers.get('authorization')).toBe('Bearer '+sso.sid)
      expect(request.headers.has('cookie')).toBe(false)
    }
  })
  it('reports synced false when Core is older, refuses or returns another value',async()=>{
    const {profile,theme}=await themed()
    for(const status of [403,404,503]){
      profile.status=status
      expect(await (await theme()).json()).toEqual({theme_preference:null,synced:false})
      expect(await (await theme('light')).json()).toEqual({theme_preference:'light',synced:false})
    }
    Object.assign(profile,{status:200,theme_preference:'sepia'})
    expect(await (await theme()).json()).toEqual({theme_preference:null,synced:false})
  })
  it('refuses strangers, other origins and other values before it asks Core',async()=>{
    const {seen,theme}=await themed()
    expect((await theme(undefined,{})).status).toBe(401)
    expect((await theme('dark',{cookie:'cc_session=x.9999999999.y'})).status).toBe(401)
    expect((await theme('sepia')).status).toBe(400)
    expect((await theme(null)).status).toBe(400)
    const cookie=await sso.signIn()
    expect((await theme('dark',{cookie,origin:'https://other.test'})).status).toBe(403)
    expect(seen).toHaveLength(0)
  })
  it('keeps the choice local when browser sign-in through Core is off',async()=>{
    const {seen,theme}=await themed()
    delete sso.env.CORE_SSO_CLIENT_SECRET
    sso.env.IDENTITY={fetch:async()=>Response.json({identity:{tenant_id:'a',user_id:'u',role:'owner'},manifest:sso.user.manifest,surface:'web'})}
    expect(await (await theme('dark')).json()).toEqual({theme_preference:'dark',synced:false})
    expect(seen).toHaveLength(0)
  })
})

it('keeps the origin, content type, size and route checks',async()=>{
  const {send,password,calls}=sso
  const body={username:'pat',password}
  expect((await send('/api/auth/login',body,{origin:'https://other.test'})).status).toBe(403)
  expect((await send('/api/auth/login',body,{'content-type':'text/plain'})).status).toBe(403)
  expect((await send('/api/auth/login',{password:'x'.repeat(65536)})).status).toBe(413)
  expect((await send('/api/auth/setup',body)).status).toBe(404)
  expect(calls).toHaveLength(0)
})
it('reports that sign-in is off without a client secret and keeps a custom IDENTITY session',async()=>{
  const {env,send,user}=sso
  delete env.CORE_SSO_CLIENT_SECRET
  expect(await (await send('/api/auth/session')).json()).toEqual(
    {authenticated:false,sso_enabled:false,sso_login_url:'/api/auth/sso/login',sso_silent_check:false,user:null})
  expect((await send('/api/auth/sso/login')).status).toBe(503)
  const {manifest}=user
  env.IDENTITY={fetch:async()=>Response.json({identity:{tenant_id:'a',user_id:'u',role:'owner'},manifest,surface:'web'})}
  expect(await (await send('/api/auth/session')).json()).toMatchObject({authenticated:true,user:{id:'u',role:'owner'}})
})
it('accepts a native client ID next to the browser client',async()=>{
  const {env,send,sign}=sso
  Object.assign(env,{SSO_CLIENT_ID:'command-center-native',CORE_SSO_CLIENT_ID:client})
  for(const [aud,status] of [['command-center-native',200],[client,200],['vibe-web',401]] as const)
    expect((await send('/api/home',undefined,{Authorization:'Bearer '+await sign({aud,azp:aud})})).status).toBe(status)
})
it.each([undefined,'command-center-native'])('accepts the desktop and mobile clients with SSO_CLIENT_ID %s',async extra=>{
  const {env,send,sign,user}=sso
  if(extra) Object.assign(env,{SSO_CLIENT_ID:extra,CORE_SSO_CLIENT_ID:client})
  const spec=JSON.parse(readFileSync(new URL('../../spec/service.blastospec',import.meta.url),'utf8'))
  expect(nativeClients).toEqual(['command-center-desktop','command-center-mobile'])
  expect(spec.invariants.find((x:{id:string})=>x.id==='authentication.native_client_ids').rule)
    .toBe('Native client IDs: '+nativeClients.join(', ')+'.')
  const check=async(claims:object,header={})=>{
    const headers={Authorization:'Bearer '+await sign({...user,...claims},header)}
    const session:any=await (await send('/api/auth/session',undefined,headers)).json()
    const {status}=await send('/api/home',undefined,headers)
    expect(session.authenticated).toBe(status===200)
    return status
  }
  for(const aud of [...nativeClients,client,...(extra?[extra]:[])]) expect(await check({aud,azp:aud})).toBe(200)
  for(const aud of nativeClients){
    expect(await check({aud:[aud,'api'],azp:aud})).toBe(200)
    for(const invalid of [{azp:'other'},{azp:client},{aud:[aud,'api']},{iss:'https://other.test'},{exp:1}])
      expect(await check({aud,...invalid})).toBe(401)
    expect(await check({aud,azp:aud},{alg:'none'})).toBe(401)
    expect(await check({aud,azp:aud},{kid:'unknown'})).toBe(401)
  }
  for(const aud of ['vibe-web','command-center-other']) expect(await check({aud,azp:aud})).toBe(401)
})
it('refuses an ID token for a native client in the browser sign-in',async()=>{
  const {start,finish,answer,network,sign,user,state}=sso
  const started=await start()
  network.mockImplementation(async(input,init)=>{
    const request=new Request(input,init)
    return new URL(request.url).pathname==='/token'?Response.json({id_token:await sign({...user,
      aud:nativeClients[0],azp:nativeClients[0],nonce:state.nonce})}):answer(request)
  })
  const response=await finish(started)
  expect(cookieOf(response)).toBe('')
})
it('renders a localized Core sign-in link',()=>{
  for(const lang of ['en','es']){
    const catalog=JSON.parse(readFileSync(new URL('../../shared/locales/'+lang+'.json',import.meta.url),'utf8')) as Record<string,string>
    const html=renderToStaticMarkup(<SignIn auth={{authenticated:false,sso_enabled:true,sso_login_url:'/api/auth/sso/login',sso_silent_check:false}}
      t={key=>catalog[key]}/>)
    expect(html).toContain('href="/api/auth/sso/login"')
    expect(html).toContain(catalog.signInCore)
    expect(html).not.toContain('<input')
    expect(html).not.toContain('role="alert"')
    // The shared card starts with the heading. The top bar already shows the logo and the app name.
    expect(html).toMatch(/^<div class="blasto-signin[^"]*"><section class="blasto-signin-card"><h1[^>]*>/)
    expect(html).not.toMatch(/<img|Command Center/)
  }
})
it('renders a prominent red alert for every failed sign-in',()=>{
  const codes=['invalid_credentials','sign_in_failed','mfa_required','turnstile_failed','identity_unavailable','network'] as const
  const keys={invalid_credentials:'signInErrorInvalidCredentials',sign_in_failed:'signInErrorFailed',
    mfa_required:'signInErrorMfaRequired',turnstile_failed:'signInErrorTurnstile',
    identity_unavailable:'signInErrorUnavailable',network:'signInErrorNetwork'}
  for(const lang of ['en','es']){
    const catalog=JSON.parse(readFileSync(new URL('../../shared/locales/'+lang+'.json',import.meta.url),'utf8')) as Record<string,string>
    const t=(key:string)=>catalog[key]
    for(const code of codes){
      const html=renderToStaticMarkup(<SignIn auth={{authenticated:false,sso_enabled:true,sso_login_url:'/api/auth/sso/login',sso_silent_check:false}}
        t={t} error={code}/>)
      expect(html).toContain('role="alert"')
      expect(html).toContain('aria-live="assertive"')
      expect(html).toContain('class="signin-error"')
      expect(html.indexOf('</h1>')).toBeLessThan(html.indexOf('role="alert"'))
      expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf('href="/api/auth/sso/login"'))
      expect(html).toContain(catalog.signInErrorTitle)
      expect(html).toContain(catalog[keys[code]])
    }
    const unknown=renderToStaticMarkup(<SignInErrorBanner error="stack_trace_internal" t={t}/>)
    expect(unknown).toContain(catalog.signInErrorFailed)
    expect(unknown).not.toContain('stack_trace_internal')
  }
})
it('reads a public sign-in error from the query and ignores unknown details',()=>{
  const seen:string[]=[]
  expect(takeSignInError('?signin_error=access_denied',url=>seen.push(url))).toBe('access_denied')
  expect(takeSignInError('signin_error=not-a-real-error&keep=1',url=>seen.push(url))).toBe('sign_in_failed')
  expect(takeSignInError('',url=>seen.push(url))).toBe('')
  expect(seen[0]).not.toContain('signin_error')
})
it('starts a silent Core sign-in only when the Worker allows it and this page has no reason to wait',()=>{
  const open={sso_silent_check:true,signInError:'',silentChecked:false,signedOut:false}
  expect(shouldAutoSignIn(open)).toBe(true)
  expect(shouldAutoSignIn({...open,signInError:'access_denied'})).toBe(false)
  expect(shouldAutoSignIn({...open,silentChecked:true})).toBe(false)
  expect(shouldAutoSignIn({...open,signedOut:true})).toBe(false)
  expect(shouldAutoSignIn({...open,sso_silent_check:false})).toBe(false)
  expect(silentLoginUrl('/api/auth/sso/login')).toBe('/api/auth/sso/login?prompt=none')
  const seen:string[]=[]
  expect(takeSilentCheck('?sso=checked&keep=1',url=>seen.push(url))).toBe(true)
  expect(takeSilentCheck('?sso=other',url=>seen.push(url))).toBe(false)
  expect(seen).toEqual(['/?keep=1'])
})
it('opens home from a valid session cookie without a second sign-in',async()=>{
  const cookie=await sso.signIn()
  expect(await (await sso.send('/api/auth/session',undefined,{cookie})).json()).toMatchObject({authenticated:true,user:account})
  expect((await sso.send('/api/home',undefined,{cookie})).status).toBe(200)
  expect(await (await sso.send('/api/auth/session')).json()).toMatchObject({authenticated:false,sso_enabled:true})
})
it('starts a silent Core check and returns to the sign-in card when Core has no session',async()=>{
  const started=await sso.send('/api/auth/sso/login?prompt=none')
  expect(started.status).toBe(302)
  const target=new URL(started.headers.get('location')!)
  expect(target.searchParams.get('prompt')).toBe('none')
  const cookie=started.headers.get('set-cookie')!.split(';')[0]
  const missed=await worker.fetch(new Request(origin+'/api/auth/sso/callback?'+new URLSearchParams({
    error:'login_required',state:target.searchParams.get('state')!}),{headers:{cookie}}),sso.env)
  expect(missed.status).toBe(302)
  expect(missed.headers.get('location')).toBe('/?sso=checked')
  const again=await worker.fetch(new Request(origin+'/api/auth/sso/callback?'+new URLSearchParams({
    error:'interaction_required',state:'other'}),{headers:{cookie}}),sso.env)
  expect(again.status).toBe(400)
  expect(await again.json()).toEqual({error:'invalid_state'})
  const interactive=await sso.send('/api/auth/sso/login?prompt=login')
  expect(new URL(interactive.headers.get('location')!).searchParams.get('prompt')).toBeNull()
})
it('starts the 90-second cooldown only after a silent check returns signed out and ends it at sign-in',async()=>{
  const cooldown=(response:Response)=>response.headers.getSetCookie().filter(x=>x.startsWith('blasto_sso_cooldown='))
  const mayCheck=async(cookie='')=>
    (await (await sso.send('/api/auth/session',undefined,cookie?{cookie}:{})).json() as {sso_silent_check:boolean}).sso_silent_check
  const answer=async(query:Record<string,string>,state?:string)=>{
    const started=await sso.send('/api/auth/sso/login?prompt=none')
    // Neither starting the check nor reading the session may start the cooldown.
    expect(cooldown(started)).toEqual([])
    const target=new URL(started.headers.get('location')!)
    return sso.send('/api/auth/sso/callback?'+new URLSearchParams({state:state??target.searchParams.get('state')!,...query}),
      undefined,{cookie:started.headers.get('set-cookie')!.split(';')[0]})
  }
  expect(cooldown(await sso.send('/api/auth/session'))).toEqual([])
  expect(await mayCheck()).toBe(true)
  const missed=await answer({error:'login_required'})
  expect(missed.headers.get('location')).toBe('/?sso=checked')
  expect(cooldown(missed)).toEqual(['blasto_sso_cooldown=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=90; Secure'])
  expect(await mayCheck('blasto_sso_cooldown=1')).toBe(false)
  // The browser drops the cookie after 90 seconds or when a sign-in clears it.
  expect(await mayCheck('blasto_sso_cooldown=')).toBe(true)
  // A forged state, a refusal or an outage says nothing about the Core session.
  expect(cooldown(await answer({error:'login_required'},'other'))).toEqual([])
  expect(cooldown(await answer({error:'access_denied'}))).toEqual([])
  sso.state.down=true
  expect(cooldown(await answer({code:sso.state.code}))).toEqual([])
  sso.state.down=false
  const cleared=['blasto_sso_cooldown=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure']
  expect(cooldown(await sso.finish(await sso.start()))).toEqual(cleared)
  expect(cooldown(await sso.send('/api/auth/login',{username:'pat',password:sso.password}))).toEqual(cleared)
})
it('returns browser sign-in failures to the login card',async()=>{
  const html={'accept':'text/html'}
  const failed=await sso.finish(await sso.start(),{state:'other'})
  expect(failed.status).toBe(400)
  expect(await failed.json()).toEqual({error:'invalid_state'})
  const started=await sso.start()
  const browser=await worker.fetch(new Request(origin+'/api/auth/sso/callback?'+new URLSearchParams({
    code:sso.state.code,state:'other'}),{headers:{...html,cookie:started.cookie}}),sso.env)
  expect(browser.status).toBe(302)
  expect(browser.headers.get('location')).toBe('/?signin_error=invalid_state')
  expect(await browser.text()).toBe('')
  sso.state.allowed=false
  const deniedStart=await sso.start()
  const denied=await worker.fetch(new Request(origin+'/api/auth/sso/callback?'+new URLSearchParams({
    code:sso.state.code,state:deniedStart.target.searchParams.get('state')!}),
    {headers:{...html,cookie:deniedStart.cookie}}),sso.env)
  expect(denied.status).toBe(302)
  expect(denied.headers.get('location')).toBe('/?signin_error=access_denied')
  sso.state.allowed=true
  sso.state.down=true
  const unavailableStart=await sso.start()
  const unavailable=await worker.fetch(new Request(origin+'/api/auth/sso/callback?'+new URLSearchParams({
    code:sso.state.code,state:unavailableStart.target.searchParams.get('state')!}),
    {headers:{...html,cookie:unavailableStart.cookie}}),sso.env)
  expect(unavailable.status).toBe(302)
  expect(unavailable.headers.get('location')).toBe('/?signin_error=identity_unavailable')
  sso.state.down=false
  delete sso.env.CORE_SSO_CLIENT_SECRET
  const unconfigured=await worker.fetch(new Request(origin+'/api/auth/sso/login',{headers:html}),sso.env)
  expect(unconfigured.status).toBe(302)
  expect(unconfigured.headers.get('location')).toBe('/?signin_error=sso_not_configured')
})
