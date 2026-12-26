import {decide,isReply,send,type Reply} from './blasto-runtime'
import {scrub} from './context-scrub'
import {site} from './local'
import bridge from '../../shared/blasto.js'
import type {Env} from './index'

type Data=Record<string,any>
type Scope='user'|'global'
type App='core'|'vibe'|'bots'|'pulse'
type Entry={scope:Scope,id:string,active:boolean,category:string,content:string,source_service:string,source_ref:string,confidence:number}
type Track={at:string,count:number,epoch:number}
type Store={
  entries:Entry[],revision:number,auto_learn?:boolean,clear_epoch?:number,cleared_at?:string,
  status:Partial<Record<App,Track>>,pending:Partial<Record<App,number>>
}
type Strings=Record<string,string>
type Preview={user:string,tenant:string,scope:Scope,source:string,expires_at:string,preview_id:string,
  items:{category:string,content:string,pinned:boolean,status:string,confidence:number}[]}
export type Memory={users:Record<string,Store>,global?:Store,peers:Strings,tokens:Strings,audience?:string,previews?:Record<string,Preview>}
type Plan={user:string,tenant:string,action:string,scope:Scope|'all',service:boolean,admin:boolean,actor:string,apply?:boolean,send?:boolean,key?:string,ttl?:number}
type Change={entries:Entry[],received?:{app:App,user?:Track,global?:Track},auto_learn?:boolean,global_auto_learn?:boolean,save?:string[],remove?:string[],peers?:Strings,
  user?:Partial<Store>,global?:Partial<Store>,merged_count?:number}
type Delivery={app:App,url:string,pending?:Scope}
type Ack={ok:boolean,unsupported_scopes:string[],merge?:Data,plan?:Plan,user?:Track,global?:Track}
type Call={method:string,path:string,query:Strings,body:Data,role?:string,permissions?:string[],surface?:string,service:boolean,
  user_id?:string,tenant:string,stored?:string,authorization?:string|null,member_count?:number,user_count?:number}

export const emptyMemory=():Memory=>({users:{},peers:{},tokens:{}})
const emptyStore=():Store=>({entries:[],revision:0,status:{},pending:{}})
const record=(x:unknown):x is Data=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const mapValues=<T>(input:Data,fn:(value:any,key:string)=>T)=>Object.fromEntries(
  Object.entries(input).map(([key,value])=>[key,fn(value,key)]))

// A token goes only to storage, comparison or the HTTP Authorization header.
// Even the request used for authorization contains just presence facts.
function inputFacts(raw:Data,company=false) {
  let sensitive=false,globalSensitive=false
  const urls:Data={}
  function scan(value:any,path:string,key:string):any {
    if(key==='peer_tokens')return record(value)?
      mapValues(value,t=>typeof t==='string'&&!/[^!-~]/.test(t)?Boolean(t):null):null
    if(key==='peers'&&record(value))return mapValues(value,(address,k)=>{
      if(address==='')return ''
      if(typeof address!=='string'||!URL.canParse(address))return null
      const url=new URL(address)
      urls[k]=site(url)
      return url.origin+url.pathname
    })
    if(Array.isArray(value))return value.map((v,i)=>scan(v,path+'/'+i,''))
    if(record(value))return mapValues(value,(v,k)=>scan(v,path+'/'+k,k))
    if(typeof value!=='string')return value
    if(/password|token|secret|api_key|session_id/i.test(key))return Boolean(value)
    const shared=company&&key==='content'
    const clean=scrub(value,shared)
    if(['id','content','source_ref','text'].includes(key)&&(shared?clean:scrub(value,true))!==value){
      sensitive=true
      if(path.startsWith('/body/global_entries/'))globalSensitive=true
    }
    return clean
  }
  const body=scan(raw,'/body','')
  return {body,sensitive,globalSensitive,urls}
}

// The alarm and the request path share the same UTC expiry decision. Only
// timestamps, never another person's candidates, are needed for reclamation.
export function expirePreviews(memory:Memory){
  if(!memory.previews)return
  const records=Object.entries(memory.previews)
  const {remove,next}=decide<{remove:number[],next:string}>('memory.expire',{
    now:new Date().toISOString(),dates:records.map(([,preview])=>preview.expires_at)})
  for(const index of remove)delete memory.previews[records[index][0]]
  if(!next)delete memory.previews
  return {changed:remove.length>0,at:next?Date.parse(next):undefined}
}

