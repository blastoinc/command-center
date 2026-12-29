import {describe,expect,it} from 'vitest'
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {convertV4MiniflareOptions,Miniflare,Response as WorkerResponse} from 'miniflare'
import {admin,coreFixture,licenseKey,rule,testLicense} from './core-fixture'

// CI bundles each option with Wrangler. These tests run those bundles in the Workers runtime.
const bundles=process.env.WORKER_BUNDLES
const mysql=process.env.TEST_MYSQL_URL
const entry={cloudflare:'index.js',d1:'index.js',hyperdrive:'hyperdrive.js'}
type Backend=keyof typeof entry

async function start(backend:Backend,tenant:string,root:string,name='command-center',
  core?:{url:string,secret:string,answer(request:Request):Promise<Response>}){
  const file=join(bundles!,backend,entry[backend])
  const wasm=(await readdir(join(bundles!,backend))).filter(name=>name.endsWith(".wasm"))
  const manifest={tenant_id:tenant,products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
    package_tier:'base',monthly_allowance:20,rpm:10,tpm:20000,revision:1}
  const runtime=new Miniflare(convertV4MiniflareOptions({
    name,resourcePersistencePath:root,
    modules:[{type:'ESModule',path:file,contents:await readFile(file,'utf8')},
      ...wasm.map(name=>({type:'CompiledWasm' as const,path:join(bundles!,backend,name)}))],modulesRoot:join(bundles!,backend),
    compatibilityDate:'2026-01-01',compatibilityFlags:['fetch_redirect_error',...(backend==='hyperdrive'?['nodejs_compat']:[])],
    durableObjects:{TENANTS:{className:'Tenant',useSQLite:true}},
    bindings:{STORAGE_BACKEND:backend,ASTRA_MODEL_ID:'astra-6.3-ultra',BLASTO_LICENSE_KEY:testLicense,
      LICENSE_ED25519_PUBLIC_KEY:licenseKey,...(core?{CORE_SSO_URL:core.url,CORE_SSO_CLIENT_SECRET:core.secret}:{})},
    ...(backend==='d1'?{d1Databases:{DB:'command-center'}}:{}),
    ...(backend==='hyperdrive'?{hyperdrives:{HYPERDRIVE:mysql!}}:{}),
    serviceBindings:{IDENTITY:()=>WorkerResponse.json({surface:'web',manifest,
      identity:{tenant_id:tenant,user_id:'u',role:'owner'}}),
      ...(core?{CORE:async(request:{url:string,method:string,headers:Iterable<[string,string]>,text():Promise<string>})=>{
        const reply=await core.answer(new Request(request.url,{method:request.method,headers:[...request.headers],
          body:await request.text()||undefined}))
        return new WorkerResponse(await reply.text(),{status:reply.status,headers:{'content-type':'application/json'}})
      }}:{})},
    outboundService:async(request:{url:string,method:string,text():Promise<string>})=>{
      const reply=await admin(new Request(request.url,{method:request.method,body:await request.text()}))
      return new WorkerResponse(await reply.text(),{status:reply.status,headers:{'content-type':'application/json'}})
    }
  }))
  const request=(body?:unknown)=>runtime.dispatchFetch('https://example.test/api/standards',{
    method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined})
  return {runtime,request}
}
async function names(request:Awaited<ReturnType<typeof start>>['request']){
  const response=await request()
  expect(response.status).toBe(200)
  return (await response.json() as {draft:{name:string}}[]).map(r=>r.draft.name).sort()
}

describe.skipIf(!bundles)('Worker bundles',()=>{
  it('reaches Core only through the CORE binding',async()=>{
    const root=await mkdtemp(join(tmpdir(),'worker-'))
    const url='https://core.example.test',sid=crypto.randomUUID()
    const fixture=await coreFixture('ES256',url)
    const seen:{method:string,authorization:string|null,body:string}[]=[]
    const {runtime}=await start('cloudflare','a',root,undefined,{url,secret:crypto.randomUUID(),async answer(request){
      if(request.url!==url+'/api/profile/theme') return fixture.mockFetch(request)
      seen.push({method:request.method,authorization:request.headers.get('authorization'),body:await request.text()})
      return Response.json({theme_preference:'dark'})
    }})
    try{
      const authorization='Bearer '+await fixture.sign({aud:'command-center',azp:'command-center',sub:'x',sid,role:'owner'})
      const theme=async(init?:object)=>(await runtime.dispatchFetch('https://example.test/api/profile/theme',{...init,
        headers:{authorization,'content-type':'application/json'}})).json()
      expect(await theme()).toEqual({theme_preference:'dark',synced:true})
      await theme({method:'PUT',body:'{"theme_preference":"dark"}'})
      expect(seen).toEqual([{method:'GET',authorization:'Bearer '+sid,body:''},
        {method:'PUT',authorization:'Bearer '+sid,body:'{"theme_preference":"dark"}'}])
    }finally{
      await runtime.dispose()
      await rm(root,{recursive:true})
    }
  },60000)
  for(const backend of ['d1','hyperdrive'] as const)
    it.skipIf(backend==='hyperdrive'&&!mysql)(backend+' keeps tenant state outside the Durable Object',async()=>{
      const root=await mkdtemp(join(tmpdir(),'worker-'))
      const tenant=crypto.randomUUID()
      try{
        const first=await start(backend,tenant,root)
        try{expect((await first.request(rule)).status).toBe(200)}finally{await first.runtime.dispose()}
        // Another Worker name has an empty Durable Object namespace and the same database.
        const second=await start(backend,tenant,root,'replacement')
        try{expect(await names(second.request)).toEqual([rule.name])}finally{await second.runtime.dispose()}
      }finally{await rm(root,{recursive:true})}
    },60000)
  for(const backend of ['d1','hyperdrive'] as const)
    it.skipIf(backend==='hyperdrive'&&!mysql)('moves an existing Durable Object tenant to '+backend,async()=>{
      const root=await mkdtemp(join(tmpdir(),'worker-'))
      const tenant=crypto.randomUUID()
      try{
        const before=await start('cloudflare',tenant,root)
        try{
          expect((await before.request(rule)).status).toBe(200)
          expect(await names(before.request)).toEqual([rule.name])
        }finally{await before.runtime.dispose()}
        const after=await start(backend,tenant,root)
        try{
          expect(await names(after.request)).toEqual([rule.name])
          expect((await after.request({...rule,name:'After'})).status).toBe(200)
          expect(await names(after.request)).toEqual(['After',rule.name])
        }finally{await after.runtime.dispose()}
      }finally{await rm(root,{recursive:true})}
    },60000)
})
