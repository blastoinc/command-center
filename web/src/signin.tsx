import {useState} from 'react'

export type Auth={ownerNeeded:boolean,inviteRequired:boolean}
type Props={auth:Auth,t:(key:string)=>string,submit:(path:string,body:Record<string,string>)=>Promise<void>}
const errors=['invalid_credentials','invalid_password','invalid_request','owner_exists',
  'invite_required','invite_rejected','invite_unavailable']

export function SignIn({auth,t,submit}:Props){
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const setup=auth.ownerNeeded
  async function send(form:HTMLFormElement){
    if(busy)return
    const body:Record<string,string>={}
    new FormData(form).forEach((value,key)=>{if(typeof value==='string'&&value) body[key]=value})
    setBusy(true);setError('')
    try{await submit(setup?'/auth/setup':'/auth/login',body)}
    catch(e){
      const code=(e as {error?:string}|undefined)?.error
      setError(code&&errors.includes(code)?'auth_'+code:'auth_unavailable')
    }finally{setBusy(false)}
  }
  return <form className="signin" onSubmit={e=>{e.preventDefault();void send(e.currentTarget)}}>
    <h2>{t(setup?'ownerSetup':'signIn')}</h2>
    {setup&&<p>{t('ownerSetupHint')}</p>}
    {error&&<p role="alert">{t(error)}</p>}
    <label>{t(setup?'username':'usernameOrEmail')}
      <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={setup?100:254} required/></label>
    {setup&&<label>{t('email')}<input name="email" type="email" autoComplete="email" maxLength={254} required/></label>}
    <label>{t('password')}
      <input name="password" type="password" autoComplete={setup?'new-password':'current-password'}
        minLength={setup?8:undefined} maxLength={1024} required/></label>
    {setup&&<small>{t('passwordHint')}</small>}
    {setup&&auth.inviteRequired&&<label>{t('inviteCode')}<input name="invite_code" autoComplete="off" required/></label>}
    <button type="submit" disabled={busy}>{t(setup?'createOwner':'signIn')}</button>
  </form>
}
