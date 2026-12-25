// @vitest-environment jsdom
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {ActionButton,SubmitButton,ThemeControl,explain,kit,mayLeave,submitForm} from '../src/ui'
import {MenuButton,NavSheet} from '../src/shell'
import {themeSync} from '../src/theme'
import {Guardrails} from '../src/trust'

const en=JSON.parse(readFileSync(resolve(process.cwd(),'../shared/locales/en.json'),'utf8')) as Record<string,string>
const t=(key:string)=>en[key]??key
let root:Root
const find=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!
const settle=()=>act(async()=>{await new Promise(done=>setTimeout(done))})
const named=(text:string)=>[...document.querySelectorAll('button')].find(x=>x.textContent===text)!

beforeEach(async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  // jsdom has no CSS.escape.
  vi.stubGlobal('CSS',{escape:(value:string)=>value})
  vi.stubGlobal('matchMedia',()=>({matches:true,addEventListener(){}}))
  document.body.innerHTML='<div id="root"></div><aside hidden></aside>'
  localStorage.clear()
  document.cookie='blasto_theme_preference=; Max-Age=0; Path=/'
  // @ts-ignore The vendored kit is a classic script without exports.
  await import('../src/blasto-ui/blasto-ui.js')
  // @ts-ignore
  await import('../src/panels.js')
  root=createRoot(find('#root'))
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('locks a busy button, shows a localized error beside it and retries only on request',async()=>{
  let finish=(_:boolean)=>{}
  const action=vi.fn(()=>new Promise((done,fail)=>{
    finish=ok=>ok?done(undefined):fail(explain({code:'paused',status:409},t))
  }))
  act(()=>root.render(<ActionButton action={action}>Go</ActionButton>))
  const button=find<HTMLButtonElement>('#root button')
  await act(async()=>{button.click();button.click()})
  expect(action).toHaveBeenCalledTimes(1)
  expect([button.disabled,button.getAttribute('aria-busy')]).toEqual([true,'true'])
  finish(false)
  await settle()
  const alert=find('#root [role=alert]')
  expect(alert.hidden).toBe(false)
  expect(alert.textContent).toContain(en.trust_paused)
  expect(button.disabled).toBe(false)
  expect(action).toHaveBeenCalledTimes(1)
  await act(async()=>{alert.querySelector('button')!.click()})
  finish(true)
  await settle()
  expect(action).toHaveBeenCalledTimes(2)
  expect([button.dataset.state,alert.hidden]).toEqual(['success',true])
})

it('never shows raw server text',()=>{
  expect(explain({message:'<b>stack</b>',status:500},t).message).toBe(en.invalid)
  expect(explain({error:'license_unavailable',status:503},t).message).toBe(en.license_unavailable)
  expect(explain(new TypeError('Failed to fetch'),t).message).toBe(en.signInErrorNetwork)
  expect(explain({code:'cap_exceeded',metric:'tokens',frozen:true},t).message).toBe([en.trust_cap_exceeded,en.tokens,en.frozen].join(' · '))
})

it('tracks unsaved, failed and saved forms and asks before leaving',async()=>{
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
  let fail=true
  const save=vi.fn(async(form:HTMLFormElement)=>{
    const {value}=form.querySelector('input')!
    if(fail)throw explain({},t)
    return value
  })
  act(()=>root.render(<form onInput={e=>kit().setFormDirty(e.currentTarget,'dirty')}
    onSubmit={e=>submitForm(e,save,{track:true})}><input/><SubmitButton>Save</SubmitButton><span className="form-status"/></form>))
  const form=find<HTMLFormElement>('form'),input=find<HTMLInputElement>('input')
  const submit=async()=>{act(()=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))});await settle()}
  expect(mayLeave(t)).toBe(true)
  act(()=>{input.dispatchEvent(new Event('input',{bubbles:true}))})
  expect(mayLeave(t)).toBe(false)
  expect(confirm).toHaveBeenCalledWith(en.discardChanges)
  await submit()
  expect(form.dataset.formState).toBe('error')
  expect(mayLeave(t)).toBe(false)
  // Retry sends what the form shows now.
  fail=false
  input.value='edited'
  await act(async()=>{named('Retry').click()})
  await settle()
  await expect(save.mock.results.at(-1)!.value).resolves.toBe('edited')
  expect(form.dataset.formState).toBe('saved')
  expect(mayLeave(t)).toBe(true)
})

it('opens the navigation sheet, locks scrolling and returns focus',()=>{
  act(()=>root.render(<><MenuButton t={t}/><NavSheet t={t} apps={['command-center','core'].map(id=>({id,name:id,icon_key:id,
    web_url:'https://'+id+'.test',uri_scheme:null,sso_handoff:true}))}><button className="nav-item">Page</button></NavSheet></>))
  const menu=find('.app-menu-button'),sheet=find('.blasto-nav-sheet'),page=document.documentElement
  const open=()=>act(()=>{menu.focus();menu.click()})
  const closed=()=>{
    expect([sheet.hidden,page.classList.contains('blasto-scroll-locked'),menu.getAttribute('aria-expanded')]).toEqual([true,false,'false'])
    expect(document.activeElement).toBe(menu)
  }
  for(const close of [()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})),
    ()=>find('.blasto-nav-backdrop').click(),()=>find('[data-blasto-nav-close]').click(),()=>named('Page').click()]){
    open()
    expect([sheet.hidden,page.classList.contains('blasto-scroll-locked'),menu.getAttribute('aria-expanded')]).toEqual([false,true,'true'])
    expect(sheet.querySelector('[aria-current=page]')!.textContent).toContain('command-center')
    act(()=>{close()})
    closed()
  }
  open()
  act(()=>root.render(null))
  expect(page.classList.contains('blasto-scroll-locked')).toBe(false)
})

