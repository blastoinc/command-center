import {useEffect,useRef,useState} from 'react'
import './switcher.css'
import {kit} from './ui'

export type Destination={
  id:string,name:string,icon_key:string,web_url:string,uri_scheme:string|null,sso_handoff:boolean
}
export type SwitcherState={current_app:'command-center',revision:number,entitled_apps:Destination[]}
type Translate=(key:string)=>string
type Modifier={ctrlKey:boolean,metaKey:boolean,button?:number}

export const APP_ORDER=['bots','vibe','pulse','command-center','admin'] as const
export const APP_NAMES:Record<(typeof APP_ORDER)[number],string>={
  bots:'Blasto Bots',vibe:'Blasto Vibe',pulse:'Blasto Pulse',
  'command-center':'Command Center',admin:'Blasto Admin'
}
const CURRENT_APP='command-center'

function filterApps(apps:Destination[],query:string){
  const term=query.trim().toLowerCase()
  return apps.filter(app=>app.name.toLowerCase().includes(term)||app.id.includes(term))
}
function move(key:string,index:number,count:number){
  if(!count)return 0
  if(key==='Home')return 0
  if(key==='End')return count-1
  return (index+(key==='ArrowUp'?-1:1)+count)%count
}
function navigate(app:Destination,event:Modifier){
  if(!app.web_url)return
  if(event.ctrlKey||event.metaKey||event.button===1)window.open(app.web_url,'_blank','noopener,noreferrer')
  else window.location.assign(app.web_url)
}

export function appHost(id:string){
  return id==='command-center'?'command':id
}
/** Dev hosts use *.dev.blasto.dev. Production and every other host use *.blasto.dev. */
export function siblingOrigin(id:string,hostname:string){
  const host=hostname.toLowerCase()
  const slug=appHost(id)
  if(host==='dev.blasto.dev'||host.endsWith('.dev.blasto.dev'))return 'https://'+slug+'.dev.blasto.dev'
  return 'https://'+slug+'.blasto.dev'
}
function pageHost(){
  return typeof location==='undefined'?{hostname:'',origin:''}:{hostname:location.hostname,origin:location.origin}
}
function scheme(id:string){
  return id==='admin'?null:'blasto-'+id+'://'
}
function localOrigin(origin:string){
  try{
    const url=new URL(origin)
    return url.hostname==='localhost'||url.hostname==='127.0.0.1'?url.origin:''
  }catch{return ''}
}
/** Entitled and configured URLs win. Otherwise use the matching Blasto environment, or production. */
export function menuApps(entitled:Destination[]|undefined,hostname=pageHost().hostname,origin=pageHost().origin):Destination[]{
  const known=new Map((entitled??[]).map(app=>[app.id,app]))
  const local=localOrigin(origin)
  return APP_ORDER.map(id=>{
    const current=known.get(id)
    const web_url=current?.web_url||(id===CURRENT_APP&&local?local:siblingOrigin(id,hostname))
    return {
      id,name:APP_NAMES[id],icon_key:id,web_url,uri_scheme:current?.uri_scheme??scheme(id),sso_handoff:true
    }
  })
}

function Icon({name}:{name:string}){
  return <img src={'/repo-icons/'+name+'.svg'} width="20" height="20" alt="" aria-hidden="true"/>
}
function GridIcon(){
  return <svg className="app-grid-icon" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
    {[3,9,15].flatMap(y=>[3,9,15].map(x=><circle key={x+'-'+y} cx={x} cy={y} r="1.6" fill="currentColor"/>))}
  </svg>
}
const menuId='blasto-app-switcher-menu'

export function Switcher({state,t,hostname,origin}:{
  state:SwitcherState|null,t:Translate,hostname?:string,origin?:string
}){
  return <Interactive apps={menuApps(state?.entitled_apps,hostname,origin)} t={t}/>
}

function AppCopy({app,t}:{app:Destination,t:Translate}){
  return <span className="app-copy">
    <strong>{app.name}</strong>
    <small>{t('switcher_desc_'+app.id)}</small>
  </span>
}

