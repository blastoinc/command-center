import {createContext,useContext,useEffect,useRef,useState,type FormEvent} from 'react'
import {ActionButton,StatusStrip,SubmitButton,explain,kit,mayLeave,submitForm} from './ui'

const tabs=['approvals','hard_caps','audit','scoped_leases','kill_switch','circuit_breakers','dry_run'] as const
type Tab=typeof tabs[number]
export type Flags=Partial<Record<Tab|'secret_redaction'|'undo'|'risk_tiers',boolean>>
export function discoverTrust(data:any):Flags|undefined {
  const block=data?.trust_guardrails
  if(block?.api_version!=='v1'||block.base!=='/api/trust') return
  const enabled=[...tabs,'secret_redaction','undo','risk_tiers'].filter(key=>block[key]===true)
  if(tabs.some(key=>block[key]===true)||block.secret_redaction===true)
    return Object.fromEntries(enabled.map(key=>[key,true]))
}

type Risk='read'|'write_reversible'|'high_risk'
type Approval={id:string,user:string,actor?:string,action:string,risk_tier:Risk,surface:string,
  created_at:string,reason?:string,preview:unknown,status:string}
type Audit={id:string,actor:string,action:string,surface:string,at:string,risk_tier:Risk,decision:string,
  bot_id?:string,task_id?:string,tenant:string,inputs:unknown,outputs:unknown,undo?:Record<string,unknown>}
type Lease={id:string,bot_id:string,task_id:string,store_id?:string,org_id?:string,scopes:string[],
  expires_at:number,revoked:boolean}
type Grant={lease:Lease,lease_token:string}
type Stop={id:string,scope:string,scope_id:string,reason?:string,actor?:string,at?:string}
type Rule={id:string,bot_id:string,service:string,signal:string,open:boolean,threshold:number,window_seconds:number}
type Alert={id:string,bot_id:string,service:string,signal:string,source:string,at:string}
const metrics=['spend_usd','tokens','tool_calls','outbound_actions'] as const
type Metric=typeof metrics[number]
type Metrics=Partial<Record<Metric,number>>
type Policy={scope:string,bot_id?:string,daily:Metrics,monthly:Metrics,revision:string}
type Headroom={scope:string,period:string,bot_id?:string,metric:Metric,date:string,limit:number|null,
  used:number,remaining:number|null,threshold?:number}
type Usage={headroom:Headroom[],alerts:Headroom[],frozen:boolean}
type Decision={decision:string,code?:string,risk_tier:Risk,preview:unknown,side_effects:string[],headroom:Headroom[]}
type Failure={code?:string,mfa?:unknown,metric?:Metric,frozen?:boolean}
type Target={standard_id:string,target_id:string,revision:string}
export type Screen={tab?:Tab,target?:Target,approval?:Approval,confirm?:()=>Promise<void>,error?:Failure}
type Props={flags:Flags,t:(key:string)=>string,lang:string,owner:boolean,
  request:(method:string,path:string,body?:unknown)=>Promise<any>,
  screen:Screen|null,open:(next:Screen|null)=>void}
type Tools=Props & {
  call:(method:string,path:string,body?:unknown)=>Promise<any>,
  number:(n:number)=>string,date:(iso:string|number)=>string,
  /** Runs a write for a button, records the result in the drawer and reloads what it shows. */
  act:(work:()=>Promise<string|void>)=>()=>Promise<void>,
  revision:number,reload:()=>void,
  grants:Map<string,Grant>
}
const Context=createContext<Tools>(null!)
const useTools=()=>useContext(Context)
const id=encodeURIComponent
const fields=(form:HTMLFormElement)=>Object.fromEntries([...new FormData(form)].filter(([,value])=>value!=='')) as Record<string,string>
const risks=['read','write_reversible','high_risk']

function ErrorNotice({error,retry}:{error:Failure,retry?:()=>void}){
  const {t}=useTools()
  return <div role="alert" className="action-error"><span className="action-error-message">{explain(error,t).message}</span>
    {retry&&<button type="button" className="link-btn" onClick={retry}>{t('ui_retry')}</button>}</div>
}

