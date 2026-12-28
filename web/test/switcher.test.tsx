// @vitest-environment jsdom
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {AppSwitcher,Switcher,menuApps,type Destination} from '../src/switcher'
import {AccountMenu,MenuButton,NavSheet,TopBar} from '../src/shell'

const read=(file:string)=>readFileSync(resolve(process.cwd(),file),'utf8')
const es=JSON.parse(read('../shared/locales/es.json')) as Record<string,string>
const t=(key:string)=>es[key]
const ids=['command-center','core','vibe','pulse','bots','admin']
const names=['Command Center','Blasto Core','Blasto Vibe','Blasto Pulse','Blasto Bots','Blasto Admin']
const descriptions={
  en:['Manage everything in one place','Settings and connections','Build software with AI',
    'Find problems worth solving','Create bots that help your team','Manage licenses and billing'],
  es:['Administre todo en un solo lugar','Configuración y conexiones','Cree software con IA',
    'Encuentre problemas por resolver','Cree bots que ayuden a su equipo','Administre licencias y facturación']
}
const apps:Destination[]=ids.map((id,i)=>({id,name:names[i],icon_key:id,web_url:'https://'+id+'.test',uri_scheme:null,sso_handoff:true}))
const state={current_app:'command-center',revision:1,entitled_apps:apps} as const
const dev={hostname:'command.dev.blasto.dev',origin:'https://command.dev.blasto.dev'}
let root:Root
let assign:ReturnType<typeof vi.fn>
const find=(selector:string)=>document.querySelector<HTMLElement>(selector)!
const trigger=()=>find('.blasto-app-switcher-btn')
const rows=(list:string)=>[...document.querySelectorAll<HTMLAnchorElement>(list+' .blasto-app-item')]
const both=['.blasto-app-menu','[data-blasto-app-list]']
const visit=(place:{hostname:string,origin:string})=>vi.stubGlobal('location',{...place,assign})
function key(value:string,init:KeyboardEventInit={}){
  const event=new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true,...init})
  act(()=>{document.activeElement!.dispatchEvent(event)})
  return event.defaultPrevented
}
const Page=({signOut}:{signOut?:()=>void})=><>
  <TopBar t={t} menu={<MenuButton t={t}/>} switcher={<Switcher state={state} t={t}/>} title="Inicio"
    actions={<button>Ayuda</button>} account={<AccountMenu t={t}>{null}</AccountMenu>} signOut={signOut}/>
  <NavSheet t={t}><button className="nav-item">Page</button></NavSheet>