export function openMemory(memory:Memory,call:Call){
  const {authorization,body:raw,query,...identity}=call
  const matched=Object.keys(memory.tokens).filter(app=>authorization==='Bearer '+memory.tokens[app])
  const input=inputFacts(raw,(query.scope??raw?.scope)==='global')
  const filters=inputFacts(query).body
  const plan=decide<Plan|Reply>('memory.open',{...identity,query:filters,body:input.body,matched,nonce:crypto.randomUUID()})
  if(isReply(plan))return send(plan)
  return {plan,input,query:filters}
}

// Only the selected personal store enters a decision. The index is transient.
function indexed(tier:Scope,s?:Store){
  return s&&{...s,byId:Object.fromEntries(s.entries.map((e,i)=>[e.id,'/'+tier+'/entries/'+i]))}
}
function view(memory:Memory,plan:Plan,env:Env){
  const origins=mapValues({core_url:env.CORE_URL,vibe_url:env.VIBE_URL,bots_url:env.BOTS_URL,pulse_url:env.PULSE_URL},
    url=>url?new URL(url).origin:undefined)
  const sites=mapValues(memory.peers,url=>url?site(new URL(url)):undefined)
  return {user:indexed('user',memory.users[plan.user]),global:indexed('global',memory.global),
    origins,sites,peers:memory.peers,auth:mapValues(memory.tokens,Boolean)}
}

const textSize=(e?:Entry)=>e?[e.id,e.category,e.content,e.source_service,e.source_ref,e.confidence].join('').length:-1
function apply(memory:Memory,plan:Plan,change:Change,credentials?:Strings) {
  const user=structuredClone(memory.users[plan.user]??emptyStore())
  const global=structuredClone(memory.global??emptyStore())
  const stores={user,global}
  // Whether each changed store gained text. A clear only marks what is there.
  const grows:Partial<Record<Scope,boolean>>={}
  for(const entry of change.entries){
    const store=stores[entry.scope]
    const i=store.entries.findIndex(e=>e.id===entry.id)
    grows[entry.scope]=grows[entry.scope]||textSize(entry)>textSize(store.entries[i])
    if(i<0)store.entries.push(entry)
    else store.entries[i]=entry
    store.revision++
  }
  Object.assign(user,change.user)
  Object.assign(global,change.global)
  if(change.auto_learn!==undefined)user.auto_learn=change.auto_learn
  if(change.global_auto_learn!==undefined)global.auto_learn=change.global_auto_learn
  if(change.received){
    const {app,user:personal,global:company}=change.received
    if(personal)user.status[app]=personal
    if(company)global.status[app]=company
  }
  if(change.entries.length){
    const facts=(scope:Scope)=>grows[scope]===undefined?undefined:{grows:grows[scope],entries:stores[scope].entries.length,
      ...bridge.measure({[scope]:indexed(scope,stores[scope])}) as object}
    const refused=decide<Reply|null>('memory.capacity',{user:facts('user'),global:facts('global')})
    if(refused)return refused
  }
  Object.assign(memory.peers,change.peers)
  for(const name of change.remove??[])delete memory.tokens[name]
  for(const name of change.save??[])memory.tokens[name]=credentials![name+'_token']
  if(plan.user)memory.users[plan.user]=user
  memory.global=global
  return stores
}

async function postPeer({app,url}:Delivery,token:string,payload:Data){
  try{
    const response=await fetch(new Request(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)}))
    const result=await response.json() as Data
    return {app,url,token,ok:response.ok&&result?.ok!==false,data:result?.data??result}
  }catch{return {app,url,token,ok:false,data:null}}
}

