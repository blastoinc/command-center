import {useEffect,useRef,useState,type FormEvent} from 'react'
import {ActionButton,SubmitButton,submitForm} from './ui'
import './intake.css'

export type Kind='bugs'|'feature-requests'
type View=Kind|'settings'
type Principal={account:boolean,permissions:string[],store_ids:string[],team_ids:string[],product_scopes?:string[]}
type Translate=(key:string)=>string
type Props={
  t:Translate, lang:string,
  request:(method:string,path:string,body?:unknown)=>Promise<any>
}
type Failure={code?:string,error?:string,reason?:string,safe_response?:string,status?:number}
const states=['new','scored','needs_info','ready','approved_for_pr','building','pr_opened','merged','rejected']
const repoPattern='[a-zA-Z0-9_.\\-]{1,100}/[a-zA-Z0-9_.\\-]{1,100}'

function failureMessage(t:Translate,error:Failure){
  if(error.code==='safety_blocked'||error.error==='safety_blocked')
    return [error.reason||error.error,error.safe_response].filter(Boolean).join('\n')
  const key=error.status===401||error.status===403?'access':error.status===409?'conflict':
    error.status===429?'rate':error.status===400?'invalid':error.status===413||error.code==='image'?'imageError':'unavailable'
  return t('intake_'+key)
}

// A manual Retry must validate and read the current form, including any replacement key.
function submitIntake(e:FormEvent<HTMLFormElement>,t:Translate,save:(form:HTMLFormElement)=>Promise<void>){
  submitForm(e,form=>{
    if(!form.reportValidity())throw Error(t('intake_invalid'))
    return save(form)
  })
}

// Reads are discarded when the view or principal changes. Mutations only run
// from event handlers, never from an effect, an automatic retry or a refresh.
function useAction(t:Translate){
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  async function run(work:()=>Promise<void>){
    if(busy)return
    setBusy(true);setMessage('')
    try{await work();setMessage(t('saved'))}
    catch(e){throw Error(failureMessage(t,e as Failure||{}))}
    finally{setBusy(false)}
  }
  return {busy,run,notice:message?<p role="status">{message}</p>:null}
}

function useResource<T>({t,request}:Props,path:string){
  const [data,setData]=useState<T>()
  const [error,setError]=useState<Failure>()
  const [revision,setRevision]=useState(0)
  function reload(){
    setData(undefined);setError(undefined);setRevision(x=>x+1)
  }
  useEffect(()=>{
    let closed=false
    request('GET','/intake/'+path).then(response=>{
      if(!closed)setData(response)
    }).catch(e=>{if(!closed)setError(e||{})})
    return ()=>{closed=true}
  },[path,revision,request])
  const loading=error?<><p role="alert">{failureMessage(t,error)}</p><button className="btn btn-secondary" onClick={reload}>{t('retry')}</button></>:
    <p role="status">{t('loading')}</p>
  return {data,reload,loading}
}

function label(t:Translate,value:string){
  const key='intake_'+value
  return t(key)===key?value:t(key)
}

function Filter({t,name,options,value,change}:{t:Translate,name:string,options:string[],value:string,change:(s:string)=>void}){
  return <label>{t('intake_'+name)}
    <select value={value} onChange={e=>change(e.target.value)}>
      <option value="">{t('intake_all')}</option>
      {[...new Set([...options,value])].filter(Boolean).map(option=>
        <option key={option} value={option}>{name==='repo'?option:label(t,option)}</option>)}
    </select>
  </label>
}

function prLink(url:string,t:Translate){
  if(!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(url))return null
  return <a href={url} target="_blank" rel="noopener noreferrer">{t('intake_pr')}</a>
}

function Gallery({urls,t}:{urls:string[],t:Translate}){
  const [expanded,setExpanded]=useState<number>()
  const images=urls.filter(value=>{
    try{
      const url=new URL(value)
      return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
        (url.hostname.endsWith('.r2.dev')||url.hostname.endsWith('.r2.cloudflarestorage.com'))
    }catch{return false}
  })
  return images.length?<div className="intake-gallery">{images.map((src,i)=>
    <button className="btn btn-secondary" key={i} aria-pressed={expanded===i} onClick={()=>setExpanded(i===expanded?undefined:i)}>
      <img src={src} loading="lazy" referrerPolicy="no-referrer" alt={t('intake_preview')+' '+(i+1)}/>
    </button>)}</div>:null
}

