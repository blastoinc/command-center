import {useEffect,useRef,useState,type ReactNode} from 'react'
import {ActionButton,SubmitButton,explain,kit,mayLeave,submitForm,type Translate} from './ui'
import './memory.css'

const base='/context/system'
const categories=['background','interest','preference','convention','project_learning','goal']
const names={core:'Core',vibe:'Vibe',bots:'Bots',pulse:'Pulse'}
type Scope='user'|'global'
type Entry={id:string,category:string,content:string,pinned:boolean,active:boolean,source_service:string,
  required?:boolean,status?:string,updated_by?:string}
type Snapshot={entries:Entry[],auto_learn:boolean,global_auto_learn:boolean,can_edit_global:boolean,
  multi_user:boolean,has_global:boolean,peers?:Record<string,string>,peer_auth?:Record<string,boolean>}
type Peer={app:keyof typeof names,connected:boolean,last_sync_at:string|null,personal_count:number,global_count:number,
  personal_clear_epoch:number,global_clear_epoch:number,pending_clears:{personal:boolean,global:boolean}}
type Result={app:Peer['app'],ok:boolean,unsupported_scopes?:string[]}
type Props={t:Translate,lang:string,request:(method:string,path:string,body?:unknown)=>Promise<any>}
type Write=(method:string,path:string,body:object)=>Promise<void>
type Actions={t:Translate,busy:boolean,write:Write}
type Mode='clear'|'import'|Entry
const entryPath=(entry:Entry)=>'/'+encodeURIComponent(entry.id)
const countLabel=(t:Translate,key:string,n:number)=>t('memory_'+key+(n===1?'One':'')).replace('{n}',String(n))
const failed=(result:Result)=>!result.ok||Boolean(result.unsupported_scopes?.length)

function CategoryOptions({t}:{t:Translate}){
  return categories.map(value=><option key={value} value={value}>{t('memory_'+value)}</option>)
}

function message(error:unknown,t:Translate){
  if(error instanceof TypeError)return explain(error,t).message
  const failure=error as {error?:string,code?:string,status?:number,message?:string}|undefined
  if(failure?.status===403||failure?.error==='forbidden')return t('memory_readOnly')
  if([failure?.error,failure?.code].includes('secret_detected'))return t('memory_secret')
  if(failure?.status===413)return t('memory_tooLarge')
  return failure?.message||explain(error,t).message
}

export function Memory({close,...props}:Props&{close:()=>void}){
  const {t}=props
  const [scope,setScope]=useState<Scope>('user')
  return <aside className="memory" aria-label={t('memory')} onKeyDown={e=>{
    if(e.key==='Escape'&&!e.nativeEvent.isComposing&&!(e.target instanceof HTMLSelectElement))close()
  }}>
    <button type="button" autoFocus className="btn btn-ghost" onClick={close}>{t('close')}</button>
    <h2>{t('memory')}</h2>
    <MemoryScope key={scope} {...props} scope={scope} select={setScope}/>
  </aside>
}