function useRead<T>(path:string,interval=0,body?:Target){
  const {call,revision}=useTools()
  const [state,setState]=useState<{path:string,data?:T,at?:number,error?:Failure}>({path})
  useEffect(()=>{
    let closed=false
    let timer:number
    async function read(){
      try{
        const data=body?await call('POST',path,{action:'standards.remediate',payload:body}):await call('GET',path)
        if(!closed) setState({path,data,at:Date.now()})
      }catch(error){if(!closed)setState({path,error:error as Failure||{}})}
      if(!closed&&interval) timer=window.setTimeout(read,interval)
    }
    void read()
    return ()=>{closed=true;clearTimeout(timer)}
  },[path,revision,body,interval])
  return state.path===path?state:{path}
}
function Loading({error}:{error?:Failure}){
  const {t,reload}=useTools()
  return error?<ErrorNotice error={error} retry={reload}/>:<p role="status">{t('loading')}</p>
}

export function Guardrails(props:Props){
  // Held only for the signed-in principal in this tab, across drawer changes.
  const grants=useRef(new Map<string,Grant>())
  const {screen,flags}=props
  useEffect(()=>{if(!flags.scoped_leases)grants.current.clear()},[flags.scoped_leases])
  if(!screen) return null
  const tab=screen.tab??(screen.target?'dry_run':tabs.find(key=>flags[key]))
  return <Drawer key={JSON.stringify([tab,screen.approval?.id,screen.target,screen.error?.code])} {...props}
    screen={screen} tab={tab} grants={grants.current}/>
}

function Drawer(props:Props&{screen:Screen,tab?:Tab,grants:Map<string,Grant>}){
  const {t,flags,lang,request,screen,tab,open}=props
  const [result,setResult]=useState<{text:string,at:number}|null>(null)
  const [revision,refresh]=useState(0)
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
  return <Context.Provider value={{...props,call,number,date,act,revision,reload}}>
    <aside className="trust" aria-label={t('trust')}>
      <button type="button" className="btn btn-ghost" autoFocus onClick={()=>leave(null)}>{t('close')}</button>
      <h2>{t('trust')}</h2>
      {flags.secret_redaction&&<span className="pill pill-success">{t('redaction')}</span>}
      {!screen.approval&&<nav aria-label={t('trust')}>{tabs.filter(key=>flags[key]).map(key=>
        <button type="button" key={key} className={'btn '+(key==='kill_switch'?'btn-danger':'btn-secondary')} aria-pressed={tab===key}
          onClick={()=>leave({tab:key})}>{t(key)}</button>)}</nav>}
      {result&&<StatusStrip kind="success" label={t('saved')} summary={result.text} at={result.at} lang={locale}/>}
      {screen.error&&<ErrorNotice error={screen.error}/>}
      {screen.approval?<Review approval={screen.approval} confirm={screen.confirm}/>:
        tab==='approvals'?<Queue/>:tab==='hard_caps'?<Caps/>:tab==='audit'?<Log/>:
        tab==='scoped_leases'?<Leases/>:tab==='kill_switch'?<Stops/>:tab==='circuit_breakers'?<Breakers/>:
        screen.target?<Simulation target={screen.target}/>:tab==='dry_run'?<p>{t('dryHint')}</p>:null}
    </aside>
  </Context.Provider>
}

const riskPills:Record<Risk,string>={read:'neutral',write_reversible:'info',high_risk:'danger'}
function RiskPill({tier}:{tier:Risk}){
  const {t}=useTools()
  return <span className={'pill pill-'+(riskPills[tier]??'neutral')}>{t(tier)}</span>
}
/** When a polled list was last read, so nobody has to guess whether it is current. */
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

