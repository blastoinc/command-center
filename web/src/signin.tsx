export type Auth={authenticated:boolean,sso_enabled:boolean,sso_login_url:string}

export function SignIn({auth,t}:{auth:Auth,t:(key:string)=>string}){
  return <section className="signin">
    <h2>{t('signIn')}</h2>
    <a href={auth.sso_login_url}>{t('signInCore')}</a>
  </section>
}
