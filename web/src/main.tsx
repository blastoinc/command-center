import './blasto-ui/blasto-fonts.css'
import './blasto-ui/blasto-ui.css'
import './blasto-ui/blasto-ui.js'
import {AppSwitcher,type SwitcherState} from './switcher'
import {Intake,type Kind} from './intake'
import {Billing} from './billing'
import {Memory} from './memory'
import {useEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import en from '../../shared/locales/en.json'
import es from '../../shared/locales/es.json'
import helpEn from '../docs/en.md?raw'
import helpEs from '../docs/es.md?raw'
import {preferredLanguage} from './locale'
import {Guardrails,discoverTrust,type Flags,type Screen} from './trust'
import {SignIn,SignInErrorBanner,clearSignedOut,markSignedOut,shouldAutoSignIn,silentLoginUrl,
  takeSignInError,takeSilentCheck,wasSignedOut,type Auth} from './signin'
import {ActionButton,StatusStrip,SubmitButton,ThemeControl,explain,kit,leave,sendForm} from './ui'
import {AccountMenu,MenuButton,NavSheet,TopBar} from './shell'
import {themeSync} from './theme'
import {TICK,freshness} from './live'
import './panels.js'
import './styles.css'

type Item={id:string,title:string,reason:string,target_id?:string}
type Home={
  me:{account:boolean,product_scopes?:string[],tenant_id:string,user_id:string,role:string,store_ids:string[],team_ids:string[],permissions:string[]},
  trust?:Flags,
  modules:{chief:boolean,bots:boolean,standards:string[]},bots:{status:string}[],
  summary:Record<string,{hard_drift:number,compliant:number|null}>,
  activated:string[],warnings:number[],attention:Item[]
}
type Panels={
  help:(document:string)=>void,
  run:(path:string,body:unknown,method?:string)=>Promise<void>,voice:(lang:string)=>void,
  item:(i:Item)=>void,standards:(product:string)=>void,roster:()=>void,history:()=>void,close:()=>void
}
type Factory=(element:HTMLElement,call:typeof request,refresh:()=>Promise<boolean>,home:()=>Home|null,
  translate:(key:string)=>string,open:(screen:Screen|null)=>void,
  ui:{explain:(error:unknown)=>Error,leave:(next:()=>void)=>void,onSection:(section:string|null)=>void})=>Panels
const factory=(globalThis as unknown as {createPanels:Factory}).createPanels
const language=()=>preferredLanguage(localStorage.getItem('language'),navigator.language)
const lang=language()
const catalog:Record<string,string>=lang==='es'?es:en
const t=(k:string)=>Object.hasOwn(catalog,k)?catalog[k]:k
async function request(method:string,path:string,body?:unknown){
  const headers:Record<string,string>={'Accept-Language':language()}
  // The browser sets the multipart boundary for file uploads.
  if(!(body instanceof FormData))headers['Content-Type']='application/json'
  const result=await fetch('/api'+path,{method,headers,
    body:method==='GET'?undefined:body instanceof FormData?body:JSON.stringify(body)})
  if(result.status===402){
    const lock=await result.json().catch(()=>({}))
    if(lock.code==="LICENSE_SUSPENDED"&&new URL(lock.renewUrl).protocol==="https:")
      root.render(<Billing url={lock.renewUrl} lang={lang} t={t} check={licensed}/>)
    throw lock
  }
  if(!result.ok) throw Object.assign(await result.json().catch(()=>({})),{status:result.status})
  if(/^text\/(csv|markdown)\b/.test(result.headers.get('content-type')??''))return result.blob()
  return result.json()
}
const fieldText=(form:HTMLFormElement)=>String(new FormData(form).get('prompt')??'')
async function licensed(){
  const {status}=await fetch('/api/home',{headers:{'Accept-Language':language()}})
  return status!==402
}
const theme=themeSync(request,t)
async function loadSwitcher():Promise<SwitcherState|null>{
  const {api_version,switcher}=await request('GET','/entitlements')
  if(api_version!=='1'||switcher?.current_app!=='command-center'||
    !Number.isInteger(switcher.revision)||switcher.revision<0||!Array.isArray(switcher.entitled_apps))return null
  return switcher
}
function App(){
  const [home,setHome]=useState<Home|null>(null)
  const [failed,setFailed]=useState<boolean|'license_unavailable'>(false)
  const [auth,setAuth]=useState<Auth|null>(null)
  const [signInError,setSignInError]=useState(()=>takeSignInError(location.search,url=>history.replaceState(null,'',url)))
  const [silentChecked]=useState(()=>takeSilentCheck(location.search,url=>history.replaceState(null,'',url)))
  const [report,setReport]=useState<Kind|null>(null)
  const [prompt,setPrompt]=useState('')
  const [screen,setScreen]=useState<Screen|'memory'|null>(null)
  const [section,setSection]=useState<string|null>(null)
  const [updated,setUpdated]=useState(0)
  const [live,setLive]=useState(true)
  const [visible,setVisible]=useState(()=>!document.hidden)
  const [leaving,setLeaving]=useState(false)
  const current=useRef<Home|null>(null)
  const drawer=useRef<HTMLElement>(null)
  const panels=useRef<Panels|null>(null)
  const sequence=useRef(0)
  const latest=useRef<Promise<boolean>>(Promise.resolve(false))
  const ready=useRef(false)
  const streaming=useRef(true)
  const [updates]=useState(()=>freshness(early=>latest.current=load(early)))
  function open(screen:Screen|'memory'|null){
    if(screen) panels.current?.close()
    setScreen(screen)
  }
  function clear(){
    if(current.current){panels.current?.close();setScreen(null)}
    setReport(null)
    current.current=null
    setHome(null)
  }
  /** Resolves after the newest home has loaded, even if another refresh started meanwhile. */
  function refresh(early?:Promise<unknown>){return updates.now(early)}
  /** early is a home request that is already on its way. */
  async function load(early?:Promise<unknown>):Promise<boolean>{
    const id=++sequence.current
    const capabilities=request('GET','/capabilities').then(discoverTrust).catch(()=>undefined)
    try{
      const h=await (early??request('GET','/home')) as Home
      if(id!==sequence.current)return latest.current
      if(JSON.stringify(current.current?.me)!==JSON.stringify(h.me)||
        JSON.stringify(current.current?.modules)!==JSON.stringify(h.modules)) {
        panels.current?.close()
        setReport(null)
        setScreen(null)
      } else h.trust=current.current?.trust
      current.current=h
      setHome(h);setFailed(false);setAuth(null);setSignInError('');setUpdated(Date.now())
      void capabilities.then(trust=>{
        if(id!==sequence.current||JSON.stringify(trust)===JSON.stringify(h.trust))return
        setScreen(value=>value==='memory'?value:null)
        current.current={...h,trust}
        setHome(current.current)
      })
      return true
    }catch(e){
      if(id!==sequence.current)return latest.current
      clear()
      const me=(e as {status?:number}|undefined)?.status===401?
        await request('GET','/auth/session').catch(()=>null) as Auth|null:null
      if(id!==sequence.current)return latest.current
      const signedOut=me?.authenticated===false&&me.sso_enabled
      setAuth(signedOut?me:null)
      if((e as {error?:string}|undefined)?.error==='license_unavailable'){
        setFailed('license_unavailable')
        return false
      }
      setFailed(!signedOut)
      if(signedOut) setSignInError(currentError=>
        currentError==='network'||currentError==='identity_unavailable'?'':currentError)
      else setSignInError(currentError=>currentError||(
        (e as {status?:number}|undefined)?.status?'identity_unavailable':'network'))
      return false
    }
  }
  async function check(){
    if(!await refresh())throw Error(t('signInErrorNetwork'))
  }
  const signOut=()=>leave(t,()=>void endSession())
  async function endSession(){
    sequence.current++
    clear()
    setLeaving(true)
    let logout:{logout_url:string}
    try{logout=await request('POST','/auth/logout',{})}
    catch{setLeaving(false);setFailed(true);setSignInError('identity_unavailable');return}
    markSignedOut()
    // Core ends its own session and every other app's, then returns here.
    location.assign(logout.logout_url)
  }
  async function boot(){
    // Most visits are signed in, so the home does not wait for the session answer. Signed out, it is a plain 401.
    const early=request('GET','/home')
    early.catch(()=>{})
    try{
      const me=await request('GET','/auth/session') as Auth
      if(me.authenticated){
        clearSignedOut()
        await refresh(early)
        return
      }
      if(shouldAutoSignIn({sso_silent_check:me.sso_silent_check,signInError,silentChecked,signedOut:wasSignedOut()})){
        location.assign(silentLoginUrl(me.sso_login_url))
        return
      }
      if(me.sso_enabled){
        setAuth(me)
        setFailed(false)
        return
      }
    }catch{}
    await refresh(early)
  }
  // Leaving a changed form asks first. The session can end while the question is open.
  const go=(next:()=>void)=>()=>{
    const inside=current.current!==null
    leave(t,()=>{if(inside===(current.current!==null))next()})
  }
  useEffect(()=>{
    kit().initTheme({onChange:theme.save})
    panels.current=factory(drawer.current!,request,()=>refresh(),()=>current.current,t,open,
      {explain:error=>explain(error,t),leave:next=>leave(t,next),onSection:setSection})
    void boot().finally(()=>{ready.current=true})
    const timer=setInterval(()=>{if(ready.current)updates.tick(streaming.current&&current.current!==null)},TICK)
    function look(){
      setVisible(!document.hidden)
      if(ready.current&&!document.hidden)updates.signal()
    }
    document.addEventListener('visibilitychange',look)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',look)
    }
  },[])
  const signedIn=home!==null
  const user=home?home.me.tenant_id+'/'+home.me.user_id:''
  useEffect(()=>{void theme.signedIn(user)},[user])
  useEffect(()=>{
    // A stream that receives 401 never reconnects, so open one per signed-in period. A hidden tab needs none.
    if(!signedIn||!visible)return
    const stream=new EventSource('/api/sync/stream')
    let lost=0,first=true
    const report=(on:boolean)=>{streaming.current=on;setLive(on)}
    // Each connection starts with a signal. The first one follows the load that opened this stream.
    // Later ones follow a gap, so they always count.
    stream.onmessage=()=>{
      if(first)updates.greeting()
      else updates.signal()
      first=false
    }
    stream.onopen=()=>{clearTimeout(lost);report(true)}
    // The server ends each stream after 55 seconds. Report only a gap that lasts.
    stream.onerror=()=>{clearTimeout(lost);lost=window.setTimeout(()=>report(false),8000)}
    return ()=>{clearTimeout(lost);stream.close()}
  },[signedIn,visible])
  const page=screen==='memory'?'memory':screen?'trust':section??(home?'home':auth?'signIn':'')
  const pageLink=(name:string,action:()=>void)=><button type="button" key={name} className="nav-item"
    aria-current={page===name?'page':undefined} onClick={go(action)}>{t(name)}</button>
  const memoryLink=home&&pageLink('memory',()=>open('memory'))
  const utilities=<>
    <ThemeControl t={t}/>
    <button type="button" className="nav-item" onClick={()=>{localStorage.setItem('language',lang==='es'?'en':'es');location.reload()}}>
      {lang==='es'?'English':'Español'}</button>
  </>
  const canReport=home?.me.permissions.includes('intake:submit')
  const reportIssue=()=>setReport('bugs')
  const guide=lang==='es'?helpEs:helpEn
  return <>
    <TopBar t={t} menu={<MenuButton t={t}/>} title={t(page)} signOut={home?signOut:undefined}
      switcher={<AppSwitcher key={JSON.stringify(home?.me)} session={home?.modules??null} load={loadSwitcher} t={t}/>}
      account={<AccountMenu t={t}>
        {home&&<p className="scopes">{[t(home.me.role),...home.me.store_ids,...home.me.team_ids].join(' · ')}</p>}
        {memoryLink}
        <button type="button" className="nav-item" onClick={go(()=>panels.current?.help(guide))}>{t('help')}</button>
        {utilities}
      </AccountMenu>}/>
    <NavSheet t={t}>
      <nav aria-label={t('pages')}>
        <p className="eyebrow">{t('pages')}</p>
        {home&&<>
          {pageLink('home',()=>{panels.current?.close();setScreen(null)})}
          {memoryLink}
          {home.modules.bots&&pageLink('bots',()=>panels.current?.roster())}
          {home.modules.standards.map(x=>pageLink(x,()=>panels.current?.standards(x)))}
          {home.modules.chief&&pageLink('history',()=>panels.current?.history())}
          {home.trust&&pageLink('trust',()=>open({}))}
          {home.trust?.kill_switch&&pageLink('emergency',()=>open({tab:'kill_switch'}))}
          {canReport&&pageLink('intake_submit',reportIssue)}
        </>}
        <button type="button" className="nav-item" aria-current={page==='help'?'page':undefined} onClick={go(()=>panels.current?.help(guide))}>{t('help')}</button>
      </nav>
    </NavSheet>
    <main>
    {leaving&&<StatusStrip kind="info" label={t('signingOut')} lang={lang} progress/>}
    {!home&&!auth&&!failed&&!leaving&&<StatusStrip kind="info" label={t('loading')} lang={lang} progress/>}
    {failed&&<section className="signin card">
      {failed==='license_unavailable'?<p role="alert">{t(failed)}</p>:
        <SignInErrorBanner error={signInError||'network'} t={t}/>}
      <ActionButton action={check} pending={t('checking')}>{t('retry')}</ActionButton>
    </section>}
    {auth&&!home&&!leaving&&<SignIn auth={auth} t={t} error={signInError}/>}
    {home&&<>
      <section className="overview hero-banner">
        <span className="module-pill">Command Center</span>
        <h1 className="page-title">{t('home')}</h1>
        <StatusStrip kind={live?'success':'warning'} label={t(live?'live':'reconnecting')} summary={t('updatedAt')}
          at={updated} lang={lang}><ActionButton className="btn-ghost" action={check} pending={t('refreshing')}>{t('refresh')}</ActionButton>
        </StatusStrip>
      </section>
      {home.modules.chief&&<form className="chief card" onSubmit={e=>{
        e.preventDefault()
        const form=e.currentTarget
        if(prompt.trim())go(()=>sendForm(form,async form=>{
          const text=fieldText(form)
          await panels.current?.run('/chief-of-staff/turn',{prompt:text})
          setPrompt(typed=>typed===text?'':typed)
        },{pending:t('sending')}))()
      }}>
        <label>{t('chief')}<input name="prompt" placeholder={t('ask')} value={prompt} onChange={e=>setPrompt(e.target.value)}/></label>
        <div className="action-group">
          <SubmitButton disabled={!prompt.trim()}>{t('send')}</SubmitButton>
          <button type="button" className="btn btn-secondary" title={t('voice')} aria-label={t('voice')} onClick={go(()=>panels.current?.voice(lang))}>◉</button>
          <button type="button" className="btn btn-secondary" onClick={go(()=>panels.current?.history())}>{t('history')}</button>
        </div>
      </form>}
      {home.activated.length>0&&<div className="notice card"><span>{t('activated')} · {home.activated.map(t).join(', ')}</span>
        <ActionButton action={async()=>panels.current?.run('/entitlements/dismiss',{})}>{t('dismiss')}</ActionButton></div>}
      {home.warnings.length>0&&<p><span className="pill pill-warning">{t('usage')} · {home.warnings.at(-1)}%</span></p>}
      <Intake key={JSON.stringify(home.me)} me={home.me} report={report} setReport={setReport} request={request} t={t} lang={lang}/>
      {home.me.permissions.includes('attention:read')&&<section aria-live="polite">
        <h2>{t('attention')}</h2>
        {!home.attention.length&&<p className="clear">✓　{t('clear')}</p>}
        {home.attention.map(i=><button className="row card" key={i.id} onClick={go(()=>panels.current?.item(i))}>
          <strong>{i.title} {i.target_id}</strong><small>{t(i.reason)}　→</small></button>)}
      </section>}
    </>}
  </main><aside ref={drawer} hidden/>
    {home&&screen==='memory'&&<Memory key={JSON.stringify(home.me)} t={t} lang={lang} request={request} close={go(()=>open(null))}/>}
    {home?.trust&&<Guardrails key={JSON.stringify(home.me)} flags={home.trust} owner={home.me.role==='owner'}
      lang={lang} t={t} request={request} screen={screen==='memory'?null:screen} open={open} />}
  </>
}
document.documentElement.lang=lang
kit().setStrings(Object.fromEntries(Object.entries(catalog).filter(([key])=>key.startsWith('ui_')).map(([key,text])=>[key.slice(3),text])))
const root=createRoot(document.getElementById('root')!)
root.render(<App/>)
