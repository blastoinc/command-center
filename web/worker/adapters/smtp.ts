import {connect,type Socket} from 'node:net'
import {connect as secure} from 'node:tls'
import {createInterface} from 'node:readline'
import {message,type Sender} from './bindings'

export function smtp(env:NodeJS.ProcessEnv):Sender{
  return async(to,subject,text)=>{
    const host=env.SMTP_HOST
    if(!host) throw Error('Missing SMTP_HOST')
    const mail=message(env.EMAIL_FROM||'',to,subject,text)
    const tls=env.SMTP_SECURE==='true'
    const port=Number(env.SMTP_PORT||(tls?465:587))
    let socket:Socket=tls?secure({host,port,servername:host}):connect({host,port})
    function reader(){
      socket.setTimeout(15000,()=>socket.destroy(Error('SMTP timeout')))
      return createInterface({input:socket,crlfDelay:Infinity})
    }
    let lines=reader()
    let replies=lines[Symbol.asyncIterator]()
    async function command(code:number,line?:string){
      if(line!==undefined) socket.write(line+'\r\n')
      while(true){
        const reply=await replies.next()
        if(reply.done||!reply.value.startsWith(String(code))) throw Error('SMTP rejected request')
        if(reply.value[3]!=='-') return
      }
    }
    try{
      await command(220)
      await command(250,'EHLO localhost')
      if(!tls&&(env.SMTP_USER||port===587)){
        await command(220,'STARTTLS')
        lines.close()
        socket=secure({socket,servername:host})
        lines=reader()
        replies=lines[Symbol.asyncIterator]()
        await command(250,'EHLO localhost')
      }
      if(env.SMTP_USER){
        const token=Buffer.from(['',env.SMTP_USER,env.SMTP_PASS||''].join('\0')).toString('base64')
        await command(235,'AUTH PLAIN '+token)
      }
      await command(250,'MAIL FROM:<'+mail.from+'>')
      await command(250,'RCPT TO:<'+to+'>')
      await command(354,'DATA')
      await command(250,mail.raw.replace(/^\./gm,'..')+'\r\n.')
      socket.end('QUIT\r\n')
    }finally{lines.close();socket.destroySoon()}
  }
}
