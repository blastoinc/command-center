import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest'
import {spawn,type ChildProcess} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {extname,join} from 'node:path'
import {build} from 'esbuild'
import {decide} from '../worker/blasto-runtime'

const year='public, max-age=31536000, immutable'
const short='public, max-age=300, stale-while-revalidate=86400'
const route=(path:string)=>decide('adapter.route',{path,extension:extname(path)})

it('keeps only files named after their content for good and never a page',()=>{
  expect(route('/assets/index-Bli9A4EV.js').cache).toBe(year)
  expect(route('/repo-icons/core.svg').cache).toBe(short)
  for(const path of ['/','/index.html','/bots','/assets','/assets/page','/other.js','/ASSETS/a.js','/x/assets/a.js'])
    expect(route(path).cache,path).toBe('no-store')
  // API answers never take the file route, so they keep the no-store of the Worker.
  expect(route('/api/home')).toEqual({do:'api',limit:262144})
})
it('gives Cloudflare the same rule and puts no unhashed file below /assets/',async()=>{
  const rules:Record<string,string>={}
  let path=''
  for(const line of (await readFile('public/_headers','utf8')).split('\n')){
    if(line.startsWith('/'))path=line
    else if(line.startsWith('  Cache-Control: '))rules[path]=line.slice(17)
  }
  expect(Object.keys(rules)).toEqual(['/','/index.html','/assets/*','/repo-icons/*'])
  for(const [pattern,cache] of Object.entries(rules))
    expect(route(pattern.replace('*','a.svg')).cache,pattern).toBe(cache)
  expect(existsSync('public/assets')).toBe(false)
})
describe('native server',()=>{
  let root:string,server:ChildProcess,origin:string
  beforeAll(async()=>{
    root=await mkdtemp(join(tmpdir(),'delivery-'))
    await mkdir(join(root,'dist/assets'),{recursive:true})
    await mkdir(join(root,'dist/repo-icons'))
    await writeFile(join(root,'dist/index.html'),'<p>page</p>')
    await writeFile(join(root,'dist/assets/index-aaaaaaaa.js'),'1')
    await writeFile(join(root,'dist/repo-icons/core.svg'),'<svg/>')
    // The same bundle settings as the Dockerfile.
    await build({entryPoints:['worker/server.ts'],platform:'node',conditions:['embedded'],external:['cloudflare:sockets'],loader:{'.wasm':'binary'},
      target:'node22',bundle:true,format:'esm',minify:true,outfile:join(root,'server.mjs'),logLevel:'error',
      banner:{js:"import{createRequire}from'node:module';const require=createRequire(import.meta.url);"}})
    const probe=createServer().listen(0,'127.0.0.1')
    await once(probe,'listening')
    const {port}=probe.address() as {port:number}
    probe.close()
    origin='http://127.0.0.1:'+port
    server=spawn(process.execPath,['server.mjs'],{cwd:root,stdio:'ignore',
      env:{PATH:process.env.PATH,PORT:String(port),SQLITE_PATH:join(root,'state'),OBJECT_PATH:join(root,'objects')}})
    await vi.waitFor(async()=>expect((await fetch(origin+'/healthz')).status).toBe(200),{timeout:15000})
  },30000)
  afterAll(async()=>{
    if(server&&server.exitCode===null){server.kill();await once(server,'exit')}
    await rm(root,{recursive:true,force:true})
  })
  it('answers 304 for an unchanged file and sends pages in full',async()=>{
    for(const [path,cache] of [['/assets/index-aaaaaaaa.js',year],['/repo-icons/core.svg',short]]){
      const first=await fetch(origin+path)
      const etag=first.headers.get('etag')!
      expect([first.status,first.headers.get('cache-control')]).toEqual([200,cache])
      const again=(tag:string)=>fetch(origin+path,{headers:{'if-none-match':tag}})
      const same=await again('"old", W/'+etag)
      expect([same.status,await same.text(),same.headers.get('cache-control')]).toEqual([304,'',cache])
      expect((await again('"old"')).status).toBe(200)
    }
    const page=await fetch(origin+'/')
    expect(page.headers.get('cache-control')).toBe('no-store')
    const next=await fetch(origin+'/',{headers:{'if-none-match':page.headers.get('etag')??''}})
    expect([next.status,await next.text()]).toEqual([200,'<p>page</p>'])
  })
  it('never lets a missing file or an API answer be kept',async()=>{
    for(const [path,status] of [['/assets/index-gone0000.js',404],['/api/health',200],['/api/home',401],['/api/missing',401]] as const){
      const response=await fetch(origin+path)
      expect([path,response.status,response.headers.get('cache-control')]).toEqual([path,status,'no-store'])
    }
  })
})
