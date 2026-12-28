import {useEffect,useRef,useState} from 'react'
import './switcher.css'
import {kit,type SwitcherApp,type SwitcherControl} from './ui'

export type Destination={
  id:string,name:string,icon_key:string,web_url:string,uri_scheme:string|null,sso_handoff:boolean
}
export type SwitcherState={current_app:'command-center',revision:number,entitled_apps:Destination[]}
type Translate=(key:string)=>string
type Modifier={ctrlKey:boolean,metaKey:boolean,button?:number}

const CURRENT_APP='command-center'

function filterApps(apps:SwitcherApp[],query:string){
  const term=query.trim().toLowerCase()
  return apps.filter(app=>app.name.toLowerCase().includes(term)||app.id.includes(term))
}
function navigate(app:Destination,event:Modifier){
  if(event.ctrlKey||event.metaKey||event.button===1)window.open(app.web_url,'_blank','noopener,noreferrer')
  else window.location.assign(app.web_url)
}
const isLocal=(hostname:string)=>hostname==='localhost'||hostname==='127.0.0.1'

/** Cloud uses only the signed workspace addresses. Other environments keep all six public links.
 * The list only links to pages that check access themselves, so it grants nothing. */
export function menuApps(entitled?:Destination[],{hostname,origin}:{hostname:string,origin:string}=location):SwitcherApp[]{
  const cloud=kit().workspaceApps(entitled,{hostname})
  if(cloud)return cloud
  const urls=new Map(entitled?.map(app=>[app.id,app.web_url]))
  if(!urls.get(CURRENT_APP)&&isLocal(hostname))urls.set(CURRENT_APP,origin)
  return kit().getDefaultApps({hostname}).map(app=>({...app,web_url:urls.get(app.id)||app.web_url}))
}

/** The kit fills the 9-dot menu and every [data-blasto-app-list], so the phone menu shows the same apps. */
export function Switcher({state,t}:{state:SwitcherState|null,t:Translate}){
  const trigger=useRef<HTMLButtonElement>(null)
  const control=useRef<SwitcherControl|null>(null)
  useEffect(()=>{
    const created=control.current=kit().initAppSwitcher({trigger:trigger.current!,currentApp:CURRENT_APP,
      apps:menuApps(state?.entitled_apps)})
    return ()=>created.destroy()
  },[state?.revision])
  return <>
    <div className="blasto-app-switcher">
      <button type="button" className="blasto-app-switcher-btn" ref={trigger} aria-label={t('switcher_aria_label')}
        aria-haspopup="menu" aria-expanded="false" aria-keyshortcuts="Meta+K Control+K"/>
    </div>
    <QuickJump state={state} closeMenu={()=>control.current?.close()} t={t}/>
  </>
}

function QuickJump({state,closeMenu,t}:{state:SwitcherState|null,closeMenu:()=>void,t:Translate}){
  const [open,setOpen]=useState(false)
  const [query,setQuery]=useState('')
  const [index,setIndex]=useState(0)
  const dialog=useRef<HTMLDialogElement>(null)
  const search=useRef<HTMLInputElement>(null)
  const previous=useRef<Element|null>(null)
  const rows=open?filterApps(menuApps(state?.entitled_apps),query):[]
  const selected=Math.min(index,Math.max(rows.length-1,0))
  const active=rows[selected]?.id
  function close(){
    dialog.current?.close()
    setOpen(false)
    if(previous.current instanceof HTMLElement)previous.current.focus()
  }
  function choose(app:Destination,event:Modifier){
    close()
    if(app.id!==CURRENT_APP)navigate(app,event)
  }
  useEffect(()=>{
    function shortcut(e:KeyboardEvent){
      if(!(e.metaKey||e.ctrlKey)||e.key.toLowerCase()!=='k'||e.altKey||e.isComposing)return
      if(!open&&document.querySelector('dialog[open]'))return
      e.preventDefault()
      if(open){search.current?.focus();return}
      // Both return focus to their own button first.
      kit().closeNavSheet()
      closeMenu()
      previous.current=document.activeElement
      setQuery('');setIndex(0);setOpen(true)
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  },[open])
  useEffect(()=>{
    if(!open)return
    dialog.current?.showModal()
    search.current?.focus()
  },[open])
  useEffect(()=>{
    if(active)document.getElementById('switch-'+active)?.scrollIntoView({block:'nearest'})
  },[active])
  if(!open)return null
  const label=t('switcher_menu_label')
  return <dialog ref={dialog} aria-modal="true" aria-label={t('switcher_aria_label')}
    onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===e.currentTarget)close()}}
    onKeyDown={e=>{
      if(e.nativeEvent.isComposing)return
      if(e.key==='Escape'){e.preventDefault();close()}
      else if(e.key==='Tab')e.preventDefault()
      else if(rows.length&&(e.key==='ArrowDown'||e.key==='ArrowUp')){
        e.preventDefault()
        setIndex((selected+(e.key==='ArrowUp'?-1:1)+rows.length)%rows.length)
      }else if(e.key==='Enter'){
        e.preventDefault()
        if(rows[selected])choose(rows[selected],e)
      }
    }}>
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
    <div role="listbox" id="switch-results" aria-label={label}>{rows.map((app,i)=>
      <div key={app.id} id={'switch-'+app.id} className="blasto-app-item" role="option" aria-selected={i===selected}
        aria-current={app.id===CURRENT_APP?'page':undefined} onMouseDown={e=>e.preventDefault()}
        onClick={e=>choose(app,e)} onAuxClick={e=>{if(e.button===1)choose(app,e)}}>
        <img className="blasto-app-item-icon" src={'/repo-icons/'+app.icon_key+'.svg'} width="24" height="24" alt=""/>
        <span className="blasto-app-item-copy"><span className="blasto-app-item-name">{app.name}</span>
          <span className="blasto-app-item-desc">{app.description}</span></span>
        {app.id===CURRENT_APP&&<span className="blasto-app-item-check" aria-label={t('switcher_current_badge')} role="img">✓</span>}
      </div>)}</div>
    {!rows.length&&<div role="status">{t('switcher_no_results')}</div>}
  </dialog>
}

export function AppSwitcher({session,load,t}:{
  session:object|null,load:()=>Promise<SwitcherState|null>,t:Translate
}){
  const [state,setState]=useState<SwitcherState|null>(null)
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
