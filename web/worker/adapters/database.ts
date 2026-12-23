export type Row=Record<string,any>
export type Statement=[sql:string,...values:(string|number)[]]
export interface Database {
  mysql?:boolean
  /** Runs every statement in one transaction and returns the rows of each. */
  batch(statements:Statement[]):Promise<Row[][]>
}
export type Saved={snapshot:Row[],audit:Row[]}

type Prepared={bind(...values:unknown[]):Prepared}
export type D1Binding={
  prepare(sql:string):Prepared
  batch(statements:Prepared[]):Promise<{results?:Row[]}[]>
}
export function d1(binding:D1Binding):Database{
  return {
    async batch(statements){
      const results=await binding.batch(statements.map(([sql,...values])=>
        values.length?binding.prepare(sql).bind(...values):binding.prepare(sql)))
      return results.map(r=>r.results??[])
    }
  }
}

export class StorageError extends Error {
  constructor(){super('Storage unavailable')}
}
async function run(db:Database,statements:Statement[]){
  try{return await db.batch(statements)}
  catch(e){
    // Driver messages can quote stored values, so log only the code.
    const {code,name}=e as {code?:string,name?:string}
    console.error(JSON.stringify({event:'storage_error',code:code??name}))
    throw new StorageError()
  }
}

// Hex keys keep tenant IDs distinct under case-insensitive MySQL collations.
const encode=(tenant:string)=>Array.from(new TextEncoder().encode(tenant),n=>n.toString(16).padStart(2,'0')).join('')

const prepared=new WeakMap<Database,Promise<unknown>>()
function prepare(db:Database){
  let ready=prepared.get(db)
  if(!ready){
    const options=db.mysql?' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4':''
    const tenant='tenant VARCHAR(200) NOT NULL'
    ready=run(db,[
      `CREATE TABLE IF NOT EXISTS cc_tenant(${tenant}, revision BIGINT NOT NULL, PRIMARY KEY(tenant))${options}`,
      `CREATE TABLE IF NOT EXISTS cc_snapshot(${tenant}, part INT NOT NULL, value MEDIUMTEXT NOT NULL, PRIMARY KEY(tenant,part))${options}`,
      `CREATE TABLE IF NOT EXISTS cc_audit(${tenant}, seq INT NOT NULL, part INT NOT NULL, value MEDIUMTEXT NOT NULL, PRIMARY KEY(tenant,seq,part))${options}`,
      `CREATE TABLE IF NOT EXISTS cc_license(${tenant}, value MEDIUMTEXT NOT NULL, PRIMARY KEY(tenant))${options}`
    ].map((sql):Statement=>[sql]))
    prepared.set(db,ready)
    ready.catch(()=>prepared.delete(db))
  }
  return ready
}
/** Hex keys of all tenants with saved state. */
export async function tenantKeys(db:Database){
  await prepare(db)
  const [rows]=await run(db,[['SELECT tenant FROM cc_tenant']])
  return rows.map(r=>String(r.tenant))
}

export class TenantStore {
  license?:string
  private key=''
  private revision=0
  constructor(private db:Database){}
  async load(tenant:string):Promise<Saved>{
    this.key=encode(tenant)
    await prepare(this.db)
    const [,[head],snapshot,audit,[license]]=await run(this.db,[
      [`INSERT ${this.db.mysql?'IGNORE':'OR IGNORE'} INTO cc_tenant VALUES (?,0)`,this.key],
      ['SELECT revision FROM cc_tenant WHERE tenant=?',this.key],
      ['SELECT value FROM cc_snapshot WHERE tenant=? ORDER BY part',this.key],
      ['SELECT seq,value FROM cc_audit WHERE tenant=? ORDER BY seq,part',this.key],
      ['SELECT value FROM cc_license WHERE tenant=?',this.key]
    ])
    this.revision=Number(head.revision)
    this.license=license?.value
    return {snapshot,audit}
  }
  async save(snapshot:string[],offset:number,entries:string[][]){
    const next=this.revision+1
    await run(this.db,[
      ['UPDATE cc_tenant SET revision=revision+1 WHERE tenant=?',this.key],
      // If another writer moved the revision, this duplicate key aborts the transaction.
      ['INSERT INTO cc_tenant SELECT tenant,revision FROM cc_tenant WHERE tenant=? AND revision<>?',this.key,next],
      ['DELETE FROM cc_snapshot WHERE tenant=?',this.key],
      ...snapshot.map((value,part):Statement=>['INSERT INTO cc_snapshot VALUES (?,?,?)',this.key,part,value]),
      ...entries.flatMap((parts,i)=>parts.map((value,part):Statement=>
        ['INSERT INTO cc_audit VALUES (?,?,?,?)',this.key,offset+i,part,value]))
    ])
    this.revision=next
  }
  async setLicense(value?:string){
    await run(this.db,[value===undefined?['DELETE FROM cc_license WHERE tenant=?',this.key]:
      ['REPLACE INTO cc_license VALUES (?,?)',this.key,value]])
    this.license=value
  }
}
