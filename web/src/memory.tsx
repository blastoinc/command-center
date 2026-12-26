import {useEffect,useState} from 'react'
import {ActionButton,SubmitButton,explain,kit,mayLeave,submitForm,type Translate} from './ui'
import './memory.css'

const base='/context/system'
const categories=['background','interest','preference','convention','project_learning','goal']
const names={core:'Core',vibe:'Vibe',bots:'Bots',pulse:'Pulse'}
type Scope='user'|'global'
type Entry={id:string,category:string,content:string,pinned:boolean,required?:boolean,status?:string}
type Snapshot={entries:Entry[],auto_learn:boolean,global_auto_learn:boolean,can_edit_global:boolean}
type Peer={app:keyof typeof names,connected:boolean,last_sync_at:string|null,personal_count:number,global_count:number,
  personal_clear_epoch:number,global_clear_epoch:number,pending_clears:{personal:boolean,global:boolean}}
type Result={app:Peer['app'],ok:boolean,unsupported_scopes?:string[]}
type Props={t:Translate,lang:string,request:(method:string,path:string,body?:unknown)=>Promise<any>}
type Write=(method:string,path:string,body:object)=>Promise<void>
type Mode='add'|'clear'|'import'|Entry

export function Memory({close,...props}:Props&{close:()=>void}){
  const {t}=props
  const [scope,setScope]=useState<Scope>('user')
  return <aside className="memory" aria-label={t('memory')} onKeyDown={e=>{
    if(e.key==='Escape'&&!e.nativeEvent.isComposing&&!(e.target instanceof HTMLSelectElement))close()
  }}>
    <button type="button" autoFocus className="btn btn-ghost" onClick={close}>{t('close')}</button>
    <h2>{t('memory')}</h2>
    <nav aria-label={t('scope')}>
      {(['user','global'] as const).map(value=>
        <button type="button" key={value} className="btn btn-secondary" aria-pressed={value===scope}
          onClick={()=>{if(scope!==value&&mayLeave(t))setScope(value)}}>{t('memory_'+value)}</button>)}
    </nav>
    <MemoryScope key={scope} {...props} scope={scope}/>
  </aside>
}

