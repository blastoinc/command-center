import {ActionButton,ThemeControl,explain,type Translate} from './ui'

const COPY = {
  en: {"billingTitle":"Subscription suspended","billingBody":"Your data is saved. Renew your subscription to restore access.","billingRenew":"Renew subscription","retry":"Retry","billingStill":"The subscription is still suspended."},
  es: {"billingTitle":"Suscripción suspendida","billingBody":"Sus datos se conservan. Renueve su suscripción para recuperar el acceso.","billingRenew":"Renovar la suscripción","retry":"Volver a intentar","billingStill":"La suscripción sigue suspendida."},
} as const

type Props={url:string,lang:string,t?:Translate,check?:()=>Promise<boolean>}
export function Billing({url,lang,t:translate=key=>key,check=async()=>true}:Props){
  const t=lang==='es'?COPY.es:COPY.en
  async function retry(){
    const licensed=await check().catch(error=>{throw explain(error,translate)})
    if(!licensed)throw Error(t.billingStill)
    location.reload()
  }
  return <>
    <header className="app-header blasto-topbar"><strong className="topbar-title">Command Center Web</strong></header>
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
