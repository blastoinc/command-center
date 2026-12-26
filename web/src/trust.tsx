import {createContext,useContext,useEffect,useState} from 'react'
import {later} from './live'
import {ActionButton,StatusStrip,SubmitButton,explain,mayLeave,submitForm} from './ui'

const tabs=['approvals','kill_switch'] as const
type Tab=typeof tabs[number]
export type Flags=Partial<Record<Tab|'hard_caps'|'audit'|'scoped_leases'|'circuit_breakers'|'dry_run'|'secret_redaction'|'undo'|'risk_tiers',boolean>>
const discovered=['approvals','hard_caps','audit','scoped_leases','circuit_breakers','dry_run','kill_switch','secret_redaction','undo','risk_tiers'] as const
export function discoverTrust(data:any):Flags|undefined {
  const block=data?.trust_guardrails
  if(block?.api_version!=='v1'||block.base!=='/api/trust') return
  const enabled=discovered.filter(key=>block[key]===true)
  if(enabled.length) return Object.fromEntries(enabled.map(key=>[key,true]))
}

type Risk='read'|'write_reversible'|'high_risk'
type Approval={id:string,user:string,actor?:string,action:string,risk_tier:Risk,surface:string,
  created_at:string,reason?:string,preview:unknown,status:string}
type Stop={id:string,scope:string,scope_id:string,reason?:string,actor?:string,at?:string}
type Failure={code?:string,mfa?:unknown}
type Target={standard_id:string,target_id:string,revision:string}
export type Screen={tab?:Tab,target?:Target,approval?:Approval,confirm?:()=>Promise<void>,error?:Failure}
type Props={flags:Flags,t:(key:string)=>string,lang:string,owner:boolean,
  request:(method:string,path:string,body?:unknown)=>Promise<any>,
  screen:Screen|null,open:(next:Screen|null)=>void}
type Tools=Props & {
  call:(method:string,path:string,body?:unknown)=>Promise<any>,
  number:(n:number)=>string,date:(iso:string|number)=>string,
  act:(work:()=>Promise<string|void>)=>()=>Promise<void>,
  revision:number,reload:()=>void
}
const Context=createContext<Tools>(null!)
const useTools=()=>useContext(Context)
const id=encodeURIComponent
const fields=(form:HTMLFormElement)=>Object.fromEntries([...new FormData(form)].filter(([,value])=>value!=='')) as Record<string,string>

function safeCore(url:unknown){
  if(typeof url!=='string') return
  try{
    const parsed=new URL(url)
    if(parsed.protocol==='https:'||(parsed.protocol==='http:'&&(parsed.hostname==='localhost'||parsed.hostname==='127.0.0.1')))
      return parsed.origin
  }catch{}
}
function coreHref(){
  if(typeof location==='undefined') return 'https://core.blasto.dev'
  const domain=/(^|\.)dev\.blasto\.dev$/.test(location.hostname)?'dev.blasto.dev':'blasto.dev'
  return 'https://core.'+domain
}

function ErrorNotice({error,retry}:{error:Failure,retry?:()=>void}){
  const {t}=useTools()
  return <div role="alert" className="action-error"><span className="action-error-message">{explain(error,t).message}</span>
    {retry&&<button type="button" className="link-btn" onClick={retry}>{t('ui_retry')}</button>}</div>
}

function useRead<T>(path:string,interval=0){
  const {call,revision}=useTools()
  const [state,setState]=useState<{path:string,data?:T,at?:number,error?:Failure}>({path})
  useEffect(()=>{
    let closed=false
    let stop=()=>{}
    async function read(){
      try{
        const data=await call('GET',path)
        if(!closed) setState({path,data,at:Date.now()})
      }catch(error){if(!closed)setState({path,error:error as Failure||{}})}
      if(!closed&&interval) stop=later(read,interval)
    }
    void read()
    return ()=>{closed=true;stop()}
  },[path,revision,interval])
  return state.path===path?state:{path}
}
function Loading({error}:{error?:Failure}){
  const {t,reload}=useTools()
  return error?<ErrorNotice error={error} retry={reload}/>:<p role="status">{t('loading')}</p>
}

