import {afterEach,expect,it,vi} from 'vitest'
import {coreFixture,client,rule,signed} from './core-fixture'

afterEach(()=>{vi.unstubAllGlobals()})
async function setup(alg?:string,issuer?:string){
  const fixture=await coreFixture(alg,issuer)
  vi.stubGlobal('fetch',fixture.mockFetch)
  return fixture
}

it('verifies a Core ID token and projects only the signed identity and entitlements',async()=>{
  const {request,sign,calls}=await setup()
  const token=await sign({role:'store_manager',store_ids:['4'],team_ids:['red'],product_scopes:['pulse'],
    aud:['api',client],azp:client,user_id:'other'})
  const response=await request(token)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    me:{user_id:'x',tenant_id:'a',role:'store_manager',store_ids:['4'],team_ids:['red'],product_scopes:['pulse']},
    modules:{products:['pulse'],standards:['pulse']}})
  expect(calls.map(r=>r.url)).toEqual(['https://auth.blasto.dev/.well-known/openid-configuration',
    'https://auth.blasto.dev/.well-known/jwks.json'])
  expect(calls.every(r=>!r.headers.has('authorization'))).toBe(true)
})

it('verifies ES256 using the configured issuer',async()=>{
  const issuer='https://core.test/oidc'
  const {env,sign,request}=await setup('ES256',issuer)
  env.SSO_ISSUER_URL=issuer
  expect((await request(await sign())).status).toBe(200)
})

it('rejects invalid bearers before tenant lookup without falling back to IDENTITY',async()=>{
  const {request,sign,env,now,tenants,discovery,calls}=await setup()
  const fallback=vi.fn(async()=>Response.json({}))
  env.IDENTITY={fetch:fallback}
  const token=await sign()
  const [head,payload,sig]=token.split('.')
  const forged=head+'.'+payload+'.'+(sig[0]==='A'?'B':'A')+sig.slice(1)
  for(const invalid of [forged,'bad-token',await sign({},{alg:'none'}),await sign({},{kid:'unknown'})])
    expect((await request(invalid)).status).toBe(401)
  for(const invalid of [{iss:'https://other.test'},{aud:'other',azp:client},{azp:'other'},
    {aud:[client,'api']},{exp:now-60},{exp:undefined},{nbf:now+120},{iat:now+120},{iat:undefined},
    {sub:''},{tenant_id:'b'},{role:undefined},{manifest:undefined},{store_ids:[1]},
    {surface:'unknown'},{surface:'web',cc_surface:'carplay'}])
    expect((await request(await sign(invalid))).status).toBe(401)
  discovery.jwks_uri='https://other.test/keys'
  expect((await request(token)).status).toBe(401)
  expect(calls.every(r=>new URL(r.url).hostname==='auth.blasto.dev')).toBe(true)
  expect(fallback).not.toHaveBeenCalled()
  expect(tenants.size).toBe(0)
  delete env.IDENTITY
  expect((await request('')).status).toBe(401)
  delete env.SSO_CLIENT_ID
  expect((await request(token)).status).toBe(401)
})

it('enforces the permissions Core signs over the role',async()=>{
  const {request,sign,tenants}=await setup()
  const [read,operate,manage,admin]=['read','operate','manage','admin'].map(x=>'command_center:'+x)
  expect((await request(await sign({permissions:[]}))).status).toBe(401)
  expect((await request(await sign({permissions:['other:read']}))).status).toBe(401)
  expect((await request(await sign({permissions:read}))).status).toBe(401)
  expect(tenants.size).toBe(0)
  const status=async(claims:Record<string,unknown>,path:string,body:unknown)=>
    (await request(await sign(claims),path,body)).status
  // Denied to an owner.
  expect(await status({permissions:[read,operate,manage]},'entitlements/sync',{})).toBe(403)
  expect(await status({permissions:[read,operate,admin]},'standards',rule)).toBe(403)
  expect(await status({permissions:[read,operate,manage,admin]},'standards',rule)).toBe(200)
  // Allowed to an operator and a viewer.
  const scoped={store_ids:['4']}
  expect(await status({...scoped,role:'operator',permissions:[read,operate]},'entitlements/sync',{})).toBe(403)
  expect(await status({...scoped,role:'operator',permissions:[read,operate,admin]},'entitlements/sync',{})).toBe(200)
  const me:any=await (await request(await sign({...scoped,role:'viewer',permissions:[read,operate]}),'rbac/me')).json()
  expect(me).toMatchObject({role:'viewer',account:false})
  expect(me.permissions).toEqual(expect.arrayContaining(['bots:read','bots:pause','attention:act']))
  // Tokens without the claim keep the role.
  expect(await status({},'entitlements/sync',{})).toBe(200)
  expect(await status({...scoped,role:'viewer'},'standards',rule)).toBe(403)
})

