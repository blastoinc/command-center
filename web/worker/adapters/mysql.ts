import type {Database} from './database'
import {configure} from '../blasto-runtime'

export type HyperdriveBinding={connectionString:string}
/** Hyperdrive pools the origin connections. The hop to it stays inside the Workers runtime. */
export function hyperdrive(binding?:HyperdriveBinding):Database{
  // Only the scheme of the connection string leaves this file.
  configure('adapter.hyperdrive',{bound:Boolean(binding),scheme:binding?.connectionString.split(':')[0]})
  return {mysql:true,access:{HYPERDRIVE:binding}}
}

/** A direct connection, encrypted and verified unless sslmode=disable. */
export function mysql(value:string):Database{
  const url=new URL(value)
  const {verify}=configure<{verify:boolean}>('adapter.database',{kind:'mysql',protocol:url.protocol,
    sslmode:url.searchParams.get('sslmode')})
  url.search='?ssl-mode='+(verify?'VERIFY_IDENTITY':'DISABLED')
  return {mysql:true,access:{MYSQL_URL:url.href}}
}
