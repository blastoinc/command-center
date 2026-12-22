import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {discoverTrust,Guardrails,type Flags,type Screen} from '../src/trust'
import {readFileSync} from 'node:fs'
const en = JSON.parse(readFileSync(new URL('../../shared/locales/en.json', import.meta.url), 'utf8')) as Record<string, string>
const es = JSON.parse(readFileSync(new URL('../../shared/locales/es.json', import.meta.url), 'utf8')) as Record<string, string>

function render(flags:Flags,screen:Screen={},owner=true,lang='en'){
  const t=(key:string)=>(lang==='es'?es:en)[key as keyof typeof en]??key
  return renderToStaticMarkup(<Guardrails flags={flags} owner={owner} lang={lang} t={t}
    request={async()=>{throw Error()}} screen={screen} open={()=>{}}/>)
}

it('honors individual flags and ignores unknown versions and non-boolean features',()=>{
  const block={base:'/api/trust',api_version:'v1',kill_switch:true,approvals:'true',unknown:true}
  expect(discoverTrust({})).toBeUndefined()
  expect(discoverTrust({trust_guardrails:{...block,api_version:'v2'}})).toBeUndefined()
  const flags=discoverTrust({trust_guardrails:block})
  expect(flags).toEqual({kill_switch:true})
  const html=render(flags!)
  expect(html).toContain(en.pauseAll)
  expect(html).not.toContain(en.approvals)
})

it('displays localized approvals using escaped previews and translated error codes',()=>{
  const approval={id:'x',user:'user',actor:'actor-id',surface:'mobile',action:'mail',created_at:'2026-12-22T00:00:00Z',
    status:'pending',reason:'Review',preview:{value:'<tag>'},risk_tier:'high_risk' as const}
  const html=render({approvals:true,secret_redaction:true},{approval,error:{code:'paused'}},true,'es')
  for(const text of [es.high_risk,es.approve,es.deny,es.redaction,es.mobile,es.trust_paused,'actor-id','&lt;tag&gt;'])
    expect(html).toContain(text)
  expect(html).not.toContain('<tag>')
})

it('shows issuance only to owners and allows revocation by opaque ID',()=>{
  const flags={scoped_leases:true}
  expect(render(flags)).toContain(en.issueLease)
  const admin=render(flags,{},false)
  expect(admin).not.toContain(en.issueLease)
  expect(admin).toContain(en.leaseId)
})
