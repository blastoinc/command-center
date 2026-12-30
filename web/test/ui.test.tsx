// @vitest-environment jsdom
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {ActionButton,SubmitButton,ThemeControl,explain,kit,leave,submitForm} from '../src/ui'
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
  // An older Worker can still answer with a license error. It is an ordinary failure here.
  expect(explain({error:'license_unavailable',status:503},t).message).toBe(en.invalid)
  expect(explain({code:'LICENSE_SUSPENDED',error:'suspended_unpaid',renewUrl:'https://admin.test',status:402},t).message).toBe(en.invalid)
  expect(explain(new TypeError('Failed to fetch'),t).message).toBe(en.signInErrorNetwork)
  expect(explain({code:'cap_exceeded',metric:'tokens',frozen:true},t).message).toBe([en.trust_cap_exceeded,en.tokens,en.frozen].join(' · '))
})

it('tracks unsaved, failed and saved forms and asks before leaving',async()=>{
  const browser=vi.spyOn(window,'confirm')
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new Event('close'))}
  const next=vi.fn()
  // Asks twice, answers the one question that opens and tells whether the page moved on.
  const leaves=async(yes=false)=>{
    next.mockClear()
    leave(t,next);leave(t,next)
    const questions=document.querySelectorAll('dialog.blasto-dialog')
    if(!questions.length)return next.mock.calls.length===2
    expect([questions.length,next.mock.calls.length]).toEqual([1,0])
    expect(questions[0].querySelector('p')!.textContent).toBe(en.discardChanges)
    named(yes?en.discardConfirm:'Cancel').click()
    await settle()
    expect(document.querySelector('dialog.blasto-dialog')).toBeNull()
    return next.mock.calls.length===1
  }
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
  expect(await leaves()).toBe(true)
  act(()=>{input.dispatchEvent(new Event('input',{bubbles:true}))})
  expect(await leaves()).toBe(false)
  expect(form.dataset.formState).toBe('dirty')
  expect(await leaves(true)).toBe(true)
  await submit()
  expect(form.dataset.formState).toBe('error')
  expect(await leaves()).toBe(false)
  // Retry sends what the form shows now.
  fail=false
  input.value='edited'
  await act(async()=>{named('Retry').click()})
  await settle()
  await expect(save.mock.results.at(-1)!.value).resolves.toBe('edited')
  expect(form.dataset.formState).toBe('saved')
  expect(await leaves()).toBe(true)
  expect(browser).not.toHaveBeenCalled()
})

