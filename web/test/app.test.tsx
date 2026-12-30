// @vitest-environment jsdom
import {act} from 'react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'

// Starts the real page against a scripted API.
type Api=Record<string,unknown>
const signedOut={authenticated:false,sso_enabled:true,sso_login_url:'/api/auth/sso/login',sso_silent_check:false,user:null}
const home={me:{account:true,tenant_id:'a',user_id:'x',role:'owner',store_ids:[],team_ids:[],permissions:[]},
  modules:{chief:false,bots:false,standards:[]},bots:[],summary:{},activated:[],warnings:[],attention:[]}
const switcher=(entitled_apps:unknown[])=>({api_version:'1',switcher:{current_app:'command-center',revision:1,entitled_apps}})
const signedIn={'/auth/session':{...signedOut,authenticated:true},'/home':home,'/capabilities':{},'/profile/theme':{theme_preference:null}}
let assign:ReturnType<typeof vi.fn>

async function start(api:Api,hostname='command.blasto.dev',search=''){
  vi.stubGlobal('location',{hostname,origin:'https://'+hostname,pathname:'/',search,hash:'',assign})
  // A number is a failed status. Anything that is not listed cannot connect.
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    const answer=api[url.replace('/api','')]
    if(answer===undefined)throw new TypeError('Failed to fetch')
    return typeof answer==='number'?Response.json({},{status:answer}):Response.json(answer)
  }))
  vi.resetModules()
  await act(async()=>{
    await import('../src/main')
    await new Promise(done=>setTimeout(done,20))
  })
}
const find=(selector:string)=>document.querySelector<HTMLElement>(selector)
const links=(list:string)=>[...document.querySelectorAll(list+' .blasto-app-item')].map(row=>row.getAttribute('href'))

beforeEach(()=>{
  assign=vi.fn()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('CSS',{escape:(value:string)=>value})
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){}}))
  vi.stubGlobal('EventSource',class{close(){}})
  vi.stubGlobal('setInterval',()=>0)
  HTMLElement.prototype.scrollIntoView=()=>{}
  vi.spyOn(history,'replaceState').mockImplementation(()=>{})
  localStorage.clear()
  sessionStorage.clear()
  document.body.innerHTML='<div id="root"></div>'
})
afterEach(()=>{
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each([['command.blasto.dev','blasto.dev'],['command.dev.blasto.dev','dev.blasto.dev']])('on %s',(hostname,domain)=>{
  it.each<[string,Api,boolean]>([
    ['signed out',{'/auth/session':signedOut},false],
    ['a 401 from every route',{'/auth/session':401,'/home':401},false],
    ['a network error',{},false],
    ['an empty entitlement list',{...signedIn,'/entitlements':switcher([])},true],
    ['a refused entitlement request',{...signedIn,'/entitlements':401},true],
    ['a failed entitlement request',signedIn,true]
  ])('shows all five apps in the 9-dot menu and the phone menu with %s',async(_name,api,inside)=>{
    await start(api,hostname)
    const all=['command','core','vibe','pulse','bots'].map(app=>'https://'+app+'.'+domain)
    expect(links('.blasto-app-menu')).toEqual(all)
    expect(links('.blasto-nav-sheet')).toEqual(all)
    expect(find('.blasto-topbar-menu')).toBeTruthy()
    expect(find('.overview')!==null).toBe(inside)
    expect(assign).not.toHaveBeenCalled()
  })
})

it('shows only known addresses on another domain and never Blasto Admin',async()=>{
  const entitled=['core','admin'].map(id=>({id,name:id,icon_key:id,web_url:'https://'+id+'.example.test',uri_scheme:null}))
  await start({...signedIn,'/entitlements':switcher(entitled)},'command.example.test')
  expect(links('.blasto-app-menu')).toEqual(['https://command.example.test','https://core.example.test'])
  expect(document.body.innerHTML).not.toContain('admin.')
})

it('treats a license refusal from an older Worker as an ordinary failure',async()=>{
  await start({...signedIn,'/home':402})
  expect(find('.overview')).toBeNull()
  expect(find('[role=alert]')).toBeTruthy()
  expect([...document.querySelectorAll('main button')].some(b=>b.textContent==='Try again'||b.textContent==='Retry')).toBe(true)
})

describe('silent sign-in',()=>{
  const allowed={'/auth/session':{...signedOut,sso_silent_check:true},'/home':401}
  it('starts when the Worker allows it and leaves no marker behind',async()=>{
    await start(allowed)
    expect(assign.mock.calls).toEqual([['/api/auth/sso/login?prompt=none']])
    expect(sessionStorage.length).toBe(0)
    expect(document.cookie).not.toContain('sso')
    // A check that never came back must not block the next page load.
    document.body.innerHTML='<div id="root"></div>'
    await start(allowed)
    expect(assign).toHaveBeenCalledTimes(2)
  })
  it('shows the sign-in card during the cooldown and right after a check',async()=>{
    await start({'/auth/session':signedOut})
    expect(find('.signin a')!.getAttribute('href')).toBe('/api/auth/sso/login')
    document.body.innerHTML='<div id="root"></div>'
    // Even with cookies blocked, the page that the check returns to cannot redirect again.
    await start(allowed,undefined,'?sso=checked')
    expect(find('.signin a')).toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
  })
})

it('opens Memory from the account menu and phone menu',async()=>{
  await start({...signedIn,'/context/system?scope=user':{entries:[],auto_learn:true},'/context/system/sync-status':{peers:[]}})
  for(const list of ['#account-menu','#app-nav nav']){
    const memory=[...document.querySelectorAll<HTMLButtonElement>(list+' button')].find(b=>b.textContent==='Memory')!
    await act(async()=>memory.click())
    expect(find('aside.memory')?.textContent).toContain('What Blasto remembers about you.')
    expect(memory.getAttribute('aria-current')).toBe('page')
    await act(async()=>find('aside.memory button')!.click())
    expect(find('aside.memory')).toBeNull()
  }
})

it('sends a selected memory file through the page request helper with a browser-generated multipart boundary',async()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  await start({...signedIn,'/context/system?scope=user':{entries:[],auto_learn:true},'/context/system/sync-status':{peers:[]},
    '/context/system/import/preview':{preview_id:'imp_test',format_detected:'text',counts:{},items:[]}})
  const memory=[...document.querySelectorAll<HTMLButtonElement>('#account-menu button')].find(b=>b.textContent==='Memory')!
  await act(async()=>memory.click())
  await act(async()=>find('aside.memory footer button')!.click())
  const file=new File(['I prefer tea'],'memories.txt',{type:'text/plain'})
  const input=find('dialog input[type=file]')!
  Object.defineProperty(input,'files',{value:[file]})
  await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}))})
  await act(async()=>find('dialog button[type=submit]')!.click())
  const [,init]=vi.mocked(fetch).mock.calls.find(([url])=>url==='/api/context/system/import/preview')!
  expect(init!.method).toBe('POST')
  expect(new Headers(init!.headers).has('content-type')).toBe(false)
  expect((init!.body as FormData).get('file')).toBe(file)
})