export function Guardrails(props:Props){
  const {screen,flags}=props
  if(!screen) return null
  const tab=screen.tab==='kill_switch'&&flags.kill_switch?'kill_switch':
    screen.approval||flags.approvals?'approvals':flags.kill_switch?'kill_switch':undefined
  return <Drawer key={JSON.stringify([tab,screen.approval?.id,screen.error?.code])} {...props} screen={screen} tab={tab}/>
}

function Drawer(props:Props&{screen:Screen,tab?:Tab}){
  const {t,flags,lang,request,screen,tab,open}=props
  const [result,setResult]=useState<{text:string,at:number}|null>(null)
  const [revision,refresh]=useState(0)
  const [coreUrl,setCoreUrl]=useState(coreHref)
  useEffect(()=>{
    let closed=false
    void request('GET','/entitlements').then(reply=>{
      const url=safeCore(reply?.switcher?.entitled_apps?.find((app:{id:string})=>app.id==='core')?.web_url)
      if(!closed&&url) setCoreUrl(url)
    }).catch(()=>undefined)
    return ()=>{closed=true}
  },[request])
  const locale=lang==='es'?'es-ES':'en-US'
  const number=(n:number)=>n.toLocaleString(locale,{maximumFractionDigits:6})
  const date=(instant:string|number)=>new Date(instant).toLocaleString(locale)
  async function call(method:string,path:string,body?:unknown){
    const reply=await request(method,'/trust'+path,body)
    if(reply instanceof Blob||reply?.ok===true&&reply.api_version==='v1') return reply
    throw {code:'unavailable'}
  }
  const reload=()=>refresh(x=>x+1)
  const act=(work:()=>Promise<string|void>)=>async()=>{
    setResult(null)
    try{
      const text=await work()
      setResult({text:text||'',at:Date.now()})
      reload()
    }catch(error){throw explain(error,t)}
  }
  const leave=(next:Screen|null)=>{if(mayLeave(t))open(next)}
  const visible=tabs.filter(key=>flags[key])
  return <Context.Provider value={{...props,call,number,date,act,revision,reload}}>
    <aside className="trust" aria-label={t('trust')}>
      <button type="button" className="btn btn-ghost" autoFocus onClick={()=>leave(null)}>{t('close')}</button>
      <h2>{t('trust')}</h2>
      {flags.secret_redaction&&<span className="pill pill-success">{t('redaction')}</span>}
      <p><a href={coreUrl} target="_blank" rel="noopener noreferrer">{t('trustCore')}</a></p>
      {!screen.approval&&visible.length>0&&<nav aria-label={t('trust')}>{visible.map(key=>
        <button type="button" key={key} className={'btn '+(key==='kill_switch'?'btn-danger':'btn-secondary')} aria-pressed={tab===key}
          onClick={()=>leave({tab:key})}>{t(key)}</button>)}</nav>}
      {result&&<StatusStrip kind="success" label={t('saved')} summary={result.text} at={result.at} lang={locale}/>}
      {screen.error&&<ErrorNotice error={screen.error}/>}
      {screen.approval?<Review approval={screen.approval} confirm={screen.confirm}/>:
        tab==='approvals'?<Queue/>:tab==='kill_switch'?<Stops/>:null}
    </aside>
  </Context.Provider>
}

