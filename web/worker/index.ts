import {configure,decide,invoke,invokeProfile,isReply,json,send,type Reply} from './blasto-runtime'
import {check,localCache,type LicenseCache,type LicenseEnv,type LicenseGrant} from './license'
import {d1,StorageError,TenantStore,type D1Binding,type Database,type Saved} from './adapters/database'
import {emptyMemory,openMemory,runMemory,expirePreviews} from './system-context'
import {readImport} from './memory-import'
import {cookie,site} from './local'
import core from '../../shared/control-plane.js'
import ai from '../../shared/ai-gateway.js'
import sync from '../../shared/sync-hub.js'
import access from '../../shared/rbac.js'
import trust from '../../shared/trust-guardrails.js'
import {settings,verifyBearer,type Binding,type SsoConfig} from './sso.ts'
import {browserSession,coreTurn,handleAuth,profileTheme,sessionHeader,sessionId,ssoEnabled} from './core-sso.ts'

type Data = Record<string, any>
export type Env = SsoConfig & LicenseEnv & {
  OBJECTS?:import("./adapters/bindings").Objects
  SEND?:import("./adapters/bindings").Sender
  STORAGE_BACKEND?:string
  DB?:D1Binding
  DATABASE?:Database
  BLASTO_LOCAL_MODE?:string
  COMMAND_CENTER_URL?:string
  CORE_URL?:string
  VIBE_URL?:string
  PULSE_URL?:string
  BOTS_URL?:string
  ASTRA_MODEL_ID: string
  IDENTITY?: Binding
  ASTRA?: Binding
  ASTRA_URL?: string
  ASTRA_TOKEN?: string
  ADAPTERS?: Binding
  ADAPTERS_URL?: string
  ADAPTERS_TOKEN?: string
  TENANTS: { idFromName(name:string):unknown, get(id:unknown):Binding }
}
export type StorageContext = {
  id?: {name?:string}
  storage: {
    sql: {exec(sql:string,...values:unknown[]):Iterable<Data>}
    transactionSync(fn:()=>void):void
    setAlarm(at:number):Promise<void>
  }
  blockConcurrencyWhile<T>(fn:()=>Promise<T>):Promise<T>
}
function failure(e:unknown) {
  if(e instanceof trust.TrustError) return json(e.data,e.status)
  const kind=e instanceof StorageError?'storage':e instanceof ai.AstraModelViolationError?'model':undefined
  try{return send(decide<Reply>('edge.failure',{kind,status:(e as Data)?.status}))}
  // The program itself is broken, so it cannot word the refusal.
  catch{return json({error:'model_unavailable'},503)}
}
// Forward just the caller's credential to the optional Core binding. Never put it
// in a session snapshot or let discovery select a destination.
function coreClient(binding:Binding,request:Request) {
  return (method:string,path:string,body?:unknown,surface?:string)=>{
    const headers=new Headers()
    for(const key of decide<string[]>('edge.core',{surface,authorization:Boolean(request.headers.get('authorization'))})){
      const value=request.headers.get(key)
      if(value) headers.set(key,value)
    }
    if(surface) headers.set('X-Blasto-Surface',surface)
    if(body!==undefined) headers.set('Content-Type','application/json')
    return binding.fetch(new Request(new URL(path,request.url),{method,headers,redirect:'error',
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000)}))
  }
}
// The program checks that a key is there and how long it is, so it gets no character of it.
const masked=(value:unknown)=>JSON.stringify(value,(name,item)=>
  (name==='api_key'||name==='secret')&&typeof item==='string'?item.replace(/\S/gu,'x'):item)
