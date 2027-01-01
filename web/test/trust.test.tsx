import {afterEach,beforeEach,expect,it,vi} from 'vitest'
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

beforeEach(()=>{vi.stubGlobal('location',{hostname:'command.dev.blasto.dev'})})
afterEach(()=>{vi.unstubAllGlobals()})

it('links to a Core sibling only on blasto.dev',()=>{
  const flags={approvals:true}
  expect(render(flags)).toContain('https://core.dev.blasto.dev')
  vi.stubGlobal('location',{hostname:'command.blasto.dev'})
  expect(render(flags)).toContain('https://core.blasto.dev')
  for(const hostname of ['command.example.test','blasto.dev.example.test','localhost']){
    vi.stubGlobal('location',{hostname})
    expect(render(flags)).not.toContain(en.trustCore)
  }
})

it('honors individual flags and ignores unknown versions and non-boolean features',()=>{
  const block={base:'/api/trust',api_version:'v1',kill_switch:true,approvals:'true',unknown:true}
  expect(discoverTrust({})).toBeUndefined()
  expect(discoverTrust({trust_guardrails:{...block,api_version:'v2'}})).toBeUndefined()
  const flags=discoverTrust({trust_guardrails:block})
  expect(flags).toEqual({kill_switch:true})
  const html=render(flags!)
  expect(html).toContain(en.pauseAll)
  expect(html).toContain(en.trustCore)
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

it('keeps approvals and emergency stop, links to Core and hides leases',()=>{
  const flags={scoped_leases:true,approvals:true,kill_switch:true}
  const html=render(flags)
  expect(html).toContain(en.approvals)
  expect(html).toContain(en.kill_switch)
  expect(html).toContain(en.trustCore)
  expect(html).not.toContain('Issue temporary permission')
  expect(html).not.toContain('Permission ID')
  expect(html).not.toContain('Preview the change')
})
