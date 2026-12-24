import {decide} from '../blasto-runtime'

export interface Objects {
  get(key:string):Promise<Uint8Array|null>
  put(key:string,data:Uint8Array):Promise<void>
  delete(key:string):Promise<void>
}
export function r2(bucket:{
  get(key:string):Promise<{arrayBuffer():Promise<ArrayBuffer>}|null>
  put(key:string,data:Uint8Array):Promise<unknown>
  delete(key:string):Promise<void>
}):Objects{
  return {
    async get(key){const obj=await bucket.get(key);return obj?new Uint8Array(await obj.arrayBuffer()):null},
    async put(key,data){await bucket.put(key,data)},
    delete:key=>bucket.delete(key)
  }
}
export type Mail={from:string,to:string,raw:string}
export type Sender=(to:string,subject:string,text:string)=>Promise<void>
/** The program rejects addresses and subjects that could add header lines. */
export function message(from:string,to:string,subject:string,text:string):Mail{
  return {from,to,raw:decide('edge.mail',{from,to,subject,text})}
}
export function sendEmail<T>(binding:{send(mail:T):Promise<void>},Message:new(from:string,to:string,raw:string)=>T,from:string):Sender{
  return (to,subject,text)=>binding.send(new Message(from,to,message(from,to,subject,text).raw))
}
