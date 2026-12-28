import {decide} from '../blasto-runtime'

export interface Objects {
  get(key:string):Promise<Uint8Array|null>
  put(key:string,data:Uint8Array):Promise<void>
  delete(key:string):Promise<void>
}
export type Mail={from:string,to:string,subject:string,text:string}
export type Sender=(to:string,subject:string,text:string)=>Promise<void>
/** The program rejects addresses and subjects that could add header lines. */
export function ready(mail:Mail){decide('edge.mail',mail)}
