import {fileURLToPath} from 'node:url'
import {defineConfig} from 'vitest/config'
import react from '@vitejs/plugin-react'
export default defineConfig({
  build:{sourcemap:false},
  plugins:[react()],
  test:{
    alias:{'#blasto-program':fileURLToPath(new URL('./worker/blasto-node.mjs',import.meta.url)),
      '#blasto-services':fileURLToPath(new URL('./worker/services-node.mjs',import.meta.url))},
    server:{deps:{external:[/\/shared\/.*\.js$/]}}
  },
  server:{fs:{allow:['..']}}
})