function MemoryScope({scope,t,lang,request}:Props&{scope:Scope}){
  const [snapshot,setSnapshot]=useState<Snapshot>()
  const [peers,setPeers]=useState<Peer[]|null>()
  const [error,setError]=useState('')
  const [warning,setWarning]=useState('')
  const [busy,setBusy]=useState(false)
  const [mode,setMode]=useState<Mode>()
  const [revision,setRevision]=useState(0)
  const reload=()=>setRevision(n=>n+1)
  const company=scope==='global'
  const query='?scope='+scope
  useEffect(()=>{
    let closed=false
    setError('')
    request('GET',base+query).then(data=>{
      if(!closed)setSnapshot(data)
    }).catch(e=>{if(!closed){setSnapshot(undefined);setError(explain(e,t).message)}})
    request('GET',base+'/sync-status').then(data=>{
      if(!closed)setPeers(data.peers)
    }).catch(()=>{if(!closed)setPeers(null)})
    return ()=>{closed=true}
  },[query,revision,request,t])

  async function call(method:string,path:string,body?:object){
    try{return await request(method,base+path,body)}
    catch(e){
      const failure=e as {error?:string,code?:string}|undefined
      if([failure?.error,failure?.code].includes('secret_detected'))throw Error(t('memory_secret'))
      throw explain(e,t)
    }
  }
  const write:Write=async(method,path,body)=>{
    setBusy(true)
    try{
      const result=await call(method,path,body)
      const failed=result.results?.filter((r:Result)=>!r.ok||r.unsupported_scopes?.length)
      setWarning(failed?.length?t('memory_syncIncomplete')+' · '+failed.map((r:Result)=>names[r.app]).join(', '):'')
      setMode(undefined)
      reload()
    }finally{setBusy(false)}
  }
  const download=(format:'json'|'markdown')=>async()=>{
    const data=await call('GET','/export'+query+'&format='+format)
    const file=data instanceof Blob?data:new Blob([JSON.stringify(data,null,2)],{type:'application/json'})
    const link=document.createElement('a')
    link.download='memory-'+scope+(format==='json'?'.json':'.md')
    link.href=URL.createObjectURL(file)
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
  }

  if(!snapshot)return error?<><p role="alert">{error}</p>
    <button className="btn btn-secondary" onClick={reload}>{t('retry')}</button></>:<p role="status">{t('loading')}</p>
  const editable=!company||snapshot.can_edit_global===true
  const auto=company?'global_auto_learn':'auto_learn'
  return <>
    <p>{t(!company?'memory_private':editable?'memory_shared':'memory_readOnly')}</p>
    {warning&&<p role="alert">{warning}</p>}
    {editable&&mode?<Editor {...{t,scope,mode,busy,write}} cancel={()=>setMode(undefined)}
      preview={async body=>(await call('POST','/import/preview',body)).entries}/>:<>
      {editable&&<>
        <div className="memory-controls">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={()=>setMode('add')}>{t('memory_add')}</button>
          <label>{t('memory_auto')}<input type="checkbox" checked={snapshot[auto]} disabled={busy}
            onChange={e=>void write('PUT','/settings',{[auto]:e.target.checked}).catch(e=>setWarning(e.message))}/></label>
        </div>
        <details>
          <summary>{t('memory_manage')}</summary>
          <div className="action-group">
            <button className="btn btn-secondary" disabled={busy} onClick={()=>setMode('import')}>{t('memory_import')}</button>
            <ActionButton action={download('json')} done={t('exported')}>{t('exportJson')}</ActionButton>
            <ActionButton action={download('markdown')} done={t('exported')}>{t('memory_markdown')}</ActionButton>
            <button className="btn btn-danger" disabled={busy} onClick={()=>setMode('clear')}>{t('memory_clear')}</button>
          </div>
        </details>
      </>}
      {peers?<SyncTable {...{peers,t,lang,busy,write}}/>:peers===null?
        <button className="btn btn-ghost" onClick={reload}>{t('memory_sync')} · {t('retry')}</button>:
        <p role="status">{t('memory_sync')} · {t('loading')}</p>}
      {!snapshot.entries.length&&<p>{t('memory_empty')}</p>}
      {snapshot.entries.map(entry=>{
        const path='/'+encodeURIComponent(entry.id)
        return <article key={entry.id}>
          <small>{t('memory_'+entry.category)}</small>
          {entry.required&&<span className="pill pill-info">{t('memory_required')}</span>}
          {entry.pinned&&<span className="pill pill-neutral">{t('memory_pinned')}</span>}
          {entry.status==='suggested'&&<span className="pill pill-warning">{t('memory_suggested')}</span>}
          <p>{entry.content}</p>
          {editable&&<div className="action-group">
            {company&&entry.status==='suggested'&&<ActionButton disabled={busy} className="btn-primary"
              action={()=>write('POST','/global/approve',{ids:[entry.id]})}>{t('approve')}</ActionButton>}
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>setMode(entry)}>{t('memory_edit')}</button>
            <ActionButton disabled={busy} key={String(entry.pinned)} action={()=>write('POST',path+'/pin'+query,{pinned:!entry.pinned})}>
              {t(entry.pinned?'memory_unpin':'memory_pin')}</ActionButton>
            <ActionButton disabled={busy} className="btn-danger" action={()=>write('DELETE',path+query,{})}>{t('memory_delete')}</ActionButton>
          </div>}
        </article>
      })}
    </>}
  </>
}

