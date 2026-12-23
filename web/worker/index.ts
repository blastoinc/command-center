import {check,type LicenseEnv} from './license'
import {local,cookie} from './local'
import core from '../../shared/control-plane.js'
import ai from '../../shared/ai-gateway.js'
import sync from '../../shared/sync-hub.js'
import access from '../../shared/rbac.js'
import trust from '../../shared/trust-guardrails.js'
import {verifyBearer,type SsoConfig} from './sso.ts'

type Data = Record<string, any>
type Binding = {fetch(request: Request): Promise<Response>}
export type Env = SsoConfig & LicenseEnv & {
  OBJECTS?:import("./adapters/bindings").Objects
  SEND?:import("./adapters/bindings").Sender
  BLASTO_LOCAL_MODE?:string
  ASTRA_MODEL_ID: string
  IDENTITY?: Binding
  CORE?: Binding
  ASTRA?: Binding
  ASTRA_URL?: string
  ASTRA_TOKEN?: string
  ADAPTERS?: Binding
  ADAPTERS_URL?: string
  ADAPTERS_TOKEN?: string
  TENANTS: { idFromName(name:string):unknown, get(id:unknown):Binding }
}
export type StorageContext = {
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
    if(/^Bearer\b/i.test(authorization) && (env.SSO_CLIENT_ID!==undefined||env.SSO_ISSUER_URL!==undefined))
      return await verifyBearer(authorization,env)
    if(!env.IDENTITY) return null
    const response=await env.IDENTITY.fetch(new Request('https://identity/session',{headers:{
      authorization,cookie:request.headers.get('cookie')||''
    }}))
    if(response.ok) cookies.push(...(response.headers.getSetCookie?.()??[]))
    return response.ok?await response.json() as Data:null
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
        if(!url.pathname.startsWith('/api/')) return json({},404)
        const health=request.method==='GET'&&url.pathname==='/api/health'
        if(health&&!request.headers.has('authorization')&&!request.headers.has('cookie'))
          return json({ok:true,model_id:ai.MODEL})
        if(request.method!=='GET' && (!request.headers.get('content-type')?.startsWith('application/json')
          || (!cors&&request.headers.has('origin')&&request.headers.get('origin')!==url.origin))) return json({},403)
        const session=await authenticate(request,env,cookies)
        if(!session) return json({},401)
        const error=surfaceError(session)
        if(error) return error
        if(health) return json({ok:true,model_id:ai.MODEL})
        const tenant=session.identity?.tenant_id
        if(!access.validId(tenant)||tenant!==session.manifest?.tenant_id) return json({},403)
        const raw=request.method==='GET'?'':await request.text()
        if(raw.length>65536) return json({},413)
        const isTrust=url.pathname.startsWith('/api/trust/')
        const packet={session,method:request.method,path:url.pathname.slice(4),
          locale:request.headers.get('accept-language')?.startsWith('es')?'es':'en',
          body:raw?JSON.parse(raw):isTrust&&request.method==='GET'?Object.fromEntries(url.searchParams):{}}
        const dispatch=post(url.origin+'/dispatch',packet)
        if(env.CORE&&(isTrust||packet.path==='/confirm')){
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

export class Tenant {
  private plane!: InstanceType<typeof core.ControlPlane>
  private db: StorageContext['storage']
  private auditOffset=0
  private env:Env
  constructor(ctx:StorageContext,env:Env) {
    this.env=env
    ai.assertModel(env.ASTRA_MODEL_ID)
    this.db=ctx.storage
    const sql=this.db.sql
    sql.exec('CREATE TABLE IF NOT EXISTS snapshot(part INTEGER PRIMARY KEY, value TEXT)')
    const data=Array.from(sql.exec('SELECT value FROM snapshot ORDER BY part'),r=>r.value).join('')
    sql.exec('CREATE TABLE IF NOT EXISTS audit(seq INTEGER, part INTEGER, value TEXT, PRIMARY KEY(seq,part))')
    if(data) {
      const state=JSON.parse(data)
      const log:string[]=[]
      for(const row of sql.exec('SELECT seq,value FROM audit ORDER BY seq,part'))
        log[row.seq]=(log[row.seq]||'')+row.value
      this.auditOffset=log.length
      state.audit=log.map(line=>JSON.parse(line))
      this.init({state})
    }
  }
  private init(initial:Data) {
    const options:any={...initial,model:this.env.ASTRA_MODEL_ID,
      log:(event:Data)=>console.info(JSON.stringify(event)),
      provider:async(payload:Data,signal:AbortSignal)=>{
        const response=await service(this.env,'ASTRA',payload,signal)
        return response.ok?response.json():{status:response.status}
      }}
    this.plane=new core.ControlPlane(options)
  }
  private persist() {
    const {state,appended}=this.plane.checkpoint(this.auditOffset)
    const chunks=(row:unknown)=>JSON.stringify(row).match(/[\s\S]{1,60000}/gu) || []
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
  private license(id:string,force=true){
    const result=this.checking.then(()=>check(this.env,this.db,id,force))
    this.checking=result.then(()=>{},()=>{})
    return result
  }
  async alarm() {
    if(!this.plane?.hasWork()||!(this.env.ADAPTERS||this.env.ADAPTERS_URL)) return
    if(await this.license(this.plane.manifest().tenant_id)){
      await this.db.setAlarm(Date.now()+60000)
      return
    }
    const dispatch=this.plane.nextDispatch()
    if(!dispatch) return
    const {entry,record}=dispatch
    const res=await service(this.env,'ADAPTERS',{entry,record})
    if(res.ok) {
      this.plane.acknowledge(entry.id)
      this.persist()
    }
    await this.db.setAlarm(Date.now()+(res.ok?100:30000))
  }
  async fetch(request:Request) {
    let dirty=false
    try {
      ai.assertModel(this.env.ASTRA_MODEL_ID)
      const {session,method,path,locale,body}=await request.json() as Data
      const error=surfaceError(session)
      if(error) return error
      const {identity,custom,manifest,adapter,surface}=session
      const principal=access.principal(identity,custom)
      const locked=await this.license(identity.tenant_id,method!=='GET'||!this.plane||manifest.revision>this.plane.manifest().revision)
      if(locked) return locked
      dirty=!this.plane
      if(!this.plane) this.init({manifest})
      const old=this.plane.manifest()
      if(old.tenant_id!==identity.tenant_id||manifest.tenant_id!==old.tenant_id) return json({},403)
      dirty=dirty||(method!=='GET'&&!path.startsWith('/trust/'))||manifest.revision>old.revision
      if(manifest.revision>old.revision) this.plane.provision(manifest)
      if(manifest.revision<old.revision) return json({},409)
      const call=this.plane.session(identity,{custom,surface,locale,adapter:adapter===true,
        core:this.env.CORE?coreClient(this.env.CORE,request):undefined})
      if(method==='GET'&&path==='/sync/stream') {
        const plane=this.plane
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
        this.plane.ingest(body)
        return json({ok:true})
      }
      const result=await call(method,path,body)
      if(path==='/trust/audit/export'&&typeof result==='string')
        return new Response(result,{headers:{'Content-Type':'text/csv','Cache-Control':'no-store',
          'Content-Disposition':'attachment; filename="audit.csv"'}})
      return json(result)
    }catch(e){return failure(e)}
    finally {
      if(this.plane&&dirty) {
        this.persist()
        if(this.plane.hasWork()&&(this.env.ADAPTERS||this.env.ADAPTERS_URL)) await this.db.setAlarm(Date.now()+100)
      }
    }
  }
}