function MemoryScope({scope,select,t,lang,request}:Props&{scope:Scope,select:(s:Scope)=>void}){
  const [snapshot,setSnapshot]=useState<Snapshot>()
  const [peers,setPeers]=useState<Peer[]|null>()
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [results,setResults]=useState<Result[]>([])
  const [busy,setBusy]=useState(false)
  const [mode,setMode]=useState<Mode>()
  const [editing,setEditing]=useState<Entry>()
  const [revision,setRevision]=useState(0)
  const [advanced,setAdvanced]=useState(false)
  const [search,setSearch]=useState('')
  const [category,setCategory]=useState('')
  const [source,setSource]=useState('')
  const [grouped,setGrouped]=useState(false)
  const [forgotten,setForgotten]=useState(false)
  const [exportScope,setExportScope]=useState<string>(scope)
  const [exportForgotten,setExportForgotten]=useState(false)
  const disclosure=useRef<HTMLElement>(null)
  useEffect(()=>{
    if(advanced)disclosure.current?.scrollIntoView?.({block:'nearest'})
  },[advanced])
  const reload=()=>setRevision(n=>n+1)
  const company=scope==='global'
  const query='?scope='+scope
  const listQuery=query+(advanced&&forgotten?'&include_forgotten=true':'')
  useEffect(()=>{
    let closed=false
    setError('')
    request('GET',base+listQuery).then(data=>{
      if(!closed)setSnapshot(data)
    }).catch(e=>{if(!closed){setSnapshot(undefined);setError(message(e,t))}})
    request('GET',base+'/sync-status').then(data=>{
      if(!closed)setPeers(data.peers)
    }).catch(()=>{if(!closed)setPeers(null)})
    return ()=>{closed=true}
  },[listQuery,revision,request,t])

  async function call(method:string,path:string,body?:object){
    try{return await request(method,base+path,body)}
    catch(e){
      const failure=e as {status?:number,error?:string,message?:string}|undefined
      if(path==='/import/commit'&&(failure?.status===404||failure?.error==='not_found')){
        throw Object.assign(Error(t('memory_expired')),{expired:true})
      }
      if(path==='/import/preview'&&failure?.status===400&&!failure.message)throw Error(t('memory_invalidFile'))
      throw Error(message(e,t))
    }
  }
  const write:Write=async(method,path,body)=>{
    setBusy(true)
    try{
      const result=await call(method,path,body)
      const imported=path==='/import/commit'
      if(path==='/clear')setEditing(undefined)
      setResults(result.results??(imported?result.peers:[])??[])
      if(imported){
        setNotice([countLabel(t,'imported',result.imported_count),
          result.merged_count&&countLabel(t,'merged',result.merged_count),
          result.skipped_count&&countLabel(t,'skipped',result.skipped_count)].filter(Boolean).join(' · '))
      }else setNotice(path==='/clear'?countLabel(t,'cleared',result.cleared_count):'')
      setMode(undefined)
      reload()
    }finally{setBusy(false)}
  }
  const download=(format:'json'|'markdown')=>async()=>{
    const data=await call('GET','/export?scope='+exportScope+'&format='+format+(exportForgotten?'&include_forgotten=true':''))
    const file=data instanceof Blob?data:new Blob([JSON.stringify(data,null,2)],{type:'application/json'})
    const link=document.createElement('a')
    link.download='memory-'+exportScope+(format==='json'?'.json':'.md')
    link.href=URL.createObjectURL(file)
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
  }

  if(!snapshot)return error?<><p role="alert">{error}</p>
    <button className="btn btn-secondary" onClick={reload}>{t('retry')}</button></>:<p role="status">{t('loading')}</p>
  const admin=snapshot.can_edit_global===true
  const tabs=company||snapshot.multi_user||snapshot.has_global
  const editable=!company||admin
  const active=snapshot.entries.filter(e=>e.active!==false)
  const saved=active.filter(e=>e.status!=='suggested')
  const suggestions=active.filter(e=>e.status==='suggested')
  const large=saved.length>8
  const searchBox=<input type="search" aria-label={t('memory_search')} placeholder={t('memory_search')} value={search}
    onChange={e=>setSearch(e.target.value)}/>
  const matches=(entry:Entry)=>(!advanced||((!category||entry.category===category)&&(!source||entry.source_service===source)))&&
    ((!large&&!advanced)||entry.content.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const visible=saved.filter(matches).sort((a,b)=>Number(b.pinned)-Number(a.pinned))
  const auto=company?'global_auto_learn':'auto_learn'
  const toggle=<label>{t(company?'memory_companyAuto':'memory_auto')}
    <input type="checkbox" role="switch" checked={snapshot[auto]} disabled={busy}
      onChange={e=>void write('PUT','/settings',{[auto]:e.target.checked}).catch(e=>setError(e.message))}/></label>
  const clearLabel=t(company?'memory_clearGlobal':'memory_clear')
  const cancel=()=>setMode(undefined)
  const failures=results.filter(failed)

  function row(entry:Entry){
    const path=entryPath(entry)
    const suggested=entry.status==='suggested'
    const inactive=entry.active===false
    return <article key={entry.id}>
      {editing?.id===entry.id&&editable?<form onInput={e=>kit().setFormDirty(e.currentTarget,'dirty')}
        onSubmit={e=>submitForm(e,async form=>{
          const fields=new FormData(form)
          await write('PATCH',path+query,{content:String(fields.get('content')).trim(),category:fields.get('category')})
          setEditing(undefined)
        },{track:true})}>
        <label>{t('memory_content')}<textarea name="content" rows={3} maxLength={4096} required autoFocus disabled={busy}
          value={editing.content} onChange={e=>setEditing({...editing,content:e.target.value})}/></label>
        <label>{t('memory_category')}<select name="category" disabled={busy} value={editing.category}
          onChange={e=>setEditing({...editing,category:e.target.value})}><CategoryOptions t={t}/></select></label>
        <div className="form-actions">
          <SubmitButton disabled={busy||!editing.content.trim()}>{t('memory_save')}</SubmitButton>
          <button className="btn btn-secondary" type="button" disabled={busy} onClick={()=>setEditing(undefined)}>{t('cancel')}</button>
          <span className="form-status" role="status"/>
        </div>
      </form>:<>
        <div className="memory-text">
          <p>{entry.content}</p>
          {advanced&&<small>{t('memory_'+entry.category)} · {entry.source_service}
            {company&&admin&&entry.updated_by&&<> · {t('memory_updatedBy')} {entry.updated_by}</>}</small>}
        </div>
        {editable&&<div className="action-group">
          {inactive?<ActionButton disabled={busy} action={()=>write('PATCH',path+query,{active:true})}>{t('memory_restore')}</ActionButton>:<>
            {suggested?<ActionButton disabled={busy} className="btn-primary"
              action={()=>write('POST','/global/approve',{ids:[entry.id]})}>{t('approve')}</ActionButton>:<>
              {advanced&&<>
                {company&&<label>{t('memory_required')}<input name="required" type="checkbox" checked={entry.required===true}
                  disabled={busy} onChange={e=>void write('PATCH',path+query,{required:e.target.checked}).catch(e=>setError(e.message))}/></label>}
                <ActionButton disabled={busy} key={String(entry.pinned)} action={()=>write('POST',path+'/pin'+query,{pinned:!entry.pinned})}>
                  {t(entry.pinned?'memory_unpin':'memory_pin')}</ActionButton>
              </>}
              <button type="button" className="btn btn-ghost" disabled={busy||Boolean(editing)} onClick={()=>setEditing(entry)}>{t('memory_edit')}</button>
            </>}
            <button type="button" className="btn btn-ghost memory-danger" disabled={busy} onClick={()=>setMode(entry)}>
              {t(suggested?'memory_discard':'memory_delete')}</button>
          </>}
        </div>}
      </>}
    </article>
  }
  const memories=<section aria-label={t('memory_saved')}>
    {!visible.length?<p className="memory-empty">{t(saved.length?'memory_noMatches':'memory_empty')}</p>:
      advanced&&grouped?categories.map(key=>{
        const entries=visible.filter(entry=>entry.category===key)
        return entries.length>0&&<section key={key}><h3>{t('memory_'+key)}</h3>{entries.map(row)}</section>
      }):visible.map(row)}
    {editable&&<footer className="action-group">
      <button className="btn btn-secondary" disabled={busy} onClick={()=>setMode('import')}>{t('memory_import')}</button>
      <button className="btn btn-danger" disabled={busy||!active.length} onClick={()=>setMode('clear')}>{clearLabel}</button>
    </footer>}
  </section>

  return <>
    <p className="memory-subtitle">{t(tabs?'memory_shared':'memory_private')}</p>
    {tabs&&<nav aria-label={t('scope')}>
      {(['user','global'] as const).map(value=>
        <button type="button" key={value} className="btn btn-secondary" aria-pressed={value===scope} disabled={busy}
          onClick={()=>{if(scope!==value&&mayLeave(t))select(value)}}>{t('memory_'+value)}</button>)}
    </nav>}
    {!editable&&<p>{t('memory_readOnly')}</p>}
    {!company&&toggle}
    {editable&&<form className="memory-add" onSubmit={e=>submitForm(e,async form=>{
      const content=String(new FormData(form).get('content')).trim()
      if(!content)throw Error(t('invalid'))
      await write('POST','/learn',{scope,explicit:true,category:company?'convention':'preference',content})
      form.reset()
    })}>
      <input type="text" name="content" maxLength={4096} required disabled={busy} placeholder={t('memory_placeholder')}
        aria-label={t('memory_content')}/>
      <SubmitButton disabled={busy}>{t('memory_add')}</SubmitButton>
    </form>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {failures.length>0&&<p role="alert">{t('memory_syncIncomplete')} · {failures.map(r=>names[r.app]).join(', ')}</p>}
    {large&&searchBox}
    {!advanced&&memories}
    <details open={advanced} onToggle={e=>setAdvanced(e.currentTarget.open)}>
      <summary ref={disclosure}>{t('memory_advanced')}</summary>
      {company&&admin&&toggle}
      {!large&&searchBox}
      <div className="memory-grid">
        <label>{t('memory_category')}<select value={category} onChange={e=>setCategory(e.target.value)}>
          <option value="">{t('memory_allCategories')}</option><CategoryOptions t={t}/>
        </select></label>
        <label>{t('memory_sourceApp')}<select value={source} onChange={e=>setSource(e.target.value)}>
          <option value="">{t('memory_allApps')}</option>
          {[...new Set([...snapshot.entries.map(entry=>entry.source_service),source])].filter(Boolean).map(app=>
            <option key={app} value={app}>{names[app as Peer['app']]??app}</option>)}
        </select></label>
      </div>
      <label>{t('memory_group')}<input type="checkbox" checked={grouped} onChange={e=>setGrouped(e.target.checked)}/></label>
      <label>{t('memory_showForgotten')}<input type="checkbox" checked={forgotten} onChange={e=>setForgotten(e.target.checked)}/></label>
      {advanced&&memories}
      {forgotten&&<section>
        <h3>{t('memory_forgotten')}</h3>
        {snapshot.entries.filter(e=>e.active===false&&matches(e)).map(row)}
      </section>}
      {company&&admin&&suggestions.length>0&&<section>
        <h3>{t('memory_suggested')}</h3>
        {suggestions.map(row)}
      </section>}
      <h3>{t('memory_export')}</h3>
      <label>{t('scope')}<select value={exportScope} onChange={e=>setExportScope(e.target.value)}>
        <option value={scope}>{t('memory_'+scope)}</option>
        <option value="all">{t('memory_allScopes')}</option>
      </select></label>
      <label>{t('memory_exportForgotten')}<input type="checkbox" name="export-forgotten" checked={exportForgotten}
        onChange={e=>setExportForgotten(e.target.checked)}/></label>
      <div className="action-group">
        <ActionButton action={download('json')} done={t('exported')}>{t('exportJson')}</ActionButton>
        <ActionButton action={download('markdown')} done={t('exported')}>{t('memory_markdown')}</ActionButton>
      </div>
      {peers?<SyncTable {...{peers,t,lang,busy,write,results}}/>:peers===null?
        <button className="btn btn-ghost" onClick={reload}>{t('memory_sync')} · {t('retry')}</button>:
        <p role="status">{t('memory_sync')} · {t('loading')}</p>}
      {admin&&<PeerSettings {...{t,busy,write,snapshot}}/>}
    </details>
    {editable&&mode&&<Dialog title={mode==='import'?t('memory_importTitle'):mode==='clear'?clearLabel:t('memory_delete')} busy={busy} cancel={cancel}>
      {mode==='import'?<Importer {...{t,busy,write,scope,admin,cancel}} preview={body=>call('POST','/import/preview',body)}/>:
        <form onSubmit={e=>submitForm(e,form=>mode==='clear'?
          write('POST','/clear',{scope,confirm:'CLEAR',disable_auto_learn:new FormData(form).has('disable')}):
          write('DELETE',entryPath(mode)+query,{}))}>
          {mode==='clear'?<>
            <p>{countLabel(t,company?'clearCompany':'clearPersonal',active.length)}</p>
            <label>{t('memory_disable')}<input type="checkbox" name="disable" disabled={busy}/></label>
          </>:<><p>{t(company?'memory_deleteCompany':'memory_deletePersonal')}</p><blockquote>{mode.content}</blockquote></>}
          <div className="form-actions">
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={cancel}>{t('cancel')}</button>
            <SubmitButton disabled={busy} className="btn-danger-confirm">{mode==='clear'?clearLabel:t('memory_delete')}</SubmitButton>
          </div>
        </form>}
    </Dialog>}
  </>
}

function Dialog({title,cancel,busy,children}:{title:string,cancel:()=>void,busy:boolean,children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const element=dialog.current!
    element.showModal()
    return ()=>element.close()
  },[])
  return <dialog ref={dialog} aria-labelledby="memory-dialog-title" onKeyDown={e=>e.stopPropagation()}
    onCancel={e=>{e.preventDefault();if(!busy)cancel()}}>
    <h2 id="memory-dialog-title">{title}</h2>
    {children}
  </dialog>
}

const formats=['auto','chatgpt_export','chatgpt_memory','claude','cursor','blasto','text','markdown','json']
type Candidate={index:number,category:string,content:string,selected:boolean,note?:string,
  status:'new'|'duplicate'|'forgotten_before'|'secret_removed'|'dropped_secret'}
type Preview={scope:Scope,preview_id:string,items:Candidate[],counts:Record<string,number>,format_detected:string}

function Importer({t,scope,admin,preview,write,cancel,busy}:Actions&{
  scope:Scope,admin:boolean,preview:(body:object)=>Promise<Preview>,cancel:()=>void
}){
  const [target,setTarget]=useState(scope)
  const [format,setFormat]=useState('auto')
  const [file,setFile]=useState<File>()
  const [review,setReview]=useState<Preview>()
  const [selected,setSelected]=useState<number[]>([])
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const locked=busy||loading
  const counts=useRef<HTMLParagraphElement>(null)
  useEffect(()=>{if(review)counts.current?.focus()},[review])
  async function submit(form:HTMLFormElement){
    if(locked)return
    setError('')
    setLoading(true)
    try{
      const fields=new FormData(form)
      if(review){
        const items=review.items.filter(item=>selected.includes(item.index)&&item.status!=='dropped_secret')
          .map(({index})=>({index,content:String(fields.get('content-'+index)).trim(),category:fields.get('category-'+index)}))
        if(!items.length||items.some(item=>!item.content))throw Error(t('invalid'))
        await write('POST','/import/commit',{scope:target,preview_id:review.preview_id,items})
        return
      }
      const text=String(fields.get('text')??'')
      if(!file&&!text.trim())throw Error(t('memory_missingInput'))
      const upload=new FormData()
      if(file){
        upload.set('file',file)
        upload.set('scope',target)
        upload.set('format',format)
      }
      const data=await preview(file?upload:{scope:target,format,text})
      setSelected(data.items.filter(item=>item.selected&&item.status!=='dropped_secret').map(item=>item.index))
      setReview(data)
      setFile(undefined)
    }catch(e){
      if((e as {expired?:boolean}).expired)setReview(undefined)
      setError((e as Error).message)
    }finally{setLoading(false)}
  }
  function candidate(item:Candidate){
    const {index,status,note}=item
    const dropped=status==='dropped_secret'
    const checked=selected.includes(index)
    return <fieldset key={index} className="memory-candidate" disabled={dropped}>
      <label><span>{t('memory_item').replace('{n}',String(index+1))}
        <span className={'pill '+(status==='new'?'pill-success':dropped?'pill-danger':'pill-warning')}>{t('memory_'+status)}</span>
      </span><input type="checkbox" checked={checked} onChange={()=>setSelected(checked?selected.filter(n=>n!==index):[...selected,index])}/></label>
      {status==='forgotten_before'&&<small>{t(target==='global'?'memory_adminForgot':'memory_youForgot')}</small>}
      {note==='personal_copy'&&<small>{t('memory_personalCopy')}</small>}
      <label>{t('memory_content')}<textarea rows={2} maxLength={500} required={checked} name={'content-'+index} defaultValue={item.content}/></label>
      <label>{t('memory_category')}<select name={'category-'+index} defaultValue={item.category}><CategoryOptions t={t}/></select></label>
    </fieldset>
  }
  return <form onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}}>
    <fieldset className="memory-import" disabled={locked}>
      <p>{t(target==='global'?'memory_targetCompany':'memory_targetPersonal')}</p>
      {review?<>
        <p role="status" tabIndex={-1} ref={counts}>{t('memory_format_'+review.format_detected)} · {countLabel(t,'found',review.items.length)}
          {['new','duplicate','forgotten_before','secret_removed','dropped_secret'].filter(key=>review.counts[key]>0)
            .map(key=><span key={key}> · {t('memory_'+key)} ({review.counts[key]})</span>)}
          {review.counts.skipped>0&&<> · {countLabel(t,'skipped',review.counts.skipped)}</>}</p>
        {categories.map(key=>{
          const items=review.items.filter(item=>item.category===key)
          return items.length>0&&<section key={key}><h3>{t('memory_'+key)}</h3>{items.map(candidate)}</section>
        })}
      </>:<>
        {admin&&<label>{t('scope')}<select name="scope" value={target} onChange={e=>setTarget(e.target.value as Scope)}>
          <option value="user">{t('memory_user')}</option>
          <option value="global">{t('memory_global')}</option>
        </select></label>}
        <label>{t('memory_format')}<select name="format" value={format} onChange={e=>setFormat(e.target.value)}>
          {formats.map(value=><option key={value} value={value}>{t('memory_format_'+value)}</option>)}
        </select></label>
        <small>{t('memory_hint_'+format)}</small>
        <label>{t('memory_paste')}<textarea rows={5} name="text" disabled={Boolean(file)}/></label>
        <div className="memory-drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{
          e.preventDefault()
          if(!locked&&e.dataTransfer.files.length)setFile(e.dataTransfer.files[0])
        }}>
          {file?<>{file.name} <button type="button" className="btn btn-secondary" onClick={()=>setFile(undefined)}>{t('memory_removeFile')}</button></>:
            <label>{t('memory_file')}<input type="file" accept=".zip,.json,.md,.txt,.cursorrules,.mdc" onChange={e=>setFile(e.target.files?.[0])}/></label>}
        </div>
      </>}
      {error&&<p role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="btn btn-secondary" onClick={cancel}>{t('cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={Boolean(review)&&!selected.length}>
          {locked?t('loading'):review?countLabel(t,'importCount',selected.length):t('memory_preview')}</button>
      </div>
    </fieldset>
  </form>
}

function SyncTable({t,lang,peers,write,busy,results}:Actions&{lang:string,peers:Peer[],results:Result[]}){
  const pending=peers.filter(p=>p.pending_clears.personal||p.pending_clears.global)
  const sync=(peer:string)=>()=>write('POST','/sync',{peer})
  const locale=lang==='es'?'es-ES':'en-US'
  const count=(n:number,epoch:number)=><>{n.toLocaleString(locale)}<br/><small>{t('memory_epoch')} {epoch.toLocaleString(locale)}</small></>
  return <section>
    <h3>{t('memory_sync')}{pending.length>0&&<span className="pill pill-warning">
      {t('memory_pending')} · {pending.map(p=>names[p.app]).join(', ')}</span>}</h3>
    <div className="table-wrap" role="region" aria-label={t('memory_sync')} tabIndex={0}>
      <table aria-label={t('memory_sync')}>
        <thead><tr>{['memory_app','memory_last','memory_user','memory_global','memory_pending','action'].map(key=>
          <th scope="col" key={key}>{t(key)}</th>)}</tr></thead>
        <tbody>{peers.map(p=>{
          const result=results.find(r=>r.app===p.app)
          return <tr key={p.app}>
            <th scope="row">{names[p.app]}<br/><small>{t(p.connected?'memory_connected':'memory_disconnected')}</small></th>
            <td>{p.last_sync_at?new Date(p.last_sync_at).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'}):'-'}
              {result&&<p>{t(failed(result)?'memory_syncIncomplete':'memory_synced')}</p>}</td>
            <td>{count(p.personal_count,p.personal_clear_epoch)}</td>
            <td>{count(p.global_count,p.global_clear_epoch)}</td>
            <td>{[p.pending_clears.personal&&t('memory_user'),p.pending_clears.global&&t('memory_global')].filter(Boolean).join(', ')||'-'}</td>
            <td><ActionButton title={t('memory_syncNow')+' · '+names[p.app]} disabled={busy||!p.connected}
              action={sync(p.app)}>{t('memory_syncNow')}</ActionButton></td>
          </tr>
        })}</tbody>
      </table>
    </div>
    <ActionButton disabled={busy||!peers.some(p=>p.connected)} action={sync('all')}>{t('memory_syncAll')}</ActionButton>
  </section>
}

function PeerSettings({t,busy,write,snapshot}:Actions&{snapshot:Snapshot}){
  const apps=Object.keys(names) as Peer['app'][]
  async function save(form:HTMLFormElement){
    if(!form.reportValidity())throw Error(t('invalid'))
    const fields=new FormData(form)
    const peers:Record<string,string>={}
    const peer_tokens:Record<string,string>={}
    for(const app of apps){
      const url=app+'_url'
      const token=app+'_token'
      const address=String(fields.get(url)).trim()
      if(address!==(snapshot.peers?.[url]??''))peers[url]=address
      const input=form.querySelector<HTMLInputElement>('#memory-'+app)!
      if(fields.has('remove-'+app))peer_tokens[token]=''
      else if(input.value)peer_tokens[token]=input.value
    }
    await write('PUT','/settings',{peers,peer_tokens})
    form.querySelectorAll<HTMLInputElement>('input[type=password]').forEach(input=>{input.value=''})
  }
  return <form onInput={e=>kit().setFormDirty(e.currentTarget,'dirty')} onSubmit={e=>submitForm(e,save,{track:true})}>
    <h3>{t('memory_peers')}</h3>
    <small>{t('memory_tokenHint')}</small>
    {apps.map(app=><fieldset key={app} disabled={busy}>
      <legend>{names[app]}</legend>
      <div className="memory-grid">
        <label>{t('memory_url')}<input type="url" name={app+'_url'} defaultValue={snapshot.peers?.[app+'_url']}/></label>
        <label>{t('memory_token')}<input type="password" id={'memory-'+app} autoComplete="new-password"/></label>
      </div>
      {snapshot.peer_auth?.[app]&&<label>{t('memory_removeToken')}<input type="checkbox" name={'remove-'+app}/></label>}
    </fieldset>)}
    <div className="form-actions">
      <SubmitButton disabled={busy}>{t('memory_savePeers')}</SubmitButton>
      <span className="form-status" role="status"/>
    </div>
  </form>
}
