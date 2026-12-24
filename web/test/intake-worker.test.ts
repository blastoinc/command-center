import {afterEach,expect,it,vi} from 'vitest'
import worker from '../worker'
import {coreFixture} from './core-fixture'
import {invoke} from '../worker/blasto-runtime'
import bridge from '../../shared/blasto.js'

const ack={ok:true,tenant_id:'a'}
const caps={daily_token_cap:0,requests_per_minute:45,max_open_prs:3,queue_backpressure_threshold:60,
  storm_breaker_window_seconds:90,storm_breaker_error_threshold:10}
const bug={title:'Un error',description:'No carga',target_repo:'owner/repo'}
const settings={scoring_mode:'deterministic_only',pr_builder_mode:'core_managed',byok:{},caps}
const url='https://example.test'
async function setup(){
  const {sign,env,mockFetch,manifest}=await coreFixture('ES256')
  vi.stubGlobal('fetch',mockFetch)
  const calls:Request[]=[]
  let answer=()=>Response.json(ack)
  env.CORE={fetch:async request=>{calls.push(request);return answer()}}
  const token=await sign({})
  const send=(method:string,path:string,body?:unknown,authorization=token,headers:Record<string,string>={})=>
    worker.fetch(new Request(url+'/api/intake/'+path,{method,
      headers:{'content-type':'application/json',...(authorization?{authorization:'Bearer '+authorization}:{}),...headers},
      body:body===undefined?undefined:JSON.stringify(body)}),env)
  return {send,sign,env,manifest,calls,token,respond:(fn:typeof answer)=>{answer=fn}}
}
afterEach(()=>vi.unstubAllGlobals())

it('routes both submissions and manual actions through the licensed tenant with the exact Core credential',async()=>{
  const {send,sign,calls}=await setup()
  const token=await sign({surface:'mobile',permissions:['command_center:operate']})
  const image=Buffer.alloc(512*1024)
  image.set([137,80,78,71,13,10,26,10])
  const report={...bug,steps:'Click',screenshot:'data:image/png;base64,'+image.toString('base64')}
  expect((await send('POST','bugs',report,token,{'x-blasto-surface':'web',cookie:'other=1','x-tenant-id':'b'})).status).toBe(200)
  expect(calls[0].headers.get('authorization')==='Bearer '+token).toBe(true)
  expect(calls[0].headers.get('x-blasto-surface')).toBe('mobile')
  expect(calls[0].headers.has('cookie')).toBe(false)
  expect(calls[0].headers.has('x-tenant-id')).toBe(false)
  expect(calls[0].redirect).toBe('error')
  expect(await calls[0].json()).toEqual(report)
  expect((await send('POST','feature-requests',{...bug,expected_outcome:'Export'})).status).toBe(200)
  expect((await send('PATCH','feature-requests/r1',{scope:'PDF',target_repo:'a/b'})).status).toBe(200)
  expect(calls).toHaveLength(3)
  for(const path of ['feature-requests/r1/build-pr','bugs/b1/auto-fix','bugs/b1/dismiss','keys/k1/revoke']){
    expect((await send('POST',path,{})).status).toBe(200)
    expect(new URL(calls.at(-1)!.url).pathname).toBe('/api/intake/'+path)
  }
  expect(calls).toHaveLength(7)
})

