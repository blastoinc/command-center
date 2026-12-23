import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {readFileSync} from 'node:fs'
import {renderToStaticMarkup} from 'react-dom/server'
import identity,{IdentityDO} from '../../identity/index.mjs'
import access from '../../shared/rbac.js'
import entitlements from '../../shared/entitlements.js'
import worker,{Tenant} from '../worker'
import {SignIn} from '../src/signin'
import {admin,licenseKey,testLicense} from './core-fixture'

const password=crypto.randomUUID()
const owner={username:'Pat Lee',email:'Pat@example.test',password}
const user={username:owner.username,email:owner.email,role:'owner'}
beforeEach(()=>{vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('Unexpected request')}))})
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})

async function start(settings:Record<string,string>={}){
  const {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(':memory:')
  const sql={exec:(query:string,...values:any[])=>db.prepare(query).all(...values)}
  const env:any={LICENSE_TENANT_ID:'a',...settings}
  const actor=new IdentityDO({storage:{sql}},env)
  env.IDENTITY_STATE={idFromName:(name:string)=>name,get:()=>actor}
  const send=(path:string,body?:unknown,headers:Record<string,string>={},origin='https://identity')=>
    identity.fetch(new Request(origin+path,{method:body?'POST':'GET',
      headers:{'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined}),env) as Promise<Response>
  return {db,env,send}
}
const session=(response:Response)=>/^cc_session=([\w-]{43});/.exec(response.headers.get('set-cookie')||'')![1]

describe('identity Worker',()=>{
  it('creates one owner and stores only hashes',async()=>{
    const {db,send}=await start()
    expect(await (await send('/api/auth/me')).json()).toEqual(
      {authenticated:false,ownerNeeded:true,inviteRequired:false,user:null})
    const response=await send('/api/auth/setup',owner)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ok:true,user})
    const token=session(response)
    expect(response.headers.get('set-cookie')).toBe(
      `cc_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400; Secure`)
    const stored=JSON.stringify([db.prepare('SELECT * FROM owner').all(),db.prepare('SELECT * FROM session').all()])
    expect(stored).not.toContain(password)
    expect(stored).not.toContain(token)
    expect(await (await send('/api/auth/me',undefined,{cookie:'cc_session='+token})).json()).toEqual(
      {authenticated:true,ownerNeeded:false,inviteRequired:false,user})
    const again=await send('/api/auth/setup',{...owner,username:'other'})
    expect(again.status).toBe(409)
    expect(await again.json()).toEqual({error:'owner_exists'})
  })
  it('lets only one of two concurrent setups succeed',async()=>{
    const {send}=await start()
    const replies=await Promise.all(['one','two'].map(username=>send('/api/auth/setup',{username,password})))
    expect(replies.map(r=>r.status)).toEqual([200,409])
  })
  it('validates setup and derives the missing username or email',async()=>{
    const {send}=await start()
    for(const body of [{password},{...owner,password:'short'},{...owner,email:'invalid'},[],{...owner,username:'x'.repeat(101)}])
      expect((await send('/api/auth/setup',body)).status).toBe(400)
    const fromEmail=await send('/api/auth/setup',{email:owner.email,password})
    expect(await fromEmail.json()).toMatchObject({user:{username:'Pat',email:owner.email}})
    const other=await start()
    const fromName=await other.send('/api/auth/setup',{username:'pat',password},{},'http://identity')
    expect(fromName.headers.get('set-cookie')).not.toContain('Secure')
    expect(await fromName.json()).toMatchObject({user:{username:'pat',email:'pat'}})
  })
  it('returns a session that the control plane accepts, until it expires',async()=>{
    vi.useFakeTimers({toFake:['Date']})
    const {env,send}=await start()
    const token=session(await send('/api/auth/setup',owner))
    for(const headers of [{cookie:'a=b; cc_session='+token},{authorization:'Bearer '+token}] as Record<string,string>[]){
      const response=await send('/session',undefined,headers)
      expect(response.status).toBe(200)
      const data=await response.json()
      expect(data).toEqual({
        identity:{tenant_id:'a',user_id:'Pat-Lee',role:'owner',store_ids:[],team_ids:[]},
        manifest:{tenant_id:'a',revision:1,products:['vibe','pulse'],standards:['vibe','pulse'],
          bots:['chief','engineer'],package_tier:'complete',monthly_allowance:1000,policy:'usage_pack',rpm:60,tpm:100000},
        surface:'web'
      })
      expect(access.principal(data.identity).account).toBe(true)
      expect(entitlements.validateManifest(data.manifest)).toEqual(data.manifest)
    }
    for(const cookie of ['','cc_session=','cc_session='+'A'.repeat(43)]){
      const response=await send('/session',undefined,{cookie})
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({})
    }
    const cookie='cc_session='+token
    env.LICENSE_TENANT_ID='not valid'
    expect((await send('/session',undefined,{cookie})).status).toBe(503)
    delete env.LICENSE_TENANT_ID
    expect(await (await send('/session',undefined,{cookie})).json()).toMatchObject({identity:{tenant_id:'default'}})
    vi.setSystemTime(Date.now()+86400000)
    expect((await send('/session',undefined,{cookie})).status).toBe(401)
  })
  it('signs in by username or email and deletes the session on logout',async()=>{
    const {send}=await start()
    expect((await send('/api/auth/login',owner)).status).toBe(401)
    await send('/api/auth/setup',owner)
    for(const body of [{username:'pat lee',password},{email:'PAT@EXAMPLE.TEST',password},{username:owner.email,password}])
      expect((await send('/api/auth/login',body)).status).toBe(200)
    for(const body of [{username:owner.username,password:password+'x'},{username:'other',password},{password},{username:owner.username}]){
      const response=await send('/api/auth/login',body)
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({error:'invalid_credentials'})
      expect(response.headers.has('set-cookie')).toBe(false)
    }
    const cookie='cc_session='+session(await send('/api/auth/login',owner))
    expect((await send('/session',undefined,{cookie})).status).toBe(200)
    const logout=await send('/api/auth/logout',{},{cookie})
    expect(await logout.json()).toEqual({ok:true})
    expect(logout.headers.get('set-cookie')).toMatch(/^cc_session=; .*Max-Age=0/)
    expect((await send('/session',undefined,{cookie})).status).toBe(401)
  })
  it('redeems a required invite with Admin before it creates the owner',async()=>{
    const secret=crypto.randomUUID()
    const {send}=await start({BLASTO_INVITE_SERVICE_SECRET:secret,ADMIN_PUBLIC_URL:'https://admin.example.test/'})
    let status=400
    const calls:Request[]=[]
    vi.stubGlobal('fetch',async(input:string,init:RequestInit)=>{
      calls.push(new Request(input,init))
      return Response.json({},{status})
    })
    const missing=await send('/api/auth/setup',owner)
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({error:'invite_required'})
    expect(calls).toHaveLength(0)
    const body={...owner,invite_code:'code'}
    expect((await send('/api/auth/setup',body)).status).toBe(403)
    status=500
    expect((await send('/api/auth/setup',body)).status).toBe(503)
    expect(await (await send('/api/auth/me')).json()).toMatchObject({ownerNeeded:true,inviteRequired:true})
    status=200
    expect((await send('/api/auth/setup',body)).status).toBe(200)
    const request=calls.at(-1)!
    expect(request.url).toBe('https://admin.example.test/api/v1/invites/redeem')
    expect(request.headers.get('x-blasto-service-secret')).toBe(secret)
    expect(await request.json()).toEqual({code:'code',email:owner.email,username:owner.username,product:'command-center'})
  })
})

describe('sign-in through the web Worker',()=>{
  async function web(){
    const {env:state}=await start()
    vi.stubGlobal('fetch',(input:RequestInfo|URL,init?:RequestInit)=>admin(new Request(input,init)))
    const calls:Request[]=[]
    const env:any={ASTRA_MODEL_ID:'astra-6.3-ultra',BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:licenseKey,
      IDENTITY:{fetch:(request:Request)=>{calls.push(request.clone());return identity.fetch(request,state)}}}
    const tenant=new Tenant({storage:{sql:{exec:()=>[]},transactionSync:(fn:()=>void)=>fn(),setAlarm:async()=>{}}} as any,env)
    env.TENANTS={idFromName:(name:string)=>name,get:()=>tenant}
    const send=(path:string,body?:unknown,headers:Record<string,string>={},origin='https://example.test')=>
      worker.fetch(new Request(origin+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',...headers},
        body:body?JSON.stringify(body):undefined}),env)
    return {env,calls,send}
  }
  it('forwards sign-in, opens home with the cookie and signs out',async()=>{
    const {calls,send}=await web()
    expect((await send('/api/home')).status).toBe(401)
    expect(await (await send('/api/auth/me?x=1')).json()).toMatchObject({authenticated:false,ownerNeeded:true})
    expect(calls.at(-1)!.url).toBe('https://identity/api/auth/me')
    const setup=await send('/api/auth/setup',owner,{origin:'https://example.test'})
    expect(await setup.json()).toEqual({ok:true,user})
    expect(setup.headers.getSetCookie()).toHaveLength(1)
    expect(setup.headers.get('set-cookie')!.match(/Secure/g)).toHaveLength(1)
    const cookie='cc_session='+session(setup)
    const home=await send('/api/home',undefined,{cookie})
    expect(home.status).toBe(200)
    expect(await home.json()).toMatchObject({me:{tenant_id:'a',user_id:'Pat-Lee',role:'owner'}})
    const failed=await send('/api/auth/login',{...owner,password:'incorrect'})
    expect(failed.status).toBe(401)
    expect(await failed.json()).toEqual({error:'invalid_credentials'})
    const logout=await send('/api/auth/logout',{},{cookie})
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')
    expect((await send('/api/home',undefined,{cookie})).status).toBe(401)
  })
  it('keeps the origin, content type, method and size checks',async()=>{
    const {env,calls,send}=await web()
    expect((await send('/api/auth/login',owner,{origin:'https://other.test'})).status).toBe(403)
    expect((await send('/api/auth/login',owner,{'content-type':'text/plain'})).status).toBe(403)
    expect((await send('/api/auth/login',{password:'x'.repeat(65536)})).status).toBe(413)
    expect((await worker.fetch(new Request('https://example.test/api/auth/me',{method:'DELETE',
      headers:{'content-type':'application/json'}}),env)).status).toBe(404)
    expect(calls).toHaveLength(0)
    env.IDENTITY.fetch=async()=>{throw Error()}
    expect((await send('/api/auth/me')).status).toBe(503)
    delete env.IDENTITY
    expect((await send('/api/auth/me')).status).toBe(401)
  })
  it('omits Secure only for local HTTP',async()=>{
    const {env,send}=await web()
    env.BLASTO_LOCAL_MODE='true'
    const response=await send('/api/auth/setup',owner,{},'http://localhost')
    expect(response.headers.get('set-cookie')).not.toContain('Secure')
  })
})

it('renders localized sign-in and owner setup forms',()=>{
  for(const lang of ['en','es']){
    const catalog=JSON.parse(readFileSync(new URL('../../shared/locales/'+lang+'.json',import.meta.url),'utf8')) as Record<string,string>
    const render=(ownerNeeded:boolean,inviteRequired:boolean)=>renderToStaticMarkup(
      <SignIn auth={{ownerNeeded,inviteRequired}} t={key=>catalog[key]} submit={async()=>{}}/>)
    expect(render(false,true)).toContain(catalog.usernameOrEmail)
    expect(render(false,true)).not.toContain('invite_code')
    expect(render(true,false)).toContain(catalog.ownerSetup)
    expect(render(true,false)).not.toContain('invite_code')
    expect(render(true,true)).toContain(catalog.inviteCode)
  }
})
