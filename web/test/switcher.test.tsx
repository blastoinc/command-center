// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {AppSwitcher,Switcher,menuApps,siblingOrigin,type Destination} from '../src/switcher'
import {TopBar} from '../src/shell'

const es = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/locales/es.json'), 'utf8')) as Record<string, string>
const t=(key:string)=>es[key]
const apps:Destination[]=['command-center','core','pulse'].map((id,i)=>({
  id,icon_key:id,sso_handoff:true,web_url:'https://'+id+'.test',uri_scheme:id==='core'?null:'blasto-'+id+'://',
  name:['Command Center','Blasto Core','Blasto Pulse'][i]
}))
const state={current_app:'command-center',revision:1,entitled_apps:apps} as const
let root:Root
const find=(selector:string)=>document.querySelector<HTMLElement>(selector)!
const trigger=()=>find('[aria-haspopup]')
function key(value:string,init:KeyboardEventInit={}){
  const event=new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true,...init})
  act(()=>{document.activeElement!.dispatchEvent(event)})
  return event.defaultPrevented
}
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  document.body.innerHTML='<div id="root"></div><button id="outside"></button>'
  root=createRoot(find('#root'))
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  HTMLElement.prototype.scrollIntoView=vi.fn()
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the switcher openable with one destination and lists Command Center as current',()=>{
  for(const values of [apps,apps.slice(0,1),[]]){
    act(()=>root.render(<Switcher state={{...state,entitled_apps:values}} t={t}/>))
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(trigger().textContent).toContain('Command Center')
    act(()=>trigger().click())
    expect(find('[role=menu]')).toBeTruthy()
    expect(find('[aria-current=page]').textContent).toContain('Command Center')
    act(()=>trigger().click())
  }
})

it('prefers entitled URLs and fills sibling origins on Blasto hosts',()=>{
  expect(siblingOrigin('command-center','command.dev.blasto.dev')).toBe('https://command.dev.blasto.dev')
  expect(siblingOrigin('vibe','core.blasto.dev')).toBe('https://vibe.blasto.dev')
  expect(siblingOrigin('admin','localhost')).toBe('')
  expect(menuApps(apps,'localhost','http://localhost').map(app=>app.id)).toEqual(['command-center','core','pulse'])
  expect(menuApps([{...apps[1],web_url:'https://tenant.test'}],'command.dev.blasto.dev','https://command.dev.blasto.dev')
    .map(app=>[app.id,app.web_url])).toEqual([
    ['command-center','https://command.dev.blasto.dev'],
    ['core','https://tenant.test'],
    ['vibe','https://vibe.dev.blasto.dev'],
    ['pulse','https://pulse.dev.blasto.dev'],
    ['bots','https://bots.dev.blasto.dev'],
    ['admin','https://admin.dev.blasto.dev']
  ])
})

it('keeps server order, wraps focus, restores the trigger and supports middle click',()=>{
  const open=vi.spyOn(window,'open').mockReturnValue(null)
  act(()=>root.render(<Switcher state={state} t={t}/>))
  act(()=>trigger().click())
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  expect(Array.from(document.querySelectorAll('[role=menu] img'),img=>[img.getAttribute('src'),img.getAttribute('alt')]))
    .toEqual(apps.map(a=>['/repo-icons/'+a.id+'.svg','']))
  expect(document.activeElement).toBe(find('[aria-current=page]'))
  key('ArrowUp')
  expect(document.activeElement?.id).toBe('switch-pulse')
  key('ArrowDown')
  expect(document.activeElement?.id).toBe('switch-command-center')
  key('End')
  expect(document.activeElement?.id).toBe('switch-pulse')
  key('Home')
  key(' ')
  expect(open).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(trigger())
  key('ArrowDown')
  act(()=>{find('#switch-core').dispatchEvent(new MouseEvent('auxclick',{button:1,bubbles:true}))})
  expect(open).toHaveBeenCalledWith('https://core.test','_blank','noopener,noreferrer')
  act(()=>trigger().click())
  act(()=>find('#outside').click())
  expect(document.activeElement).toBe(trigger())
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
  act(()=>trigger().click())
  key('Escape')
  expect(find('[role=menu]')).toBeNull()
})

it('filters locally in Spanish, traps focus and opens only the selected result',()=>{
  const open=vi.spyOn(window,'open').mockReturnValue(null)
  act(()=>root.render(<Switcher state={state} t={t}/>))
  find('#outside').focus()
  expect(key('k',{metaKey:true})).toBe(true)
  const input=find('[role=combobox]')
  expect(document.activeElement).toBe(input)
  expect(find('[role=dialog]').getAttribute('aria-modal')).toBe('true')
  expect(key('Tab',{shiftKey:true})).toBe(true)
  expect(key('Tab')).toBe(true)
  const type=(value:string)=>act(()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value)
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  type('missing')
  expect(find('[role=status]').textContent).toBe(es.switcher_no_results)
  key('Enter',{ctrlKey:true})
  expect(open).not.toHaveBeenCalled()
  type('BLASTO')
  expect(document.querySelectorAll('[role=option]')).toHaveLength(2)
  key('ArrowDown')
  expect(input.getAttribute('aria-activedescendant')).toBe('switch-pulse')
  key('Enter',{ctrlKey:true})
  expect(open).toHaveBeenCalledWith('https://pulse.test','_blank','noopener,noreferrer')
  expect(document.activeElement).toBe(find('#outside'))
  key('k',{ctrlKey:true})
  key('Escape')
  expect(find('dialog')).toBeNull()
  expect(document.activeElement).toBe(find('#outside'))
})

it('keeps the same session cache on 5xx, retries on focus and keeps the menu after denial',async()=>{
  const load=vi.fn(async()=>state)
  const render=async()=>act(async()=>root.render(<AppSwitcher session={{}} load={load} t={t}/>))
  await render()
  expect(trigger()).toBeTruthy()
  await act(async()=>{window.dispatchEvent(new Event('focus'))})
  expect(load).toHaveBeenCalledTimes(1)
  load.mockRejectedValueOnce({status:503})
  await render()
  expect(trigger()).toBeTruthy()
  load.mockRejectedValueOnce({status:403})
  await act(async()=>{window.dispatchEvent(new Event('focus'))})
  expect(trigger()).toBeTruthy()
  act(()=>trigger().click())
  expect(find('[role=menu]')).toBeTruthy()
})

it('pins Sign out to the far right of the unified top bar',()=>{
  const signOut=vi.fn()
  act(()=>root.render(<TopBar t={t} signedIn signOut={signOut}
    switcher={<Switcher state={state} t={t}/>}
    nav={<span className="topbar-title">Inicio</span>}/>))
  const header=find('header.app-header')
  expect(header.querySelector('.app-switcher')).toBeTruthy()
  expect(header.querySelector('.blasto-topbar-nav')).toBeTruthy()
  const button=header.querySelector<HTMLButtonElement>('.blasto-topbar-signout')!
  expect(button.textContent).toBe(es.signOut)
  expect(header.lastElementChild).toBe(button)
  act(()=>button.click())
  expect(signOut).toHaveBeenCalledTimes(1)
})