export async function runMemory(memory:Memory,call:Call,opened:Exclude<ReturnType<typeof openMemory>,Response>,
  env:Env,audit:(entries:Data[])=>void,flush:()=>Promise<void>){
  const {plan,input,query}=opened
  const {role,surface}=call
  const changeFacts=()=>({now:new Date().toISOString(),uuid:crypto.randomUUID(),role,surface})
  const initial=changeFacts()
  const stateBefore=view(memory,plan,env)
  if(plan.action==='preview'){
    const response=decide<Reply>('memory.preview',{...stateBefore,plan,body:input.body,
      expires_at:new Date(Date.parse(initial.now)+plan.ttl!).toISOString()})
    if(response.status===200){
      const {scope,source,expires_at,preview_id,items}=response.body as Omit<Preview,'user'|'tenant'>
      const previews=memory.previews??={}
      previews[plan.key!]={user:plan.user,tenant:plan.tenant,scope,source,expires_at,preview_id,
        items:items.map(({category,content,pinned,status,confidence})=>({category,content,pinned,status,confidence}))}
    }
    return send(response)
  }
  let committed:Data|undefined
  if(plan.action==='commit'){
    const stored=memory.previews?.[plan.key!]
    const preview=stored&&inputFacts(stored,plan.scope==='global').body
    const draft=decide<Data|Reply>('memory.commit',{plan,now:initial.now,preview,body:input.body})
    if(isReply(draft))return send(draft)
    committed=draft
  }
  const change=decide<Change|Reply>('memory.change',{...stateBefore,...initial,plan,...(committed?{body:committed}:input)})
  if(isReply(change))return send(change)
  const recordChange=(facts:Data,action:Plan,entries:Entry[])=>decide<Data[]>('memory.audit',{...facts,plan:action,
    changed:entries.map(({id,scope})=>({id,scope}))})
  const records=recordChange(initial,plan,change.entries)
  const results:Data[]=[]
  let merged=change.entries.length
  if(plan.apply){
    const stores=apply(memory,plan,change,call.body.peer_tokens)
    if(isReply(stores))return send(stores)
    // Consume before the first await, in the same checkpoint as the write.
    if(committed)delete memory.previews![plan.key!]
    audit(records)
    const {requests,payload}=plan.send?decide<{requests:Delivery[],payload:Data}>('memory.outbound',{
      plan,...view(memory,plan,env),changed:change.entries.length,body:{peer:input.body.peer}}):{requests:[],payload:{}}
    for(const {app,pending} of requests){
      if(pending)stores[pending].pending[app]=stores[pending].clear_epoch
    }
    if(requests.length){
      // Checkpoint the changes, any consumed preview and pending clears before sending.
      const pending=requests.map(request=>({request,token:memory.tokens[request.app]}))
      await flush()
      const replies=await Promise.all(pending.map(({request,token})=>postPeer(request,token,payload)))
      for(const {app,url,token,ok,data} of replies){
        const current=memory.tokens[app]===token&&memory.peers[app+'_url']+'/api/context/system/sync'===url
        const received=inputFacts(data)
        const facts=changeFacts()
        const ack=decide<Ack>('memory.ack',{plan,app,ok,current,response:received.body,sent:payload,now:facts.now,
          user:{status:memory.users[plan.user]?.status},global:{status:memory.global?.status}})
        if(ack.merge){
          const peer=ack.plan!
          const update=decide<Change|Reply>('memory.change',{...view(memory,plan,env),...facts,plan:peer,body:ack.merge,
            globalSensitive:received.globalSensitive})
          if(isReply(update)){
            results.push({app,ok:false,unsupported_scopes:[]})
            continue
          }
          const log=recordChange(facts,peer,update.entries)
          if(isReply(apply(memory,peer,update))){
            results.push({app,ok:false,unsupported_scopes:[]})
            continue
          }
          audit(log)
          merged+=update.entries.length
        }
        if(ack.user)memory.users[plan.user].status[app]=ack.user
        if(ack.global)memory.global!.status[app]=ack.global
        results.push({app,ok:ack.ok,unsupported_scopes:ack.unsupported_scopes})
      }
    }
  }
  const state=view(memory,plan,env)
  if(plan.action==='export'){
    for(const store of [state.user,state.global])if(store)store.entries=store.entries.map(e=>({
      ...e,content:scrub(e.content,e.scope==='global'),source_ref:scrub(e.source_ref,e.scope==='global'),id:scrub(e.id,false)}))
  }
  const response=decide<Reply|{markdown:string,headers:Strings}>('memory.reply',{...state,plan,query,results,merged,
    member_count:call.member_count,user_count:call.user_count,audience:memory.audience,
    other_user:Object.keys(memory.users).some(id=>id!==plan.user),
    changed:change.entries,dropped_secret:committed?.dropped_secret,submitted:committed?.submitted,merged_count:change.merged_count,received:change.received})
  return isReply(response)?send(response):new Response(response.markdown,{headers:response.headers})
}
