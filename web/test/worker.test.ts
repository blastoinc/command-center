import {describe,it,expect} from 'vitest'
import worker,{Tenant} from '../worker'
const model='astra-6.3-ultra'
function fixture(){
  const manifest={tenant_id:'a',products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
    package_tier:'base',monthly_allowance:20,rpm:10,tpm:20000,revision:1}
  const session={identity:{tenant_id:'a',user_id:'u',role:'owner',store_ids:[] as string[]},manifest,adapter:true}
  const ctx:any={storage:{sql:{exec:()=>[]},transactionSync:(f:()=>void)=>f(),setAlarm:async()=>{}}}
  const env:any={ASTRA_MODEL_ID:model,IDENTITY:{fetch:async()=>Response.json(session)},
    ASTRA:{fetch:async(req:Request)=>Response.json({model_id:(await req.json() as any).model_id,text:'OK'})}}
  const tenant=new Tenant(ctx,env)
  env.TENANTS={get:()=>tenant,idFromName:(id:string)=>id}
  const request=(path:string,body?:unknown,method=body?'POST':'GET')=>
    worker.fetch(new Request('https://example.test/api/'+path,{method,headers:{'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined}),env)
  return {env,session,request}
}
describe('tenant worker',()=>{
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
  Object.assign(session,{surface:'carplay'})
  const response=await worker.fetch(new Request('https://example.test/api/standards',{
    method:'POST',headers:{'content-type':'application/json','X-Surface':'web'},
    body:JSON.stringify({name:'Stock',product:'pulse',scope:{type:'store',ids:['4']},severity:'warn',
      enforcement_mode:'enforce',rules_payload:{field:'stock',op:'gte',value:0}})
  }),env)
  expect(await response.json()).toMatchObject({confirmation:{tier:1,spoken:true}})
})