it('applies, caches and saves the theme, and lets the Core profile win at sign-in',async()=>{
  const reply={theme_preference:'dark' as string|null,synced:true}
  const request=vi.fn(async(method:string,_path:string,body?:any)=>method==='PUT'?{...body,synced:reply.synced}:reply)
  const toast=vi.spyOn(kit(),'toast')
  const sync=themeSync(request,t)
  act(()=>root.render(<ThemeControl t={t}/>))
  kit().initTheme({onChange:sync.save})
  const segment=(value:string)=>find('[data-blasto-theme-value='+value+']')
  const html=document.documentElement
  expect(segment('system').textContent).toBe('SystemDark')
  // Signed out, a choice stays in this browser.
  act(()=>segment('light').click())
  expect(html.dataset.theme).toBe('light')
  expect(request).not.toHaveBeenCalled()
  await sync.signedIn('a/x')
  expect(html.dataset.theme).toBe('dark')
  expect(localStorage.getItem('blasto.theme_preference')).toBe('dark')
  expect(document.cookie).toContain('blasto_theme_preference=dark')
  expect(segment('dark').getAttribute('aria-pressed')).toBe('true')
  act(()=>{segment('light').click();segment('system').click()})
  await settle()
  expect(request.mock.calls.filter(([method])=>method==='PUT')).toEqual([['PUT','/profile/theme',{theme_preference:'system'}]])
  expect(toast).toHaveBeenLastCalledWith(en.themeSaved,{kind:'success'})
  reply.synced=false
  act(()=>segment('dark').click())
  await settle()
  expect(html.dataset.theme).toBe('dark')
  expect(toast).toHaveBeenLastCalledWith(en.themeLocal,{kind:'info'})
  // Another tab changed it.
  window.dispatchEvent(new StorageEvent('storage',{key:'blasto.theme_preference',newValue:'light'}))
  expect(html.dataset.theme).toBe('light')
})

it('saves usage caps, reports the result in the drawer and keeps the form',async()=>{
  vi.stubGlobal('scrollTo',()=>{})
  const calls:unknown[][]=[]
  const request=async(...call:unknown[])=>{
    calls.push(call)
    return {ok:true,api_version:'v1',policies:[],headroom:[],alerts:[],frozen:false}
  }
  act(()=>root.render(<Guardrails flags={{hard_caps:true}} owner lang="en" t={t} request={request as any} screen={{}} open={()=>{}}/>))
  await settle()
  const input=find<HTMLInputElement>('[name=dailytokens]')
  input.value='5'
  act(()=>{input.dispatchEvent(new Event('input',{bubbles:true}))})
  expect(find('.form-status').dataset.state).toBe('dirty')
  act(()=>{input.form!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))})
  await settle()
  expect(calls.find(([method])=>method==='PUT')).toEqual(['PUT','/trust/caps',{scope:'user',bot_id:undefined,daily:{tokens:5},monthly:{}}])
  expect(find('.form-status').dataset.state).toBe('saved')
  expect(find('.trust>.status-strip').textContent).toContain(en.saved)
  expect(find('[name=dailytokens]')).toBe(input)
})

it('runs bot actions through review, then redraws the bot from the latest home',async()=>{
  const bot={bot_id:'b',display_name:'QA bot',status:'active',pending_approvals:0,recent_outcomes:[],current_objective:'',blocker_summary:''}
  const home={me:{permissions:['bots:pause']},bots:[bot]}
  const call=vi.fn(async(_method:string,path:string):Promise<unknown>=>path==='/confirm'?{undo:'u1'}:
    {confirmation:{id:'c1',scope:{},impact:{action:'pause'}}})
  const drawer=find('aside')
  const panels=(globalThis as any).createPanels(drawer,call,async()=>{home.bots=[{...bot,status:'paused'}]},()=>home,t,null,
    {explain:(error:unknown)=>explain(error,t)})
  panels.roster()
  named('QA bot · '+en.active).click()
  named(en.pause).click()
  await settle()
  expect(drawer.querySelector('h2')!.textContent).toBe(en.review)
  call.mockRejectedValueOnce({status:409})
  named(en.confirm).click()
  await settle()
  // A failed confirmation stays in view and is not sent again.
  expect(drawer.querySelector('h2')!.textContent).toBe(en.review)
  expect(drawer.querySelector('[role=alert]')!.textContent).toContain(en.invalid)
  expect(call).toHaveBeenCalledTimes(2)
  named('Retry').click()
  await settle()
  expect(drawer.querySelector('h2')!.textContent).toBe('QA bot')
  expect(drawer.querySelector('.pill-neutral')!.textContent).toBe(en.paused)
  expect(drawer.querySelector('.status-strip')!.textContent).toContain(en.saved)
  expect(named(en.undo)).toBeTruthy()
  expect(named(en.resume)).toBeTruthy()
})
