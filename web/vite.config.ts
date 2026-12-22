import {defineConfig} from 'vitest/config'
import react from '@vitejs/plugin-react'
export default defineConfig({
  build:{sourcemap:false},
  plugins:[react()],
  test:{server:{deps:{external:[/\/shared\//]}}},
  server:{fs:{allow:['..']}}
})
