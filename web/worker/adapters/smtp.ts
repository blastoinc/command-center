import {ready,type Sender} from './bindings'
import {configure} from '../blasto-runtime'
import {call} from '../services'

/** web/blasto/mail.blasto writes and sends each message. */
export function smtp(env:NodeJS.ProcessEnv):Sender{
  return async(to,subject,text)=>{
    const {url,...way}=configure<{url:string,relay:boolean,starttls:boolean}>('adapter.smtp',{host:env.SMTP_HOST,
      secure:env.SMTP_SECURE,port:env.SMTP_PORT,user:Boolean(env.SMTP_USER)})
    const mail={from:env.EMAIL_FROM||'',to,subject,text}
    ready(mail)
    await call('mail.send',{...way,...mail},{SMTP_URL:url,SMTP_USER:env.SMTP_USER,SMTP_PASSWORD:env.SMTP_PASS})
  }
}
