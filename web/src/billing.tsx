const COPY = {
  en: {"billingTitle":"Subscription suspended","billingBody":"Your data is saved. Renew your subscription to restore access.","billingRenew":"Renew subscription","retry":"Retry"},
  es: {"billingTitle":"Suscripción suspendida","billingBody":"Sus datos se conservan. Renueve su suscripción para recuperar el acceso.","billingRenew":"Renovar la suscripción","retry":"Volver a intentar"},
} as const

export function Billing({url,lang}:{url:string,lang:string}){
  const t=lang==='es'?COPY.es:COPY.en
  return <main>
    <header><strong>Command Center Web</strong></header>
    <section role="alert">
      <h1>{t.billingTitle}</h1>
      <p>{t.billingBody}</p>
      <a href={url} rel="noreferrer">{t.billingRenew}</a>
      <button onClick={()=>location.reload()}>{t.retry}</button>
    </section>
  </main>
}