// The compiled module authorizes the exact method, path and JSON, then
// decides whether the binding's JSON may be returned. Never relay headers.
async function coreBridge(binding:Binding|undefined,request:Request,method:string,path:string,
  body:unknown,tenant:string,facts:Data){
  const reply=(decision:string)=>send(JSON.parse(decision))
  const decision=invoke('intake-request',JSON.stringify({...facts,method,path,body:masked(body)}))
  if(decision!=='forward') return reply(decision)
  let status=503
  let data:Data={}
  try{
    if(binding){
      const result=await coreClient(binding,request)(method,'/api'+path,method==='GET'?undefined:body,facts.surface)
      data=await result.json() as Data
      status=result.status
    }
    const output=invoke('intake-response',JSON.stringify({method,path,tenant,status,body:masked(data)}))
    if(output==='pass') return json(data)
    const answer=JSON.parse(output) as Reply
    return answer.status?send(answer):json(answer)
  }catch{
    return reply(invoke('intake-response','{}'))
  }
}
// GitHub repository listing and creation follow the same Core proxy as intake.
// The program checks the method, path and JSON. Never relay headers.
async function githubBridge(binding:Binding|undefined,request:Request,method:string,path:string,
  body:unknown,facts:Data){
  const reply=(decision:string)=>send(JSON.parse(decision))
  const decision=invoke('github-request',JSON.stringify({...facts,method,path,body:JSON.stringify(body)}))
  if(decision!=='forward') return reply(decision)
  let status=503
  let data:unknown={}
  try{
    if(binding){
      const result=await coreClient(binding,request)(method,'/api'+path,method==='GET'?undefined:body,facts.surface)
      data=await result.json()
      status=result.status
    }
    const output=invoke('github-response',JSON.stringify({method,path,status,body:JSON.stringify(data)}))
    return output==='pass'?json(data,status):reply(output)
  }catch{
    return reply(invoke('github-response','{}'))
  }
}
function post(url:string,data:unknown,signal?:AbortSignal) {
  return new Request(url,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal})
}
function service(env:Env,name:'ASTRA'|'ADAPTERS',data:unknown,signal?:AbortSignal) {
  const binding=env[name]
  const url=new URL(binding?'https://'+name.toLowerCase():env[`${name}_URL` as const]||'')
  const request=post(decide('edge.service',{name,url:site(url)}),data,signal)
  if(binding) return binding.fetch(request)
  const secret=env[`${name}_TOKEN` as const]
  if(secret) request.headers.set('Authorization','Bearer '+secret)
  return fetch(request)
}
async function authenticate(request:Request,env:Env,cookies:string[]):Promise<Data|null> {
  const authorization=request.headers.get('authorization')||''
  try {
    if(/^Bearer\b/i.test(authorization) && settings(env).bearer)
      return {...await verifyBearer(authorization,env),credential:'authorization'}
    if(ssoEnabled(env)){
      const session=await browserSession(request,env)
      return session&&{...session,credential:'cookie'}
    }
    if(!env.IDENTITY) return null
    const response=await env.IDENTITY.fetch(new Request('https://identity/session',{headers:{
      authorization,cookie:request.headers.get('cookie')||''
    }}))
    if(response.ok) cookies.push(...(response.headers.getSetCookie?.()??[]))
    return response.ok?{...await response.json() as Data,adminOperator:false,credential:null}:null
  } catch {
    return null
  }
}
async function answer(request:Request,env:Env) {
  const url=new URL(request.url)
  const {method,headers}=request
  const source=headers.get('origin')
  const cookies:string[]=[]
  const open=decide<{mode:string,preview:boolean,preflight:boolean,headers?:Record<string,string>}>('edge.open',{url:site(url),
    local:env.BLASTO_LOCAL_MODE,method,credentials:headers.has('authorization')||headers.has('cookie'),
    type:headers.get('content-type')??undefined,source:source??undefined,
    origin:source&&URL.canParse(source)?site(new URL(source)):undefined})
  const response=open.preflight?new Response(null,{status:204}):await handle()
  if(!open.headers&&!cookies.length) return response
  const out=new Response(response.body,response)
  for(const [name,value] of Object.entries(open.headers??{})) out.headers.set(name,value)
  if(open.headers) out.headers.append('Vary','Origin')
  for(const value of cookies) out.headers.append('Set-Cookie',cookie(value,url,env.BLASTO_LOCAL_MODE))
  return out
  async function handle(){
    try {
      ai.assertModel(env.ASTRA_MODEL_ID)
      const primary=invoke(open.mode,url.pathname)
      const route=primary==='tenant'?invokeProfile('route',method,url.pathname):primary
      const identify=()=>authenticate(request,env,cookies)
      const step=decide<Reply|string>('edge.route',{route})
      if(isReply(step)) return send(step)
      if(step==='auth') return await handleAuth(route as Parameters<typeof handleAuth>[0],request,url,env,cookies,identify)
      if(step==='theme') return await profileTheme(route as Parameters<typeof profileTheme>[0],request,env,identify)
      const path=url.pathname.slice(4)
      const memory=route==='memory'?{query:Object.fromEntries(url.searchParams)}:undefined
      let input:string|undefined
      // A verified Core bearer always stays on the session path. Never use
      // org_id from its request to open a different Tenant.
      const signed=memory&&headers.has('authorization')&&settings(env).bearer?await identify():undefined
      if(!signed&&memory&&!open.preview&&headers.has('authorization')){
        input=await request.text()
        const limit=decide<Reply|object>('edge.forward',{route,length:input.length})
        if(isReply(limit))return send(limit)
        const body=input?JSON.parse(input):{}
        const authorization=headers.get('authorization')!
        const peer=decide<string|null>('memory.hint',{method,path,org:body?.org_id,
          bearer:/^Bearer /i.test(authorization),cookie:headers.has('cookie')})
        if(peer){
          const packet=post(url.origin+'/dispatch',{method,path,memory,peer,body})
          packet.headers.set('authorization',authorization)
          const response=await env.TENANTS.get(env.TENANTS.idFromName(peer)).fetch(packet)
          if(response.status!==401)return response
        }
      }
      const session=signed===undefined?await identify():signed
      const tenant=session?.identity?.tenant_id
      const refused=decide<Reply|null>('edge.session',{route,known:Boolean(session),surface:session?.surface,
        cc_surface:session?.cc_surface,tenant,manifest_tenant:session?.manifest?.tenant_id})
      if(refused) return send(refused)
      const preview=open.preview?await readImport(request,memory?.query.scope,access.principal(session!.identity,session!.custom)):undefined
      if(preview instanceof Response)return preview
      const raw=input??(method==='GET'||preview?'':await request.text())
      const credential=session!.credential as string|null
      const plan=decide<Reply|{headers:string[],session_only:boolean,core_ai:boolean,locale:string}>('edge.forward',{route,length:raw.length,
        method,path,astra:Boolean(env.ASTRA||env.ASTRA_URL),sso:ssoEnabled(env),
        core:Boolean(env.CORE),credential,language:headers.get('accept-language')??''})
      if(isReply(plan)) return send(plan)
      const packet={session,method,path,memory,
        intake:route==='intake'?{query:Boolean(url.search),length:raw.length}:undefined,
        github:route==='github'?{query:Boolean(url.search),length:raw.length}:undefined,locale:plan.locale,
        body:preview??(raw?JSON.parse(raw):route==='trust'&&method==='GET'?Object.fromEntries(url.searchParams):{})}
      const dispatch=post(url.origin+'/dispatch',packet)
      for(const name of plan.headers){
        const value=headers.get(name)
        const sent=name==='cookie'&&plan.session_only?value?.split(/; */).find(item=>item.startsWith('cc_session=')):value
        if(sent) dispatch.headers.set(name,sent)
      }
      const sid=plan.core_ai?await sessionId(request,env):null
      if(sid) dispatch.headers.set(sessionHeader,sid)
      return await env.TENANTS.get(env.TENANTS.idFromName(tenant)).fetch(dispatch)
    } catch(e){return failure(e)}
  }
}
export default {
  async fetch(request:Request,env:Env) {
    try{return await answer(request,env)}catch(e){return failure(e)}
  }
}