it('refuses wrong routes, cross-origin writes, unsafe file data, tenant, model and action overrides before Core',async()=>{
  const {send,calls}=await setup()
  for(const path of ['bugs/ab%2Fcd/dismiss','bugs//dismiss','bugs/b1/build-pr','feature-requests/r1/auto-fix','keys/id/rotate/'])
    expect((await send('POST',path,{})).status).toBe(404)
  expect((await send('PUT','bugs',bug)).status).toBe(404)
  expect((await send('GET','settings?tenant_id=b')).status).toBe(400)
  expect((await send('POST','bugs',bug,undefined,{origin:'https://other.test'})).status).toBe(403)
  for(const bad of [{tenant_id:'b'},{role:'owner'},{title:' '},{target_repo:'../bad'},{model:'bad'},{build:true},
    {screenshot:'data:image/png;base64,AAAA'},{screenshot:'data:image/svg+xml;base64,AAAA'}])
    expect((await send('POST','bugs',{...bug,...bad})).status).toBe(400)
  expect((await send('POST','feature-requests/r1/build-pr',{consent:true})).status).toBe(400)
  expect((await send('PATCH','feature-requests/r1',{scope:'A',target_repo:'a/b',state:'building'})).status).toBe(400)
  expect((await send('POST','bugs',{...bug,description:'x'.repeat(800000)})).status).toBe(413)
  expect(calls).toHaveLength(0)
})

it('requires Core verification, valid license, surface, account scope and the specific grant',async()=>{
  const {send,sign,env,manifest,calls}=await setup()
  expect((await send('GET','settings',undefined,'')).status).toBe(401)
  for(const claims of [{permissions:['command_center:read']},{store_ids:['1']},{team_ids:['2']},
    {product_scopes:['pulse']},{product_scopes:[]},{surface:'carplay'},{adapter:true}])
    expect((await send('GET','settings',undefined,await sign(claims))).status).toBe(403)
  expect((await send('GET','bugs',undefined,await sign({tenant_id:'b'}))).status).toBe(401)
  expect((await send('POST','feature-requests/id/build-pr',{},await sign({permissions:['intake:read']}))).status).toBe(403)
  env.IDENTITY={fetch:async()=>Response.json({identity:{tenant_id:'a',user_id:'x',role:'owner'},surface:'web',manifest,credential:'cookie'})}
  expect((await send('GET','keys',undefined,'',{cookie:'other=1'})).status).toBe(403)
  delete env.BLASTO_LICENSE_KEY
  expect((await send('POST','bugs',bug)).status).toBe(402)
  expect(calls).toHaveLength(0)
})

it('validates queue envelopes, rejects foreign tenants and fails closed on outages without retry',async()=>{
  const {respond,send,calls,env}=await setup()
  for(const [path,key] of [['bugs','bugs'],['feature-requests','feature_requests']]){
    const data={...ack,[key]:[]}
    respond(()=>Response.json(data))
    expect(await (await send('GET',path)).json()).toEqual(data)
    respond(()=>Response.json({...data,tenant_id:'b'}))
    expect((await send('GET',path)).status).toBe(503)
  }
  respond(()=>new Response('unexpected'))
  expect((await send('GET','settings')).status).toBe(503)
  respond(()=>{throw Error()})
  expect((await send('POST','feature-requests/id/build-pr',{})).status).toBe(503)
  expect(calls).toHaveLength(6)
  delete env.CORE
  expect((await send('GET','bugs')).status).toBe(503)
})

it('allows only masked keys on reads, one-time issue and rotation, and strict BYOK and cap input',async()=>{
  const {send,respond,calls}=await setup()
  const secret=crypto.randomUUID()
  const update={...settings,scoring_mode:'shortlist_ai',pr_builder_mode:'byok',byok:{provider:'service',model:'fast',api_key:secret}}
  expect((await send('PUT','settings',update)).status).toBe(200)
  expect((await calls[0].json() as any).byok.api_key===secret).toBe(true)
  for(const invalid of [{...settings,scoring_mode:'auto'},{...settings,byok:update.byok},{...update,tenant_id:'a'},
    {...settings,caps:{...caps,max_open_prs:-1}},{...settings,caps:{...caps,requests_per_minute:1.2}}])
    expect((await send('PUT','settings',invalid)).status).toBe(400)
  const config={...ack,license:{intake:true,auto_pr:false},settings:{scoring_mode:'shortlist_ai',pr_builder_mode:'byok',
    provider:'service',model:'fast',key_configured:true,caps}}
  respond(()=>Response.json(config))
  expect(await (await send('GET','settings')).json()).toEqual(config)
  respond(()=>Response.json({...config,settings:{...config.settings,api_key:secret}}))
  expect((await send('GET','settings')).status).toBe(503)
  respond(()=>Response.json({...ack,secret}))
  expect((await send('GET','keys')).status).toBe(503)
  for(const path of ['keys','keys/ab/rotate']){
    const result=await send('POST',path,path==='keys'?{label:'SDK'}:{})
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect((await result.json() as any).secret===secret).toBe(true)
  }
  respond(()=>Response.json({...ack,keys:[{id:'ab',label:'SDK',last4:'abcd'}]}))
  expect((await send('GET','keys')).status).toBe(200)
})

