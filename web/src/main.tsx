import {AppSwitcher,type SwitcherState} from './switcher'
import {Intake,type Kind} from './intake'
import {Billing} from './billing'
import {useEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import en from '../../shared/locales/en.json'
import es from '../../shared/locales/es.json'
import helpEn from '../docs/en.md?raw'
import helpEs from '../docs/es.md?raw'
import {preferredLanguage} from './locale'
import {Guardrails,discoverTrust,type Flags,type Screen} from './trust'
import {SignIn,SignInErrorBanner,takeSignInError,type Auth} from './signin'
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
  run:(path:string,body:unknown)=>Promise<void>,voice:(lang:string)=>void,
  item:(i:Item)=>void,standards:(product:string)=>void,roster:()=>void,history:()=>void,close:()=>void
}
type Factory=(element:HTMLElement,call:typeof request,refresh:()=>Promise<void>,home:()=>Home|null,
  translate:(key:string)=>string,open:(screen:Screen|null)=>void)=>Panels
const factory=(globalThis as unknown as {createPanels:Factory}).createPanels
const language=()=>preferredLanguage(localStorage.getItem('language'),navigator.language)
async function request(method:string,path:string,body?:unknown){
  const result=await fetch('/api'+path,{method,headers:{'Content-Type':'application/json','Accept-Language':language()},
    body:method==='GET'?undefined:JSON.stringify(body)})
  if(result.status===402){
    const lock=await result.json().catch(()=>({}))
    if(lock.code==="LICENSE_SUSPENDED"&&new URL(lock.renewUrl).protocol==="https:")
      root.render(<Billing url={lock.renewUrl} lang={language()}/>)
    throw lock
  }
  if(!result.ok) throw Object.assign(await result.json().catch(()=>({})),{status:result.status})
  if(result.headers.get('content-type')?.startsWith('text/csv')) return result.blob()
  return result.json()
}
async function loadSwitcher():Promise<SwitcherState|null>{
  const {api_version,switcher}=await request('GET','/entitlements')
  if(api_version!=='1'||switcher?.current_app!=='command-center'||
    !Number.isInteger(switcher.revision)||switcher.revision<0||!Array.isArray(switcher.entitled_apps))return null
  return switcher
}
function App(){
  const [home,setHome]=useState<Home|null>(null)
  const [failed,setFailed]=useState(false)
  const [auth,setAuth]=useState<Auth|null>(null)
  const [signInError,setSignInError]=useState(()=>takeSignInError(location.search,url=>history.replaceState(null,'',url)))
  const [report,setReport]=useState<Kind|null>(null)
  const [prompt,setPrompt]=useState('')
  const [screen,setScreen]=useState<Screen|null>(null)
  const current=useRef<Home|null>(null)
  const drawer=useRef<HTMLElement>(null)
  const panels=useRef<Panels|null>(null)
  const sequence=useRef(0)
  const lang=language()
  const t=(k:string)=>Object.hasOwn(en,k)?(lang==='es'?es:en)[k as keyof typeof en]:k
  function open(screen:Screen|null){
    if(screen) panels.current?.close()
    setScreen(screen)
  }
  function clear(){
    if(current.current){panels.current?.close();setScreen(null)}
    setReport(null)
    current.current=null
    setHome(null)
  }
  async function refresh(){
    const id=++sequence.current
    try{
      const h=await request('GET','/home') as Home
      if(id!==sequence.current)return
      if(JSON.stringify(current.current?.me)!==JSON.stringify(h.me)||
        JSON.stringify(current.current?.modules)!==JSON.stringify(h.modules)) {
        panels.current?.close()
        setReport(null)
        setScreen(null)
      } else h.trust=current.current?.trust
      current.current=h
      setHome(h);setFailed(false);setAuth(null);setSignInError('')
      void request('GET','/capabilities').then(discoverTrust).catch(()=>undefined).then(trust=>{
        if(id!==sequence.current||JSON.stringify(trust)===JSON.stringify(h.trust))return
        setScreen(null)
        current.current={...h,trust}
        setHome(current.current)
      })
    }catch(e){
      if(id!==sequence.current)return
      clear()
      const me=(e as {status?:number}|undefined)?.status===401?
        await request('GET','/auth/session').catch(()=>null) as Auth|null:null
      if(id!==sequence.current)return
      const signedOut=me?.authenticated===false&&me.sso_enabled
      setAuth(signedOut?me:null)
      setFailed(!signedOut)
      if(signedOut) setSignInError(currentError=>
        currentError==='network'||currentError==='identity_unavailable'?'':currentError)
      else setSignInError(currentError=>currentError||(
        (e as {status?:number}|undefined)?.status?'identity_unavailable':'network'))
    }
  }
  async function signOut(){
    sequence.current++
    clear()
    let logout:{logout_url:string}
    try{logout=await request('POST','/auth/logout',{})}catch{setFailed(true);setSignInError('identity_unavailable');return}
    // Core ends its own session and every other app's, then returns here.
    location.assign(logout.logout_url)
  }
  useEffect(()=>{
    document.documentElement.lang=lang
    panels.current=factory(drawer.current!,request,refresh,()=>current.current,t,open)
    void refresh()
    const timer=setInterval(refresh,30000)
    return ()=>clearInterval(timer)
  },[])
  const signedIn=home!==null
  useEffect(()=>{
    // A stream that receives 401 never reconnects, so open one per signed-in period.
    if(!signedIn)return
    const stream=new EventSource('/api/sync/stream')
    stream.onmessage=refresh
    return ()=>stream.close()
  },[signedIn])
  const count=(status:string)=>home?.bots.filter(b=>b.status===status).length
  return <>
    <header className="app-header">
      <AppSwitcher key={JSON.stringify(home?.me)} session={home?.modules??null} load={loadSwitcher} t={t}/>
    </header>
    <main>
    <div className="actions">
      {home&&<small>{[t(home.me.role),...home.me.store_ids,...home.me.team_ids].join(' · ')}</small>}
      {home?.me.permissions.includes('intake:submit')&&
        <button type="button" onClick={()=>setReport('bugs')}>{t('intake_submit')}</button>}
      <button type="button" onClick={()=>panels.current?.help(lang==='es'?helpEs:helpEn)}>{t('help')}</button>
      <button onClick={()=>{localStorage.setItem('language',lang==='es'?'en':'es');location.reload()}}>
        {lang==='es'?'English':'Español'}</button>
      {home&&<button type="button" onClick={signOut}>{t('signOut')}</button>}</div>
    {failed&&<section className="signin">
      <SignInErrorBanner error={signInError||'network'} t={t}/>
      <button type="button" onClick={refresh}>{t('retry')}</button>
    </section>}
    {auth&&!home&&<SignIn auth={auth} t={t} error={signInError}/>}
    {home&&<>
      {home.modules.chief&&<form onSubmit={e=>{
        e.preventDefault()
        if(prompt.trim())void panels.current?.run('/chief-of-staff/turn',{prompt})
        setPrompt('')
      }}>
        <input aria-label={t('chief')} placeholder={t('ask')} value={prompt} onChange={e=>setPrompt(e.target.value)}/>
        <button type="button" title={t('voice')} aria-label={t('voice')} onClick={()=>panels.current?.voice(lang)}>◉</button>
        <button type="submit">{t('send')}</button>
        <button type="button" onClick={()=>panels.current?.history()}>{t('history')}</button>
      </form>}
      {home.activated.length>0&&<p>{t('activated')} · {home.activated.map(t).join(', ')} <button
        onClick={()=>panels.current?.run('/entitlements/dismiss',{})}>{t('dismiss')}</button></p>}
      {home.warnings.length>0&&<p>{t('usage')} · {home.warnings.at(-1)}%</p>}
      <nav>
        {home.trust&&<button onClick={()=>open({})}>{t('trust')}</button>}
        {home.trust?.kill_switch&&<button className="stop" onClick={()=>open({tab:'kill_switch'})}>{t('emergency')}</button>}
        {home.modules.bots&&<button onClick={()=>panels.current?.roster()}>{t('bots')} · {count('active')} {t('active')} · {count('blocked')} {t('blocked')}</button>}
        {home.modules.standards.map(x=><button key={x} onClick={()=>panels.current?.standards(x)}>
          {t(x)} · {home.summary[x].compliant===null?'-':home.summary[x].compliant+'%'} · {home.summary[x].hard_drift} {t('drift')}</button>)}
      </nav>
      <Intake key={JSON.stringify(home.me)} me={home.me} report={report} setReport={setReport} request={request} t={t} lang={lang}/>
      {home.me.permissions.includes('attention:read')&&<section aria-live="polite">
        <h2>{t('attention')}</h2>
        {!home.attention.length&&<p className="clear">✓　{t('clear')}</p>}
        {home.attention.map(i=><button className="row" key={i.id} onClick={()=>panels.current?.item(i)}>
          <strong>{i.title} {i.target_id}</strong><small>{t(i.reason)}　→</small></button>)}
      </section>}
    </>}
  </main><aside ref={drawer} hidden/>
    {home?.trust&&<Guardrails key={JSON.stringify(home.me)} flags={home.trust} owner={home.me.role==='owner'}
      lang={lang} t={t} request={request} screen={screen} open={open} />}
  </>
}
const root=createRoot(document.getElementById('root')!)
root.render(<App/>)
