import {afterEach,expect,it,vi} from 'vitest'
import worker from '../worker'
import {coreFixture} from './core-fixture'
import {invoke} from '../worker/blasto-runtime'

const url='https://example.test'
const listed=[{full_name:'a/b',private:true,html_url:'https://github.com/a/b'}]
const created={
  repo:{full_name:'a/app',name:'app',owner:'a',private:true,html_url:'https://github.com/a/app',default_branch:'main'},
  full_name:'a/app',private:true,html_url:'https://github.com/a/app'
}
async function setup(){
  const {sign,env,mockFetch,manifest}=await coreFixture('ES256')
  vi.stubGlobal('fetch',mockFetch)
  const calls:Request[]=[]
  let answer=()=>Response.json(listed)
  env.CORE={fetch:async request=>{calls.push(request as Request);return answer()}}
  const token=await sign({permissions:['command_center:operate']})
  const send=(method:string,path:string,body?:unknown,authorization=token,headers:Record<string,string>={})=>
    worker.fetch(new Request(url+path,{method,
      headers:{'content-type':'application/json',...(authorization?{authorization:'Bearer '+authorization}:{}),...headers},
      body:body===undefined?undefined:JSON.stringify(body)}),env)
  return {send,sign,env,manifest,calls,token,respond:(fn:typeof answer)=>{answer=fn}}
}
afterEach(()=>vi.unstubAllGlobals())

it('lists and creates GitHub repositories through the licensed tenant with the exact Core credential',async()=>{
  const {send,calls,respond,token}=await setup()
  expect(await (await send('GET','/api/github/repos')).json()).toEqual(listed)
  expect(calls[0].headers.get('authorization')==='Bearer '+token).toBe(true)
  expect(calls[0].headers.get('x-blasto-surface')).toBe('web')
  expect(new URL(calls[0].url).pathname).toBe('/api/github/repos')
  expect(calls[0].method).toBe('GET')
  respond(()=>Response.json(created,{status:201}))
  const result=await send('POST','/api/github/repos',{name:'app',private:true,auto_init:true})
  expect(result.status).toBe(201)
  expect(await result.json()).toEqual(created)
  expect(await calls[1].json()).toEqual({name:'app',private:true,auto_init:true})
  expect(invoke('GET','/api/github/repos')).toBe('github')
})

it('refuses query parameters, invalid create bodies, missing grants and CarPlay before Core',async()=>{
  const {send,sign,calls}=await setup()
  expect((await send('GET','/api/github/repos?project=1')).status).toBe(400)
  expect((await send('POST','/api/github/repos',{name:'../bad'})).status).toBe(400)
  expect((await send('POST','/api/github/repos',{name:'app',token:'secret'})).status).toBe(400)
  expect((await send('PUT','/api/github/repos',{name:'app'})).status).toBe(404)
  expect((await send('GET','/api/github/repos',undefined,await sign({permissions:['command_center:read']}))).status).toBe(403)
  expect((await send('GET','/api/github/repos',undefined,await sign({permissions:['command_center:operate'],surface:'carplay'}))).status).toBe(403)
  expect((await send('GET','/api/github/repos',undefined,'')).status).toBe(401)
  expect(calls).toHaveLength(0)
})

it('passes Core 4xx through and fails closed on a bad list, create envelope or missing binding',async()=>{
  const {send,respond,env,calls}=await setup()
  respond(()=>Response.json({error:'private'},{status:403}))
  const refused=await send('GET','/api/github/repos')
  expect(refused.status).toBe(403)
  expect(await refused.json()).toEqual({})
  respond(()=>Response.json([{full_name:'a/b',private:true,html_url:'https://evil.test/a/b'}]))
  expect((await send('GET','/api/github/repos')).status).toBe(503)
  respond(()=>Response.json(created,{status:200}))
  expect((await send('POST','/api/github/repos',{name:'app'})).status).toBe(503)
  respond(()=>{throw Error()})
  expect((await send('GET','/api/github/repos')).status).toBe(503)
  delete env.CORE
  expect((await send('GET','/api/github/repos')).status).toBe(503)
  expect(calls.length).toBeGreaterThan(0)
})
