import {createConnection,createPool,type Connection,type ConnectionOptions} from 'mysql2/promise'
import type {Database,Row} from './database'

const defaults:ConnectionOptions={disableEval:true,charset:'utf8mb4',connectTimeout:10000}
type Use=<T>(run:(connection:Connection)=>Promise<T>)=>Promise<T>
function database(use:Use):Database{
  return {
    mysql:true,
    batch:statements=>use(async connection=>{
      // Hyperdrive rejects protocol-level prepared statements, so use query and not execute.
      const query=async(sql:string,values:(string|number)[]=[])=>{
        const [rows]=await connection.query({sql,values,timeout:15000})
        return Array.isArray(rows)?rows as Row[]:[]
      }
      await query('START TRANSACTION')
      try{
        const results:Row[][]=[]
        for(const [sql,...values] of statements) results.push(await query(sql,values))
        await query('COMMIT')
        return results
      }catch(e){
        await query('ROLLBACK').catch(()=>{})
        throw e
      }
    })
  }
}

export type HyperdriveBinding={
  connectionString:string,host:string,port:number,user:string,password:string,database:string
}
export function hyperdrive(binding?:HyperdriveBinding):Database{
  if(!binding) throw Error('STORAGE_BACKEND=hyperdrive requires the HYPERDRIVE binding')
  if(/^postgres/i.test(binding.connectionString)) throw Error('HYPERDRIVE must connect to a MySQL database')
  const {host,port,user,password,database:name}=binding
  return database(async run=>{
    // Hyperdrive pools the origin connections. The hop to it stays inside the Workers runtime.
    const connection=await createConnection({...defaults,host,port,user,password,database:name,allowPublicKeyRetrieval:true})
    connection.on('error',()=>{})
    try{
      const result=await run(connection)
      await connection.end()
      return result
    }catch(e){
      connection.destroy()
      throw e
    }
  })
}

export function mysql(value:string):Database&{close():Promise<void>}{
  const url=new URL(value)
  const mode=url.searchParams.get('sslmode')||'verify-full'
  if(url.protocol!=='mysql:'||!['verify-full','disable'].includes(mode)) throw Error('Invalid DATABASE_URL')
  const pool=createPool({...defaults,connectionLimit:10,
    host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port||3306),
    user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),
    database:decodeURIComponent(url.pathname.slice(1)),
    ...(mode==='disable'?{allowPublicKeyRetrieval:true}:{ssl:{verifyIdentity:true}})})
  const db=database(async run=>{
    const connection=await pool.getConnection()
    try{
      const result=await run(connection)
      connection.release()
      return result
    }catch(e){
      connection.destroy()
      throw e
    }
  })
  return {...db,close:()=>pool.end()}
}