function Interactive({apps,t}:{apps:Destination[],t:Translate}){
  const [mode,setMode]=useState<'menu'|'jump'|null>(null)
  const [query,setQuery]=useState('')
  const [index,setIndex]=useState(0)
  const root=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  const search=useRef<HTMLInputElement>(null)
  const previous=useRef<HTMLElement|null>(null)
  const menu=mode==='menu'
  const rows=menu?apps:filterApps(apps,query)
  const selected=Math.min(index,Math.max(rows.length-1,0))
  function close(){
    dialog.current?.close()
    setMode(null)
    const target=previous.current
    previous.current=null
    if(target?.isConnected)target.focus()
    else trigger.current?.focus()
  }
  function choose(app:Destination,event:Modifier){
    if(app.id===CURRENT_APP)previous.current=trigger.current
    close()
    if(app.id!==CURRENT_APP)navigate(app,event)
  }
  useEffect(()=>{
    function shortcut(e:KeyboardEvent){
      if(!(e.metaKey||e.ctrlKey)||e.key.toLowerCase()!=='k'||e.altKey||e.isComposing)return
      if(mode!=='jump'&&document.querySelector('dialog[open]'))return
      e.preventDefault()
      kit()?.closeNavSheet()
      if(mode==='jump'){search.current?.focus();return}
      previous.current=mode==='menu'||document.activeElement===document.body?trigger.current:document.activeElement as HTMLElement
      setQuery('');setIndex(0);setMode('jump')
    }
    function outside(e:MouseEvent){
      if(mode==='menu'&&!root.current?.contains(e.target as Node))close()
    }
    window.addEventListener('keydown',shortcut)
    document.addEventListener('click',outside)
    return ()=>{
      window.removeEventListener('keydown',shortcut)
      document.removeEventListener('click',outside)
    }
  },[mode])
  useEffect(()=>{
    if(mode==='jump'){
      dialog.current?.showModal()
      search.current?.focus()
    }
  },[mode])
  const active=rows[selected]?.id
  useEffect(()=>{
    if(!mode||!active)return
    const row=document.getElementById('switch-'+active)
    if(mode==='menu')row?.focus()
    else row?.scrollIntoView({block:'nearest'})
  },[mode,active])

  const label=t('switcher_menu_label')
  const list=rows.map((app,i)=><button type="button" key={app.id} id={'switch-'+app.id}
    className="app-option" role={menu?'menuitemradio':'option'} tabIndex={-1}
    aria-current={app.id===CURRENT_APP?'page':undefined} aria-checked={menu?app.id===CURRENT_APP:undefined}
    aria-selected={menu?undefined:i===selected} onFocus={()=>{if(menu)setIndex(i)}}
    onMouseDown={e=>e.preventDefault()} onClick={e=>choose(app,e)}
    onAuxClick={e=>{if(e.button===1)choose(app,e)}}>
    <Icon name={app.icon_key}/><AppCopy app={app} t={t}/>
    {app.id===CURRENT_APP&&<span aria-label={t('switcher_current_badge')} role="img">✓</span>}
  </button>)
  return <div className="app-switcher" ref={root} onKeyDown={e=>{
    if(!mode||e.nativeEvent.isComposing)return
    if(e.key==='Escape'){e.preventDefault();close()}
    else if(e.key==='Tab'){
      if(menu)close()
      else e.preventDefault()
    }else if(['ArrowDown','ArrowUp'].includes(e.key)||(menu&&['Home','End'].includes(e.key))){
      e.preventDefault()
      setIndex(move(e.key,selected,rows.length))
    }else if(e.key==='Enter'||(menu&&e.key===' ')){
      e.preventDefault()
      if(rows[selected])choose(rows[selected],e)
    }
  }}>
    <button type="button" className="icon-btn app-grid" ref={trigger} aria-label={t('switcher_aria_label')}
      aria-haspopup="menu" aria-controls={menuId} aria-expanded={menu} aria-keyshortcuts="Meta+K Control+K"
      onClick={()=>{if(menu)close();else{setIndex(Math.max(apps.findIndex(app=>app.id===CURRENT_APP),0));setMode('menu')}}}
      onKeyDown={e=>{
        if(!menu&&['ArrowDown','ArrowUp'].includes(e.key)){
          e.preventDefault();setIndex(e.key==='ArrowUp'?Math.max(apps.length-1,0):0);setMode('menu')
        }
      }}>
      <GridIcon/>
    </button>
    {menu&&<div className="app-menu">
      <div className="app-caption">{label}</div>
      <div id={menuId} role="menu" aria-label={label}>{list}</div>
      <footer>{t('switcher_shortcut_hint')}<kbd>{typeof navigator!=='undefined'&&/Mac/.test(navigator.platform)?'⌘K':'Ctrl K'}</kbd></footer>
    </div>}
    {mode==='jump'&&<dialog ref={dialog} role="dialog" aria-modal="true" aria-label={t('switcher_aria_label')}
      onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===e.currentTarget)close()}}>
      <div className="app-search">
        <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <circle cx="7" cy="7" r="5"/><path d="M11 11l4 4"/>
        </svg>
        <input ref={search} role="combobox" aria-expanded="true" aria-autocomplete="list"
          aria-controls="switch-results" aria-activedescendant={active?'switch-'+active:undefined}
          aria-label={label} placeholder={t('switcher_search_placeholder')} value={query}
          onChange={e=>{setQuery(e.target.value);setIndex(0)}}/>
        <kbd>Esc</kbd>
      </div>
      <div role="listbox" id="switch-results" aria-label={label}>{list}</div>
      {!rows.length&&<div role="status">{t('switcher_no_results')}</div>}
    </dialog>}
  </div>
}

export function AppSwitcher({session,load,t,onApps}:{
  session:object|null,load:()=>Promise<SwitcherState|null>,t:Translate,onApps?:(apps:Destination[])=>void
}){
  const [state,setState]=useState<SwitcherState|null>(null)
  useEffect(()=>onApps?.(menuApps(state?.entitled_apps)),[state,onApps])
  useEffect(()=>{
    if(!session){setState(null);return}
    let sequence=0,last=0
    async function refresh(){
      if(last&&(document.hidden||Date.now()-last<60000))return
      last=Date.now()
      const id=++sequence
      try{
        const next=await load()
        if(id===sequence)setState(next)
      }catch(error){
        if(id!==sequence)return
        const status=(error as {status?:number})?.status
        if(status&&status<500)setState(null)
        last=0
      }
    }
    void refresh()
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      sequence++
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[session,load])
  return <Switcher state={session?state:null} t={t}/>
}