function Editor({t,scope,mode,busy,write,cancel,preview}:{
  t:Translate,scope:Scope,mode:Mode,busy:boolean,write:Write,cancel:()=>void,preview:(body:object)=>Promise<Entry[]>
}){
  const [entries,setEntries]=useState<Entry[]>()
  const company=scope==='global'
  const entry=typeof mode==='object'?mode:undefined
  async function save(form:HTMLFormElement){
    if(!form.reportValidity())throw Error(t('invalid'))
    const fields=new FormData(form)
    if(mode==='clear')return write('POST','/clear',{scope,confirm:fields.get('confirm'),disable_auto_learn:fields.has('disable')})
    if(mode==='import'){
      if(entries){
        const selected=entries.filter((_,i)=>fields.has(String(i)))
        if(!selected.length)throw Error(t('selectFirst'))
        return write('POST','/import/commit',{scope,entries:selected})
      }
      const text=String(fields.get('text')).trim()
      let body:object={scope,text}
      if(/^[{\[]/.test(text)){
        try{
          const value=JSON.parse(text)
          body={scope,entries:Array.isArray(value)?value:value.entries}
        }catch{throw Error(t('memory_badJson'))}
      }
      setEntries(await preview(body))
      return
    }
    const data={category:fields.get('category'),content:String(fields.get('content')).trim(),
      ...(company?{required:fields.has('required')}:{})}
    if(entry)return write('PATCH','/'+encodeURIComponent(entry.id)+'?scope='+scope,data)
    return write('POST','/learn',{scope,...data})
  }
  const label=mode==='import'&&!entries?'memory_preview':mode==='clear'?'memory_clear':mode==='add'?'memory_add':'memory_save'
  return <form onInput={e=>kit().setFormDirty(e.currentTarget,'dirty')} onSubmit={e=>submitForm(e,save,{track:true})}>
    <fieldset disabled={busy}>
      {mode==='clear'?<>
        <p>{t(company?'memory_clearCompany':'memory_clearPersonal')}</p>
        <label>{t('memory_confirm')}<input autoFocus name="confirm" required pattern="CLEAR" autoComplete="off"/></label>
        <label>{t('memory_disable')}<input type="checkbox" name="disable"/></label>
      </>:mode==='import'?entries?<>
        <strong>{t('memory_preview')}</strong>
        {!entries.length&&<p>{t('memory_empty')}</p>}
        {entries.map((item,i)=><label key={i}>{item.content}<input type="checkbox" name={String(i)} defaultChecked/></label>)}
      </>:<label>{t('memory_paste')}<textarea autoFocus name="text" rows={6} required/></label>:<>
        <label>{t('memory_content')}<textarea autoFocus name="content" rows={3} maxLength={4096} required defaultValue={entry?.content}/></label>
        <label>{t('memory_category')}<select name="category" defaultValue={entry?.category??(company?'convention':'preference')}>
          {categories.map(value=><option key={value} value={value}>{t('memory_'+value)}</option>)}
        </select></label>
        {company&&<label>{t('memory_required')}<input name="required" type="checkbox" defaultChecked={entry?.required}/></label>}
      </>}
      <div className="form-actions">
        <SubmitButton key={label} className={mode==='clear'?'btn-danger-confirm':'btn-primary'} disabled={entries?.length===0}>{t(label)}</SubmitButton>
        <button className="btn btn-secondary" type="button" onClick={cancel}>{t('cancel')}</button>
        <span className="form-status" role="status"/>
      </div>
    </fieldset>
  </form>
}

function SyncTable({t,lang,peers,write,busy}:{t:Translate,lang:string,peers:Peer[],write:Write,busy:boolean}){
  const pending=peers.filter(p=>p.pending_clears.personal||p.pending_clears.global)
  const sync=(peer:string)=>()=>write('POST','/sync',{peer})
  const locale=lang==='es'?'es-ES':'en-US'
  const count=(n:number,epoch:number)=><>{n.toLocaleString(locale)}<br/><small>{t('memory_epoch')} {epoch.toLocaleString(locale)}</small></>
  return <details>
    <summary>{t('memory_sync')}{pending.length>0&&<span className="pill pill-warning">
      {t('memory_pending')} · {pending.map(p=>names[p.app]).join(', ')}</span>}</summary>
    <div className="table-wrap" role="region" aria-label={t('memory_sync')} tabIndex={0}>
      <table aria-label={t('memory_sync')}>
        <thead><tr>{['memory_app','memory_last','memory_user','memory_global','memory_pending','action'].map(key=>
          <th scope="col" key={key}>{t(key)}</th>)}</tr></thead>
        <tbody>{peers.map(p=><tr key={p.app}>
          <th scope="row">{names[p.app]}<br/><small>{t(p.connected?'memory_connected':'memory_disconnected')}</small></th>
          <td>{p.last_sync_at?new Date(p.last_sync_at).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'}):'-'}</td>
          <td>{count(p.personal_count,p.personal_clear_epoch)}</td>
          <td>{count(p.global_count,p.global_clear_epoch)}</td>
          <td>{[p.pending_clears.personal&&t('memory_user'),p.pending_clears.global&&t('memory_global')].filter(Boolean).join(', ')||'-'}</td>
          <td><ActionButton title={t('memory_syncNow')+' · '+names[p.app]} disabled={busy||!p.connected}
            action={sync(p.app)}>{t('memory_syncNow')}</ActionButton></td>
        </tr>)}</tbody>
      </table>
    </div>
    <ActionButton disabled={busy||!peers.some(p=>p.connected)} action={sync('all')}>{t('memory_syncAll')}</ActionButton>
  </details>
}
