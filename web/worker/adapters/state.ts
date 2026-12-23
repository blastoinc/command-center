import {spawnSync} from 'node:child_process'
import {mkdirSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import type {DatabaseSync,SQLInputValue} from 'node:sqlite'
import {Tenant,type Env,type StorageContext} from '../index'
import {tenantKeys} from './database'

function postgres(url:string){
  const connection=new URL(url)
  if(!['postgresql:','postgres:'].includes(connection.protocol)) throw Error('Invalid DATABASE_URL')
  const env={PATH:process.env.PATH,PGDATABASE:decodeURIComponent(connection.pathname.slice(1)),
    PGHOST:connection.hostname.replace(/^\[|\]$/g,''),PGPORT:connection.port||'5432',
    PGUSER:decodeURIComponent(connection.username),PGPASSWORD:decodeURIComponent(connection.password),
    PGSSLMODE:connection.searchParams.get('sslmode')||'verify-full',PGCONNECT_TIMEOUT:'5'}
  function query(input:string){
    const result=spawnSync('psql',['-XqAtw','-v','ON_ERROR_STOP=1'],{
      env,input,encoding:'utf8',maxBuffer:256*1024*1024})
    if(result.status!==0) throw Error('Postgres unavailable')
    return result.stdout.trim()
  }
  query('CREATE TABLE IF NOT EXISTS cc_state(id text PRIMARY KEY, data text);')
  return {
    ids:()=>query('SELECT id FROM cc_state;').split('\n').filter(Boolean),
    load:(id:string)=>query(`SELECT data FROM cc_state WHERE id='${id}';`),
    save(id:string,data:string){
      const encoded=Buffer.from(data).toString('base64')
      query(`INSERT INTO cc_state VALUES ('${id}','${encoded}') ON CONFLICT(id) DO UPDATE SET data=excluded.data;`)
    }
  }
}
export async function nativeState(config:NodeJS.ProcessEnv){
  const {DatabaseSync}=await import('node:sqlite')
  const backend=config.STORAGE_BACKEND||'sqlite'
  if(['d1','hyperdrive'].includes(backend))
    throw Error(`STORAGE_BACKEND=${backend} requires Cloudflare Workers. Use mysql with DATABASE_URL on Node.`)
  if(!['sqlite','postgres','mysql'].includes(backend)) throw Error('Invalid STORAGE_BACKEND')
  if(backend!=='sqlite'&&!config.DATABASE_URL) throw Error('Missing DATABASE_URL')
  const pg=backend==='postgres'?postgres(config.DATABASE_URL!):null
  const my=backend==='mysql'?(await import('./mysql')).mysql(config.DATABASE_URL!):undefined
  const tenants=my?await tenantKeys(my):[]
  const root=config.SQLITE_PATH||'./data'
  if(!pg&&!my) mkdirSync(root,{recursive:true})
  const actors=new Map<string,{fetch:(r:Request)=>Promise<Response>,close:()=>Promise<void>}>()
  let env:Env
  function open(id:string,resume=false){
    if(!/^(?:[a-f0-9]{2})+$/.test(id)) throw Error('Invalid tenant key')
    const existing=actors.get(id)
    if(existing) return existing
    const db:DatabaseSync=new DatabaseSync(pg||my?':memory:':join(root,id+'.sqlite'))
    db.exec('CREATE TABLE IF NOT EXISTS timer(id INTEGER PRIMARY KEY, at INTEGER)')
    const schemas={
      snapshot:'part INTEGER PRIMARY KEY, value TEXT',
      audit:'seq INTEGER, part INTEGER, value TEXT, PRIMARY KEY(seq,part)',
      license:'id INTEGER PRIMARY KEY, value TEXT',
      timer:'id INTEGER PRIMARY KEY, at INTEGER'
    }
    const saved=pg?.load(id)
    if(saved){
      const rows=JSON.parse(Buffer.from(saved,'base64').toString())
      for(const [table,schema] of Object.entries(schemas)){
        if(!rows[table]) continue
        db.exec('CREATE TABLE IF NOT EXISTS '+table+'('+schema+')')
        for(const row of rows[table]){
          db.prepare('INSERT INTO '+table+' VALUES ('+Object.keys(row).map(()=>'?').join(',')+')').run(...Object.values(row) as SQLInputValue[])
        }
      }
    }
    let broken=false
    function flush(){
      if(!pg) return
      const tables:Record<string,unknown>={}
      for(const table of ['snapshot','audit','license','timer']){
        const schema=db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(table)?.sql
        if(schema) tables[table]=db.prepare('SELECT * FROM '+table).all()
      }
      try{pg.save(id,JSON.stringify(tables))}catch(e){broken=true;throw e}
    }
    let timer:NodeJS.Timeout|undefined
    let closing=false
    let tail=Promise.resolve()
    function enqueue<T>(fn:()=>Promise<T>){
      const next=tail.then(()=>{
        if(broken) throw Error('Restart required')
        return fn()
      })
      tail=next.then(()=>{},()=>{})
      return next
    }
    function schedule(at:number){
      clearTimeout(timer)
      if(closing) return
      const current=setTimeout(()=>void enqueue(async()=>{
        if(current!==timer||closing) return
        await actor.alarm()
        if(current===timer){
          db.exec('DELETE FROM timer')
          flush()
        }
      }).catch(()=>{if(!broken)schedule(Date.now()+30000)}),Math.max(1,at-Date.now()))
      timer=current
    }
    const ctx:StorageContext={
      id:{name:Buffer.from(id,'hex').toString()},
      blockConcurrencyWhile:fn=>fn(),
      storage:{
        sql:{exec(sql,...values){
          const stmt=db.prepare(sql)
          if(sql.startsWith('SELECT')) return stmt.all(...values as SQLInputValue[])
          stmt.run(...values as SQLInputValue[])
          if(/^(INSERT|DELETE).*license/.test(sql)) flush()
          return []
        }},
        transactionSync(fn){
          db.exec('BEGIN')
          try{fn();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');broken=true;throw e}
          flush()
        },
        async setAlarm(at){
          db.prepare('INSERT OR REPLACE INTO timer VALUES(1,?)').run(at)
          flush()
          schedule(at)
        }
      }
    }
    const actor=new Tenant(ctx,env)
    // MySQL keeps no timer. The first alarm loads the tenant and resumes any pending work.
    const at=resume?Date.now():db.prepare('SELECT at FROM timer').get()?.at
    if(at) schedule(Number(at))
    const binding={fetch:(r:Request)=>enqueue(()=>actor.fetch(r)),async close(){closing=true;clearTimeout(timer);await tail;db.close()}}
    actors.set(id,binding)
    return binding
  }
  return {
    bind(settings:Omit<Env,'TENANTS'>){
      env={...settings,DATABASE:my,TENANTS:{idFromName:name=>Buffer.from(name).toString('hex'),get:key=>open(String(key))}}
      for(const id of tenants) open(id,true)
      if(!my) for(const id of pg?pg.ids():readdirSync(root).filter(f=>f.endsWith('.sqlite')).map(f=>f.slice(0,-7))) open(id)
      return env
    },
    async close(){
      await Promise.all([...actors.values()].map(a=>a.close()))
      await my?.close()
    }
  }
}