it('opens the navigation sheet, locks scrolling and returns focus',()=>{
  act(()=>root.render(<><MenuButton t={t}/><NavSheet t={t}><button className="nav-item">Page</button></NavSheet></>))
  const menu=find('.blasto-topbar-menu'),sheet=find('.blasto-nav-sheet'),page=document.documentElement
  const open=()=>act(()=>{menu.focus();menu.click()})
  const closed=()=>{
    expect([sheet.hidden,page.classList.contains('blasto-scroll-locked'),menu.getAttribute('aria-expanded')]).toEqual([true,false,'false'])
    expect(document.activeElement).toBe(menu)
  }
  for(const close of [()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})),
    ()=>find('.blasto-nav-backdrop').click(),()=>find('[data-blasto-nav-close]').click(),()=>named('Page').click()]){
    open()
    expect([sheet.hidden,page.classList.contains('blasto-scroll-locked'),menu.getAttribute('aria-expanded')]).toEqual([false,true,'true'])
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

it('pauses work from the emergency stop and reports the result in the drawer',async()=>{
  vi.stubGlobal('scrollTo',()=>{})
  const calls:unknown[][]=[]
  const request=async(...call:unknown[])=>{
    calls.push(call)
    return {ok:true,api_version:'v1',paused:false,stops:[],drained:{jobs:1,approvals:0,leases:0}}
  }
  act(()=>root.render(<Guardrails flags={{kill_switch:true}} owner lang="en" t={t} request={request as any} screen={{tab:'kill_switch'}} open={()=>{}}/>))
  await settle()
  // No Core address is known here, so there is no link.
  expect(document.body.textContent).not.toContain(en.trustCore)
  expect(document.querySelector('[name=scope]')).toBeNull()
  act(()=>{find('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))})
  await settle()
  expect(calls.find(([method])=>method==='POST')).toEqual(['POST','/trust/kill-switch/pause',{scope:'user'}])
  expect(find('.trust>.status-strip').textContent).toContain(en.saved)
})

it('opens Trust in the configured Core destination',async()=>{
  vi.stubGlobal('scrollTo',()=>{})
  const request=async(_method:string,path:string)=>{
    if(path==='/entitlements') return {switcher:{entitled_apps:[{id:'core',web_url:'https://core.tenant.test/'}]}}
    return {ok:true,api_version:'v1',paused:false,stops:[],drained:{jobs:0,approvals:0,leases:0}}
  }
  act(()=>root.render(<Guardrails flags={{kill_switch:true}} owner lang="en" t={t} request={request as any} screen={{tab:'kill_switch'}} open={()=>{}}/>))
  await settle()
  expect(find<HTMLAnchorElement>('.trust a').href).toBe('https://core.tenant.test/')
})

it('keeps a changed panel open until the person agrees to leave it',async()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new Event('close'))}
  const drawer=find('aside')
  const panels=(globalThis as any).createPanels(drawer,vi.fn(),async()=>true,()=>({me:{permissions:[]}}),t,null,
    {explain:(error:unknown)=>explain(error,t),leave:(next:()=>void)=>leave(t,next)})
  panels.help('# Help')
  const form=document.createElement('form')
  form.innerHTML='<input value="Draft">'
  drawer.append(form)
  kit().setFormDirty(form,'dirty')
  for(const [label,hidden] of [['Cancel',false],[en.discardConfirm,true]] as const){
    drawer.querySelector('button')!.click()
    expect(drawer.hidden).toBe(false)
    named(label).click()
    await settle()
    expect([drawer.hidden,form.isConnected]).toEqual([hidden,!hidden])
  }
})

it('keeps nested rules and typed operands when a standard is saved',async()=>{
  const nested={all:[{field:'sku',op:'eq',value:'001'},{any:[{field:'stock',op:'exists',value:false},{field:'qty',op:'gt',value:1}]}]}
  const home={
    me:{permissions:['standards:read','standards:author'],store_ids:[],team_ids:[]},
    schema:{operators:['eq','neq','gt','exists'],severity:['warn'],enforcement_mode:['warn']},
    presets:[],summary:{vibe:{compliant:null,hard_drift:0}},
    standards:[{standard_id:'s1',product:'vibe',scope:{type:'global',ids:[]},enabled:true,history:[],drift:[],exceptions:[],
      draft:{name:'Stock',description:'Keep',severity:'warn',enforcement_mode:'warn',rules_payload:nested},live:null}]
  }
  const call=vi.fn(async()=>({undo:'u1'}))
  const drawer=find('aside')
  const panels=(globalThis as any).createPanels(drawer,call,async()=>true,()=>home,t,null,{explain:(error:unknown)=>explain(error,t)})
  panels.standards('vibe')
  named('Stock · '+en.draft).click()
  named(en.edit).click()
  expect(drawer.textContent).toContain(en.keptRules)
  const name=drawer.querySelector('input') as HTMLInputElement
  name.value='Stock levels'
  await act(async()=>{drawer.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))})
  await settle()
  expect(call).toHaveBeenCalledWith('PATCH','/standards/s1',expect.objectContaining({name:'Stock levels',rules_payload:nested}))
})

it('keeps a string operand and a missing exists check when those fields are unchanged',async()=>{
  const rules={all:[{field:'sku',op:'eq',value:'001'},{field:'stock',op:'exists',value:false}]}
  const home={
    me:{permissions:['standards:read','standards:author'],store_ids:[],team_ids:[]},
    schema:{operators:['eq','exists'],severity:['warn'],enforcement_mode:['warn']},
    presets:[],summary:{vibe:{compliant:null,hard_drift:0}},
    standards:[{standard_id:'s2',product:'vibe',scope:{type:'global',ids:[]},enabled:true,history:[],drift:[],exceptions:[],
      draft:{name:'Sku',description:'Keep',severity:'warn',enforcement_mode:'warn',rules_payload:rules},live:null}]
  }
  const call=vi.fn(async()=>({undo:'u1'}))
  const drawer=find('aside')
  const panels=(globalThis as any).createPanels(drawer,call,async()=>true,()=>home,t,null,{explain:(error:unknown)=>explain(error,t)})
  panels.standards('vibe')
  named('Sku · '+en.draft).click()
  named(en.edit).click()
  await act(async()=>{drawer.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))})
  await settle()
  expect(call).toHaveBeenCalledWith('PATCH','/standards/s2',expect.objectContaining({rules_payload:rules}))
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
