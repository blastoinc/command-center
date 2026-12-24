import {check,localCache,type LicenseCache,type LicenseEnv,type LicenseGrant} from './license'
import {d1,StorageError,TenantStore,type D1Binding,type Database,type Saved} from './adapters/database'
import {local,cookie} from './local'
import core from '../../shared/control-plane.js'
import ai from '../../shared/ai-gateway.js'
import sync from '../../shared/sync-hub.js'
import access from '../../shared/rbac.js'
import trust from '../../shared/trust-guardrails.js'
import {verifyBearer,type Binding,type SsoConfig} from './sso.ts'
import {invoke,invokeProfile} from './blasto-runtime'
import {browserSession,handleAuth,profileTheme,ssoEnabled} from './core-sso.ts'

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
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
function surfaceError(session:Data) {
  if(session?.surface==null) return json({error:'surface_required'},403)
  if(!core.surfaces.includes(session.surface) ||
    (session.cc_surface!==undefined && session.cc_surface!==session.surface)) return json({},401)
}
function failure(e:unknown) {
  if(e instanceof trust.TrustError) return json(e.data,e.status)
  if(e instanceof StorageError) return json({error:'storage_unavailable'},503)
  const status=e instanceof ai.AstraModelViolationError?503:(e as Data)?.status||400
  return json({error:status===503?'model_unavailable':'request_failed'},status)
}
// Forward just the caller's credential to the optional Core binding. Never put it
// in a session snapshot or let discovery select a destination.
function coreClient(binding:Binding,request:Request) {
  return (method:string,path:string,body?:unknown,surface?:string)=>{
    const headers=new Headers()
    if(surface){
      const auth=request.headers.get('authorization')?'authorization':'cookie'
      for(const key of [auth,'origin','accept-language']){
        const value=request.headers.get(key)
        if(value) headers.set(key,value)
      }
      headers.set('X-Blasto-Surface',surface)
    }
    if(body!==undefined) headers.set('Content-Type','application/json')
    return binding.fetch(new Request(new URL(path,request.url),{method,headers,redirect:'error',
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000)}))
  }
}
// The compiled module authorizes the exact method, path and JSON, then
// decides whether the binding's JSON may be returned. Never relay headers.
async function coreBridge(binding:Binding|undefined,request:Request,method:string,path:string,
  body:unknown,tenant:string,facts:Data){
  const reply=(decision:string)=>{
    const result=JSON.parse(decision)
    return json(result.body,result.status)
  }
  const decision=invoke('intake-request',JSON.stringify({...facts,method,path,body:JSON.stringify(body)}))
  if(decision!=='forward') return reply(decision)
  let status=503
  let data:Data={}
  try{
    if(binding){
      const result=await coreClient(binding,request)(method,'/api'+path,method==='GET'?undefined:body,facts.surface)
      data=await result.json() as Data
      status=result.status
    }
    const output=invoke('intake-response',JSON.stringify({method,path,tenant,status,body:JSON.stringify(data),
      code:data.code??'',error:data.error??'',reason:data.reason??'',safe_response:data.safe_response??''}))
    return output==='pass'?json(data):reply(output)
  }catch{
    return reply(invoke('intake-response','{}'))
  }
}
function post(url:string,data:unknown,signal?:AbortSignal) {
  return new Request(url,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal})
}
function service(env:Env,name:'ASTRA'|'ADAPTERS',data:unknown,signal?:AbortSignal) {
  const binding=env[name]
  const path=name==='ASTRA'?'/turn':'/dispatch'
  if(binding) return binding.fetch(post('https://'+name.toLowerCase()+path,data,signal))
  const url=new URL(env[`${name}_URL` as const]||'')
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash) throw Error('Invalid service URL')
  url.pathname=url.pathname.replace(/\/$/,'')+path
  const request=post(url.href,data,signal)
  const secret=env[`${name}_TOKEN` as const]
  if(secret) request.headers.set('Authorization','Bearer '+secret)
  return fetch(request)
}
async function authenticate(request:Request,env:Env,cookies:string[]):Promise<Data|null> {
  const authorization=request.headers.get('authorization')||''
  try {
    if(/^Bearer\b/i.test(authorization) &&
      (env.SSO_CLIENT_ID!==undefined||env.SSO_ISSUER_URL!==undefined||env.CORE_SSO_URL))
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
export default {
  async fetch(request:Request,env:Env) {
    const url=new URL(request.url)
    const origin=request.headers.get('origin')
    const mode=env.BLASTO_LOCAL_MODE
    const cors=origin&&local(url,mode)&&URL.canParse(origin)&&local(new URL(origin),mode)
    const cookies:string[]=[]
    const response=cors&&request.method==='OPTIONS'?new Response(null,{status:204}):await handle()
    if(cors||cookies.length){
      const out=new Response(response.body,response)
      if(cors){
        out.headers.set('Access-Control-Allow-Origin',origin!)
        out.headers.set('Access-Control-Allow-Credentials','true')
        out.headers.set('Access-Control-Allow-Headers','Authorization,Content-Type,Accept-Language')
        out.headers.set('Access-Control-Allow-Methods','GET,POST,PUT,PATCH,DELETE')
        out.headers.append('Vary','Origin')
      }
      for(const value of cookies) out.headers.append('Set-Cookie',cookie(value,url,mode))
      return out
    }
    return response
    async function handle(){
      try {
        ai.assertModel(env.ASTRA_MODEL_ID)
        const {method,headers}=request
        const write=method==='POST'?'POST':'write'
        const format=headers.get('content-type')?.startsWith('application/json')?'json':'other'
        const source=cors||origin===null||origin===url.origin?'same':'cross'
        const mode=method==='GET'
          ? (headers.has('authorization')||headers.has('cookie')?'GET':'GET-public')
          : `${write}-${format}-${source}`
        const primary=invoke(mode,url.pathname)
        const route=primary==='tenant'?invokeProfile('route',method,url.pathname):primary
        switch(route){
          case 'missing': return json({},404)
          case 'forbidden': return json({},403)
          case 'public-health': return json({ok:true,model_id:ai.MODEL})
          case 'session': case 'backchannel': case 'start': case 'callback': case 'login': case 'logout':
            return await handleAuth(route,request,url,env,cookies,()=>authenticate(request,env,cookies))
          case 'theme-read': case 'theme-write':
            return await profileTheme(route,request,env,()=>authenticate(request,env,cookies))
          case 'health': case 'intake': case 'trust': case 'confirm': case 'tenant': break
          default: throw Error('Invalid Blasto route')
        }
        const session=await authenticate(request,env,cookies)
        if(!session) return json({},401)
        const error=surfaceError(session)
        if(error) return error
        if(route==='health') return json({ok:true,model_id:ai.MODEL})
        const tenant=session.identity?.tenant_id
        if(!access.validId(tenant)||tenant!==session.manifest?.tenant_id) return json({},403)
        const raw=request.method==='GET'?'':await request.text()
        const intake=route==='intake'
        if(raw.length>(intake?1048576:65536)) return json({},413)
        const isTrust=route==='trust'
        const packet={session,method:request.method,path:url.pathname.slice(4),
          intake:intake?{query:Boolean(url.search),length:raw.length}:undefined,
          locale:request.headers.get('accept-language')?.startsWith('es')?'es':'en',
          body:raw?JSON.parse(raw):isTrust&&request.method==='GET'?Object.fromEntries(url.searchParams):{}}
        const dispatch=post(url.origin+'/dispatch',packet)
        if(intake&&env.CORE&&session.credential){
          const credential=session.credential
          const value=request.headers.get(credential)!
          dispatch.headers.set(credential,credential==='cookie'?
            value.split(/; */).find(item=>item.startsWith('cc_session='))!:value)
          for(const name of ['origin','accept-language']){
            const header=request.headers.get(name)
            if(header) dispatch.headers.set(name,header)
          }
        }else if(env.CORE&&(isTrust||route==='confirm')){
          for(const key of ['authorization','cookie','origin','accept-language']){
            const value=request.headers.get(key)
            if(value) dispatch.headers.set(key,value)
          }
        }
        return await env.TENANTS.get(env.TENANTS.idFromName(tenant)).fetch(dispatch)
      } catch(e){return failure(e)}
    }
  }
}

function database(env:Env):Database|undefined {
  if(env.DATABASE) return env.DATABASE
  switch(env.STORAGE_BACKEND||'cloudflare'){
    case 'd1':
      if(!env.DB) throw Error('STORAGE_BACKEND=d1 requires the DB binding')
      return d1(env.DB)
    case 'hyperdrive':
      throw Error('STORAGE_BACKEND=hyperdrive requires main = "worker/hyperdrive.ts"')
    case 'cloudflare':case 'sqlite':case 'postgres':
      return
    default:
      throw Error('Invalid STORAGE_BACKEND')
  }
}
const chunks=(row:unknown)=>JSON.stringify(row).match(/[\s\S]{1,60000}/gu) || []

type Plane=InstanceType<typeof core.ControlPlane>
export class Tenant {
  private plane?: Plane
  private db: StorageContext['storage']
  private auditOffset=0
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
    const log:string[]=[]
    for(const row of audit) log[row.seq]=(log[row.seq]||'')+row.value
    this.auditOffset=log.length
    state.audit=log.map(line=>JSON.parse(line))
    return this.init({state})
  }
  private init(initial:Data) {
    const options:any={...initial,model:this.env.ASTRA_MODEL_ID,
      log:(event:Data)=>console.info(JSON.stringify(event)),
      provider:async(payload:Data,signal:AbortSignal)=>{
        const response=await service(this.env,'ASTRA',payload,signal)
        return response.ok?response.json():{status:response.status}
      }}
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
    if(this.canDispatch()) await this.db.setAlarm(Date.now()+100)
  }
  private async write(remote:TenantStore,plane:Plane) {
    if(this.plane!==plane) throw new StorageError()
    try{
      const {state,appended}=plane.checkpoint(this.auditOffset)
      await remote.save(chunks(state),this.auditOffset,appended.map(chunks))
      this.auditOffset+=appended.length
    }catch(e){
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
      chunks(state).forEach((part,i)=>sql.exec('INSERT INTO snapshot VALUES (?,?)',i,part))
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
      await this.db.setAlarm(Date.now()+30000)
    }
  }
  private async dispatch() {
    const plane=this.plane
    if(!plane||!this.canDispatch()) return
    if(await this.license(plane.manifest().tenant_id)){
      await this.db.setAlarm(Date.now()+60000)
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
    await this.db.setAlarm(Date.now()+(res.ok?100:30000))
  }
  async fetch(request:Request) {
    try{return await this.handle(request)}catch(e){return failure(e)}
  }
  private async handle(request:Request) {
    let dirty=false
    let active:Plane|undefined
    try {
      ai.assertModel(this.env.ASTRA_MODEL_ID)
      const {session,method,path,locale,body,intake}=await request.json() as Data
      const error=surfaceError(session)
      if(error) return error
      const {identity,custom,manifest,adapter,surface}=session
      const principal=access.principal(identity,custom)
      const loaded=this.load(identity.tenant_id)
      if(loaded) await loaded
      const force=method!=='GET'||!this.plane||manifest.revision>this.plane.manifest().revision
      let navigation:object|undefined
      const locked=await this.license(identity.tenant_id,force,grant=>{
        if(path!=='/entitlements'&&path!=='/entitlements/sync')return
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
      if(old.tenant_id!==identity.tenant_id||manifest.tenant_id!==old.tenant_id) return json({},403)
      dirty=dirty||(method!=='GET'&&!intake&&!path.startsWith('/trust/'))||manifest.revision>old.revision
      if(manifest.revision>old.revision) plane.provision(manifest)
      if(manifest.revision<old.revision) return json({},409)
      if(intake){
        return await coreBridge(this.env.CORE,request,method,path,body,principal.tenant_id,{
          ...intake,verified:Boolean(session.credential),surface,adapter:adapter===true,
          stores:principal.store_ids,teams:principal.team_ids,productScoped:principal.product_scopes!==undefined,
          account:principal.account,permissions:principal.permissions
        })
      }
      const call=plane.session(identity,{custom,surface,locale,navigation,adapter:adapter===true,
        core:this.env.CORE?coreClient(this.env.CORE,request):undefined})
      if(method==='GET'&&path==='/sync/stream') {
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
      if(method==='POST'&&path==='/entitlements/sync'){
        access.requireGrant(principal,'rbac:manage')
        return json(await call('GET','/entitlements'))
      }
      if(method==='POST'&&path==='/bots/telemetry'){
        if(adapter!==true||!principal.account||!access.inScope(principal,body)) return json({},403)
        plane.ingest(body)
        return json({ok:true})
      }
      const result=await call(method,path,body)
      if(path==='/trust/audit/export'&&typeof result==='string')
        return new Response(result,{headers:{'Content-Type':'text/csv','Cache-Control':'no-store',
          'Content-Disposition':'attachment; filename="audit.csv"'}})
      return json(result)
    }catch(e){return failure(e)}
    finally {
      if(active&&dirty) {
        const saved=this.persist(active)
        if(saved) await saved
        if(this.canDispatch(active)) await this.db.setAlarm(Date.now()+100)
      } else if(active&&this.remote) await this.settled(active)
    }
  }
}
