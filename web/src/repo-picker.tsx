import {useEffect,useId,useMemo,useRef,useState,type KeyboardEvent} from 'react'
import {ActionButton} from './ui'
import './repo-picker.css'

type Translate=(key:string)=>string
type Request=(method:string,path:string,body?:unknown)=>Promise<any>
type Repo={full_name:string,private:boolean,html_url:string}
const repoPattern='[a-zA-Z0-9_.\\-]{1,100}/[a-zA-Z0-9_.\\-]{1,100}'
const namePattern=/^[a-zA-Z0-9_.\-]{1,100}$/

function listed(value:unknown):Repo[]|undefined{
  if(!Array.isArray(value))return
  const repos:Repo[]=[]
  for(const item of value){
    if(!item||typeof item!=='object')return
    const repo=item as Repo
    if(typeof repo.full_name!=='string'||typeof repo.private!=='boolean'||typeof repo.html_url!=='string')return
    if(!new RegExp('^'+repoPattern+'$').test(repo.full_name))return
    repos.push({full_name:repo.full_name,private:repo.private,html_url:repo.html_url})
  }
  return repos
}

function createdName(value:unknown){
  if(!value||typeof value!=='object')return
  const data=value as {full_name?:unknown,repo?:{full_name?:unknown}}
  const name=typeof data.full_name==='string'?data.full_name:
    data.repo&&typeof data.repo.full_name==='string'?data.repo.full_name:''
  return new RegExp('^'+repoPattern+'$').test(name)?name:undefined
}

export function RepoPicker({t,request,value,onChange,name='target_repo'}:{
  t:Translate,request:Request,value?:string,onChange?:(value:string)=>void,name?:string
}){
  const listId=useId()
  const box=useRef<HTMLDivElement>(null)
  const [repos,setRepos]=useState<Repo[]>()
  const [manual,setManual]=useState(false)
  const [query,setQuery]=useState(value??'')
  const [selected,setSelected]=useState(value??'')
  const [open,setOpen]=useState(false)
  const [active,setActive]=useState(0)
  const [creating,setCreating]=useState(false)
  const [repoName,setRepoName]=useState('')
  const [org,setOrg]=useState('')
  const [priv,setPriv]=useState(true)
  useEffect(()=>{
    let closed=false
    request('GET','/github/repos').then(data=>{
      if(closed)return
      const next=listed(data)
      if(!next){setManual(true);return}
      setRepos(next)
    }).catch(()=>{if(!closed)setManual(true)})
    return ()=>{closed=true}
  },[request])
  useEffect(()=>{
    if(value===undefined)return
    setSelected(value)
    setQuery(value)
  },[value])
  useEffect(()=>{
    const close=(event:MouseEvent)=>{
      if(!box.current?.contains(event.target as Node))setOpen(false)
    }
    document.addEventListener('mousedown',close)
    return ()=>document.removeEventListener('mousedown',close)
  },[])
  const matches=useMemo(()=>{
    const needle=query.trim().toLowerCase()
    return (repos??[]).filter(repo=>!needle||repo.full_name.toLowerCase().includes(needle))
  },[query,repos])
  function choose(next:string){
    setSelected(next)
    setQuery(next)
    setOpen(false)
    setCreating(false)
    onChange?.(next)
  }
  function typed(next:string){
    const match=(repos??[]).find(repo=>repo.full_name===next.trim())
    setQuery(next)
    setSelected(match?.full_name??'')
    setOpen(true)
    setActive(0)
    onChange?.(match?.full_name??'')
  }
  function keys(event:KeyboardEvent<HTMLInputElement>){
    if(event.key==='ArrowDown'){
      event.preventDefault();setOpen(true);setActive(index=>Math.min(index+1,Math.max(matches.length-1,0)))
    }else if(event.key==='ArrowUp'){
      event.preventDefault();setActive(index=>Math.max(index-1,0))
    }else if(event.key==='Enter'&&open&&matches[active]){
      event.preventDefault();choose(matches[active].full_name)
    }else if(event.key==='Escape'){
      setOpen(false);setCreating(false)
    }
  }
  async function create(){
    const payload:Record<string,unknown>={name:repoName.trim(),private:priv,auto_init:true}
    if(org.trim())payload.org=org.trim()
    const result=await request('POST','/github/repos',payload)
    const next=createdName(result)
    if(!next)throw {status:503}
    setRepos(current=>current?.some(repo=>repo.full_name===next)?current:[...(current??[]),{
      full_name:next,private:priv,html_url:'https://github.com/'+next
    }])
    choose(next)
  }
  if(manual||!repos){
    if(!manual)return <label>{t('intake_target')}<input name={name} required pattern={repoPattern}
      placeholder={t('intake_repoHint')} value={value??selected} onChange={e=>{
        setSelected(e.target.value);onChange?.(e.target.value)
      }}/><small>{t('intake_repoLoading')}</small></label>
    return <label>{t('intake_target')}<input name={name} required pattern={repoPattern}
      placeholder={t('intake_repoHint')} value={value??selected} onChange={e=>{
        setSelected(e.target.value);onChange?.(e.target.value)
      }}/><small>{t('intake_repoManual')}</small></label>
  }
  return <div className="repo-picker" ref={box}>
    <label>{t('intake_target')}
      <input type="hidden" name={name} required pattern={repoPattern} value={selected}/>
      <input role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={open&&matches[active]?listId+'-'+active:undefined}
        autoComplete="off" placeholder={t('intake_repoSearch')} value={query}
        onChange={e=>typed(e.target.value)} onFocus={()=>setOpen(true)} onKeyDown={keys}/>
    </label>
    {open&&<ul className="repo-picker-list" id={listId} role="listbox">
      {matches.length?matches.map((repo,index)=>
        <li key={repo.full_name} id={listId+'-'+index} role="option" aria-selected={repo.full_name===selected}
          className={index===active?'is-active':undefined}
          onMouseDown={e=>{e.preventDefault();choose(repo.full_name)}}>
          {repo.full_name}{repo.private?' · '+t('intake_repoPrivate'):''}
        </li>):<li className="repo-picker-empty" role="status">{t('intake_repoEmpty')}</li>}
      <li className="repo-picker-create">
        <button type="button" className="btn btn-secondary" onMouseDown={e=>e.preventDefault()}
          onClick={()=>{setCreating(true);setOpen(false);setRepoName(namePattern.test(query.trim())?query.trim():'')}}>
          {t('intake_repoCreate')}
        </button>
      </li>
    </ul>}
    {creating&&<div className="repo-picker-new">
      <label>{t('intake_repoName')}<input maxLength={100} value={repoName}
        onChange={e=>setRepoName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/></label>
      <label>{t('intake_repoOrg')}<input maxLength={100} value={org}
        onChange={e=>setOrg(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/></label>
      <label><input type="checkbox" checked={priv} onChange={e=>setPriv(e.target.checked)}/>{t('intake_repoPrivate')}</label>
      <div className="intake-controls">
        <ActionButton className="btn-primary" disabled={!namePattern.test(repoName.trim())||
          (!!org.trim()&&!namePattern.test(org.trim()))} action={create}>{t('intake_repoCreateSubmit')}</ActionButton>
        <button type="button" className="btn btn-secondary" onClick={()=>setCreating(false)}>{t('cancel')}</button>
      </div>
    </div>}
  </div>
}
