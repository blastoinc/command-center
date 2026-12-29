import {afterEach,expect,it,vi} from 'vitest'
import {createHash,createHmac} from 'node:crypto'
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
import {connect} from '../generated/blasto/services/node.mjs'
import {useConnect} from '../generated/blasto/services/host.mjs'
import {cookie,local} from '../worker/local'
import {check,verify} from '../worker/license'
import {rule,signed,licenseKey as key,testLicense} from './core-fixture'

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
it('keeps files in an S3 bucket with signed path-style requests',async()=>{
  const saved=new Map<string,Uint8Array>()
  const secret=crypto.randomUUID()
  const mac=(key:string|Buffer,value:string)=>createHmac('sha256',key).update(value).digest()
  const send=vi.fn(async(at:string|URL|Request,init?:RequestInit)=>{
    const sent=new Request(at,init),url=new URL(sent.url),headers=sent.headers
    const body=new Uint8Array(await sent.arrayBuffer())
    // Work out the signature again from what arrived, as a real server does. Links carry theirs in the address.
    const link=url.searchParams.has('X-Amz-Signature')
    const [,scope,names,signature]=link
      ?['',url.searchParams.get('X-Amz-Credential')!.replace('reader/',''),'host',url.searchParams.get('X-Amz-Signature')]
      :headers.get('authorization')!.match(/^AWS4-HMAC-SHA256 Credential=reader\/(\S+), SignedHeaders=(\S+), Signature=([a-f0-9]{64})$/)!
    expect(link).toBe(sent.method!=='DELETE')
    const hash=createHash('sha256').update(body).digest('hex')
    const claimed=link?'UNSIGNED-PAYLOAD':headers.get('x-amz-content-sha256')!
    if(link) expect(url.searchParams.get('X-Amz-Expires')).toBe('60')
    else if(claimed!=='UNSIGNED-PAYLOAD') expect(claimed).toBe(hash)
    const query=url.search.slice(1).split('&').filter(part=>!part.startsWith('X-Amz-Signature=')).sort().join('&')
    const canonical=[sent.method,url.pathname,query,...names!.split(';').map(name=>name+':'+(name==='host'?url.host:headers.get(name))),'',names,claimed].join('\n')
    const text=['AWS4-HMAC-SHA256',link?url.searchParams.get('X-Amz-Date'):headers.get('x-amz-date'),scope,createHash('sha256').update(canonical).digest('hex')].join('\n')
    const key=scope!.split('/').reduce<string|Buffer>((last,part)=>mac(last,part),'AWS4'+secret)
    expect(signature).toBe(mac(key,text).toString('hex'))
    if(sent.method==='PUT') saved.set(url.pathname,body)
    if(sent.method==='DELETE') saved.delete(url.pathname)
    const file=saved.get(url.pathname)
    if(sent.method!=='GET') return new Response(null,{status:sent.method==='PUT'?200:204})
    return file?new Response(Uint8Array.from(file)):new Response('<Error><Code>NoSuchKey</Code></Error>',{status:404})
  })
  vi.stubGlobal('fetch',send)
  const store=s3({S3_ENDPOINT:'http://storage.test:9000',S3_BUCKET:'files',S3_ACCESS_KEY:'reader',S3_SECRET_KEY:secret})
  const large=Uint8Array.from({length:17*1024*1024},(_,i)=>i*31>>3)
  for(const data of [Uint8Array.of(0,255,10,13),new Uint8Array(),large]){
    await store.put('a/b c',data)
    expect(Buffer.from((await store.get('a/b c'))!).equals(data)).toBe(true)
  }
  expect([...saved.keys()]).toEqual(['/files/a/b%20c'])
  await store.delete('a/b c')
  expect(await store.get('a/b c')).toBeNull()
  const calls=send.mock.calls.length
  await expect(store.get('a/../b')).rejects.toThrow('Invalid object key')
  expect(send.mock.calls.length).toBe(calls)
  send.mockImplementation(async()=>new Response('<Error><Code>AccessDenied</Code></Error>',{status:403}))
  await expect(store.get('a')).rejects.toThrow('Object storage: the server answered with HTTP 403 AccessDenied')
  await expect(store.put('a',large)).rejects.toThrow('AccessDenied')
  // A link works like a password, so no error shows it.
  send.mockImplementation(async at=>{throw new TypeError('cannot reach '+at)})
  await expect(store.get('a')).rejects.toThrow(/^Object storage: the transfer failed$/)
  // A server that stops answering ends the transfer after 60 seconds, or later for a large file.
  const limits:number[]=[],wait=setTimeout
  vi.stubGlobal('setTimeout',(run:()=>void,ms=0)=>{if(ms>=60_000) limits.push(ms);return wait(run,ms>=60_000?0:ms)})
  const stall=(signal:AbortSignal)=>new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
  send.mockImplementation((_,init)=>stall(init!.signal!))
  await expect(store.get('a')).rejects.toThrow('the transfer failed')
  await expect(store.put('a',new Uint8Array(1_000_000))).rejects.toThrow('the transfer failed')
  expect(limits).toEqual([60_000,70_000])
  // The same goes for a reply that starts and then stops.
  send.mockImplementation(async(_,init)=>Object.assign(new Response(null,{headers:{'Content-Length':'2000000'}}),{arrayBuffer:()=>stall(init!.signal!)}))
  await expect(store.get('a')).rejects.toThrow('the transfer failed')
  expect(limits.slice(2)).toEqual([60_000,80_000])
  expect(()=>s3({S3_BUCKET:'files'})).toThrow('Missing S3 configuration')
  // Without an endpoint the files go to Amazon.
  send.mockClear()
  await expect(s3({S3_BUCKET:'files',S3_ACCESS_KEY:'reader',S3_SECRET_KEY:secret,S3_REGION:'eu-west-1'}).get('a')).rejects.toThrow()
  expect(new Request(send.mock.calls[0][0]).url.split('?')[0]).toBe('https://s3.eu-west-1.amazonaws.com/files/a')
})
it('sends SMTP mail, rejects header injection and keeps a password from an unencrypted server',async()=>{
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
    useConnect(connect)
    const settings={SMTP_HOST:'127.0.0.1',SMTP_PORT:String(address.port),EMAIL_FROM:'a@example.test'}
    const send=smtp(settings)
    await expect(send('b@example.test','x\nBcc: y','')).rejects.toThrow()
    expect(received).toEqual([])
    await send('b@example.test','Hola, ñ','.\n.body')
    expect(received).toEqual(expect.arrayContaining(['MAIL FROM:<a@example.test>','RCPT TO:<b@example.test>']))
    // Mail text travels as base64, so no line can end the message early.
    expect(received).toContain(Buffer.from('.\r\n.body').toString('base64'))
    expect(received.some(line=>line.startsWith('AUTH'))).toBe(false)
    received.length=0
    const login=smtp({...settings,SMTP_USER:'a@example.test',SMTP_PASS:'hidden'})
    await expect(login('b@example.test','Hello','body')).rejects.toThrow('Mail: the mail server does not offer a safe connection, so nothing was sent')
    expect(received.some(line=>/^(AUTH|MAIL)/.test(line))).toBe(false)
    await expect(smtp({EMAIL_FROM:'a@example.test'})('b@example.test','Hello','')).rejects.toThrow('Missing SMTP_HOST')
  }finally{server.close()}
})
it('rejects tampered, unentitled or cross-tenant grants',async()=>{
  const env={LICENSE_ED25519_PUBLIC_KEY:key}
  const grant=signed()
  const evaluate=await verify(env,'a',grant.signed)
  expect(evaluate(Date.now())).toBe('active')
  const due=Date.parse(grant.nextCheckInAt)
  expect(evaluate(due)).toBe('grace')
  expect(evaluate(due+72*3600000)).toBe('suspended_unpaid')
  await expect(verify(env,'b',grant.signed)).rejects.toThrow()
  const [payload,sig]=grant.signed.split('.')
  await expect(verify(env,'a',payload+'.'+(sig[0]==='A'?'B':'A')+sig.slice(1))).rejects.toThrow()
  await expect(verify(env,'a',signed({entitlements:{products:['core']}}).signed)).rejects.toThrow()
  const now=Date.now()
  for(const fields of [{expires_at:new Date(now).toISOString()},{access:'suspended_unpaid'},
    {state:'revoked'},{issuedAt:new Date(now+300001).toISOString()}]){
    const check=await verify(env,'a',signed({issuedAt:new Date(now).toISOString(),...fields}).signed)
    expect(check(now)).toBe('suspended_unpaid')
  }
  for(const offset of [1,60000,300000]){
    const evaluate=await verify(env,'a',signed({issuedAt:new Date(now+offset).toISOString()}).signed)
    expect(evaluate(now)).toBe('active')
  }
  const wildcard=await verify(env,'a',signed({entitlements:{products:['*']},state:'grace'}).signed)
  expect(wildcard(Date.now())).toBe('active')
})
it('exposes the same verified switcher grant online, cached and offline, then clears it on denial',async()=>{
  const env={BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:key}
  let saved:string|undefined
  const cache={get:()=>saved,set:(value?:string)=>{saved=value}}
  const products=['command-center','core']
  const instance_urls={core:'https://core.test'}
  const accepted=vi.fn()
  const fetchLicense=vi.fn()
    .mockResolvedValueOnce(Response.json(signed({entitlements:{products},instance_urls})))
    .mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(Response.json(signed({state:'revoked'})))
  vi.stubGlobal('fetch',fetchLicense)
  for(const force of [true,false,true]){
    accepted.mockClear()
    expect(await check(env,cache,'a',force,accepted)).toBeUndefined()
    expect(accepted.mock.calls).toEqual([[{products,instance_urls}]])
  }
  expect(fetchLicense).toHaveBeenCalledTimes(2)
  accepted.mockClear()
  expect((await check(env,cache,'a',true,accepted))?.status).toBe(402)
  expect(accepted).not.toHaveBeenCalled()
  expect(saved).toBeUndefined()
})
it('uses the Admin binding and preserves offline grace until an authoritative denial',async()=>{
  vi.useFakeTimers({toFake:['Date']})
  const globalFetch=vi.fn()
  vi.stubGlobal('fetch',globalFetch)
  const grant=signed()
  const binding=vi.fn().mockResolvedValueOnce(Response.json(grant))
  const env={BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:key,ADMIN:{fetch:binding}}
  let saved:string|undefined
  const cache={get:()=>saved,set:(value?:string)=>{saved=value}}
  expect(await check(env,cache,'a')).toBeUndefined()
  expect(binding).toHaveBeenCalledWith('https://admin.blasto.dev/api/v1/licenses/checkin',
    expect.objectContaining({redirect:'manual',method:'POST'}))
  const original=saved
  expect(original).toBeDefined()
  binding.mockResolvedValueOnce(new Response(null,{status:503}))
  expect((await check({...env,ADMIN_PUBLIC_URL:'https://other.test'},cache,'a'))?.status).toBe(503)
  expect(saved).toBe(original)
  vi.setSystemTime(Date.parse(grant.nextCheckInAt)+1)
  for(const status of [302,408,429,503]){
    binding.mockResolvedValueOnce(new Response(null,{status}))
    expect(await check(env,cache,'a')).toBeUndefined()
    expect(saved).toBe(original)
  }
  binding.mockResolvedValueOnce(Response.json(signed({state:'revoked'}),{status:402}))
  const denied=await check(env,cache,'a')
  expect(denied?.status).toBe(402)
  expect(await denied?.json()).toMatchObject({code:'LICENSE_SUSPENDED'})
  expect(saved).toBeUndefined()
  binding.mockResolvedValueOnce(new Response(null,{status:429}))
  const unavailable=await check(env,cache,'a')
  expect(unavailable?.status).toBe(503)
  expect(await unavailable?.json()).toEqual({error:'license_unavailable'})
  expect(globalFetch).not.toHaveBeenCalled()
})
it('licenses LICENSE_TENANT_ID instead of the identity tenant when it is set',async()=>{
  const checkin=vi.fn(async(_url:string,_init:RequestInit)=>Response.json(signed({tenant_id:'licensed'})))
  vi.stubGlobal('fetch',checkin)
  const attempt=async(LICENSE_TENANT_ID?:string)=>{
    let saved:string|undefined
    const env={BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:key,LICENSE_TENANT_ID}
    const cache={get:()=>saved,set:(value?:string)=>{saved=value}}
    const denied=await check(env,cache,'default',true)
    expect(JSON.parse(String(checkin.mock.lastCall![1].body)).tenant_id).toBe(LICENSE_TENANT_ID?.trim()||'default')
    if(!denied){
      // The cached grant is verified against the same tenant.
      const count=checkin.mock.calls.length
      expect(await check(env,cache,'default')).toBeUndefined()
      expect(checkin).toHaveBeenCalledTimes(count)
    }
    return denied?.status
  }
  expect(await attempt(' licensed ')).toBeUndefined()
  expect(await attempt()).toBe(402)
  expect(await attempt(' ')).toBe(402)
  expect(await attempt('other')).toBe(402)
})
const [major,minor]=process.versions.node.split('.').map(Number)
it.skipIf(major<22||(major===22&&minor<5))('locks local SQLite across restart and restores saved state on renewal',async()=>{
  vi.useFakeTimers({toFake:['Date']})
  const root=await mkdtemp(join(tmpdir(),'tenant-'))
  let status='active'
  const checkin=vi.fn(async(_url:string,init:RequestInit)=>{
    if(status==='offline') throw Error()
    const blocked=status!=='active'
    const data=signed({state:status,access:blocked?'suspended_unpaid':'active',
      expires_at:new Date(Date.now()+(status==='expired'?-1:96*3600000)).toISOString()})
    return blocked?Response.json({...data,code:'LICENSE_SUSPENDED'},{status:402}):Response.json(data)
  })
  vi.stubGlobal('fetch',checkin)
  const settings={SQLITE_PATH:root}
  let state=await nativeState(settings)
  const session={identity:{tenant_id:'a',user_id:'u',role:'owner',store_ids:['4']},surface:'web',
    manifest:{tenant_id:'a',products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
      package_tier:'base',monthly_allowance:20,rpm:10,tpm:20000,revision:1}}
  const bind=()=>state.bind({ASTRA_MODEL_ID:'astra-6.3-ultra',BLASTO_LOCAL_MODE:'true',
    BLASTO_LICENSE_KEY:testLicense,LICENSE_ED25519_PUBLIC_KEY:key,IDENTITY:{fetch:async()=>Response.json(session)}})
  let env=bind()
  const request=(write=false)=>worker.fetch(new Request('http://localhost/api/standards',write?
    {method:'POST',body:JSON.stringify(rule),headers:{'content-type':'application/json','origin':'http://app.localhost'}}:{}),env)
  try{
    expect((await request(true)).status).toBe(200)
    const [url,init]=checkin.mock.calls[0]
    expect(url).toBe('https://admin.blasto.dev/api/v1/licenses/checkin')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({license_key:testLicense,tenant_id:'a'})
    await state.close()
    state=await nativeState(settings)
    env=bind()
    status='offline'
    vi.setSystemTime(Date.now()+3600000)
    expect((await request()).status).toBe(200)
    vi.setSystemTime(Date.now()+72*3600000)
    expect((await request(true)).status).toBe(503)
    for(status of ['suspended_unpaid','revoked','expired']){
      const locked=await request(true)
      expect(locked.status).toBe(402)
      expect(await locked.json()).toEqual({code:'LICENSE_SUSPENDED',error:'suspended_unpaid',renewUrl:'https://admin.blasto.dev/billing'})
    }
    status='active'
    expect(await (await request()).text()).toContain(rule.name)
    status='suspended_unpaid'
    expect((await request(true)).status).toBe(402)
    status='offline'
    expect((await request()).status).toBe(503)
  }finally{await state.close();await rm(root,{recursive:true})}
})
