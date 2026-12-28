import {useEffect,useId,type FormEvent,type ReactNode} from 'react'

// Typed access to the vendored kit in ./blasto-ui, plus the few React wrappers this app needs.
// The kit runs only in event handlers and effects, so components still render on a server.
export type Translate=(key:string)=>string
export type Theme='system'|'light'|'dark'
export type Kind='success'|'warning'|'danger'|'info'|'queued'|'neutral'
type FormState='dirty'|'saving'|'saved'|'error'|'clean'
type ActionOptions={
  pendingLabel?:string,successLabel?:string,toast?:boolean|string,
  onSuccess?:(value:unknown)=>void,onError?:(error:unknown)=>void
}
export type SwitcherApp={
  id:string,name:string,icon_key:string,web_url:string,uri_scheme:string|null,sso_handoff:boolean,description:string
}
export type SwitcherControl={close():void,destroy():void}
type Kit={
  runAction(button:HTMLButtonElement,task:()=>unknown,opts?:ActionOptions):Promise<{ok:boolean}>
  toast(message:string,opts?:{kind?:'success'|'info'|'warning'|'error',durationMs?:number}):{dismiss():void}
  setFormDirty(form:HTMLFormElement,state?:FormState):void
  hasUnsavedChanges():boolean
  confirmDialog(message:string,opts?:{title?:string,confirmLabel?:string,cancelLabel?:string,danger?:boolean}):Promise<boolean>
  initNavSheet(sheet:HTMLElement):void
  closeNavSheet():void
  getDefaultApps(opts?:{hostname?:string}):SwitcherApp[]
  workspaceApps(apps:unknown,opts?:{hostname?:string}):SwitcherApp[]|null
  initAppSwitcher(opts:{trigger:HTMLElement,currentApp:string,apps:SwitcherApp[]}):SwitcherControl
  setPreference(pref:Theme,opts?:{notify:boolean}):Theme
  initTheme(opts:{onChange:(pref:Theme)=>void}):Theme
  syncThemeControls():void
  setStrings(strings:Record<string,string>):void
}
declare global{interface Window{BlastoUI?:Kit}}
export const kit=()=>window.BlastoUI!

type Failure={error?:string,code?:string,mfa?:unknown,metric?:string,frozen?:boolean,status?:number}
class Explained extends Error{
  status?:number
}
/** A localized error for any failed request. Never shows raw server text. */
export function explain(error:unknown,t:Translate):Error{
  if(error instanceof Explained)return error
  const {error:reason,code,mfa,metric,frozen,status}=(error??{}) as Failure
  if(reason==='license_unavailable')return Object.assign(new Explained(t(reason)),{status})
  const key='trust_'+code
  const text=mfa?t('trustMfa'):t(key)!==key?t(key):error instanceof TypeError?t('signInErrorNetwork'):t('invalid')
  return Object.assign(new Explained([text,metric&&t(metric),frozen&&t('frozen')].filter(Boolean).join(' · ')),{status})
}
let asking=false
/** Runs next at once when nothing is unsaved. Otherwise asks first and runs next only after the person agrees. */
export function leave(t:Translate,next:()=>void){
  if(!kit().hasUnsavedChanges())return next()
  if(asking)return
  asking=true
  void kit().confirmDialog(t('discardChanges'),{confirmLabel:t('discardConfirm'),danger:true})
    .finally(()=>{asking=false}).then(yes=>{if(yes)next()})
}

type ButtonProps={children:string,className?:string,disabled?:boolean,title?:string}
// runAction swaps the label and fills the error box. React renders both once and leaves them alone.
function Parts({children}:{children:string}){
  return <><span className="btn-spinner" aria-hidden="true" hidden/><span className="btn-label">{children}</span></>
}
const ErrorBox=()=><div className="action-error" role="alert" hidden/>

export function ActionButton({children,className='btn-secondary',action,pending,done,...rest}:ButtonProps&{
  action:()=>Promise<unknown>,pending?:string,done?:string
}){
  return <><button {...rest} type="button" className={'btn '+className} onClick={e=>{
    void kit().runAction(e.currentTarget,action,{pendingLabel:pending,successLabel:done})
  }}><Parts>{children}</Parts></button><ErrorBox/></>
}
export function SubmitButton({children,className='btn-primary',...rest}:ButtonProps){
  return <><button {...rest} type="submit" className={'btn '+className}><Parts>{children}</Parts></button><ErrorBox/></>
}
type FormAction=(form:HTMLFormElement)=>Promise<unknown>
type FormOptions={pending?:string,done?:string,track?:boolean}
/** Runs a form through its own submit button. track adds the unsaved, saving and saved states. */
export function submitForm(e:FormEvent<HTMLFormElement>,action:FormAction,opts?:FormOptions){
  e.preventDefault()
  sendForm(e.currentTarget,action,opts)
}
/** The same for a form that had to wait for an answer, when its submit event is already over. */
export function sendForm(form:HTMLFormElement,action:FormAction,{pending,done,track=false}:FormOptions={}){
  // Actions read the form when they run, so Retry sends what it shows now.
  const button=form.querySelector<HTMLButtonElement>('button[type=submit]')!
  let edited=false
  const edit=()=>{edited=true}
  void kit().runAction(button,async()=>{
    if(!track)return action(form)
    kit().setFormDirty(form,'saving')
    form.addEventListener('input',edit)
    try{
      await action(form)
      // Changes typed while the request was running are not part of what was saved.
      kit().setFormDirty(form,edited?'dirty':'saved')
    }catch(error){
      kit().setFormDirty(form,'error')
      throw error
    }finally{form.removeEventListener('input',edit)}
  },{pendingLabel:pending,successLabel:done})
}

export function StatusStrip({kind,label,summary,at,lang,progress,live=true,children}:{
  kind:Kind,label:string,summary?:string,at?:number,lang:string,progress?:boolean,live?:boolean,children?:ReactNode
}){
  // Only the label and summary are announced. A polled time would interrupt every few seconds.
  return <div className="status-strip" data-kind={kind} role={live?kind==='danger'?'alert':'status':undefined}>
    <span className={'pill pill-'+kind}>{label}</span>
    {progress&&<progress aria-label={label}/>}
    {summary&&<span className="status-strip-summary">{summary}</span>}
    {at!==undefined&&<span aria-live="off">{new Date(at).toLocaleTimeString(lang,{hour:'numeric',minute:'2-digit'})}</span>}
    {children}
  </div>
}

export function ThemeControl({t}:{t:Translate}){
  const label=useId()
  // The kit fills the empty control and keeps every copy on the page in step.
  useEffect(()=>kit().syncThemeControls(),[])
  return <div className="appearance">
    <span className="eyebrow">{t('appearance')}</span>
    <span id={label}>{t('ui_theme')}</span>
    <div className="theme-segmented" data-blasto-theme-control="" role="group" aria-labelledby={label}/>
  </div>
}