type Bug={id:string,title:string,description:string,repo:string,status:string,source:string,severity:number,
  occurrences:number,blast_radius:string,blastospec_violation:boolean,stack_trace:string,repro:string,pr_url:string}
type Feature={id:string,title:string,description:string,target_repo:string,state:string,scope:string,score:number,
  scores:{completeness:number,product_fit:number,blastospec_alignment:number},
  demand_count:number,duplicate_count:number,screenshots:string[],missing:string,pr_url:string}
type QueueProps=Props&{manage:boolean,submit?:()=>void}
type ItemTools={t:Translate,manage:boolean,number:(value:number)=>string,write:(method:string,path:string,body?:object)=>Promise<void>}

function BugCard({item:b,t,manage,number,write}:ItemTools&{item:Bug}){
  const path='bugs/'+encodeURIComponent(b.id)
  const closed=['dismissed','resolved','merged','closed'].includes(b.status)
  return <article>
    <div className="intake-heading">
      <h3>{b.title}</h3><strong className="intake-score">{t('severity')} {number(b.severity)}/100</strong>
    </div>
    <small>{b.repo} · {label(t,b.source)} · {label(t,b.status)}</small>
    <p>{b.description}</p>
    <p>{t('intake_occurrences')} {number(b.occurrences)} · {t('intake_radius')} {b.blast_radius}</p>
    {b.blastospec_violation&&<strong className="intake-warning">{t('intake_violation')}</strong>}
    {(b.stack_trace||b.repro)&&<details><summary>{t('intake_trace')}</summary>
      <pre>{[b.stack_trace,b.repro].filter(Boolean).join('\n\n')}</pre>
    </details>}
    <div className="intake-controls">
      {prLink(b.pr_url,t)}
      {manage&&!closed&&<>
        <ActionButton className="btn-primary" disabled={!!b.pr_url||['building','pr_opened'].includes(b.status)}
          action={()=>write('POST',path+'/auto-fix')}>{t('intake_fix')}</ActionButton>
        <ActionButton action={()=>write('POST',path+'/dismiss')}>{t('dismiss')}</ActionButton>
      </>}
    </div>
  </article>
}

function FeatureCard({item:f,t,manage,number,write}:ItemTools&{item:Feature}){
  const [scope,setScope]=useState(f.scope)
  const [repo,setRepo]=useState(f.target_repo)
  const dirty=scope!==f.scope||repo!==f.target_repo
  const canSave=dirty&&!!scope.trim()
  const path='feature-requests/'+encodeURIComponent(f.id)
  return <article>
    <div className="intake-heading">
      <h3>{f.title}</h3><strong className="intake-score">{t('intake_score')} {number(f.score)}/100</strong>
    </div>
    <small>{f.target_repo} · {label(t,f.state)}</small>
    <p>{f.description}</p>
    <dl className="intake-grid">
      {(['completeness','product_fit','blastospec_alignment'] as const).map(key=>
        <div key={key}><dt>{t('intake_'+key)}</dt><dd>{number(f.scores[key])}</dd></div>)}
    </dl>
    <p>{t('intake_demand')} {number(f.demand_count)} · {t('intake_duplicates')} {number(f.duplicate_count)}</p>
    {f.missing&&<p className="intake-warning">{t('intake_missing')} · {f.missing}</p>}
    <Gallery urls={f.screenshots} t={t}/>
    {f.scope&&<p>{t('scope')} · {f.scope}</p>}
    {manage&&!f.pr_url&&!['building','pr_opened','merged','rejected'].includes(f.state)&&<>
      <details><summary>{t('intake_edit')}</summary>
        <form onSubmit={e=>submitIntake(e,t,form=>{
          const fields=new FormData(form)
          return write('PATCH',path,{scope:String(fields.get('scope')).trim(),target_repo:String(fields.get('target_repo')).trim()})
        })}>
          <label>{t('scope')}<textarea name="scope" required maxLength={4000} value={scope} onChange={e=>setScope(e.target.value)}/></label>
          <label>{t('intake_target')}<input name="target_repo" required pattern={repoPattern} value={repo} onChange={e=>setRepo(e.target.value)}/></label>
          <SubmitButton key={String(canSave)} disabled={!canSave}>{t('intake_save')}</SubmitButton>
        </form>
      </details>
      {/* Remove the old Retry control when an edit invalidates the build action. */}
      <ActionButton key={String(dirty)} className="btn-primary" disabled={dirty||!['ready','approved_for_pr'].includes(f.state)}
        action={()=>write('POST',path+'/build-pr')}>{t('intake_build')}</ActionButton>
      <small> {t(dirty?'intake_unsaved':'intake_manual')}</small>
    </>}
    {prLink(f.pr_url,t)}
  </article>
}

