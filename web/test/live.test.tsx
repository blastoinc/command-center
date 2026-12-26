// @vitest-environment jsdom
import {act} from 'react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import en from '../../shared/locales/en.json'
import {freshness,later} from '../src/live'

let hidden=false
function look(away:boolean){
  hidden=away
  document.dispatchEvent(new Event('visibilitychange'))
}
beforeEach(()=>{
  hidden=false
  vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden)
})
afterEach(()=>{
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const flush=async()=>{for(let i=0;i<5;i++)await Promise.resolve()}

it('joins signals during a load into one more and never runs two for signals',async()=>{
  const ends:(()=>void)[]=[]
  const load=vi.fn(()=>new Promise<void>(done=>{ends.push(done)}))
  const updates=freshness(load)
  updates.signal();updates.signal();updates.signal()
  expect(load).toHaveBeenCalledTimes(1)
  ends[0]()
  await flush()
  expect(load).toHaveBeenCalledTimes(2)
  // An action reads at once. That read is newer than the waiting signal, so nothing follows it.
  updates.signal()
  void updates.now()
  expect(load).toHaveBeenCalledTimes(3)
  ends[1]();ends[2]()
  await flush()
  expect(load).toHaveBeenCalledTimes(3)
})
it('polls slowly beside a stream, faster without one, never while hidden, and survives a hung load',async()=>{
  vi.useFakeTimers()
  const load=vi.fn(async()=>{})
  const updates=freshness(load)
  await updates.now()
  const after=(ms:number,streaming:boolean)=>{
    vi.advanceTimersByTime(ms)
    updates.tick(streaming)
    return load.mock.calls.length
  }
  expect(after(29999,false)).toBe(1)
  expect(after(1,true)).toBe(1)
  expect(after(0,false)).toBe(2)
  await flush()
  expect(after(89999,true)).toBe(2)
  hidden=true
  expect(after(60000,true)).toBe(2)
  hidden=false
  load.mockImplementation(()=>new Promise(()=>{}))
  expect(after(0,true)).toBe(3)
  expect(after(29999,false)).toBe(3)
  expect(after(1,false)).toBe(4)
})
it('skips a greeting only beside a load that runs or just ended',async()=>{
  vi.useFakeTimers()
  let end=()=>{}
  const load=vi.fn(()=>new Promise<void>(done=>{end=done}))
  const updates=freshness(load)
  void updates.now()
  updates.greeting()
  end()
  await flush()
  updates.greeting()
  expect(load).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(2000)
  updates.greeting()
  expect(load).toHaveBeenCalledTimes(2)
})
it('waits in a hidden tab and catches up once on return',()=>{
  vi.useFakeTimers()
  const work=vi.fn()
  later(work,1000)
  hidden=true
  vi.advanceTimersByTime(5000)
  expect(work).not.toHaveBeenCalled()
  look(false);look(false)
  expect(work).toHaveBeenCalledTimes(1)
  later(work,1000)()
  look(false)
  vi.advanceTimersByTime(5000)
  expect(work).toHaveBeenCalledTimes(1)
})

it('starts with one home, shows progress, and holds one stream only while visible',async()=>{
  const home={me:{account:true,tenant_id:'a',user_id:'x',role:'owner',store_ids:[],team_ids:[],permissions:[]},
    modules:{chief:true,bots:false,standards:[]},bots:[],summary:{},activated:[],warnings:[],attention:[],history:[]}
  const answers:Record<string,unknown>={'/auth/session':{authenticated:true,sso_enabled:true},'/home':home,'/capabilities':{},
    '/profile/theme':{theme_preference:null},'/chief-of-staff/turn':{text:'All clear today.'}}
  const calls:string[]=[]
  // Requests wait here until the test lets them through.
  const held=new Map<string,()=>void>()
  const hold=new Set(['/auth/session'])
  const count=(path:string)=>calls.filter(x=>x===path).length
  const streams:{closed:boolean,onopen?:()=>void,onmessage?:()=>void}[]=[]
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('CSS',{escape:(value:string)=>value})
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){}}))
  vi.stubGlobal('EventSource',class{closed=false;constructor(){streams.push(this)};close(){this.closed=true}})
  vi.stubGlobal('setInterval',()=>0)
  vi.stubGlobal('fetch',async(url:string)=>{
    const path=url.replace('/api','')
    calls.push(path)
    if(hold.has(path))await new Promise<void>(done=>held.set(path,done))
    return Response.json(answers[path]??{},{status:path in answers?200:401})
  })
  document.body.innerHTML='<div id="root"></div>'
  const settle=(work=()=>{})=>act(async()=>{work();await new Promise(done=>setTimeout(done,20))})
  const text=()=>document.querySelector('main')!.textContent
  await act(async()=>{await import('../src/main')})
  await vi.waitFor(()=>expect(calls).toEqual(['/home','/auth/session']))
  await settle()
  // The home is already on its way, but nothing shows before the session is known.
  expect(text()).toContain(en.loading)
  expect(document.querySelector('.overview')).toBeNull()
  await settle(()=>held.get('/auth/session')!())
  expect(document.querySelector('.overview')).toBeTruthy()
  expect(text()).not.toContain(en.loading)
  expect([count('/home'),count('/capabilities'),streams.length]).toEqual([1,1,1])
  // The greeting of a new stream repeats nothing. A change does count.
  await settle(()=>{streams[0].onopen!();streams[0].onmessage!()})
  expect(count('/home')).toBe(1)
  await settle(()=>streams[0].onmessage!())
  expect(count('/home')).toBe(2)
  await settle(()=>look(true))
  expect([streams[0].closed,streams.length,count('/home')]).toEqual([true,1,2])
  await settle(()=>look(false))
  expect([streams[1].closed,streams.length,count('/home')]).toEqual([false,2,3])

  // An answer shows before the home has loaded again.
  hold.add('/home')
  const input=document.querySelector<HTMLInputElement>('[name=prompt]')!
  await settle(()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'Status?')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await settle(()=>input.form!.requestSubmit())
  expect(count('/home')).toBe(4)
  expect(document.querySelector('aside .reply')!.textContent).toBe('All clear today.')
  // A session that ended in the meantime still closes the answer.
  answers['/auth/session']={authenticated:false,sso_enabled:true,sso_login_url:'/api/auth/sso/login'}
  delete answers['/home']
  hold.clear()
  await settle(()=>held.get('/home')!())
  expect(document.querySelector('aside')!.hidden).toBe(true)
  expect(document.querySelector('.overview')).toBeNull()
})
