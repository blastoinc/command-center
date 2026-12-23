import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {Tenant,type Env,type StorageContext} from '../worker'
import {Tenant as HyperdriveTenant} from '../worker/hyperdrive'
import {d1,TenantStore,type Database,type D1Binding,type Row} from '../worker/adapters/database'
import {hyperdrive,mysql} from '../worker/adapters/mysql'
import {nativeState} from '../worker/adapters/state'
import worker from '../worker'
import {admin,licenseKey,rule,testLicense} from './core-fixture'

const url=process.env.TEST_MYSQL_URL
const direct=url+'?sslmode=disable'
const model='astra-6.3-ultra'
beforeEach(()=>{
  vi.stubGlobal('fetch',(input:RequestInfo|URL,init?:RequestInit)=>admin(new Request(input,init)))
  vi.spyOn(console,'error').mockImplementation(()=>{})
})
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})

async function sqlite():Promise<Database>{
  const {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(':memory:')
  type Bound={sql:string,values:any[],bind(...values:any[]):Bound}
  const bound=(sql:string,values:any[]=[]):Bound=>({sql,values,bind:(...next)=>bound(sql,next)})
  const binding={
    prepare:(sql:string)=>bound(sql),
    async batch(statements:Bound[]){
      db.exec('BEGIN')
      try{
        const results=statements.map(s=>({results:db.prepare(s.sql).all(...s.values) as Row[]}))
        db.exec('COMMIT')
        return results
      }catch(e){db.exec('ROLLBACK');throw e}
    }
  }
  return d1(binding as unknown as D1Binding)
}
function session(tenant:string,revision=1){
  return {identity:{tenant_id:tenant,user_id:'u',role:'owner'},surface:'web',
    manifest:{tenant_id:tenant,products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
      package_tier:'base',monthly_allowance:20,rpm:10,tpm:20000,revision}}
}
function context(tenant:string,rows:Record<string,Row[]>={}){
  const alarms:number[]=[]
  const ctx:StorageContext={id:{name:tenant},blockConcurrencyWhile:fn=>fn(),storage:{
    sql:{exec:sql=>rows[/^SELECT .* FROM (\w+)/.exec(sql)?.[1]??'']??[]},
    transactionSync:fn=>fn(),setAlarm:async at=>{alarms.push(at)}}}
  return {ctx,alarms}
}
function open(database:Database,tenant:string,rows?:Record<string,Row[]>,extra:Partial<Env>={}){
  const {ctx,alarms}=context(tenant,rows)
  const env={ASTRA_MODEL_ID:model,BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:licenseKey,
    DATABASE:database,...extra} as Env
  const actor=new Tenant(ctx,env)
  const send=(method:string,path:string,body:unknown={})=>actor.fetch(new Request('https://tenant/dispatch',{
    method:'POST',body:JSON.stringify({session:session(tenant),method,path,locale:'en',body})}))
  return {actor,alarms,send}
}

describe.each<{name:string,skip:boolean,connect:()=>Promise<{db:Database,close:()=>unknown}>}>([
  {name:'d1',skip:false,connect:async()=>({db:await sqlite(),close(){}})},
  {name:'mysql',skip:!url,connect:async()=>{const db=mysql(direct);return {db,close:()=>db.close()}}}
])('$name tenant storage',({skip,connect})=>{
  const run=(name:string,fn:(db:Database,tenant:string)=>Promise<void>)=>it.skipIf(skip)(name,async()=>{
    const {db,close}=await connect()
    try{await fn(db,crypto.randomUUID())}finally{await close()}
  })
  run('round trips text and separates tenants whose IDs differ only by case',async(db,tenant)=>{
    const text='\\ \' " \n ? \u{1f680} ñ'
    const upper=new TenantStore(db)
    const lower=new TenantStore(db)
    await upper.load('A'+tenant)
    await lower.load('a'+tenant)
    await upper.save([text,'b'],0,[[text],['x','y']])
    await upper.setLicense(text)
    const again=new TenantStore(db)
    const saved=await again.load('A'+tenant)
    expect(saved.snapshot.map(r=>r.value)).toEqual([text,'b'])
    expect(saved.audit.map(r=>[Number(r.seq),r.value])).toEqual([[0,text],[1,'x'],[1,'y']])
    expect(again.license).toBe(text)
    await again.setLicense()
    const other=await new TenantStore(db).load('a'+tenant)
    expect(other).toEqual({snapshot:[],audit:[]})
  })
  run('rejects a stale writer without changing any table',async(db,tenant)=>{
    const [current,stale]=[new TenantStore(db),new TenantStore(db)]
    await current.load(tenant)
    await stale.load(tenant)
    await current.save(['one'],0,[['a']])
    await expect(stale.save(['stale'],1,[['stale']])).rejects.toThrow('Storage unavailable')
    await current.save(['two'],1,[['b']])
    await expect(stale.save(['stale'],2,[['stale']])).rejects.toThrow('Storage unavailable')
    const saved=await new TenantStore(db).load(tenant)
    expect(saved.snapshot.map(r=>r.value)).toEqual(['two'])
    expect(saved.audit.map(r=>r.value)).toEqual(['a','b'])
  })
  run('persists a tenant across actors and serves nothing after a failed save',async(db,tenant)=>{
    const first=open(db,tenant)
    expect((await first.send('POST','/standards',rule)).status).toBe(200)
    const second=open(db,tenant)
    expect(await (await second.send('GET','/standards')).text()).toContain(rule.name)
    expect((await second.send('POST','/standards',{...rule,name:'Second'})).status).toBe(200)

    const conflict=await first.send('POST','/standards',{...rule,name:'Unsaved'})
    expect(conflict.status).toBe(503)
    expect(await conflict.json()).toEqual({error:'storage_unavailable'})
    const names=(await (await first.send('GET','/standards')).json() as Row[]).map(r=>r.draft.name)
    expect(names.sort()).toEqual(['Second',rule.name].sort())
  })
  run('orders concurrent writes and keeps every audit entry',async(db,tenant)=>{
    const {send}=open(db,tenant)
    const replies=await Promise.all(Array.from({length:8},(_,i)=>send('POST','/standards',{...rule,name:'Rule '+i})))
    expect(replies.map(r=>r.status)).toEqual(Array(8).fill(200))
    const again=open(db,tenant)
    expect(await (await again.send('GET','/standards')).json()).toHaveLength(8)
    expect(await (await again.send('GET','/audit')).json()).toHaveLength(8)
  })
})

it('copies Durable Object state once when an installation switches database',async()=>{
  const old=await sqlite()
  const source=open(old,'t')
  await source.send('POST','/standards',rule)
  const {snapshot,audit}=await new TenantStore(old).load('t')
  const db=await sqlite()
  const first=open(db,'t',{snapshot,audit})
  expect(await (await first.send('GET','/standards')).text()).toContain(rule.name)
  expect((await first.send('POST','/standards',{...rule,name:'After'})).status).toBe(200)
  const second=open(db,'t',{snapshot,audit})
  expect(await (await second.send('GET','/standards')).json()).toHaveLength(2)
  expect(await (await second.send('GET','/audit')).json()).toHaveLength(2)
})
it('keeps a pending alarm when the database is unavailable',async()=>{
  const {actor,alarms,send}=open({batch:async()=>{throw Error('offline')}},'t')
  await actor.alarm()
  expect(alarms[0]).toBeGreaterThan(Date.now()+20000)
  const response=await send('GET','/standards')
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({error:'storage_unavailable'})
})
it('explains incomplete database settings',async()=>{
  const {ctx}=context('t')
  const env=(settings:object)=>({ASTRA_MODEL_ID:model,...settings}) as Env
  expect(()=>new Tenant(ctx,env({STORAGE_BACKEND:'d1'}))).toThrow('DB binding')
  expect(()=>new Tenant(ctx,env({STORAGE_BACKEND:'hyperdrive'}))).toThrow('worker/hyperdrive.ts')
  expect(()=>new Tenant(ctx,env({STORAGE_BACKEND:'other'}))).toThrow('Invalid STORAGE_BACKEND')
  expect(()=>new HyperdriveTenant(ctx,env({STORAGE_BACKEND:'hyperdrive'}))).toThrow('HYPERDRIVE binding')
  expect(()=>new HyperdriveTenant(ctx,env({STORAGE_BACKEND:'cloudflare'}))).not.toThrow()
  expect(()=>hyperdrive({connectionString:'postgres://db',host:'',port:1,user:'',password:'',database:''})).toThrow('MySQL')
  for(const STORAGE_BACKEND of ['d1','hyperdrive'])
    await expect(nativeState({STORAGE_BACKEND})).rejects.toThrow('Use mysql with DATABASE_URL')
  await expect(nativeState({STORAGE_BACKEND:'mysql'})).rejects.toThrow('Missing DATABASE_URL')
  await expect(nativeState({STORAGE_BACKEND:'mysql',DATABASE_URL:'postgres://db/a'})).rejects.toThrow('Invalid DATABASE_URL')
})
it.skipIf(!url)('verifies the MySQL server certificate unless TLS is disabled',async()=>{
  await expect(nativeState({STORAGE_BACKEND:'mysql',DATABASE_URL:url})).rejects.toThrow('Storage unavailable')
})
it.skipIf(!url)('resumes pending work from MySQL when the Node server restarts',async()=>{
  const tenant=crypto.randomUUID()
  const settings={STORAGE_BACKEND:'mysql',DATABASE_URL:direct}
  const delivered:string[]=[]
  let accept=false
  const bind=(state:Awaited<ReturnType<typeof nativeState>>)=>state.bind({ASTRA_MODEL_ID:model,
    BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:licenseKey,
    IDENTITY:{fetch:async()=>Response.json({...session(tenant),adapter:true})},
    ADAPTERS:{fetch:async req=>{
      const {entry}=await req.json() as {entry:{id:string}}
      if(accept) delivered.push(entry.id)
      return new Response(null,{status:accept?200:503})
    }}})
  let state=await nativeState(settings)
  let env=bind(state)
  const request=(path:string,body?:unknown)=>worker.fetch(new Request('https://example.test/api/'+path,{
    method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined}),env)
  try{
    const bot={bot_id:'qa',tenant_id:tenant,role_category:'qa',status:'active',current_objective:'Test',
      display_name:'QA',last_heartbeat_at:new Date().toISOString()}
    expect((await request('bots/telemetry',bot)).status).toBe(200)
    expect((await request('bots/qa/action',{action:'pause'})).status).toBe(200)
    await state.close()
    accept=true
    state=await nativeState(settings)
    env=bind(state)
    await vi.waitFor(()=>expect(delivered).toHaveLength(1),{timeout:10000,interval:50})
  }finally{await state.close()}
},20000)