function Queue(props:QueueProps&{kind:Kind}){
  const {t,lang,request,kind,manage,submit}=props
  const {data,loading,reload}=useResource<{bugs?:Bug[],feature_requests?:Feature[]}>(props,kind)
  const {busy,run,notice}=useAction(t)
  const [status,setStatus]=useState('')
  const [source,setSource]=useState('')
  const [repo,setRepo]=useState('')
  const [descending,setDescending]=useState(true)
  const bugs=data?.bugs??[]
  const features=data?.feature_requests??[]
  const order=descending?-1:1
  const tools:ItemTools={t,manage,number:n=>n.toLocaleString(lang),write:(method,path,body={})=>run(async()=>{
    await request(method,'/intake/'+path,body)
    reload()
  })}
  const rows=kind==='bugs'?bugs.filter(b=>(!status||status===b.status)&&(!repo||repo===b.repo)&&(!source||source===b.source))
    .sort((a,b)=>order*(a.severity-b.severity)).map(item=><BugCard {...tools} key={item.id} item={item}/>):
    features.filter(f=>!status||status===f.state).sort((a,b)=>order*(a.score-b.score))
      .map(item=><FeatureCard {...tools} key={item.id} item={item}/>)
  return <>
    <div className="intake-heading">
      <h2>{t('intake_'+kind)}</h2>
      <div className="intake-controls">
        <button className="btn btn-secondary" disabled={busy||!data} onClick={reload}>{t('intake_refresh')}</button>
        {submit&&<button className="btn btn-secondary" onClick={submit}>{t(kind==='bugs'?'intake_report':'intake_request')}</button>}
      </div>
    </div>
    {notice}
    {!data?loading:<fieldset disabled={busy} className="intake-list">
      <div className="intake-grid">
        <Filter name="status" options={kind==='bugs'?bugs.map(b=>b.status):states} value={status} change={setStatus} t={t}/>
        {kind==='bugs'&&<>
          <Filter name="repo" options={bugs.map(b=>b.repo)} value={repo} change={setRepo} t={t}/>
          <Filter name="source" options={bugs.map(b=>b.source)} value={source} change={setSource} t={t}/>
        </>}
        <label>{t('intake_sort')}<select value={descending?'desc':'asc'} onChange={e=>setDescending(e.target.value==='desc')}>
          <option value="desc">{t('intake_desc')}</option><option value="asc">{t('intake_asc')}</option>
        </select></label>
      </div>
      {rows.length?rows:<p role="status">{t('intake_empty')}</p>}
    </fieldset>}
  </>
}

export const BugQueue=(props:QueueProps)=><Queue {...props} kind="bugs"/>
export const FeatureRequestQueue=(props:QueueProps)=><Queue {...props} kind="feature-requests"/>

const capNames=['daily_token_cap','requests_per_minute','max_open_prs','queue_backpressure_threshold',
  'storm_breaker_window_seconds','storm_breaker_error_threshold'] as const
type Settings={
  scoring_mode:'deterministic_only'|'shortlist_ai',pr_builder_mode:'core_managed'|'byok',
  provider:string,model:string,key_configured:boolean,caps:Record<typeof capNames[number],number>
}
type Configuration={settings:Settings,license:{intake:boolean,auto_pr:boolean}}

