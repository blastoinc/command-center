import {afterEach,describe,it,expect,vi} from 'vitest'
import worker,{Tenant} from '../worker'
import {rule,admin,licenseKey,testLicense} from './core-fixture'
const model='astra-6.3-ultra'
afterEach(()=>{vi.unstubAllGlobals()})
function fixture(){
  vi.stubGlobal("fetch",(input:RequestInfo|URL,init?:RequestInit)=>admin(new Request(input,init)))
  const manifest={tenant_id:'a',products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
    package_tier:'base',monthly_allowance:20,rpm:10,tpm:20000,revision:1}
  const session={identity:{tenant_id:'a',user_id:'u',role:'owner',store_ids:[] as string[]},manifest,adapter:true,surface:'web'}
  const ctx:any={storage:{sql:{exec:()=>[]},transactionSync:(f:()=>void)=>f(),setAlarm:async()=>{}}}
  const env:any={BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:licenseKey,ASTRA_MODEL_ID:model,IDENTITY:{fetch:async()=>Response.json(session)},
    ASTRA:{fetch:async(req:Request)=>Response.json({model_id:(await req.json() as any).model_id,text:'OK'})}}
  const tenant=new Tenant(ctx,env)
  env.TENANTS={get:()=>tenant,idFromName:(id:string)=>id}
  const request=(path:string,body?:unknown,method=body?'POST':'GET')=>
    worker.fetch(new Request('https://example.test/api/'+path,{method,headers:{'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined}),env)
  return {env,session,request,tenant}
}
describe('tenant worker',()=>{
  it('rejects unbound IDENTITY sessions even with a nested surface or X-Surface',async()=>{
    const {env,session}=fixture()
    const lookup=vi.spyOn(env.TENANTS,'get')
    env.IDENTITY.fetch=async()=>Response.json({...session,surface:undefined,identity:{...session.identity,surface:'web'}})
    for(const path of ['health','home','sync/stream','standards']){
      const request=new Request('https://example.test/api/'+path,{
        method:path==='standards'?'POST':'GET',
        headers:{cookie:'test=1','content-type':'application/json','X-Surface':'web'},
        body:path==='standards'?JSON.stringify(rule):undefined
      })
      const response=await worker.fetch(request,env)
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({error:'surface_required'})
    }
    expect(lookup).not.toHaveBeenCalled()
  })
  it('checks the surface again before Tenant dispatch can change state or open a stream',async()=>{
    const {session,tenant,request}=fixture()
    expect((await request('home')).status).toBe(200)
    const manifest={...session.manifest,revision:2}
    for(const [surface,method,path] of [[undefined,'GET','/sync/stream'],[undefined,'POST','/standards'],
      ['unknown','POST','/standards']]){
      const packet={session:{...session,manifest,surface},method,path,body:rule}
      const response=await tenant.fetch(new Request('https://tenant/dispatch',{
        method:'POST',body:JSON.stringify(packet)
      }))
      expect(response.status).toBe(surface===undefined?403:401)
      if(surface===undefined) expect(await response.json()).toEqual({error:'surface_required'})
    }
    expect(await (await request('standards')).json()).toEqual([])
    expect(await (await request('audit')).json()).toEqual([])
  })
  it('pins startup and request model, with scoped capabilities',async()=>{
    const {env,request}=fixture()
    for(const path of ['health','capabilities','home','entitlements','bots','standards','attention','audit','rbac/me']){
      const response=await request(path)
      expect(response.status).toBe(200)
      expect(await response.text()).not.toMatch(/vibe/i)
    }
    expect((await request('chief-of-staff/turn',{prompt:'Brief'})).status).toBe(200)
    expect((await request('chief-of-staff/turn',{prompt:'Brief',model_id:'other'})).status).toBe(503)
    env.ASTRA_MODEL_ID='other'
    expect((await request('health')).status).toBe(503)
    expect(()=>new Tenant({} as any,env)).toThrow()
  })
  it('ignores role injection and rejects cross-tenant and cross-store work',async()=>{
    const {session,request}=fixture()
    expect((await request('bots/telemetry',{bot_id:'qa',tenant_id:'a',store_ids:['7'],role_category:'qa',
      status:'error',current_objective:'Test',display_name:'QA',last_heartbeat_at:new Date().toISOString()})).status).toBe(200)
    session.identity.role='store_manager'
    session.identity.store_ids=['4']
    expect(await (await request('attention')).json()).toEqual([])
    expect((await request('bots/qa/action',{role:'owner',action:'pause'})).status).toBe(403)
    session.identity.tenant_id='other'
    expect((await request('home')).status).toBe(403)
  })
  it('flexible API challenges publication, rechecks scope and surfaces drift',async()=>{
    const {session,request}=fixture()
    const rule={name:'SLA',product:'pulse',scope:{type:'store',ids:['7']},severity:'critical',
      enforcement_mode:'enforce',rules_payload:{any:[{field:'elapsed',op:'lte',value:3}]}}
    const reply:any=await (await request('standards',rule)).json()
    const path='standards/'+reply.result.standard_id
    expect((await request(path,{severity:'error'},'PATCH')).status).toBe(200)
    const challenge:any=await (await request(path+'/publish',{})).json()
    expect(challenge.confirmation.tier).toBe(2)
    expect((await request('confirm',{id:challenge.confirmation.id})).status).toBe(200)
    expect((await request(path+'/evaluate',{target_id:'7',data:{elapsed:5},observed_at:new Date().toISOString()})).status).toBe(200)
    expect(await (await request('attention')).text()).toContain('hard_drift')
    session.identity.role='viewer'
    session.identity.store_ids=['4']
    expect(await (await request('standards')).json()).toEqual([])
    expect((await request(path+'/exceptions',{})).status).toBe(403)
  })
})

it('delivers scoped SSE invalidations and preserves private handoffs across surfaces',async()=>{
  const {request}=fixture()
  const stream=await request('sync/stream')
  expect(stream.headers.get('content-type')).toContain('text/event-stream')
  const reader=stream.body!.getReader()
  try {
    await reader.read()
    await request('bots/telemetry',{bot_id:'qa',tenant_id:'a',store_ids:['4'],role_category:'qa',
      status:'blocked',current_objective:'Test',display_name:'QA',last_heartbeat_at:new Date().toISOString()})
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: {"refresh":true}\n\n')
    const pin:any=await (await request('handoff/desk',{id:'bot-qa'})).json()
    const home:any=await (await request('home')).json()
    expect(home.attention[0].id).toBe(pin.id)
    expect((await request('attention/'+pin.id+'/resolve',{})).status).toBe(200)
    expect(await (await request('attention')).json()).toEqual([])
  } finally {await reader.cancel()}
})
it('rejects unsigned client entitlement changes and account impersonation',async()=>{
  const {request,session}=fixture()
  await request('entitlements/sync',{products:['vibe']})
  expect(await (await request('home')).text()).not.toContain('vibe')
  session.identity.role='viewer'
  session.identity.store_ids=['4']
  expect((await request('entitlements/sync',{role:'admin'})).status).toBe(403)
  expect((await request('audit')).status).toBe(403)
})

it('uses the trusted IDENTITY surface for cookie sessions even when Core SSO is enabled',async()=>{
  const {env,session}=fixture()
  env.SSO_CLIENT_ID='command-center-web'
  session.surface='carplay'
  const response=await worker.fetch(new Request('https://example.test/api/standards',{
    method:'POST',headers:{'content-type':'application/json','X-Surface':'web'},
    body:JSON.stringify({name:'Stock',product:'pulse',scope:{type:'store',ids:['4']},severity:'warn',
      enforcement_mode:'enforce',rules_payload:{field:'stock',op:'gte',value:0}})
  }),env)
  expect(await response.json()).toMatchObject({confirmation:{tier:1,spoken:true}})
})

it('keeps local CORS and cookie changes on loopback even during suspension',async()=>{
  const {env,session}=fixture()
  env.BLASTO_LOCAL_MODE='true'
  delete env.LICENSE_ED25519_PUBLIC_KEY
  env.IDENTITY.fetch=async()=>Response.json(session,{headers:{'set-cookie':'sid=test; HttpOnly; Secure'}})
  const origin='http://app.localhost:8080'
  const read=(host:string)=>worker.fetch(new Request('http://'+host+'/api/home',{headers:{origin}}),env)
  const local=await read('localhost')
  expect(local.status).toBe(402)
  expect(local.headers.get('access-control-allow-origin')).toBe(origin)
  expect(local.headers.get('set-cookie')).toBe('sid=test; HttpOnly')
  const remote=await read('example.test')
  expect(remote.headers.has('access-control-allow-origin')).toBe(false)
  expect(remote.headers.get('set-cookie')).toContain('Secure')
})

describe('optional Core Trust binding',()=>{
  const trust_guardrails={api_version:'v1',base:'/api/trust',hard_caps:true,audit:true}
  it('keeps discovery public at Core and forwards only verified credentials and surface',async()=>{
    const {env,session}=fixture()
    session.surface='mobile'
    const credential='Bearer '+crypto.randomUUID()
    const calls:Request[]=[]
    env.CORE={fetch:async(req:Request)=>{
      calls.push(req)
      return req.url.endsWith('/api/capabilities')?Response.json({capabilities:{trust_guardrails}}):
        Response.json({ok:true,api_version:'v1',policy:await req.json(),audit_id:'event'})
    }}
    const response=await worker.fetch(new Request('https://example.test/api/trust/caps',{
      method:'PUT',headers:{Authorization:credential,'X-Blasto-Surface':'web','X-Blasto-User-Id':'other',
        'Content-Type':'application/json',Origin:'https://example.test'},
      body:JSON.stringify({scope:'user',daily:{tokens:0}})
    }),env)
    expect(await response.json()).toMatchObject({ok:true,policy:{scope:'user',daily:{tokens:0}}})
    expect(calls).toHaveLength(2)
    expect(calls[0].headers.has('Authorization')).toBe(false)
    expect(calls[1].headers.get('Authorization')===credential).toBe(true)
    expect(calls[1].headers.get('X-Blasto-Surface')).toBe('mobile')
    expect(calls[1].headers.has('X-Blasto-User-Id')).toBe(false)
    expect(calls[1].redirect).toBe('error')
    expect(calls[1].method).toBe('PUT')
    expect(calls[1].url).toBe('https://example.test/api/trust/caps')
  })
  it('preserves filtered CSV and Core status details without relaying raw errors',async()=>{
    const {env,request}=fixture()
    env.CORE={fetch:async(req:Request)=>{
      const url=new URL(req.url)
      if(url.pathname==='/api/capabilities')return Response.json({capabilities:{trust_guardrails}})
      if(url.searchParams.get('q')==='a & b'&&url.searchParams.get('format')==='csv')
        return new Response('id,at\n',{headers:{'Content-Type':'text/csv'}})
      return Response.json({ok:false,api_version:'v1',code:'cap_exceeded',error:'upstream details',
        frozen:true,metric:'tokens'},{status:429})
    }}
    const csv=await request('trust/audit/export?q=a%20%26%20b&format=csv')
    expect(csv.headers.get('cache-control')).toBe('no-store')
    expect(csv.headers.get('content-type')).toBe('text/csv')
    expect(await csv.text()).toBe('id,at\n')
    const failure=await request('trust/usage')
    expect(failure.status).toBe(429)
    expect(await failure.json()).toEqual({ok:false,api_version:'v1',code:'cap_exceeded',
      error:'cap_exceeded',frozen:true,metric:'tokens'})
    env.CORE.fetch=async()=>Response.json({capabilities:{}})
    expect(await (await request('capabilities')).json()).not.toHaveProperty('trust_guardrails')
    expect((await request('trust/caps')).status).toBe(404)
  })
})
