import {afterEach,expect,it,vi} from 'vitest'
import worker from '../worker'
import * as wasi from '../worker/blasto-runtime'

const env={
  ASTRA_MODEL_ID:'astra-6.3-ultra',
  TENANTS:{idFromName:vi.fn(),get:vi.fn()}
}
const send=(path:string,init?:RequestInit)=>worker.fetch(new Request('https://example.test'+path,init),env)
afterEach(()=>vi.restoreAllMocks())

it('runs the real WASI router with only header facts and the pathname',async()=>{
  const invoke=vi.spyOn(wasi,'invoke')
  const response=await send('/api/health?check=1')
  expect(await response.json()).toEqual({ok:true,model_id:env.ASTRA_MODEL_ID})
  expect((await send('/api/health',{headers:{cookie:''}})).status).toBe(401)
  expect((await send('/api/confirm',{method:'POST',headers:{
    origin:'https://other.test','content-type':'application/json'
  }})).status).toBe(403)
  expect(invoke.mock.calls).toEqual([
    ['GET-public','/api/health'],['GET','/api/health'],['POST-json-cross','/api/confirm']
  ])
  expect(invoke.mock.results.map(result=>result.value)).toEqual(['public-health','health','forbidden'])
})

it('only consults the profile module after the primary router accepts the write headers',async()=>{
  const profile=vi.spyOn(wasi,'invokeProfile')
  const path='/api/profile/theme'
  const headers={'content-type':'application/json'}
  expect((await send(path,{method:'PUT',headers:{...headers,origin:'https://other.test'}})).status).toBe(403)
  expect(profile).not.toHaveBeenCalled()
  expect((await send(path+'?ignored=1',{method:'PATCH',headers})).status).toBe(404)
  expect(profile.mock.calls).toEqual([['route','PATCH',path]])
  expect(env.TENANTS.get).not.toHaveBeenCalled()
})

it('rejects unexpected output before tenant dispatch',async()=>{
  vi.spyOn(wasi,'invoke').mockReturnValueOnce('unknown')
  expect((await send('/api/health')).status).toBe(400)
  expect(env.TENANTS.get).not.toHaveBeenCalled()
})

it('isolates invocations across rejected arguments and long paths',()=>{
  expect(wasi.invoke('GET','/api/trust/'+'a'.repeat(65536))).toBe('trust')
  expect(()=>wasi.invoke('GET','/api/health\0')).toThrow('Invalid WASI argument')
  expect(wasi.invoke('GET','/api/health%00')).toBe('tenant')
  expect(wasi.invoke('GET','/api/auth/session')).toBe('session')
})
