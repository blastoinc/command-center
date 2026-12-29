import {call} from '../services'

export type Row=Record<string,any>
/** A database that web/blasto/tenants.blasto reaches with one of these bindings or addresses. */
export interface Database {
  mysql?:boolean
  access:{DB?:D1Binding,HYPERDRIVE?:object,MYSQL_URL?:string}
}
export type Saved={snapshot:Row[],audit:Row[]}

export type D1Binding={prepare(sql:string):unknown,batch(statements:any[]):Promise<unknown>}
export const d1=(DB:D1Binding):Database=>({access:{DB}})

export class StorageError extends Error {
  constructor(){super('Storage unavailable')}
}
// Calls at the same time each need their own connection. Never open more than this many at once.
// The compiled host keeps the same number of direct MySQL connections for the next calls.
const most=10
const queues=new WeakMap<Database,{busy:number,waiting:(()=>void)[]}>()
async function run<T=object>(db:Database,op:string,facts:object={},rows?:object):Promise<T>{
  let queue=queues.get(db)
  if(!queue) queues.set(db,queue={busy:0,waiting:[]})
  if(queue.busy<most) queue.busy++
  else await new Promise<void>(next=>queue.waiting.push(next))
  try{return await call<T>('store.'+op,{mysql:Boolean(db.mysql),...facts},db.access,rows&&JSON.stringify(rows))}
  catch(e){
    // A reason from the program never holds an address, SQL or a stored value.
    console.error(JSON.stringify({event:'storage_error',code:(e as Error).message}))
    throw new StorageError()
  }finally{
    const next=queue.waiting.shift()
    if(next) next()
    else queue.busy--
  }
}

// Hex keys keep tenant IDs distinct under case-insensitive MySQL collations.
const encode=(tenant:string)=>Array.from(new TextEncoder().encode(tenant),n=>n.toString(16).padStart(2,'0')).join('')

const prepared=new WeakMap<Database,Promise<unknown>>()
function prepare(db:Database){
  let ready=prepared.get(db)
  if(!ready){
    ready=run(db,'prepare')
    prepared.set(db,ready)
    ready.catch(()=>prepared.delete(db))
  }
  return ready
}
/** Hex keys of all tenants with saved state. */
export async function tenantKeys(db:Database){
  await prepare(db)
  const keys:string[]=[]
  for(;;){
    const rows=await run<Row[]>(db,'tenants',{after:keys.at(-1)??''})
    if(!rows.length) return keys
    keys.push(...rows.map(r=>String(r.tenant)))
  }
}

// One call holds up to 1 MiB of text, which the program quotes again for the database.
const callSize=400000,callRows=250
const encoder=new TextEncoder()
type Rows={snapshot:string[],audit:string[]}
/** Rows in groups that each fit one call. Each row is the inside of a JSON list. */
function groups(rows:Rows){
  const all:Rows[]=[]
  let size=Infinity,count=0
  for(const kind of ['snapshot','audit'] as const) for(const row of rows[kind]){
    const weight=encoder.encode(JSON.stringify(row)).length
    if(size+weight>callSize||count===callRows){
      all.push({snapshot:[],audit:[]})
      size=count=0
    }
    all.at(-1)![kind].push(row)
    size+=weight
    count++
  }
  return all
}
const inside=(...values:(string|number)[])=>JSON.stringify(values).slice(1,-1)
const day=(ago=0)=>'stage-'+new Date(Date.now()-ago*86400000).toISOString().slice(0,10)

/** One tenant. web/blasto/tenants.blasto holds the SQL and makes the calls. */
export class TenantStore {
  license?:string
  private key=''
  private revision=0
  constructor(private db:Database){}
  private open(create=false){
    return run<{revision:number,license:string|null}>(this.db,'open',{key:this.key,create})
  }
  private async pages(audit:boolean){
    const rows:Row[]=[]
    for(let seq=-1,part=-1;;){
      const page=await run<Row[]>(this.db,'page',{key:this.key,audit,seq,part})
      if(!page.length) return rows
      rows.push(...page)
      const last=page.at(-1)!
      part=last.part
      if(audit) seq=last.seq
    }
  }
  async load(tenant:string):Promise<Saved>{
    this.key=encode(tenant)
    await prepare(this.db)
    // Pages are separate queries, so read again if another process saved in between.
    for(let attempt=0,start=await this.open(true);attempt<3;attempt++){
      const saved={snapshot:await this.pages(false),audit:await this.pages(true)}
      const end=await this.open()
      if(end.revision===start.revision){
        this.revision=end.revision
        this.license=end.license??undefined
        return saved
      }
      start=end
    }
    throw new StorageError()
  }
  async save(snapshot:string[],offset:number,entries:string[][]){
    const next=this.revision+1
    let calls=groups({snapshot:snapshot.map((value,part)=>inside(part,value)),
      audit:entries.flatMap((parts,i)=>parts.map((value,part)=>inside(offset+i,part,value)))})
    let stage:string|undefined
    if(calls.length>1){
      // Too much for one call. Put it aside first, then move all of it in one transaction.
      stage=day()+'-'+crypto.randomUUID()
      for(const [i,rows] of calls.entries()) await run(this.db,'stage',{stage,...(i?{}:{expired:day(1)})},rows)
      calls=[]
    }
    await run(this.db,'save',{key:this.key,next,stage},calls[0]??{snapshot:[],audit:[]})
    this.revision=next
  }
  async setLicense(license?:string){
    await run(this.db,'license',{key:this.key,license})
    this.license=license
  }
}