function Windows({rows}:{rows:Headroom[]}){
  const {t,number,lang}=useTools()
  return <>{rows.map((h,i)=>{
    const frozen=h.limit!==null&&(h.remaining===0||h.used>=h.limit)
    return <p key={i} className={frozen?'frozen':h.threshold?'warning':''}>
      <strong>{t(h.scope)} {h.bot_id} · {t(h.period)} · {t(h.metric)}</strong><br/>
      {h.date} · {number(h.used)} / {h.limit===null?t('unlimited'):number(h.limit)}
      {frozen?' · '+t('frozen'):h.threshold?' · '+(h.threshold/100).toLocaleString(lang,{style:'percent'}):''}
    </p>
  })}</>
}
function Caps(){
  const {t,act,call,lang}=useTools()
  const [scope,setScope]=useState('user')
  const [bot,setBot]=useState('')
  const {data,error}=useRead<{policies:Policy[]}>('/caps')
  const usage=useRead<Usage>('/usage'+(bot?'?bot_id='+id(bot):''),15000)
  const current=data?.policies.find(p=>p.scope===scope&&p.bot_id===(bot||undefined))
  const periods=['daily','monthly'] as const
  function save(e:FormEvent<HTMLFormElement>){
    const form=e.currentTarget
    submitForm(e,act(async()=>{
      const values=fields(form)
      const limits=Object.fromEntries(periods.map(period=>[period,Object.fromEntries(metrics.flatMap(metric=>{
        const value=values[period+metric]
        return value===undefined?[]:[[metric,Number(value)]]
      }))]))
      await call('PUT','/caps',{scope,bot_id:bot||undefined,...limits})
    }),{pending:t('ui_saving'),done:t('savedLabel'),track:true})
  }
  return <>
    <label>{t('scope')}<select value={scope} onChange={e=>{if(mayLeave(t)){setScope(e.target.value);setBot('')}}}>
      {['user','tenant','bot'].map(x=><option key={x} value={x}>{t(x)}</option>)}
    </select></label>
    {scope==='bot'&&<form onSubmit={e=>{e.preventDefault();if(mayLeave(t))setBot(fields(e.currentTarget).bot)}}>
      <label>{t('bot_id')}<input name="bot" required list="policies"
        onChange={()=>{if(!kit().hasUnsavedChanges())setBot('')}}/></label>
      <datalist id="policies">{data?.policies.filter(p=>p.bot_id).map(p=><option key={p.bot_id} value={p.bot_id}/>)}</datalist>
      <button className="btn btn-secondary">{t('loadBot')}</button>
    </form>}
    {usage.data?<>
      {usage.data.frozen?<StatusStrip kind="danger" label={t('frozen')} at={usage.at} lang={lang}/>:<Updated at={usage.at}/>}
      <Windows rows={usage.data.alerts}/>
      <details><summary>{t('windows')}</summary><Windows rows={usage.data.headroom}/></details>
    </>:<Loading error={usage.error}/>}
    {!data?<Loading error={error}/>:(scope!=='bot'||bot)&&
      <form key={JSON.stringify([scope,bot])} onSubmit={save} onInput={e=>kit().setFormDirty(e.currentTarget,'dirty')}>
        <strong>{t(scope)} {bot}</strong>
        <small>{t('capHint')}</small>
        {periods.map(period=><fieldset key={period} className="grid"><legend>{t(period)}</legend>
          {metrics.map(metric=><label key={metric}>{t(metric)}
            <input type="number" min="0" step={metric==='spend_usd'?'0.000001':1} name={period+metric}
              max={metric==='spend_usd'?undefined:Number.MAX_SAFE_INTEGER}
              placeholder={t('unlimited')} defaultValue={current?.[period][metric]}/>
          </label>)}
        </fieldset>)}
        <div className="form-actions"><SubmitButton>{t('saveCaps')}</SubmitButton>
          <span className="form-status" role="status"/></div>
      </form>}
  </>
}

function Log(){
  const {t,call,act,date,flags}=useTools()
  const [query,setQuery]=useState('')
  const {data,error}=useRead<{entries:Audit[]}>('/audit'+(query?'?'+query:''))
  function filter(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const values=fields(e.currentTarget)
    for(const key of ['from','to']) if(values[key]) values[key]=new Date(values[key]).toISOString()
    setQuery(new URLSearchParams(values).toString())
  }
  const download=(format:'csv'|'json')=>act(async()=>{
    const params=new URLSearchParams(query)
    params.set('format',format)
    const result=await call('GET','/audit/export?'+params)
    const file=format==='csv'?result:new Blob([JSON.stringify(result,null,2)],{type:'application/json'})
    const link=document.createElement('a')
    link.href=URL.createObjectURL(file)
    link.download='audit.'+format
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
    return t('exported')
  })
  return <>
    <form onSubmit={filter}>
      <label>{t('search')}<input name="q" type="search"/></label>
      <details><summary>{t('filters')}</summary>
        <div className="grid">
          {['actor','bot','tenant','action','surface'].map(key=><label key={key}>{t(key)}<input name={key}/></label>)}
          <label>{t('risk')}<select name="risk_tier"><option value="">{t('anyTier')}</option>
            {risks.map(r=><option key={r} value={r}>{t(r)}</option>)}
          </select></label>
          {['from','to'].map(key=><label key={key}>{t(key)}<input type="datetime-local" name={key}/></label>)}
          <label>{t('limit')}<input name="limit" type="number" min={1} max={1000} defaultValue={100}/></label>
        </div>
      </details>
      <button type="submit" className="btn btn-primary">{t('applyFilters')}</button>
    </form>
    {!data?<Loading error={error}/>:<>
      <div className="action-group">
        <ActionButton action={download('json')}>{t('exportJson')}</ActionButton>
        <ActionButton action={download('csv')}>{t('exportCsv')}</ActionButton>
      </div>
      {!data.entries.length&&<p>{t('noResults')}</p>}
      {data.entries.map(entry=><article key={entry.id}>
        <strong>{entry.action}</strong> <RiskPill tier={entry.risk_tier}/> {t(entry.decision)}
        <p>{date(entry.at)} · {entry.actor} · {t(entry.surface)}</p>
        <small>{[entry.tenant,entry.bot_id,entry.task_id,entry.id].filter(Boolean).join(' · ')}</small>
        <details><summary>{t('inspect')}</summary>
          <strong>{t('inputs')}</strong><pre>{JSON.stringify(entry.inputs,null,2)}</pre>
          <strong>{t('outputs')}</strong><pre>{JSON.stringify(entry.outputs,null,2)}</pre>
        </details>
        {flags.undo&&entry.risk_tier==='write_reversible'&&entry.undo&&Object.keys(entry.undo).length>0&&
          <ActionButton action={act(async()=>{
            const result=await call('POST','/audit/'+id(entry.id)+'/undo',{})
            return t('undone')+' · '+result.audit_id
          })}>{t('undo')}</ActionButton>}
      </article>)}
    </>}
  </>
}

