import core from '../../shared/control-plane.js'
import ai from '../../shared/ai-gateway.js'
import sync from '../../shared/sync-hub.js'
import access from '../../shared/rbac.js'

type Data = Record<string, any>
type Binding = {fetch(request: Request): Promise<Response>}
type Env = {
  ASTRA_MODEL_ID: string
  IDENTITY: Binding
  ASTRA?: Binding
  ADAPTERS?: Binding
  TENANTS: { idFromName(name:string):unknown, get(id:unknown):Binding }
}
type StorageContext = {
  storage: {
    sql: {exec(sql:string,...values:unknown[]):Iterable<Data>}
    transactionSync(fn:()=>void):void
    setAlarm(at:number):Promise<void>
  }
  blockConcurrencyWhile<T>(fn:()=>Promise<T>):Promise<T>
}
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
function failure(e:unknown) {
  const status=e instanceof ai.AstraModelViolationError?503:(e as Data)?.status||400
  return json({error:status===503?'model_unavailable':'request_failed'},status)
}
function post(url:string,data:unknown,signal?:AbortSignal) {
  return new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal})
}
export default {
  async fetch(request:Request,env:Env) {
    try {
      ai.assertModel(env.ASTRA_MODEL_ID)
      const url=new URL(request.url)
      if(request.method==='GET'&&url.pathname==='/api/health') return json({ok:true,model_id:ai.MODEL})
      if(!url.pathname.startsWith('/api/')) return json({},404)
      if(request.method!=='GET' && (!request.headers.get('content-type')?.startsWith('application/json')
        || (request.headers.has('origin')&&request.headers.get('origin')!==url.origin))) return json({},403)
      // Only the identity binding can assert roles, adapter access or a verified signed manifest.
      const response=await env.IDENTITY.fetch(new Request('https://identity/session',{headers:{
        authorization:request.headers.get('authorization')||'',cookie:request.headers.get('cookie')||''
      }}))
      if(!response.ok) return json({},401)
      const session=await response.json() as Data
      const tenant=session.identity?.tenant_id
      if(!access.validId(tenant)||tenant!==session.manifest?.tenant_id) return json({},403)
      const raw=request.method==='GET'?'':await request.text()
      if(raw.length>65536) return json({},413)
      const packet={session,method:request.method,path:url.pathname.slice(4),
        surface:request.headers.get('x-surface')||'web',locale:request.headers.get('accept-language')?.startsWith('es')?'es':'en',
        body:raw?JSON.parse(raw):{}}
      return await env.TENANTS.get(env.TENANTS.idFromName(tenant)).fetch(post('https://tenant/dispatch',packet))
    } catch(e){return failure(e)}
  }
}

export class Tenant {
  private plane!: InstanceType<typeof core.ControlPlane>
  private db: StorageContext['storage']
  private auditOffset=0
  constructor(ctx:StorageContext,private env:Env) {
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
        const response=await this.env.ASTRA!.fetch(post('https://astra/turn',payload,signal))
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
  async alarm() {
    const dispatch=this.plane.nextDispatch()
    if(!dispatch||!this.env.ADAPTERS) return
    const {entry,record}=dispatch
    const res=await this.env.ADAPTERS.fetch(post('https://adapters/dispatch',{entry,record}))
    if(res.ok) {
      this.plane.acknowledge(entry.id)
      this.persist()
    }
    await this.db.setAlarm(Date.now()+(res.ok?100:30000))
  }
  async fetch(request:Request) {
    let dirty=!this.plane
    try {
      ai.assertModel(this.env.ASTRA_MODEL_ID)
      const {session,method,path,surface,locale,body}=await request.json() as Data
      const {identity,custom,manifest,adapter}=session
      const principal=access.principal(identity,custom)
      if(!this.plane) this.init({manifest})
      const old=this.plane.manifest()
      if(old.tenant_id!==identity.tenant_id||manifest.tenant_id!==old.tenant_id) return json({},403)
      dirty=dirty||method!=='GET'||manifest.revision>old.revision
      if(manifest.revision>old.revision) this.plane.provision(manifest)
      if(manifest.revision<old.revision) return json({},409)
      const call=this.plane.session(identity,{custom,surface,locale,adapter:adapter===true})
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
      return json(await call(method,path,body))
    }catch(e){return failure(e)}
    finally {
      if(this.plane&&dirty) {
        this.persist()
        if(this.plane.hasWork()&&this.env.ADAPTERS) await this.db.setAlarm(Date.now()+100)
      }
    }
  }
}