it('routes only to the signed tenant despite query, header and body overrides',async()=>{
  const {request,sign,manifest,tenants}=await setup()
  const a=await sign()
  const b=await sign({tenant_id:'b',manifest:{...manifest,tenant_id:'b'}})
  const created:any=await (await request(b,'standards',rule)).json()
  const id=created.result.standard_id
  expect(await (await request(b,'standards')).json()).toHaveLength(1)
  const other=await request(a,'home?tenant_id=b',undefined,{'X-Tenant-Id':'b'})
  expect(await other.json()).toMatchObject({me:{tenant_id:'a'},standards:[]})
  expect((await request(a,'standards/'+id+'/publish',{})).status).toBe(403)
  expect((await request(a,'standards',{...rule,tenant_id:'b'})).status).toBe(403)
  expect(await (await request(a,'audit')).json()).toEqual([])
  expect(tenants.size).toBe(2)
})

it('binds undo, conversation, handoff and audit actor to sub even for peers with equal grants',async()=>{
  const {request,sign,env}=await setup()
  env.ASTRA_URL='https://astra.test/v1'
  const x=await sign(),y=await sign({sub:'y'})
  const draft:any=await (await request(y,'standards',{...rule,user_id:'x',actor:'x'})).json()
  const pin:any=await (await request(y,'handoff/desk',{standard_id:draft.result.standard_id})).json()
  await request(y,'chief-of-staff/turn',{prompt:'Private question'})
  expect(await (await request(y)).json()).toMatchObject({
    history:[{prompt:'Private question'}],attention:[{id:pin.id}]})
  expect(await (await request(x)).json()).toMatchObject({history:[],attention:[]})
  expect((await request(x,'handoff/dismiss',{id:pin.id})).status).toBe(403)
  expect((await request(x,'undo',{id:draft.undo,user_id:'y'})).status).toBe(403)
  expect(await (await request(y,'audit')).json()).toMatchObject([{actor:'y'}])
  expect((await request(y,'undo',{id:draft.undo})).status).toBe(200)
})

it('rejects unbound Core sessions before tenant lookup on reads, streams and writes',async()=>{
  const {request,sign,tenants}=await setup()
  const token=await sign({surface:undefined})
  expect((await request('','health')).status).toBe(200)
  for(const path of ['health','home','sync/stream','standards']){
    const response=await request(token,path,path==='standards'?rule:undefined,{'X-Surface':'web'})
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({error:'surface_required'})
  }
  expect(tenants.size).toBe(0)
  const web=await sign()
  expect(await (await request(web,'standards')).json()).toEqual([])
  expect(await (await request(web,'audit')).json()).toEqual([])
})

it.each(['web','desktop','mobile'])('preserves the signed %s surface on reads, writes and undo',async surface=>{
  const {request,sign}=await setup()
  const token=await sign({surface})
  expect((await request(token)).status).toBe(200)
  const draft:any=await (await request(token,'standards',rule,{'X-Surface':'carplay'})).json()
  expect(draft.undo).toBeTruthy()
  expect(await (await request(token,'audit')).json()).toMatchObject([{surface,action:'create'}])
  expect((await request(token,'undo',{id:draft.undo})).status).toBe(200)
})

it('ignores X-Surface web on a signed CarPlay session for both tiers and undo',async()=>{
  const {request,sign}=await setup()
  const token=await sign({cc_surface:'carplay'})
  const post=(path:string,body:unknown)=>request(token,path,body,{'X-Surface':'web'})
  const challenge:any=await (await post('standards',rule)).json()
  expect(challenge.confirmation).toMatchObject({tier:1,spoken:true})
  const id=challenge.confirmation.id
  expect((await post('confirm',{id})).status).toBe(403)
  const draft:any=await (await post('confirm',{id,spoken:true})).json()
  expect(draft.undo).toBeTruthy()
  expect((await post('undo',{id:draft.undo})).status).toBe(403)
  const publish=await post('standards/'+draft.result.standard_id+'/publish',{})
  expect(await publish.json()).toMatchObject({parked:true})
  expect(await (await request(token,'audit')).json()).toMatchObject([{surface:'carplay',action:'create'}])
})

it('cannot switch to an unbound token to bypass CarPlay consent, parking or undo denial',async()=>{
  const {request,sign}=await setup()
  const car=await sign({surface:'carplay'})
  const unbound=await sign({surface:undefined})
  const blocked=async(path:string,body:unknown)=>{
    const response=await request(unbound,path,body)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({error:'surface_required'})
  }
  await blocked('standards',rule)
  const {confirmation}:any=await (await request(car,'standards',rule)).json()
  await blocked('confirm',{id:confirmation.id})
  const draft:any=await (await request(car,'confirm',{id:confirmation.id,spoken:true})).json()
  await blocked('standards/'+draft.result.standard_id+'/publish',{})
  await blocked('undo',{id:draft.undo})
  expect(await (await request(car,'audit')).json()).toMatchObject([{surface:'carplay',action:'create'}])
})