function Preferences({t,request,config,reload}:Props&{config:Configuration,reload:()=>void}){
  const {settings,license}=config
  const [builder,setBuilder]=useState(settings.pr_builder_mode)
  const {busy,run,notice}=useAction(t)
  const key=useRef<HTMLInputElement>(null)
  function save(form:HTMLFormElement){
    const fields=new FormData(form)
    const mode=fields.get('pr_builder_mode')
    const caps=Object.fromEntries(capNames.map(name=>[name,Number(fields.get(name))]))
    return run(async()=>{
      // Read the unnamed, uncontrolled password field only for this request.
      const api_key=key.current?.value||undefined
      if(key.current)key.current.value=''
      await request('PUT','/intake/settings',{scoring_mode:fields.get('scoring_mode'),pr_builder_mode:mode,
        byok:mode==='byok'?{provider:fields.get('provider'),model:fields.get('model'),api_key}:{},caps})
      reload()
    })
  }
  return <>
    <div className="intake-controls">
      {(['intake','auto_pr'] as const).map(name=><strong key={name} className={license[name]?'intake-score':'intake-warning'}>
        {t('intake_license_'+name)} · {t(license[name]?'intake_enabled':'intake_disabled')}
      </strong>)}
    </div>
    <form autoComplete="off" onSubmit={e=>submitIntake(e,t,save)}>
      <fieldset className="intake-list" disabled={busy}>
        <label>{t('intake_scoring')}<select name="scoring_mode" defaultValue={settings.scoring_mode||'deterministic_only'}>
          <option value="deterministic_only">{t('intake_deterministic')}</option>
          <option value="shortlist_ai">{t('intake_shortlist')}</option>
        </select></label>
        <label>{t('intake_builder')}<select name="pr_builder_mode" value={builder} onChange={e=>setBuilder(e.target.value as Settings['pr_builder_mode'])}>
          <option value="core_managed">{t('intake_managed')}</option>
          <option value="byok">{t('intake_byok')}</option>
        </select></label>
        {builder==='byok'&&<>
          <div className="intake-grid">
            <label>{t('intake_provider')}<input required name="provider" maxLength={128} defaultValue={settings.provider}/></label>
            <label>{t('intake_model')}<input required name="model" maxLength={128} defaultValue={settings.model}/></label>
          </div>
          <label>{t('intake_apiKey')}<input type="password" ref={key} maxLength={4096} autoComplete="new-password"
            required={!settings.key_configured}/></label>
          <small>{t(settings.key_configured?'intake_keepKey':'intake_encrypt')}</small>
        </>}
        <h3>{t('intake_caps')}</h3>
        <div className="intake-grid">{capNames.map(name=><label key={name}>{t('intake_'+name)}
          <input required type="number" step={1} min={name.startsWith('storm_')?1:0} max={4294967295}
            name={name} defaultValue={settings.caps[name]}/>
        </label>)}</div>
        <SubmitButton>{t('intake_saveSettings')}</SubmitButton>
      </fieldset>
      {notice}
    </form>
  </>
}

function IntakeKeys(props:Props){
  const {request,t}=props
  const {data,reload,loading}=useResource<{keys:{id:string,label:string,last4:string}[]}>(props,'keys')
  const {busy,run,notice}=useAction(t)
  const reveal=useRef<HTMLInputElement>(null)
  const [visible,setVisible]=useState(false)
  function hide(){
    if(reveal.current)reveal.current.value=''
    setVisible(false)
  }
  function change(action:'create'|'rotate'|'revoke',id?:string,form?:HTMLFormElement){
    hide()
    return run(async()=>{
      const path='/intake/keys'+(id?'/'+encodeURIComponent(id)+'/'+action:'')
      const result=await request('POST',path,form?{label:new FormData(form).get('label')}:{})
      if(action!=='revoke'&&reveal.current){
        reveal.current.value=result.secret
        setVisible(true)
      }
      form?.reset()
      reload()
    })
  }
  return <>
    <h3>{t('intake_keys')}</h3>
    {notice}
    <div hidden={!visible}>
      <label>{t('intake_once')}<input readOnly ref={reveal} autoComplete="off" onFocus={e=>e.target.select()}/></label>
      <button className="btn btn-secondary" onClick={hide}>{t('close')}</button>
    </div>
    {!data?loading:<fieldset disabled={busy||visible} className="intake-list">
      <form onSubmit={e=>submitIntake(e,t,form=>change('create',undefined,form))}>
        <label>{t('intake_label')}<input name="label" required maxLength={80}/></label>
        <SubmitButton>{t('intake_createKey')}</SubmitButton>
      </form>
      {data.keys.map(key=><article className="intake-heading" key={key.id}>
        <strong>{key.label} · ••••{key.last4}</strong>
        <div className="intake-controls">
          <ActionButton action={()=>change('rotate',key.id)}>{t('intake_rotate')}</ActionButton>
          <ActionButton className="btn-danger" action={()=>change('revoke',key.id)}>{t('revoke')}</ActionButton>
        </div>
      </article>)}
    </fieldset>}
  </>
}

export function IntakeSettings(props:Props){
  const {data,reload,loading}=useResource<Configuration>(props,'settings')
  return <>
    <h2>{props.t('intake_settingsTitle')}</h2>
    {data?<Preferences {...props} config={data} reload={reload}/>:loading}
    {data&&<IntakeKeys {...props}/>}
  </>
}

