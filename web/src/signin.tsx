import {useEffect,useRef} from 'react'

export type Auth={authenticated:boolean,sso_enabled:boolean,sso_login_url:string}

export const SIGN_IN_ERRORS=[
  'invalid_request','invalid_credentials','invalid_state','sign_in_failed','access_denied',
  'mfa_required','identity_unavailable','sso_not_configured','turnstile_failed','network'
] as const
export type SignInError=typeof SIGN_IN_ERRORS[number]

const ERROR_KEYS:Record<SignInError,string>={
  invalid_request:'signInErrorInvalidRequest',
  invalid_credentials:'signInErrorInvalidCredentials',
  invalid_state:'signInErrorInvalidState',
  sign_in_failed:'signInErrorFailed',
  access_denied:'signInErrorAccessDenied',
  mfa_required:'signInErrorMfaRequired',
  identity_unavailable:'signInErrorUnavailable',
  sso_not_configured:'signInErrorNotConfigured',
  turnstile_failed:'signInErrorTurnstile',
  network:'signInErrorNetwork'
}

export function signInErrorCode(value:unknown):SignInError|''{
  return typeof value==='string'&&(SIGN_IN_ERRORS as readonly string[]).includes(value)?value as SignInError:''
}

export function takeSignInError(search:string,replace?:(url:string)=>void){
  const params=new URLSearchParams(search.startsWith('?')?search.slice(1):search)
  const raw=params.get('signin_error')
  if(raw===null) return ''
  params.delete('signin_error')
  const next=params.toString()
  replace?.((typeof location==='undefined'?'/':location.pathname)+(next?'?'+next:'')+
    (typeof location==='undefined'?'':location.hash))
  return signInErrorCode(raw)||'sign_in_failed'
}

export function SignInErrorBanner({error,t}:{error:string,t:(key:string)=>string}){
  const banner=useRef<HTMLDivElement>(null)
  const code=signInErrorCode(error)|| (error?'sign_in_failed':'')
  useEffect(()=>{
    if(!code) return
    banner.current?.scrollIntoView({block:'nearest',behavior:'smooth'})
    banner.current?.focus()
  },[code])
  if(!code) return null
  return <div ref={banner} className="signin-error" role="alert" aria-live="assertive" tabIndex={-1}>
    <span className="signin-error-icon" aria-hidden="true">!</span>
    <div>
      <strong>{t('signInErrorTitle')}</strong>
      <p>{t(ERROR_KEYS[code])}</p>
    </div>
  </div>
}

export function SignIn({auth,t,error}:{auth:Auth,t:(key:string)=>string,error?:string}){
  return <section className="signin card">
    <SignInErrorBanner error={error||''} t={t}/>
    <h2>{t('signIn')}</h2>
    <a className="btn btn-primary" href={auth.sso_login_url}>{t('signInCore')}</a>
  </section>
}
