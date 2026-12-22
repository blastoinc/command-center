import en from '../../shared/locales/en.json' with { type: 'json' }
import es from '../../shared/locales/es.json' with { type: 'json' }

export function Billing({url,lang}:{url:string,lang:string}){
  const t=lang==='es'?es:en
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