</>
beforeEach(async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  // jsdom has no CSS.escape.
  vi.stubGlobal('CSS',{escape:(value:string)=>value})
  assign=vi.fn()
  visit(dev)
  document.documentElement.lang='es'
  document.body.innerHTML='<div id="root"></div><button id="outside"></button>'
  // @ts-ignore The vendored kit is a classic script without exports.
  await import('../src/blasto-ui/blasto-ui.js')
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

it.each(['en','es'] as const)('lists six described apps in the shared order on desktop and phone in %s',lang=>{
  document.documentElement.lang=lang
  act(()=>root.render(<Page/>))
  for(const list of both){
    expect(rows(list).map(row=>row.dataset.blastoApp)).toEqual(ids)
    expect(rows(list).map(row=>row.querySelector('.blasto-app-item-name')!.textContent)).toEqual(names)
    expect(rows(list).map(row=>row.querySelector('.blasto-app-item-desc')!.textContent)).toEqual(descriptions[lang])
    expect(rows(list).map(row=>row.querySelector('img')!.getAttribute('src'))).toEqual(ids.map(id=>'/repo-icons/'+id+'.svg'))
    // The checkmark is on Command Center and nowhere else.
    expect(rows(list).map(row=>row.querySelector('.blasto-app-item-check')!==null)).toEqual(ids.map(id=>id==='command-center'))
    expect(rows(list).filter(row=>row.getAttribute('aria-current')==='page')).toHaveLength(1)
  }
})

it('uses public addresses for this environment unless an entitled URL replaces them',()=>{
  const urls=(place:{hostname:string,origin:string},entitled?:Destination[])=>menuApps(entitled,place).map(app=>app.web_url)
  const hosts=['command','core','vibe','pulse','bots','admin']
  const at=(hostname:string)=>({hostname,origin:'https://'+hostname})
  const live=hosts.map(host=>'https://'+host+'.blasto.dev')
  for(const none of [undefined,[]]){
    expect(urls(dev,none)).toEqual(hosts.map(host=>'https://'+host+'.dev.blasto.dev'))
    expect(urls(at('command.blasto.dev'),none)).toEqual(live)
    expect(urls(at('preview.example'),none)).toEqual(live)
    expect(urls({hostname:'localhost',origin:'http://localhost:5173'},none)).toEqual(['http://localhost:5173',...live.slice(1)])
  }
  expect(urls(dev,apps)).toEqual(apps.map(app=>app.web_url))
  // One entitled app never shortens the list.
  expect(urls(dev,[{...apps[2],web_url:'https://tenant.test'}])).toEqual(
    hosts.map(host=>host==='vibe'?'https://tenant.test':'https://'+host+'.dev.blasto.dev'))
})

it('orders the top bar the same way as every Blasto app',()=>{
  const signOut=vi.fn()
  act(()=>root.render(<Page signOut={signOut}/>))
  const bar=find('header.blasto-topbar')
  expect([...bar.children].map(part=>/blasto-(?:app-switcher|topbar-\w+)/.exec(part.className)![0])).toEqual([
    'blasto-topbar-menu','blasto-app-switcher','blasto-topbar-brand','blasto-topbar-title','blasto-topbar-spacer',
    'blasto-topbar-actions','blasto-topbar-account'])
  expect(trigger().querySelectorAll('circle')).toHaveLength(9)
  expect(trigger().getAttribute('aria-label')).toBe(es.switcher_aria_label)
  expect(find('.blasto-topbar-brand').textContent).toBe('Command Center')
  expect(find('.blasto-topbar-brand img').getAttribute('src')).toBe('/repo-icons/command-center.svg')
  const last=find('.blasto-topbar-account').lastElementChild as HTMLButtonElement
  expect(last.textContent).toBe(es.signOut)
  act(()=>last.click())
  expect(signOut).toHaveBeenCalledTimes(1)
  act(()=>root.render(<Page/>))
  expect(bar.textContent).not.toContain(es.signOut)
})

it('takes the bar height, menu width and phone layout from the shared kit',()=>{
  const kit=read('src/blasto-ui/blasto-ui.css'),own=read('src/switcher.css')+read('src/styles.css')
  expect(JSON.parse(read('src/blasto-ui/version.json')).version).toBe('2.5.0')
  expect(kit).toContain('--blasto-topbar-h: 56px')
  expect(kit).toMatch(/\.blasto-app-menu \{[^}]*width: 280px/)
  expect(kit).toMatch(/@media \(min-width: 768px\) \{\s*\.blasto-topbar-menu \{ display: none; \}/)
  // Local styles must not override them.
  expect(own).not.toMatch(/--blasto-topbar-h:|\.blasto-(topbar|app-switcher|app-menu)[\w-]*[^{}]*\{/)
})

it('completes a tapped app link after the phone menu closes',()=>{
  act(()=>root.render(<Page/>))
  const sheet=find('.blasto-nav-sheet')
  const tap=(id:string)=>{
    act(()=>find('.blasto-topbar-menu').click())
    expect(sheet.hidden).toBe(false)
    const event=new MouseEvent('click',{bubbles:true,cancelable:true})
    act(()=>{sheet.querySelector('[data-blasto-app='+id+'] .blasto-app-item-name')!.dispatchEvent(event)})
    expect(sheet.hidden).toBe(true)
    // Safari can only cancel its own navigation, so the page must take over.
    expect(event.defaultPrevented).toBe(true)
  }
  assign.mockImplementation(()=>expect(sheet.hidden).toBe(true))
  tap('core')
  expect(assign.mock.calls).toEqual([['https://core.test/']])
  tap('command-center')
  expect(assign).toHaveBeenCalledTimes(1)
})

it('opens the 9-dot menu, wraps focus and returns it to the button',()=>{
  act(()=>root.render(<Page/>))
  const menu=find('.blasto-app-menu')
  const focused=()=>(document.activeElement as HTMLElement).dataset.blastoApp
  act(()=>trigger().click())
  expect([menu.hidden,trigger().getAttribute('aria-expanded'),menu.getAttribute('role')]).toEqual([false,'true','menu'])
  expect(focused()).toBe('command-center')
  key('ArrowUp')
  expect(focused()).toBe('admin')
  key('ArrowDown')
  key('ArrowDown')
  expect(focused()).toBe('core')
  key('Escape')
  expect([menu.hidden,document.activeElement]).toEqual([true,trigger()])
  act(()=>trigger().click())
  act(()=>find('#outside').click())
  expect(menu.hidden).toBe(true)
  act(()=>trigger().click())
  act(()=>rows('.blasto-app-menu')[2].click())
  expect(menu.hidden).toBe(true)
  expect(assign.mock.calls).toEqual([['https://vibe.test/']])
})

it('filters locally in Spanish, traps focus and opens only the selected result',()=>{
  const open=vi.spyOn(window,'open').mockReturnValue(null)
  act(()=>root.render(<Page/>))
  find('#outside').focus()
  expect(key('k',{metaKey:true})).toBe(true)
  const input=find('[role=combobox]')
  expect(document.activeElement).toBe(input)
  expect(find('dialog').getAttribute('aria-modal')).toBe('true')
  expect(rows('dialog').map(row=>row.querySelector('.blasto-app-item-desc')!.textContent)).toEqual(descriptions.es)
  expect(key('Tab',{shiftKey:true})).toBe(true)
  expect(key('Tab')).toBe(true)
  const type=(value:string)=>act(()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value)
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  type('missing')
  expect(find('dialog [role=status]').textContent).toBe(es.switcher_no_results)
  key('Enter',{ctrlKey:true})
  expect(open).not.toHaveBeenCalled()
  type('BLASTO')
  expect(document.querySelectorAll('[role=option]')).toHaveLength(5)
  key('ArrowUp')
  expect(input.getAttribute('aria-activedescendant')).toBe('switch-admin')
  key('ArrowDown')
  key('ArrowDown')
  expect(input.getAttribute('aria-activedescendant')).toBe('switch-vibe')
  key('Enter',{ctrlKey:true})
  expect(open).toHaveBeenCalledWith('https://vibe.test','_blank','noopener,noreferrer')
  expect(document.activeElement).toBe(find('#outside'))
  key('k',{ctrlKey:true})
  key('Escape')
  expect(find('dialog')).toBeNull()
  expect(document.activeElement).toBe(find('#outside'))
  // From an open menu, the dialog replaces it and gives focus back to the button.
  act(()=>trigger().click())
  key('k',{ctrlKey:true})
  expect(find('.blasto-app-menu').hidden).toBe(true)
  key('Escape')
  expect(document.activeElement).toBe(trigger())
})

it('keeps the last list on 5xx, retries on focus and shows the public list after denial',async()=>{
  const load=vi.fn(async()=>state as typeof state|null)
  const session={}
  const focus=()=>act(async()=>{window.dispatchEvent(new Event('focus'))})
  const urls=()=>rows('.blasto-app-menu').map(row=>row.getAttribute('href'))
  const entitled=apps.map(app=>app.web_url),open=menuApps().map(app=>app.web_url)
  await act(async()=>root.render(<AppSwitcher session={session} load={load} t={t}/>))
  expect(urls()).toEqual(entitled)
  await focus()
  expect(load).toHaveBeenCalledTimes(1)
  const now=vi.spyOn(Date,'now')
  now.mockReturnValue(Date.now()+61000)
  load.mockRejectedValueOnce({status:503})
  await focus()
  expect(load).toHaveBeenCalledTimes(2)
  expect(urls()).toEqual(entitled)
  load.mockRejectedValueOnce({status:401})
  await focus()
  expect(urls()).toEqual(open)
  await focus()
  expect(urls()).toEqual(entitled)
  await act(async()=>root.render(<AppSwitcher session={null} load={load} t={t}/>))
  expect(urls()).toEqual(open)
})

it('keeps Cloud menus and shortcuts inside the signed workspace',()=>{
  const cloud={hostname:'alpha.command.blasto.dev',origin:'https://alpha.command.blasto.dev'}
  expect(menuApps([],cloud).map(app=>app.web_url)).toEqual([cloud.origin,'https://alpha.core.blasto.dev'])
  const selected=[...apps,{...apps[1],web_url:'https://alpha.core.blasto.dev'}]
  expect(menuApps(selected,cloud).map(app=>app.id)).toEqual(['core'])
})
