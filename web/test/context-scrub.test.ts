import {afterEach, expect, it, vi} from 'vitest'
import * as runtime from '../worker/blasto-runtime'
import {scrub} from '../worker/context-scrub'
import vectors from './context_redaction.json'

afterEach(()=>vi.restoreAllMocks())

// Shared synthetic vectors from Core tests/context_redaction.json.
it('scrubs secrets in both scopes and individual contact details in company context',()=>{
  for(const [kind, samples] of Object.entries(vectors)) {
    for(const company of [false,true]) {
      const replace=kind==='secret'||(company&&kind==='personal')
      for(const sample of samples) expect(scrub(sample,company)).toBe(replace?'[REDACTED]':sample)
    }
  }
})

it('keeps surrounding text and passes only card length and checksum to the program',()=>{
  const invoke=vi.spyOn(runtime,'decide')
  const input='Keep this. OTP: 123456. Card 4111 1111 1111 1111. Keep that.'
  expect(scrub(input,false)).toBe('Keep this. [REDACTED]. Card [REDACTED]. Keep that.')
  expect(invoke.mock.calls.filter(([op])=>op==='memory.card')).toEqual([['memory.card',{size:16,sum:30}]])
})

it('masks entire PEM assignments, service-specific keys and short auth values',()=>{
  for(const input of [
    'private_key='+vectors.secret[0], 'clientSecret=test-only', 'appAccessToken: test-only',
    'session_id=test-only', 'DB_PASSWORD=test-only', 'Basic '+btoa('a:b'), 'sk-test'
  ])expect(scrub(input,false)).toBe('[REDACTED]')
  expect(scrub('Use Basic Auth with TLS',false)).toBe('Use Basic Auth with TLS')
})
