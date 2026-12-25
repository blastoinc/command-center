// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {AppSwitcher,Switcher,menuApps,siblingOrigin,type Destination} from '../src/switcher'
import {TopBar} from '../src/shell'

const es = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/locales/es.json'), 'utf8')) as Record<string, string>
const en = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/locales/en.json'), 'utf8')) as Record<string, string>
const css = readFileSync(resolve(process.cwd(), 'src/switcher.css'), 'utf8')
const t=(key:string)=>es[key]
const ids=['bots','vibe','pulse','command-center','admin'] as const
const apps:Destination[]=ids.map(id=>({
  id,icon_key:id,sso_handoff:true,web_url:'https://'+id+'.test',uri_scheme:id==='admin'?null:'blasto-'+id+'://',
  name:{bots:'Blasto Bots',vibe:'Blasto Vibe',pulse:'Blasto Pulse','command-center':'Command Center',admin:'Blasto Admin'}[id]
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

it('opens a five-app menu from a compact switcher and marks Command Center as current',()=>{
  for(const values of [apps,apps.slice(0,1),[]]){
    act(()=>root.render(<Switcher state={{...state,entitled_apps:values}} t={t}/>))
    expect(trigger().getAttribute('aria-label')).toBe(es.switcher_aria_label)
    expect(en.switcher_aria_label).toBe('Switch Blasto app')
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(trigger().querySelector('.app-grid-icon')).toBeTruthy()
    act(()=>trigger().click())
    expect(find('[role=menu]')).toBeTruthy()
    expect(Array.from(document.querySelectorAll('[role=menu] .app-option'),row=>row.querySelector('strong')?.textContent))
      .toEqual(['Blasto Bots','Blasto Vibe','Blasto Pulse','Command Center','Blasto Admin'])
    expect(find('[aria-current=page]').textContent).toContain('Command Center')
    expect(find('[aria-current=page]').textContent).toContain(es['switcher_desc_command-center'])
    act(()=>trigger().click())
  }
})

it('resolves sibling origins from the hostname and keeps entitled URLs',()=>{
  expect(siblingOrigin('command-center','command.dev.blasto.dev')).toBe('https://command.dev.blasto.dev')
  expect(siblingOrigin('vibe','bots.blasto.dev')).toBe('https://vibe.blasto.dev')
  expect(siblingOrigin('admin','localhost')).toBe('https://admin.blasto.dev')
  expect(siblingOrigin('pulse','preview.example')).toBe('https://pulse.blasto.dev')
  expect(menuApps(apps,'localhost','http://localhost').map(app=>[app.id,app.web_url])).toEqual(
    apps.map(app=>[app.id,app.web_url]))
  expect(menuApps([],'localhost','http://localhost:5173').map(app=>[app.id,app.web_url])).toEqual([
    ['bots','https://bots.blasto.dev'],
    ['vibe','https://vibe.blasto.dev'],
    ['pulse','https://pulse.blasto.dev'],
    ['command-center','http://localhost:5173'],
    ['admin','https://admin.blasto.dev']
  ])
  expect(menuApps([{...apps[1],web_url:'https://tenant.test'}],'command.dev.blasto.dev','https://command.dev.blasto.dev')
    .map(app=>[app.id,app.web_url])).toEqual([
    ['bots','https://bots.dev.blasto.dev'],
    ['vibe','https://tenant.test'],
    ['pulse','https://pulse.dev.blasto.dev'],
    ['command-center','https://command.dev.blasto.dev'],
    ['admin','https://admin.dev.blasto.dev']
  ])
  expect(menuApps([],'command.blasto.dev','https://command.blasto.dev').map(app=>app.web_url)).toEqual([
    'https://bots.blasto.dev','https://vibe.blasto.dev','https://pulse.blasto.dev',
    'https://command.blasto.dev','https://admin.blasto.dev'
  ])
})

it('keeps the five-app order, wraps focus, restores the trigger and supports middle click',()=>{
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
  expect(document.activeElement?.id).toBe('switch-admin')
  key('Home')
  expect(document.activeElement?.id).toBe('switch-bots')
  key('ArrowDown')
  key('ArrowDown')
  key('ArrowDown')
  key(' ')
  expect(open).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(trigger())
  key('ArrowDown')
  act(()=>{find('#switch-vibe').dispatchEvent(new MouseEvent('auxclick',{button:1,bubbles:true}))})
  expect(open).toHaveBeenCalledWith('https://vibe.test','_blank','noopener,noreferrer')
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
  expect(document.querySelectorAll('[role=option]')).toHaveLength(4)
  key('ArrowDown')
  expect(input.getAttribute('aria-activedescendant')).toBe('switch-vibe')
  key('Enter',{ctrlKey:true})
  expect(open).toHaveBeenCalledWith('https://vibe.test','_blank','noopener,noreferrer')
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
  expect(header.querySelector('.app-grid')).toBeTruthy()
  expect(header.querySelector('.blasto-topbar-nav')).toBeTruthy()
  const button=header.querySelector<HTMLButtonElement>('.blasto-topbar-signout')!
  expect(button.textContent).toBe(es.signOut)
  expect(header.lastElementChild).toBe(button)
  act(()=>button.click())
  expect(signOut).toHaveBeenCalledTimes(1)
})

it('keeps a 44px switcher visible on phone-width top bars',()=>{
  expect(css).toContain('.app-header>.app-switcher{position:relative;flex:none;min-width:44px}')
  expect(css).toContain('width:44px;height:44px;min-width:44px;min-height:44px')
  expect(css).toContain('@media(max-width:767px)')
  expect(css).toContain('.app-header>.app-switcher,.app-header button.app-grid{display:inline-grid}')
  expect(css).toContain('@media(max-width:430px)')
  expect(css).not.toMatch(/\.app-switcher[^{]*\{[^}]*display:\s*none/)
  expect(css).not.toMatch(/\.app-grid[^{]*\{[^}]*display:\s*none/)
})