const answered=(response:Response)=>response.ok?response.json():{status:response.status}
function database(env:Env):Database|undefined {
  const {use}=configure('edge.storage',{bound:Boolean(env.DATABASE),backend:env.STORAGE_BACKEND,db:Boolean(env.DB)})
  return use==='bound'?env.DATABASE:use==='d1'?d1(env.DB!):undefined
}
const chunks=(row:unknown)=>JSON.stringify(row).match(/[\s\S]{1,60000}/gu) || []

type Plane=InstanceType<typeof core.ControlPlane>
export class Tenant {
  private plane?: Plane
  private db: StorageContext['storage']
  private auditOffset=0
  private memory=emptyMemory()
  private env:Env
  private name?:string
  private remote?:TenantStore
  private cache:LicenseCache
  constructor(ctx:StorageContext,env:Env) {
    this.env=env
    ai.assertModel(env.ASTRA_MODEL_ID)
    this.db=ctx.storage
    this.name=ctx.id?.name
    const external=database(env)
    if(external){
      const remote=this.remote=new TenantStore(external)
      this.cache={get:()=>remote.license,set:value=>remote.setLicense(value)}
    }else{
      this.cache=localCache(this.db)
      const saved=this.local()
      if(saved.snapshot.length) this.restore(saved)
    }
  }
  private local():Saved {
    const sql=this.db.sql
    sql.exec('CREATE TABLE IF NOT EXISTS snapshot(part INTEGER PRIMARY KEY, value TEXT)')
    sql.exec('CREATE TABLE IF NOT EXISTS audit(seq INTEGER, part INTEGER, value TEXT, PRIMARY KEY(seq,part))')
    return {snapshot:Array.from(sql.exec('SELECT value FROM snapshot ORDER BY part')),
      audit:Array.from(sql.exec('SELECT seq,value FROM audit ORDER BY seq,part'))}
  }
  private restore({snapshot,audit}:Saved) {
    const state=JSON.parse(snapshot.map(r=>r.value).join(''))
    this.memory=state.systemContext??emptyMemory()
    delete state.systemContext
    const log:string[]=[]
    for(const row of audit) log[row.seq]=(log[row.seq]||'')+row.value
    this.auditOffset=log.length
    state.audit=log.map(line=>JSON.parse(line))
    return this.init({state})
  }
  private init(initial:Data) {
    const options:any={...initial,model:this.env.ASTRA_MODEL_ID,
      log:(event:Data)=>console.info(JSON.stringify(event)),
      provider:async(payload:Data,signal:AbortSignal)=>answered(await service(this.env,'ASTRA',payload,signal))}
    return this.plane=new core.ControlPlane(options)
  }
  private canDispatch(plane=this.plane) {
    return Boolean(plane?.hasWork()&&(this.env.ADAPTERS||this.env.ADAPTERS_URL))
  }

