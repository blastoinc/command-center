import {it,expect} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {Billing,PlanStatus} from '../src/billing'

it('renders the Spanish billing lock with a renewal link',()=>{
  const html=renderToStaticMarkup(<Billing url="https://admin.blasto.dev/billing" lang="es"/>)
  expect(html).toContain('Renueve su suscripción')
  expect(html).toContain('href="https://admin.blasto.dev/billing"')
  expect(html).toContain('blasto-topbar-brand')
  expect(html).toContain('Cerrar sesión')
  expect(html).toContain('aria-haspopup="menu"')
  expect(html).toContain('blasto-app-switcher-btn')
})
it('shows a quiet Free plan status and a plain Upgrade link without prices',()=>{
  const html=renderToStaticMarkup(<PlanStatus plan="free" url="https://admin.blasto.dev/billing" lang="en"/>)
  expect(html).toContain('Plan: Blasto Free · 1 active project · 1 worker')
  expect(html).toContain('>Upgrade</a>')
  expect(html).toContain('href="https://admin.blasto.dev/billing"')
  expect(html).not.toMatch(/\$\d/)
  expect(html).not.toContain('blasto-app-switcher')
})
it('keeps the Free plan status quiet in Spanish and hides it for other plans',()=>{
  expect(renderToStaticMarkup(<PlanStatus plan="solo" url="https://admin.blasto.dev/billing" lang="en"/>)).toBe('')
  const html=renderToStaticMarkup(<PlanStatus plan="free" url="https://admin.blasto.dev/billing" lang="es"/>)
  expect(html).toContain('Plan: Blasto Free · 1 proyecto activo · 1 worker')
  expect(html).toContain('Mejorar el plan')
  expect(html).not.toMatch(/\$\d/)
})