const scopes=['email:read','email:draft','email:send','calendar:read','calendar:write','payments:read',
  'payments:charge','files:read','contacts:read','tasks:read','tasks:write','jobs:submit','connector:invoke']
function Leases(){
  const {grants,t,date,owner,act,call,revision}=useTools()
  const [active,setActive]=useState<Lease[]>([])
  const [error,setError]=useState<Failure|undefined>(undefined)
  useEffect(()=>{
    let closed=false
    let timer:number
    async function verify(){
      const verified:Lease[]=[]
      let failure:Failure|undefined
      for(const [key,{lease,lease_token}] of grants){
        if(closed)return
        if(lease.expires_at<=Date.now()/1000){grants.delete(key);continue}
        const {bot_id,task_id,store_id,org_id,scopes}=lease
        try{
          const result=await call('POST','/leases/verify',{bot_id,task_id,store_id,org_id,scopes,lease_token})
          if(result.valid&&result.lease.id===key&&!result.lease.revoked) verified.push(result.lease)
        }catch(e){
          failure=e as Failure
          if(failure?.code==='invalid_lease')grants.delete(key)
        }
      }
      if(!closed){
        const valid=verified.filter(lease=>lease.expires_at*1000>Date.now())
        setActive(valid);setError(failure)
        const next=valid.reduce((at,lease)=>Math.min(at,lease.expires_at*1000),Date.now()+15000)
        timer=window.setTimeout(verify,Math.max(0,next-Date.now()))
      }
    }
    void verify()
    return ()=>{closed=true;clearTimeout(timer)}
  },[revision])
  function issue(e:FormEvent<HTMLFormElement>){
    const form=e.currentTarget
    submitForm(e,act(async()=>{
      const {ttl_seconds,scopes,...context}=fields(form)
      const result=await call('POST','/leases',{...context,ttl_seconds:Number(ttl_seconds),
        scopes:[...new Set(scopes.split(/[,\s]+/).filter(Boolean))]})
      const {lease,lease_token}=result
      grants.set(lease.id,{lease,lease_token})
      window.setTimeout(()=>grants.delete(lease.id),Math.max(0,lease.expires_at*1000-Date.now()))
      form.reset()
      return t('issued')
    }))
  }
  const revoke=(key:string)=>act(async()=>{
    await call('POST','/leases/'+id(key)+'/revoke',{})
    grants.delete(key)
    setActive(list=>list.filter(x=>x.id!==key))
    return t('revoked')
  })
  return <>
    <h3>{t('activeLeases')}</h3><small>{t('sessionLeases')}</small>
    {error&&<ErrorNotice error={error}/>}
    {active.map(lease=><article key={lease.id}>
      <strong>{lease.bot_id} · {lease.task_id}</strong>
      <p>{[lease.store_id,lease.org_id,lease.id].filter(Boolean).join(' · ')}</p>
      <p>{lease.scopes.join(', ')}</p>
      <small>{t('expiry')} · {date(lease.expires_at*1000)}</small>
      <div className="action-group"><ActionButton action={act(async()=>{
        const grant=grants.get(lease.id)
        if(!grant||grant.lease.expires_at<=Date.now()/1000)throw {code:'invalid_lease'}
        await navigator.clipboard.writeText(grant.lease_token)
        return t('copied')
      })}>{t('copySecret')}</ActionButton>
      <ActionButton className="btn-danger" action={revoke(lease.id)}>{t('revoke')}</ActionButton></div>
    </article>)}
    {owner&&<form onSubmit={issue}>
      <strong>{t('issueLease')}</strong>
      <div className="grid">{['bot_id','task_id','store_id','org_id'].map(key=>
        <label key={key}>{t(key)}<input name={key} required={key==='bot_id'||key==='task_id'}/></label>)}</div>
      <label>{t('scopes')}<input name="scopes" list="scopes" required/></label>
      <datalist id="scopes">{scopes.map(s=><option key={s} value={s}/>)}</datalist>
      <label>{t('ttl')}<input name="ttl_seconds" required type="number" min={1} max={900} defaultValue={300}/></label>
      <div className="form-actions"><SubmitButton>{t('issueLease')}</SubmitButton></div>
    </form>}
    <form onSubmit={e=>submitForm(e,form=>revoke(fields(form).lease)())}>
      <label>{t('leaseId')}<input name="lease" required/></label>
      <div className="form-actions"><SubmitButton className="btn-danger">{t('revoke')}</SubmitButton></div>
    </form>
  </>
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
  const [scope,setScope]=useState('user')
  const {data,at,error}=useRead<{paused:boolean,stops:Stop[]}>('/kill-switch',15000)
  function pause(e:FormEvent<HTMLFormElement>){
    const form=e.currentTarget
    submitForm(e,act(async()=>{
      const {drained}=await call('POST','/kill-switch/pause',fields(form))
      return [t('paused'),t('drainedJobs')+' '+number(drained.jobs),t('drainedApprovals')+' '+number(drained.approvals),
        t('revokedLeases')+' '+number(drained.leases)].join(' · ')
    }),{pending:t('pausing'),done:t('paused')})
  }
  return <>
    <form onSubmit={pause}>
      <label>{t('scope')}<select name="scope" value={scope} onChange={e=>setScope(e.target.value)}>
        {['user','bot','store','org'].map(x=><option key={x} value={x}>{t(x)}</option>)}
      </select></label>
      {scope!=='user'&&<label>{t(scope+'_id')}<input key={scope} name="scope_id" required/></label>}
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

function Breakers(){
  const {t,call,act,date,number}=useTools()
  const {data,at,error}=useRead<{rules:Rule[],alerts:Alert[]}>('/breakers',15000)
  if(!data)return <Loading error={error}/>
  const alerts=[...new Map(data.alerts.map(a=>[a.id,a])).values()]
  return <>
    <Updated at={at}/>
    <p>{t('resetHint')}</p>
    {!data.rules.length&&<p>{t('noRules')}</p>}
    {data.rules.map(rule=><article key={rule.id}>
      <span className={'pill pill-'+(rule.open?'danger':'success')}>{t(rule.open?'tripped':'closed')}</span> {rule.bot_id} · {rule.service}
      <p>{t(rule.signal)} · {number(rule.threshold)} / {number(rule.window_seconds)} {t('seconds')}</p>
      {rule.open&&<Reason action="resetBreaker" submit={reason=>act(async()=>{
        await call('POST','/breakers/'+id(rule.id)+'/reset',{reason})
        return t('resetHint')
      })}/>}
    </article>)}
    <h3>{t('breakerAlerts')}</h3>
    {!alerts.length&&<p>{t('clear')}</p>}
    {alerts.map(a=><p key={a.id}><strong>{t(a.source)} · {t(a.signal)}</strong> · {a.service} · {a.bot_id}<br/>
      <small>{date(a.at)}</small></p>)}
  </>
}

function Simulation({target}:{target:Target}){
  const {t,screen,act}=useTools()
  const review=screen?.confirm
  const {data,error}=useRead<Decision>('/dry-run',0,target)
  if(!data)return <Loading error={error}/>
  return <article>
    <strong>{t(data.decision==='deny'?'denied':data.decision)}</strong> <RiskPill tier={data.risk_tier}/>
    {data.code&&<ErrorNotice error={{code:data.code}}/>}
    <Preview value={data.preview}/>
    <h3>{t('effects')}</h3>
    {data.side_effects.map((effect,i)=><p key={i}>{effect}</p>)}
    <Windows rows={data.headroom}/>
    {review&&['allow','approval_required'].includes(data.decision)&&
      <ActionButton className="btn-primary" action={act(review)}>{t('remediate')}</ActionButton>}
  </article>
}
