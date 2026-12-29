import {afterEach,expect,it,vi} from 'vitest'
import worker,{Tenant} from '../worker'
import * as wasi from '../worker/blasto-runtime'
import program from '#blasto-program'
import bridge from '../../shared/blasto.js'
import {printing} from '../../shared/test/program.js'
import {cookie} from '../worker/local'
import {check} from '../worker/license'
import {signed,licenseKey,testLicense} from './core-fixture'

const env={ASTRA_MODEL_ID:'astra-6.3-ultra',TENANTS:{idFromName:vi.fn(),get:vi.fn()}}
const request=(path:string,init?:RequestInit)=>new Request('https://example.test'+path,init)
const broken={
  trap:printing('{"ok":null}\n',{trap:true}),
  text:printing('not json\n'),
  empty:printing(''),
  shape:printing('{"ok":{}}\n'),
  allow:printing('{"ok":true}\n')
}
afterEach(()=>{bridge.bind(program);vi.restoreAllMocks();vi.unstubAllGlobals()})

it.each(Object.entries(broken))('answers 503 and reaches no tenant when the program is broken: %s',async(_name,module)=>{
  const identity=vi.fn()
  bridge.bind(module)
  for(const [path,init] of [['/api/home',{headers:{cookie:'cc_session=a.b.c'}}],['/api/health',{}],['/api/auth/session',{}],
    ['/api/confirm',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}]] as const) {
    const response=await worker.fetch(request(path,init),{...env,IDENTITY:{fetch:identity}})
    expect(response.status,path).toBe(503)
    expect(await response.json()).toEqual({error:'model_unavailable'})
    expect(response.headers.get('cache-control')).toBe('no-store')
  }
  expect(identity).not.toHaveBeenCalled()
  expect(env.TENANTS.get).not.toHaveBeenCalled()
})

it('never drops Secure, allows a license or skips a tenant check when the program is broken',async()=>{
  const storage={sql:{exec:()=>[]},transactionSync:vi.fn(),setAlarm:vi.fn(async()=>{})}
  const tenant=new Tenant({storage,blockConcurrencyWhile:fn=>fn()},env)
  const accepted=vi.fn()
  const fetcher=vi.fn()
  vi.stubGlobal('fetch',fetcher)
  for(const module of Object.values(broken)) {
    bridge.bind(module)
    expect(()=>cookie('a=b',new URL('https://example.test'))).toThrow('Invalid Blasto decision')
    await expect(check({BLASTO_LICENSE_KEY:'test'},{get:()=>undefined,set:()=>{}},'a',false,accepted)).rejects.toMatchObject({status:503})
    const response=await tenant.fetch(request('/dispatch',{method:'POST',body:JSON.stringify({method:'GET',path:'/home',
      session:{surface:'web',identity:{tenant_id:'a',user_id:'u',role:'owner'},manifest:{tenant_id:'a',revision:1}}})}))
    expect(response.status).toBe(503)
  }
  expect(accepted).not.toHaveBeenCalled()
  expect(fetcher).not.toHaveBeenCalled()
  expect(storage.transactionSync).not.toHaveBeenCalled()
})

it('keeps the saved license and answers 503 when the program breaks while it checks one',async()=>{
  let breaks=false,saved:string|undefined
  const set=vi.fn((value?:string)=>{saved=value})
  const ADMIN={fetch:vi.fn(async()=>Response.json(signed()))}
  // The key is read just before the signature check, so the rules after it run on the broken program.
  const licensed={BLASTO_LICENSE_KEY:testLicense,ADMIN,get LICENSE_ED25519_PUBLIC_KEY(){
    if(breaks) bridge.bind(broken.trap)
    return licenseKey
  }}
  const cache={get:()=>saved,set}
  expect(await check(licensed,cache,'a')).toBeUndefined()
  const grant=saved
  expect(grant).toBeDefined()
  // First while it reads the saved license, then while it reads a new answer from Admin.
  for(const kept of [grant,undefined]) {
    bridge.bind(program)
    set.mockClear()
    breaks=true
    await expect(check(licensed,{get:()=>kept,set},'a',true)).rejects.toMatchObject({status:503})
    breaks=false
    expect(set).not.toHaveBeenCalled()
    expect(saved).toBe(grant)
  }
})

it('refuses a router answer that is not a route',()=>{
  expect(()=>bridge.line(printing('allowed\n'),'GET','/api/home')).toThrow('Invalid Blasto decision')
  expect(()=>wasi.isReply({status:200})).not.toThrow()
  expect(wasi.isReply({status:200})).toBe(false)
})
