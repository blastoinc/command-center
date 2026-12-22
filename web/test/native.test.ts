import {afterEach,expect,it,vi} from 'vitest'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import worker from '../worker'
import {nativeState} from '../worker/adapters/state'
import {disk,s3} from '../worker/adapters/objects'
import {smtp} from '../worker/adapters/smtp'
import {cookie,local} from '../worker/local'
import {verify} from '../worker/license'
import {rule} from './core-fixture'

afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})
it('limits insecure cookies to explicit local HTTP',()=>{
  for(const host of ['localhost','app.localhost','127.0.0.1','[::1]']){
    const url=new URL('http://'+host+':8080')
    expect(cookie('a=b; Secure; HttpOnly',url,'true')).toBe('a=b; HttpOnly')
    expect(cookie('a=b',url)).toContain('Secure')
    expect(cookie('a=b',new URL('https://'+host),'true')).toContain('Secure')
  }
  expect(local(new URL('http://localhost.example'),'true')).toBe(false)
})
it('round trips disk objects without treating keys as paths',async()=>{
  const root=await mkdtemp(join(tmpdir(),'objects-'))
  try{
    const store=disk(root)
    await store.put('../key',Uint8Array.of(9))
    expect((await store.get('../key'))?.[0]).toBe(9)
    await store.delete('../key')
    expect(await store.get('../key')).toBeNull()
  }finally{await rm(root,{recursive:true})}
})
it('signs path-style S3 requests',async()=>{
  const send=vi.fn(async(_url:string,_init:RequestInit)=>new Response('ok'))
  vi.stubGlobal('fetch',send)
  const store=s3({S3_BUCKET:'files',S3_ACCESS_KEY:crypto.randomUUID(),S3_SECRET_KEY:crypto.randomUUID()})
  await store.put('a/b c',Uint8Array.of(1))
  const [url,init]=send.mock.calls[0]
  expect(url).toMatch(/\/files\/a\/b%20c$/)
  expect(new Headers(init.headers).get('authorization')).toMatch(/AWS4-HMAC-SHA256 .*Signature=[a-f0-9]{64}$/)
})
it('delivers dot-stuffed SMTP and rejects header injection',async()=>{
  const received:string[]=[]
  const server=createServer(socket=>{
    socket.write('220 ready\r\n')
    let data=false
    createInterface({input:socket}).on('line',line=>{
      received.push(line)
      if(line==='QUIT') return socket.end()
      if(data&&line!=='.')return
      data=line==='DATA'
      socket.write(data?'354 send\r\n':'250 ok\r\n')
    })
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    const address=server.address()
    if(!address||typeof address==='string')throw Error()
    const send=smtp({SMTP_HOST:'127.0.0.1',SMTP_PORT:String(address.port),EMAIL_FROM:'a@example.test'})
    await expect(send('b@example.test','x\nBcc: y','')).rejects.toThrow()
    await send('b@example.test','Hello','.body')
    expect(received).toContain('..body')
  }finally{server.close()}
})
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const key=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')
function signed(value:unknown){
  const data=Buffer.from(JSON.stringify(value))
  return {payload:data.toString('base64'),signature:sign(null,data,privateKey).toString('base64')}
}
it('rejects tampered or cross-tenant grants',async()=>{
  const env={LICENSE_ED25519_PUBLIC_KEY:key}
  const grant=signed({tenant_id:'a',issuedAt:Date.now(),expiresAt:Date.now()+10000,status:'active'})
  expect((await verify(env,'a',grant)).status).toBe('active')
  await expect(verify(env,'b',grant)).rejects.toThrow()
  await expect(verify(env,'a',{...grant,payload:btoa('{}')})).rejects.toThrow()
})
const [major,minor]=process.versions.node.split('.').map(Number)
it.skipIf(major<22||(major===22&&minor<5))('locks local SQLite across restart and restores saved state on renewal',async()=>{
  vi.useFakeTimers({toFake:['Date']})
  const root=await mkdtemp(join(tmpdir(),'tenant-'))
  let status='active'
  vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
    if(status==='offline') throw Error()
    return Response.json(signed({...JSON.parse(String(init.body)),status,issuedAt:Date.now(),
      expiresAt:Date.now()+(status==='expired'?-1:96*3600000)}))
  })
  const settings={SQLITE_PATH:root}
  let state=await nativeState(settings)
  const session={identity:{tenant_id:'a',user_id:'u',role:'owner',store_ids:['4']},surface:'web',
    manifest:{tenant_id:'a',products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
      package_tier:'base',monthly_allowance:20,rpm:10,tpm:20000,revision:1}}
  const bind=()=>state.bind({ASTRA_MODEL_ID:'astra-6.3-ultra',BLASTO_LOCAL_MODE:'true',
    LICENSE_ED25519_PUBLIC_KEY:key,IDENTITY:{fetch:async()=>Response.json(session)}})
  let env=bind()
  const request=(write=false)=>worker.fetch(new Request('http://localhost/api/standards',write?
    {method:'POST',body:JSON.stringify(rule),headers:{'content-type':'application/json','origin':'http://app.localhost'}}:{}),env)
  try{
    expect((await request(true)).status).toBe(200)
    await state.close()
    state=await nativeState(settings)
    env=bind()
    status='offline'
    vi.setSystemTime(Date.now()+3600000)
    expect((await request()).status).toBe(200)
    vi.setSystemTime(Date.now()+72*3600000)
    for(status of ['offline','unpaid','revoked','expired']){
      const locked=await request(true)
      expect(locked.status).toBe(402)
      expect(await locked.json()).toEqual({code:'LICENSE_SUSPENDED',error:'suspended_unpaid',renewUrl:'https://admin.blasto.dev/billing'})
    }
    status='active'
    expect(await (await request()).text()).toContain(rule.name)
  }finally{await state.close();await rm(root,{recursive:true})}
})