  // An external database has no Durable Object input or output gates. Load state once,
  // order the saves and discard memory after a failed save so nothing unsaved is served.
  private loading?:Promise<void>
  private empty=false
  private saving:Promise<unknown>=Promise.resolve()
  private load(tenant:string) {
    const remote=this.remote
    if(!remote) return
    return this.loading??=this.hydrate(remote,tenant).catch(e=>{
      this.loading=undefined
      throw e
    })
  }
  private async hydrate(remote:TenantStore,tenant:string) {
    const saved=await remote.load(tenant)
    if(saved.snapshot.length) this.restore(saved)
    else {
      // First start after switching from Durable Object storage. Copy the existing tenant.
      const previous=this.local()
      this.empty=!previous.snapshot.length
      if(!this.empty){
        const plane=this.restore(previous)
        this.auditOffset=0
        await this.write(remote,plane)
      }
    }
    if(this.canDispatch()) await this.wake('ready')
  }
  private wake(event:'ready'|'sent'|'failed'|'suspended') {
    return this.db.setAlarm(Date.now()+decide<number>('tenant.alarm',{event}))
  }
  private async write(remote:TenantStore,plane:Plane) {
    if(this.plane!==plane) throw new StorageError()
    try{
      const {state,appended}=plane.checkpoint(this.auditOffset)
      await remote.save(chunks({...state,systemContext:this.memory}),this.auditOffset,appended.map(chunks))
      this.auditOffset+=appended.length
    }catch(e){
      this.memory=emptyMemory()
      this.plane=this.loading=undefined
      this.empty=false
      throw e
    }
  }
  private async settled(plane:Plane) {
    await this.saving
    if(this.plane!==plane) throw new StorageError()
  }
  private persist(plane:Plane):void|Promise<void> {
    const remote=this.remote
    if(remote){
      const saved=this.saving.then(()=>this.write(remote,plane))
      this.saving=saved.catch(()=>{})
      return saved
    }
    const {state,appended}=plane.checkpoint(this.auditOffset)
    const sql=this.db.sql
    this.db.transactionSync(()=>{
      sql.exec('DELETE FROM snapshot')
      chunks({...state,systemContext:this.memory}).forEach((part,i)=>sql.exec('INSERT INTO snapshot VALUES (?,?)',i,part))
      appended.forEach((entry:Data,index:number)=>{
        chunks(entry).forEach((part,i)=>sql.exec('INSERT INTO audit VALUES (?,?,?)',this.auditOffset+index,i,part))
      })
    })
    this.auditOffset+=appended.length
  }
  private checking=Promise.resolve()
  private license(id:string,force=true,accept?:(grant:LicenseGrant)=>void){
    const result=this.checking.then(()=>check(this.env,this.cache,id,force,accept))
    this.checking=result.then(()=>{},()=>{})
    return result
  }
  async alarm() {
    if(!this.remote) return this.dispatch()
    // Without a name the next request loads the tenant and schedules this again.
    if(!this.name) return
    try{
      await this.load(this.name)
      await this.dispatch()
    }catch(e){
      if(!(e instanceof StorageError)) throw e
      await this.wake('failed')
    }
  }
  private async dispatch() {
    const plane=this.plane
    if(!plane)return
    const expiry=expirePreviews(this.memory)
    if(expiry?.changed)await this.persist(plane)
    if(!this.canDispatch()){
      if(expiry?.at)await this.db.setAlarm(expiry.at)
      return
    }
    if(await this.license(plane.manifest().tenant_id)){
      await this.wake('suspended')
      return
    }
    // Never deliver work before its outbox entry and audit record are durable.
    if(this.remote) await this.settled(plane)
    const dispatch=plane.nextDispatch()
    if(!dispatch) return
    const {entry,record}=dispatch
    const res=await service(this.env,'ADAPTERS',{entry,record})
    if(res.ok) {
      plane.acknowledge(entry.id)
      const saved=this.persist(plane)
      if(saved) await saved
    }
    await this.wake(res.ok?'sent':'failed')
  }
  async fetch(request:Request) {
    try{return await this.handle(request)}catch(e){return failure(e)}
  }
  private async handle(request:Request) {
    let dirty=false
    let active:Plane|undefined
    try {
      ai.assertModel(this.env.ASTRA_MODEL_ID)
      const {session,method,path,locale,body,intake,github,memory,peer}=await request.json() as Data
      if(peer){
        await this.load(peer)
        const call={method,path,body,query:memory.query,service:true,authorization:request.headers.get('authorization'),
          tenant:peer,stored:this.plane?.manifest().tenant_id}
        const opened=openMemory(this.memory,call)
        if(opened instanceof Response)return opened
        const locked=await this.license(peer)
        if(locked)return locked
        // License verification may yield while an admin rotates a credential.
        const current=openMemory(this.memory,call)
        if(current instanceof Response)return current
        const plane=active=this.plane!
        dirty=true
        return await runMemory(this.memory,call,current,this.env,entries=>plane.appendAudit(entries),async()=>{await this.persist(plane)})
      }
      const refused=decide<Reply|null>('edge.surface',{surface:session?.surface,cc_surface:session?.cc_surface})
      if(refused) return send(refused)
      const {identity,custom,manifest,adapter,surface}=session
      const principal=access.principal(identity,custom)
      const loaded=this.load(identity.tenant_id)
      if(loaded) await loaded
      const start=decide<{force:boolean,navigation:boolean}>('tenant.open',{method,path,revision:manifest.revision,
        known:this.plane?.manifest().revision})
      let navigation:object|undefined
      const locked=await this.license(identity.tenant_id,start.force,grant=>{
        if(!start.navigation) return
        const env=this.env
        navigation={
          products:grant.products,operator:session.adminOperator===true,local:env.BLASTO_LOCAL_MODE,
          instance_urls:{...manifest.instance_urls,...grant.instance_urls},
          urls:{'command-center':env.COMMAND_CENTER_URL,core:env.CORE_URL||env.CORE_SSO_URL,
            vibe:env.VIBE_URL,pulse:env.PULSE_URL,bots:env.BOTS_URL,admin:env.ADMIN_PUBLIC_URL}
        }
      })
      if(locked) return locked
      dirty=!this.plane
      // Only a completed load can show that the tenant is new.
      if(!this.plane&&this.remote&&!this.empty) throw new StorageError()
      const plane=active=this.plane??this.init({manifest})
      const old=plane.manifest()
      const state=decide<Reply|{dirty:boolean,provision:boolean,audience:string}>('tenant.state',{method,path,intake:Boolean(intake),
        subject:principal.user_id,adapter,audience:this.memory.audience,
        github:Boolean(github),
        tenant:identity.tenant_id,manifest:{tenant_id:manifest.tenant_id,revision:manifest.revision},
        stored:{tenant_id:old.tenant_id,revision:old.revision}})
      if(isReply(state)) return send(state)
      this.memory.audience=state.audience
      dirty=dirty||state.dirty
      if(state.provision) plane.provision(manifest)
      if(memory){
        const call={method,path,body,query:memory.query,service:false,role:principal.role,permissions:principal.permissions,surface,
          tenant:principal.tenant_id,user_id:principal.user_id,member_count:manifest.member_count,user_count:manifest.user_count}
        const opened=openMemory(this.memory,call)
        if(opened instanceof Response)return opened
        return await runMemory(this.memory,call,opened,this.env,entries=>plane.appendAudit(entries),async()=>{await this.persist(plane)})
      }
      if(intake){
        return await coreBridge(this.env.CORE,request,method,path,body,principal.tenant_id,{
          ...intake,verified:Boolean(session.credential),surface,adapter:adapter===true,
          stores:principal.store_ids,teams:principal.team_ids,productScoped:principal.product_scopes!==undefined,
          account:principal.account,permissions:principal.permissions
        })
      }
      if(github){
        return await githubBridge(this.env.CORE,request,method,path,body,{
          ...github,verified:Boolean(session.credential),surface,adapter:adapter===true,
          permissions:principal.permissions
        })
      }
      const sid=request.headers.get(sessionHeader)
      const call=plane.session(identity,{custom,surface,locale,navigation,adapter:adapter===true,
        provider:sid?async(payload:Data,signal:AbortSignal)=>answered(await coreTurn(this.env,sid,payload,signal)):undefined,
        core:this.env.CORE?coreClient(this.env.CORE,request):undefined})
      const step=decide<Reply|string>('tenant.step',{method,path,p:principal,adapter:adapter===true,
        r:body&&{tenant_id:body.tenant_id,product:body.product,product_scope:body.product_scope,store_ids:body.store_ids,
          team_ids:body.team_ids,scope:body.scope}})
      if(isReply(step)) return send(step)
      if(step==='stream') {
        let close:()=>void
        const stream=new ReadableStream({
          start(controller){
            const send=(data:unknown)=>controller.enqueue(new TextEncoder().encode(sync.sse(data)))
            const unsubscribe=plane.subscribe(identity,custom,send)
            const timer=setTimeout(()=>{close();controller.close()},55000)
            close=()=>{clearTimeout(timer);unsubscribe()}
            send({refresh:true})
          },
          cancel(){close()}
        })
        return new Response(stream,{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store'}})
      }
      if(step==='entitlements') return json(await call('GET','/entitlements'))
      if(step==='telemetry'){
        plane.ingest(body)
        return json({ok:true})
      }
      const result=await call(method,path,body)
      const download=typeof result==='string'?decide<Record<string,string>|null>('tenant.export',{path}):null
      if(download) return new Response(result,{headers:{...download,'Cache-Control':'no-store'}})
      return json(result)
    }catch(e){return failure(e)}
    finally {
      const expiry=active&&expirePreviews(this.memory)
      if(active&&(dirty||expiry?.changed)) {
        const saved=this.persist(active)
        if(saved) await saved
        if(this.canDispatch(active)) await this.wake('ready')
        else if(expiry?.at)await this.db.setAlarm(expiry.at)
      } else if(active&&this.remote) await this.settled(active)
    }
  }
}
