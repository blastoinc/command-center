import {useEffect,useRef,useState,type ReactNode} from 'react'
import {kit,type Translate} from './ui'

const Icon=({path}:{path:string})=><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
  strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d={path}/></svg>
const sheetId='app-nav'

/** The same signed-in destination appears in the phone sheet and the overview. */
export function MemoryLink({t,open,current,sheet=false}:{t:Translate,open:()=>void,current:boolean,sheet?:boolean}){
  return <button type="button" className={sheet?'nav-item':'btn btn-secondary'} onClick={open}
    aria-current={current?'page':undefined}>{t('memory')}</button>
}

/** Phones only. The kit hides it on wider screens, where the 9-dot button takes its place. */
export function MenuButton({t}:{t:Translate}){
  return <button type="button" className="icon-btn blasto-topbar-menu" aria-label={t('menu')} aria-controls={sheetId}
    aria-expanded="false" aria-haspopup="dialog"><Icon path="M3 5h14M3 10h14M3 15h14"/></button>
}
/** The phone navigation. The kit owns opening, focus, Escape, the backdrop, the scroll lock and link taps.
 * The switcher fills the app list, signed in or not. */
export function NavSheet({t,children}:{t:Translate,children:ReactNode}){
  const sheet=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    kit().initNavSheet(sheet.current!)
    // A suspended license replaces the page, which must not leave scrolling locked.
    return ()=>kit().closeNavSheet()
  },[])
  return <>
    <div className="blasto-nav-backdrop" hidden/>
    <div className="blasto-nav-sheet" id={sheetId} ref={sheet} aria-label={t('menu')} hidden>
      <div className="sheet-head"><strong>{t('menu')}</strong>
        <button type="button" className="icon-btn" aria-label={t('ui_close')} data-blasto-nav-close="">✕</button></div>
      <div data-blasto-app-list=""/>
      {children}
    </div>
  </>
}
/** The shared Blasto top bar. Every app uses this order, so keep the parts where they are. */
export function TopBar({menu,switcher,title,actions,account,signOut,t}:{
  menu?:ReactNode,switcher:ReactNode,title?:string,actions?:ReactNode,account?:ReactNode,signOut?:()=>void,t:Translate
}){
  return <header className="app-header blasto-topbar">
    {menu}
    {switcher}
    <a className="blasto-topbar-brand" href="/"><img src="/repo-icons/command-center.svg" width="24" height="24" alt=""/>
      <span className="blasto-topbar-name">Command Center</span></a>
    <span className="blasto-topbar-title">{title}</span>
    <span className="blasto-topbar-spacer"/>
    {actions&&<div className="blasto-topbar-actions">{actions}</div>}
    <div className="blasto-topbar-account">
      {account}
      {signOut&&<button type="button" className="btn btn-ghost" onClick={signOut}>{t('signOut')}</button>}
    </div>
  </header>
}
export function AccountMenu({t,children}:{t:Translate,children:ReactNode}){
  const [open,setOpen]=useState(false)
  const root=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  useEffect(()=>{
    if(!open)return
    function outside(e:MouseEvent){if(!root.current?.contains(e.target as Node))setOpen(false)}
    function escape(e:KeyboardEvent){
      if(e.key!=='Escape')return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('click',outside)
    document.addEventListener('keydown',escape)
    return ()=>{
      document.removeEventListener('click',outside)
      document.removeEventListener('keydown',escape)
    }
  },[open])
  return <div className="account" ref={root}>
    <button type="button" className="icon-btn" ref={trigger} aria-label={t('account')} aria-expanded={open}
      aria-controls="account-menu" onClick={()=>setOpen(!open)}>
      <Icon path="M10 10a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5M4 17c.6-3 3-4.5 6-4.5s5.4 1.5 6 4.5"/></button>
    <div id="account-menu" className="account-menu" role="group" aria-label={t('account')} hidden={!open}
      onClick={e=>{if((e.target as Element).closest('.nav-item'))setOpen(false)}}>{children}</div>
  </div>
}