it('sends separate service credentials to HTTPS turn and dispatch endpoints',async()=>{
  const {request,sign,env,tenants,alarms,calls}=await setup()
  env.ASTRA_URL='https://astra.test/v1/'
  env.ADAPTERS_URL='https://adapters.test'
  env.ASTRA_TOKEN=crypto.randomUUID()
  env.ADAPTERS_TOKEN=crypto.randomUUID()
  const token=await sign()
  const answer=await request(token,'chief-of-staff/turn',{prompt:'Hello'})
  expect(await answer.json()).toMatchObject({text:'Summary'})
  const draft:any=await (await request(token,'standards',rule)).json()
  const path='standards/'+draft.result.standard_id+'/publish'
  const review:any=await (await request(token,path,{})).json()
  expect((await request(token,'confirm',{id:review.confirmation.id})).status).toBe(200)
  expect(alarms.length).toBeGreaterThan(0)
  const trustedKey=env.LICENSE_ED25519_PUBLIC_KEY
  delete env.LICENSE_ED25519_PUBLIC_KEY
  await tenants.get("a")!.alarm()
  expect(calls.some(req=>req.url==="https://adapters.test/dispatch")).toBe(false)
  env.LICENSE_ED25519_PUBLIC_KEY=trustedKey
  await tenants.get('a')!.alarm()
  const [turn,dispatch]=calls.filter(req=>req.method==='POST')
  expect(turn.url).toBe('https://astra.test/v1/turn')
  expect(turn.headers.get('authorization')).toBe('Bearer '+env.ASTRA_TOKEN)
  expect(await turn.json()).toMatchObject({prompt:'Hello',model_id:env.ASTRA_MODEL_ID})
  expect(dispatch.url).toBe('https://adapters.test/dispatch')
  expect(dispatch.headers.get('authorization')).toBe('Bearer '+env.ADAPTERS_TOKEN)
  expect(await dispatch.json()).toMatchObject({entry:{action:'publish'},record:{actor:'x',tenant_id:'a'}})
  expect(dispatch.redirect).toBe('error')
  await tenants.get('a')!.alarm()
  expect(calls.filter(r=>r.method==='POST')).toHaveLength(2)
})

it('rejects insecure HTTP configuration and prefers the service binding when present',async()=>{
  const {request,sign,env,calls}=await setup()
  env.ASTRA_URL='http://astra.test'
  const token=await sign()
  const turn=async()=> (await request(token,'chief-of-staff/turn',{prompt:'Brief'})).json()
  expect(await turn()).toMatchObject({error:'outage'})
  env.ASTRA_URL='https://astra.test/v1'
  env.ASTRA={fetch:async()=>Response.json({model_id:env.ASTRA_MODEL_ID,text:'Binding'})}
  expect(await turn()).toMatchObject({text:'Binding'})
  expect(calls.every(r=>r.method==='GET')).toBe(true)
})

it('uses only signed license products and Core Admin grants on the entitlement routes',async()=>{
  const {request,sign,env,mockFetch}=await setup()
  env.COMMAND_CENTER_URL='https://cc.test'
  env.VIBE_URL='https://vibe.test'
  env.PULSE_URL='https://pulse.test'
  const instance_urls={admin:'https://operators.test',core:'https://tenant.test'}
  const entitlements={products:['command-center','admin','core','vibe']}
  let license=signed({entitlements,instance_urls})
  vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    const req=new Request(input,init)
    return new URL(req.url).pathname==='/api/v1/licenses/checkin'?Response.json(license):mockFetch(req)
  })
  const path='entitlements'
  expect((await request('',path)).status).toBe(401)
  const token=await sign({permissions:['command_center:read','command_center:admin'],product_scopes:['core','pulse']})
  const core={id:'core',icon_key:'core',name:'Blasto Core',web_url:'https://tenant.test',uri_scheme:null,sso_handoff:true}
  for(const response of [await request(token,path),await request(token,path+'/sync',{operator:true,products:['pulse']})]){
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({api_version:'1',products:['pulse'],
      switcher:{current_app:'command-center',revision:expect.any(Number),entitled_apps:[core]}})
  }
  const operator=await sign({permissions:['command_center:read','admin:operate'],product_scopes:['core']})
  expect(await (await request(operator,path)).json()).toMatchObject({switcher:{entitled_apps:[core,
    {id:'admin',name:'Blasto Admin',icon_key:'admin',uri_scheme:null,web_url:'https://operators.test',sso_handoff:true}]}})
  license=signed({entitlements,instance_urls,access:'suspended_unpaid',state:'suspended_unpaid'})
  const suspended=await request(operator,path)
  expect(suspended.status).toBe(402)
  expect(await suspended.json()).toEqual({error:'suspended_unpaid',code:'LICENSE_SUSPENDED',renewUrl:license.renewUrl})
})
