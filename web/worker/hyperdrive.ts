import worker,{Tenant as Base,type Env,type StorageContext} from './index'
import {hyperdrive,type HyperdriveBinding} from './adapters/mysql'

// The MySQL driver needs nodejs_compat. This separate entry keeps it out of the default Worker bundle.
export default worker
export class Tenant extends Base {
  constructor(ctx:StorageContext,env:Env&{HYPERDRIVE?:HyperdriveBinding}){
    super(ctx,env.STORAGE_BACKEND==='hyperdrive'?{...env,DATABASE:hyperdrive(env.HYPERDRIVE)}:env)
  }
}