const riskPills:Record<Risk,string>={read:'neutral',write_reversible:'info',high_risk:'danger'}
function RiskPill({tier}:{tier:Risk}){
  const {t}=useTools()
  return <span className={'pill pill-'+(riskPills[tier]??'neutral')}>{t(tier)}</span>
}
function Updated({at}:{at?:number}){
  const {t,lang}=useTools()
  return at===undefined?null:<StatusStrip kind="info" label={t('live')} summary={t('updatedAt')} at={at} lang={lang} live={false}/>
}
function Preview({value}:{value:unknown}){
  const {t}=useTools()
  return <><small>{t('redactedPreview')}</small><pre>{JSON.stringify(value,null,2)}</pre></>
}
function Review({approval:a,confirm}:{approval:Approval,confirm?:()=>Promise<void>}){
  const {t,date,act,call,flags}=useTools()
  const [status,setStatus]=useState(a.status)
  const [reason,setReason]=useState('')
  const decide=(choice:'approve'|'deny')=>act(async()=>{
    const reply=await call('POST','/approvals/'+id(a.id)+'/'+choice,reason.trim()?{reason}: {})
    setStatus(reply.approval.status)
    return t(reply.approval.status)
  })
  const waiting=status==='pending'&&flags.approvals
  return <article>
    <strong>{a.action}</strong> <RiskPill tier={a.risk_tier}/>
    <p>{t('actor')} · {a.actor||a.user} · {t('surface')} · {t(a.surface)}</p>
    <small>{date(a.created_at)} · {a.id}</small>
    <p>{t('reason')} · {a.reason||t('noReason')}</p>
    <Preview value={a.preview}/>
    {waiting&&<>
      <label>{t('decisionNote')}<input maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <div className="action-group">
        <ActionButton className="btn-primary" action={decide('approve')}>{t('approve')}</ActionButton>
        <ActionButton className="btn-danger" action={decide('deny')}>{t('deny')}</ActionButton>
      </div>
    </>}
    {confirm&&status!=='denied'&&<><p>{t('confirmApproved')}</p>
      <ActionButton disabled={waiting} title={waiting?t('approvalFirst'):undefined} action={act(confirm)}>{t('remediate')}</ActionButton></>}
  </article>
}
function Queue(){
  const {t}=useTools()
  const {data,at,error}=useRead<{approvals:Approval[]}>('/approvals?status=pending',15000)
  if(!data)return <Loading error={error}/>
  return <><Updated at={at}/>
    {data.approvals.length?data.approvals.map(a=><Review key={a.id} approval={a}/>):<p>{t('clear')}</p>}</>
}

function Reason({action,pending,submit}:{action:string,pending?:string,submit:(reason:string)=>()=>Promise<void>}){
  const {t}=useTools()
  return <form onSubmit={e=>submitForm(e,form=>submit(fields(form).reason.trim())(),{pending})}>
    <label>{t('reason')}<input name="reason" required maxLength={1000} pattern=".*\S.*"/></label>
    <div className="form-actions"><SubmitButton>{t(action)}</SubmitButton></div>
  </form>
}
function Stops(){
  const {t,owner,date,number,call,act,lang}=useTools()
  const {data,at,error}=useRead<{paused:boolean,stops:Stop[]}>('/kill-switch',15000)
  return <>
    <form onSubmit={e=>submitForm(e,act(async()=>{
      const {drained}=await call('POST','/kill-switch/pause',{scope:'user'})
      return [t('paused'),t('drainedJobs')+' '+number(drained.jobs),t('drainedApprovals')+' '+number(drained.approvals)].join(' · ')
    }),{pending:t('pausing'),done:t('paused')})}>
      <small>{t('pauseHint')}</small>
      <div className="form-actions"><SubmitButton className="btn-danger-confirm">{t('pauseAll')}</SubmitButton></div>
    </form>
    {!data?<Loading error={error}/>:<>
      <StatusStrip kind={data.paused?'danger':'success'} label={t(data.paused?'activeStops':'noStops')}
        summary={t('updatedAt')} at={at} lang={lang}/>
      {data.stops.map(stop=><article key={stop.id}>
        <strong>{t(stop.scope)} · {stop.scope_id}</strong>
        <p>{stop.reason}</p>
        <small>{stop.actor} {stop.at&&date(stop.at)}</small>
        {(stop.scope!=='global'||owner)&&<Reason action="resume" pending={t('resuming')} submit={reason=>act(async()=>{
          const {scope,scope_id}=stop
          await call('POST','/kill-switch/resume',{scope,reason,
            ...(['bot','store','org'].includes(scope)?{scope_id}:{})})
          return t('resumed')
        })}/>}
      </article>)}
    </>}
  </>
}