function screenshot(file:File){
  return new Promise<string>((resolve,reject)=>{
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>512*1024){
      reject({code:'image'})
      return
    }
    const reader=new FileReader()
    reader.onerror=()=>reject({code:'image'})
    reader.onload=()=>resolve(String(reader.result))
    reader.readAsDataURL(file)
  })
}

export function SubmissionModal({t,request,initial,close,submitted}:Props&{
  initial:Kind,close:()=>void,submitted:(kind:Kind)=>void
}){
  const dialog=useRef<HTMLDialogElement>(null)
  const [kind,setKind]=useState(initial)
  const {busy,notice,run}=useAction(t)
  useEffect(()=>{
    const element=dialog.current!
    element.showModal()
    return ()=>element.close()
  },[])
  const detail=kind==='bugs'?'steps':'expected_outcome'
  function submit(form:HTMLFormElement){
    const fields=new FormData(form)
    const file=form.querySelector<HTMLInputElement>('input[type=file]')?.files?.[0]
    return run(async()=>{
      const image=file?await screenshot(file):undefined
      if(!form.isConnected)return
      const text=(name:string)=>String(fields.get(name)||'').trim()
      await request('POST','/intake/'+kind,{title:text('title'),description:text('description'),
        target_repo:text('target_repo'),[detail]:text('detail')||undefined,screenshot:image})
      if(form.isConnected)submitted(kind)
    })
  }
  return <dialog ref={dialog} aria-labelledby="intake-submit-title" className="intake intake-dialog"
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <h2 id="intake-submit-title">{t('intake_submit')}</h2>
    <form onSubmit={e=>submitIntake(e,t,submit)}>
      <fieldset className="intake-list" disabled={busy}>
        <label>{t('intake_type')}<select value={kind} onChange={e=>setKind(e.target.value as Kind)}>
          <option value="bugs">{t('intake_bug')}</option>
          <option value="feature-requests">{t('intake_feature')}</option>
        </select></label>
        <label>{t('intake_title')}<input name="title" required maxLength={200}/></label>
        <label>{t('description')}<textarea name="description" required rows={4} maxLength={8000}/></label>
        <label>{t('intake_target')}<input name="target_repo" required pattern={repoPattern} placeholder={t('intake_repoHint')}/></label>
        <label>{t('intake_'+detail)}<textarea key={detail} name="detail" maxLength={4000}/></label>
        <label>{t('intake_file')}<input type="file" accept="image/png,image/jpeg,image/webp"/></label>
        {notice}
        <div className="intake-controls">
          <SubmitButton key={kind}>{t('intake_send')}</SubmitButton>
          <button type="button" className="btn btn-secondary" onClick={close}>{t('cancel')}</button>
        </div>
      </fieldset>
    </form>
  </dialog>
}

export function Intake({me,report,setReport,...props}:Props&{
  me:Principal,report:Kind|null,setReport:(kind:Kind|null)=>void
}){
  const {t}=props
  const [view,setView]=useState<View>()
  const [sent,setSent]=useState(false)
  const [revision,setRevision]=useState(0)
  const account=me.account&&!me.store_ids.length&&!me.team_ids.length&&me.product_scopes===undefined
  const can=(name:string)=>me.permissions.includes('intake:'+name)
  const views:View[]=[]
  if(account&&can('read'))views.push('bugs','feature-requests')
  if(account&&can('settings'))views.push('settings')
  function submitted(kind:Kind){
    setReport(null);setSent(true)
    if(views.includes(kind)){
      setView(kind)
      setRevision(x=>x+1)
    }
  }
  const queue={...props,manage:can('manage'),submit:can('submit')?()=>setReport(view as Kind):undefined}
  return <div className="intake">
    {views.length>0&&<nav aria-label={t('intake_nav')}>
      {views.map(tab=><button className="btn btn-secondary" key={tab} aria-pressed={view===tab}
        onClick={()=>{setSent(false);setView(view===tab?undefined:tab)}}>{t('intake_'+tab)}</button>)}
    </nav>}
    {sent&&<p role="status">{t('intake_sent')}</p>}
    {view&&views.includes(view)&&<section className="card" key={revision}>
      {view==='bugs'?<BugQueue {...queue}/>:view==='feature-requests'?<FeatureRequestQueue {...queue}/>:<IntakeSettings {...props}/>}
    </section>}
    {report&&can('submit')&&<SubmissionModal {...props} initial={report} close={()=>setReport(null)} submitted={submitted}/>}
  </div>
}
