import {describe,expect,it} from 'vitest'
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {convertV4MiniflareOptions,Miniflare,Response as WorkerResponse} from 'miniflare'
import {admin,licenseKey,rule,testLicense} from './core-fixture'

// CI bundles each option with Wrangler. These tests run those bundles in the Workers runtime.
const bundles=process.env.WORKER_BUNDLES
const mysql=process.env.TEST_MYSQL_URL
const entry={cloudflare:'index.js',d1:'index.js',hyperdrive:'hyperdrive.js'}
type Backend=keyof typeof entry

async function start(backend:Backend,tenant:string,root:string,name='command-center'){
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
      LICENSE_ED25519_PUBLIC_KEY:licenseKey},
    ...(backend==='d1'?{d1Databases:{DB:'command-center'}}:{}),
    ...(backend==='hyperdrive'?{hyperdrives:{HYPERDRIVE:mysql!}}:{}),
    serviceBindings:{IDENTITY:()=>WorkerResponse.json({surface:'web',manifest,
      identity:{tenant_id:tenant,user_id:'u',role:'owner'}})},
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
