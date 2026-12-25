import {it,expect} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {Billing} from '../src/billing'

it('renders the Spanish billing lock with a renewal link',()=>{
  const html=renderToStaticMarkup(<Billing url="https://admin.blasto.dev/billing" lang="es"/>)
  expect(html).toContain('Renueve su suscripción')
  expect(html).toContain('href="https://admin.blasto.dev/billing"')
  expect(html).toContain('blasto-topbar-brand')
  expect(html).toContain('Cerrar sesión')
  expect(html).toContain('aria-haspopup="menu"')
  expect(html).toContain('blasto-app-switcher-btn')
})