it('exposes only safe Core refusal details and keeps supportive S4 resources',async()=>{
  const {send,respond}=await setup()
  const safety={code:'safety_blocked',error:'Reason',safe_response:'Support\nResources'}
  respond(()=>Response.json({...safety,ok:false,category:'S4',debug:'private'},{status:403}))
  const result=await send('POST','bugs',bug)
  expect(result.status).toBe(403)
  expect(await result.json()).toEqual(safety)
  for(const status of [401,403,409,429]){
    respond(()=>Response.json({error:'private'},{status}))
    const failure=await send('GET','bugs')
    expect(failure.status).toBe(status)
    expect(await failure.json()).toEqual({})
  }
  expect(invoke('GET','/api/intake/settings')).toBe('intake')
})

it('checks nonempty queue records including score ranges, states and unexpected tenant fields',async()=>{
  const {send,respond}=await setup()
  const report={id:'b',title:'Error',description:'No results',repo:'a/b',status:'open',severity:100,source:'sdk',
    occurrences:2,blast_radius:'2 stores',blastospec_violation:true,stack_trace:'at main',repro:'Go',pr_url:''}
  const feature={...bug,id:'f',state:'ready',scope:'CSV',score:85,
    scores:{completeness:30,product_fit:30,blastospec_alignment:25},demand_count:10,duplicate_count:8,
    screenshots:['https://bucket.r2.dev/example.png'],missing:'',pr_url:''}
  for(const [path,key,item] of [['bugs','bugs',report],['feature-requests','feature_requests',feature]] as const){
    const data={...ack,[key]:[item]}
    respond(()=>Response.json(data))
    expect(await (await send('GET',path)).json()).toEqual(data)
    for(const bad of [{tenant_id:'b'},{id:'../wrong'},...(path==='bugs'?[{severity:101}]:[{score:101},{state:'unknown'}])]){
      respond(()=>Response.json({...data,[key]:[{...item,...bad}]}))
      expect((await send('GET',path)).status).toBe(503)
    }
  }
})

it('gives the program no character of a key while Core and the caller still get the real one',async()=>{
  const {send,calls,respond}=await setup()
  const program=vi.spyOn(bridge,'line')
  const key='sk-'+crypto.randomUUID()
  const secret='bik_'+crypto.randomUUID()
  respond(()=>Response.json({...ack,secret}))
  const issued=await send('POST','keys',{label:'CI'})
  expect(issued.status).toBe(200)
  expect(await issued.json()).toMatchObject({secret})
  respond(()=>Response.json(ack))
  const update={...settings,scoring_mode:'shortlist_ai',pr_builder_mode:'byok',byok:{provider:'service',model:'fast',api_key:key}}
  expect((await send('PUT','settings',update)).status).toBe(200)
  const sent=calls.at(-1)!
  const seen=JSON.stringify(program.mock.calls.map(call=>call.slice(1)))
  program.mockRestore()
  expect(seen).toContain('intake-request')
  expect(seen).toContain('intake-response')
  expect(seen).not.toContain(key.slice(3))
  expect(seen).not.toContain(secret.slice(4))
  expect(await sent.json()).toEqual(update)
})
