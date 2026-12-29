import worker,{Tenant as Base,type Env,type StorageContext} from './index'
import {hyperdrive,type HyperdriveBinding} from './adapters/mysql'

// The entry for STORAGE_BACKEND=hyperdrive. The default entry has no MySQL adapter.
export default worker
export class Tenant extends Base {
  constructor(ctx:StorageContext,env:Env&{HYPERDRIVE?:HyperdriveBinding}){
    super(ctx,env.STORAGE_BACKEND==='hyperdrive'?{...env,DATABASE:hyperdrive(env.HYPERDRIVE)}:env)
  }
}
