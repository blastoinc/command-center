import {expect,it} from 'vitest'
import {preferredLanguage} from '../src/locale'

it('uses the saved language first and otherwise detects Spanish in the browser',()=>{
  expect(preferredLanguage('en','es-MX')).toBe('en')
  expect(preferredLanguage('es','en-US')).toBe('es')
  expect(preferredLanguage(null,'es')).toBe('es')
  expect(preferredLanguage(null,'ES-419')).toBe('es')
  expect(preferredLanguage(null,'fr')).toBe('en')
})
