import {ActionButton,ThemeControl,explain,type Translate} from './ui'
import {markSignedOut} from './signin'
import {AppSwitcher} from './switcher'
import {TopBar} from './shell'

const COPY = {
  en: {"billingTitle":"Subscription suspended","billingBody":"Your data is saved. Renew your subscription to restore access.","billingRenew":"Renew subscription","retry":"Retry","billingStill":"The subscription is still suspended.","signOut":"Sign out","billingPlanFree":"Plan: Blasto Free · 1 active project · 1 worker","billingUpgrade":"Upgrade"},
  es: {"billingTitle":"Suscripción suspendida","billingBody":"Sus datos se conservan. Renueve su suscripción para recuperar el acceso.","billingRenew":"Renovar la suscripción","retry":"Volver a intentar","billingStill":"La suscripción sigue suspendida.","signOut":"Cerrar sesión","billingPlanFree":"Plan: Blasto Free · 1 proyecto activo · 1 worker","billingUpgrade":"Mejorar el plan"},
} as const

type Props={url:string,lang:string,t?:Translate,check?:()=>Promise<boolean>,signOut?:()=>void}
export function PlanStatus({plan,url,lang}:{plan?:string,url:string,lang:string}){
  if(plan!=='free')return null
  const t=lang==='es'?COPY.es:COPY.en
  return <p className="billing-plan">{t.billingPlanFree}{' '}
    <a href={url} rel="noreferrer">{t.billingUpgrade}</a></p>
}
export function Billing({url,lang,t:translate=key=>key,check=async()=>true,signOut}:Props){
  const t=lang==='es'?COPY.es:COPY.en
  async function retry(){
    const licensed=await check().catch(error=>{throw explain(error,translate)})
    if(!licensed)throw Error(t.billingStill)
    location.reload()
  }
  async function leave(){
    if(signOut){signOut();return}
    const logout=await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      .then(result=>result.json()).catch(()=>null) as {logout_url?:string}|null
    markSignedOut()
    location.assign(logout?.logout_url||'/')
  }
  return <>
    <TopBar t={key=>key==='signOut'?t.signOut:translate(key)} signOut={leave}
      switcher={<AppSwitcher session={null} load={async()=>null} t={translate}/>}/>
    <main>
      <section role="alert" className="card billing">
        <h1 className="page-title">{t.billingTitle}</h1>
        <p>{t.billingBody}</p>
        <div className="action-group">
          <a className="btn btn-primary" href={url} rel="noreferrer">{t.billingRenew}</a>
          <ActionButton action={retry} pending={translate('checking')}>{t.retry}</ActionButton>
        </div>
      </section>
      <ThemeControl t={translate}/>
    </main>
  </>
}
