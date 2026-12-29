import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it,vi} from 'vitest'
import worker,{type Env} from '../worker'
import {nativeState} from '../worker/adapters/state'
import {coreFixture} from './core-fixture'
import * as runtime from '../worker/blasto-runtime'

const base='https://cc.test/api/context/system'
const apps=['core','vibe','bots','pulse']
const own={id:'also',category:'interest',content:'New projects',source_service:'core',source_ref:'',
  confidence:1,pinned:true,active:true,version:1,updated_at:'2026-12-22T00:00:00Z'}
const global={...own,scope:'global',content:'Use metric units',required:true}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers()})

async function setup(){
  const fixture=await coreFixture('ES256')
  const {env,sign,mockFetch,manifest}=fixture
  const peers=Object.fromEntries(apps.map(app=>[app+'_url','https://'+app+'.test']))
  const tokens=Object.fromEntries(apps.map(app=>[app+'_token',crypto.randomUUID()]))
  const posted:{app:string,body:any}[]=[]
  const reply=vi.fn(async(app:string,body:any)=>Response.json({...body,ok:true,source_service:app}))
  vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    const request=new Request(input,init)
    const app=new URL(request.url).hostname.split('.')[0]
    if(!apps.includes(app))return mockFetch(input,init)
    expect(request.url).toBe(peers[app+'_url']+'/api/context/system/sync')
    expect(request.headers.get('Authorization')).toBe('Bearer '+tokens[app+'_token'])
    expect(request.headers.has('cookie')).toBe(false)
    expect(request.redirect).not.toBe('follow')
    const body=await request.json()
    posted.push({app,body})
    return reply(app,body)
  })
  let binding=env
  const send=(token:string)=>async(path='',body?:object,status=200,method=body?'POST':'GET',extra:Record<string,string>={})=>{
    const res=await worker.fetch(new Request(base+path,{method,headers:{'content-type':'application/json',
      ...(token?{authorization:'Bearer '+token}:{}),...extra},body:JSON.stringify(body)}),binding)
    const data=await res.json() as any
    expect(res.status,method+' '+path+' '+JSON.stringify(data.error)).toBe(status)
    return data
  }
  const session=async(sub:string,role='viewer',tenant_id='a')=>send(await sign({sub,role,tenant_id,
    manifest:{...manifest,tenant_id},store_ids:['4']}))
  const owner=await session('alice','owner')
  const connect=()=>owner('/settings',{peers,peer_tokens:tokens},200,'PUT')
  return {env,send,sign,manifest,session,owner,connect,posted,reply,tokens,peers,use:(next:Env)=>{binding=next}}
}

it('persists each personal store and company separately across native SQLite restarts',async()=>{
  const {env,session,owner,send,use}=await setup()
  const dir=mkdtempSync(join(tmpdir(),'cc-memory-'))
  const open=()=>nativeState({SQLITE_PATH:dir})
  let state=await open()
  try{
    use(state.bind(env))
    await send('')('',undefined,401)
    await owner('/learn',{id:'one',content:'Alice only'})
    await owner('/learn',{scope:'global',id:'two',content:'For the team'})
    const {preview_id}=await owner('/import/preview',{text:'Another personal note'})
    await state.close()
    state=await open()
    use(state.bind(env))
    const admin=await session('bob','admin')
    const elsewhere=await session('alice','owner','b')
    expect((await owner()).entries[0].content).toBe('Alice only')
    expect((await elsewhere('?scope=all')).entries).toEqual([])
    expect((await admin('?scope=all&user_ref=alice&user_id=alice')).entries).toMatchObject([{content:'For the team'}])
    expect((await admin('/sync',{entries:[],user_ref:'alice'})).entries).toEqual([])
    expect((await admin('/export?scope=all&user_id=alice')).entries).toHaveLength(1)
    const selection={preview_id,items:[{index:0}],user_ref:'alice',user_id:'alice',tenant_id:'a'}
    for(const caller of [admin,elsewhere]){
      expect((await caller('/import/commit',selection,404)).error).toBe('not_found')
    }
    await admin('/one',{user_id:'alice',content:'Changed'},404,'PATCH')
    await admin('/clear',{confirm:'CLEAR',user_ref:'alice'})
    expect((await owner()).entries[0].content).toBe('Alice only')
    expect(await owner('/import/commit',selection)).toMatchObject({imported_count:1,revision:2})
    await owner('/import/commit',selection,404)
    await owner('/learn',{content:'Cross-site'},403,'POST',{origin:'https://another.test'})
  }finally{await state.close();rmSync(dir,{recursive:true,force:true})}
})

it('expires previews after 30 minutes without writing any entries',async()=>{
  vi.useFakeTimers({toFake:['Date']})
  const start=Date.now()
  const {sign,send}=await setup()
  const api=send(await sign({sub:'alice',exp:Math.floor(start/1000)+3600}))
  const {preview_id,expires_at}=await api('/import/preview',{text:'Keep only if reviewed'})
  expect(Date.parse(expires_at)).toBe(start+30*60*1000)
  vi.setSystemTime(Date.parse(expires_at))
  expect((await api('/import/commit',{preview_id,items:[{index:0}]},404)).error).toBe('not_found')
  expect(await api()).toMatchObject({entries:[],revision:0})
})

it('checks company access again on commit and syncs only the selected scope for the verified identity',async()=>{
  const {owner,session,connect,posted,peers}=await setup()
  await connect()
  const bob=await session('bob')
  const admin=await session('bob','admin')
  const company=await admin('/import/preview',{scope:'global',text:'We use spaces'})
  const selection={scope:'global',preview_id:company.preview_id,items:[{index:0}],org_id:'other',updated_by:'other'}
  expect((await bob('/import/commit',selection,403)).error).toBe('forbidden')
  await admin('/import/commit',{...selection,scope:'user'},404)
  await owner('/import/commit',selection,404)
  const personal=await bob('/import/preview',{text:'My goal is to write a book'})
  expect(posted).toHaveLength(0)
  const saved=await bob('/import/commit',{preview_id:personal.preview_id,user_ref:'alice',items:[{index:0}]})
  expect(saved).toMatchObject({scope:'user',revision:1,imported_count:1,merged_count:0,skipped_count:0,
    results:apps.map(app=>({app,ok:true}))})
  expect(posted).toHaveLength(apps.length)
  for(const {body} of posted){
    expect(body).toMatchObject({user_ref:'bob',org_id:'a',entries:[{category:'goal',scope:'user'}]})
    expect(body).not.toHaveProperty('global_entries')
  }
  expect((await owner()).entries).toEqual([])
  posted.length=0
  const changes={auto_learn:false,global_auto_learn:true,peers:{core_url:'https://other.test'},peer_tokens:{bots_token:''}}
  const team=await admin('/import/commit',{...selection,...changes})
  expect(team).toMatchObject({scope:'global',revision:1,imported_count:1,results:apps.map(app=>({app,ok:true}))})
  expect(posted).toHaveLength(apps.length)
  for(const {body} of posted){
    expect(body).toMatchObject({org_id:'a',global_entries:[{scope:'global',content:'We use spaces',status:'approved'}]})
    expect(body).not.toHaveProperty('entries')
    expect(body).not.toHaveProperty('user_ref')
  }
  expect((await owner('?scope=global')).entries).toMatchObject([{org_id:'a',updated_by:'bob'}])
  expect((await bob('?scope=global')).entries).toMatchObject([{content:'We use spaces'}])
  const {preview_id}=await bob('/import/preview',{text:'I prefer brief answers'})
  await bob('/import/commit',{preview_id,items:[{index:0}],sync:false})
  expect(posted).toHaveLength(apps.length)
  expect(await admin('/settings')).toMatchObject({auto_learn:true,global_auto_learn:false,peers,peer_auth:{bots:true}})
})

it('accepts tenant-bound pushes only for the configured peer and never offers personal reads by token',async()=>{
  const {owner,send,tokens,connect,session}=await setup()
  const viewer=await session('bob')
  await connect()
  const peer=send(tokens.core_token)
  const payload={source_service:'core',org_id:'a',user_ref:'bob',entries:[own],global_entries:[global]}
  await peer('/sync',{...payload,user_ref:undefined},400)
  await peer('/sync',{...payload,source_service:'bots'},401)
  await peer('/sync',{...payload,org_id:'b'},401)
  await peer('/sync',payload,401,'POST',{cookie:'cc_session=invalid'})
  await peer('',undefined,401)
  await peer('/learn',{content:'Bad'},401)
  await send(crypto.randomUUID())('/sync',payload,401)
  expect(await peer('/sync',payload)).toMatchObject({entries:[],acknowledged_count:1})
  expect((await viewer('?scope=all')).entries).toMatchObject([{scope:'user',content:own.content},{scope:'global',content:global.content}])
  expect((await owner()).entries).toHaveLength(0)
  await viewer('/learn',{content:'Private notes'})
  const result=await peer('/sync',{...payload,entries:[],global_entries:[]})
  expect(JSON.stringify(result)).not.toContain('Private notes')
  await owner('/settings',{peer_tokens:{core_token:''}},200,'PUT')
  await peer('/sync',payload,401)
})

it('keeps peer tokens out of decisions, export and settings and preserves omitted keys',async()=>{
  const {owner,tokens,connect,peers}=await setup()
  const spy=vi.spyOn(runtime,'decide')
  const settings=await connect()
  expect(settings.peer_auth).toMatchObject({core:true,bots:true,vibe:true,pulse:true})
  await owner('/settings',{peers:{bots_url:'http://insecure.test'}},400,'PUT')
  await owner('/settings',{peers:{bots_url:'https://service.test/?key=private'}},400,'PUT')
  const patch=await owner('/settings',{peers:{vibe_url:'https://replacement.test'},peer_tokens:{pulse_token:''}},200,'PUT')
  expect(patch.peers.core_url).toBe(peers.core_url)
  expect(patch.peer_auth).toMatchObject({core:true,vibe:false,bots:true,pulse:false})
  const responses=JSON.stringify([settings,patch,await owner(),await owner('/settings'),await owner('/export?scope=all')])
  expect(responses).not.toContain('peer_tokens')
  for(const value of Object.values(tokens)){
    expect(responses.includes(value)).toBe(false)
    expect(JSON.stringify(spy.mock.calls).includes(value)).toBe(false)
  }
})

it('reports each user’s acknowledged peer counts, retries pending clears, and isolates watermarks',async()=>{
  const {owner,posted,connect,reply,session}=await setup()
  const bob=await session('bob')
  const status=async()=> (await owner('/sync-status')).peers
  expect(await status()).toMatchObject(apps.map(app=>({app,connected:false,last_sync_at:null,personal_count:0,global_count:0})))
  await connect()
  await owner('/learn',{id:'user-item',content:'My notes',pinned:true})
  await owner('/learn',{scope:'global',id:'rule',content:'Team notes',required:true})
  await owner('/sync',{peer:'core'})
  expect(posted).toMatchObject([{app:'core',body:{user_ref:'alice',org_id:'a',entries:[{id:'user-item'}],global_entries:[{id:'rule'}]}}])
  await owner('/sync',{peer:'all'})
  expect(await status()).toMatchObject(apps.map(app=>({app,connected:true,personal_count:1,global_count:1,
    last_sync_at:expect.any(String),personal_clear_epoch:0,global_clear_epoch:0,pending_clears:{personal:false,global:false}})))
  expect((await bob('/sync-status')).peers[0]).toMatchObject({personal_count:0,global_count:1})
  expect((await owner('/clear',{},400)).error).toBe('confirmation_required')
  await owner('/clear',{confirm:'clear'},400)
  posted.length=0
  reply.mockImplementation(async(app,body)=>{
    if(app==='bots')throw Error('offline')
    return Response.json(app==='vibe'?{ok:true,entries:[]}:body)
  })
  const clear=await owner('/clear',{confirm:'CLEAR',disable_auto_learn:true})
  expect(clear).toMatchObject({clear_epoch:1,global_clear_epoch:0,cleared_count:1,auto_learn:false})
  expect(posted).toHaveLength(4)
  for(const {body} of posted){
    expect(body.global_entries).toBeUndefined()
    expect(body.entries).toMatchObject([{active:false,pinned:false,version:2,clear_epoch:1,updated_at:clear.cleared_at}])
  }
  expect((await status()).map((r:any)=>r.pending_clears.personal)).toEqual([false,true,true,false])
  expect((await bob('/sync-status')).peers.every((r:any)=>!r.pending_clears.personal)).toBe(true)
  await owner('/sync',{entries:[{...own,id:'user-item',content:'My notes',version:30}]})
  expect((await owner()).entries).toEqual([])
  await owner('/learn',{content:'My notes'})
  expect((await owner()).entries[0]).toMatchObject({id:'user-item',clear_epoch:1,version:31,active:true})
  posted.length=0
  await owner('/clear',{confirm:'CLEAR',scope:'global'})
  expect(posted).toHaveLength(4)
  expect(posted.every(({body})=>!body.entries&&body.global_clear_epoch===1)).toBe(true)
  expect((await owner()).entries).toHaveLength(1)
  expect((await bob('?scope=global')).entries).toEqual([])
  expect((await bob('/sync-status')).peers[2].pending_clears.global).toBe(true)
  reply.mockImplementation(async(_,body)=>Response.json({...body,ok:true}))
  await owner('/sync',{peer:'all'})
  expect((await status()).every((r:any)=>!r.pending_clears.personal&&!r.pending_clears.global)).toBe(true)
})

it('counts what a peer acknowledged when it withholds the personal entries',async()=>{
  const {owner,connect,reply}=await setup()
  await connect()
  await owner('/learn',{entries:[{content:'My notes'},{content:'My plans'}]})
  const personal=async(answer:object)=>{
    reply.mockImplementation(async()=>Response.json({ok:true,user_ref:'alice',org_id:'a',...answer}))
    await owner('/sync',{peer:'core'})
    return (await owner('/sync-status')).peers[0].personal_count
  }
  expect(await personal({entries:[],clear_epoch:0})).toBe(2)
  expect(await personal({entries:[],clear_epoch:0,acknowledged_count:1})).toBe(1)
  expect(await personal({entries:[own]})).toBe(1)
  expect(await personal({entries:[],clear_epoch:1,cleared_at:new Date().toISOString()})).toBe(0)
  expect((await owner()).entries).toEqual([])
})

it('merges replies only for the bound user and tenant, preserving concurrent edits and legacy personal support',async()=>{
  const {owner,connect,reply,peers,posted}=await setup()
  await connect()
  const sync=()=>owner('/sync',{peer:'core'})
  reply.mockImplementation(async()=>Response.json({ok:true,user_ref:'other',entries:[own]}))
  expect((await sync()).results).toMatchObject([{app:'core',ok:false}])
  // A redirect, a refusal and a reply that is not JSON all fail, and the token goes nowhere else.
  for(const answer of [new Response(null,{status:302,headers:{location:peers.vibe_url+'/api/context/system/sync'}}),
    Response.json({ok:true,user_ref:'alice',entries:[own]},{status:500}),new Response('<p>Busy</p>')]){
    posted.length=0
    reply.mockImplementation(async()=>answer)
    expect((await sync()).results).toMatchObject([{app:'core',ok:false}])
    expect(posted.map(x=>x.app)).toEqual(['core'])
  }
  expect((await owner()).entries).toEqual([])
  reply.mockImplementation(async()=>Response.json({ok:true,user_ref:'alice',entries:[own]}))
  expect(await sync()).toMatchObject({unsupported_scopes:['global'],entries:[{id:own.id}]})
  reply.mockImplementation(async()=>{
    await owner('/also',{content:'Updated while syncing'},200,'PATCH')
    return Response.json({ok:true,user_ref:'alice',org_id:'a',entries:[own],global_entries:[global]})
  })
  await sync()
  expect((await owner('?scope=all')).entries).toMatchObject([{content:'Updated while syncing'},{content:global.content}])
})

it('checks the deployment origin at configuration time and again on dispatch',async()=>{
  const {env,connect,owner,posted}=await setup()
  await connect()
  env.CORE_URL='https://core.deployment.test'
  await owner('/settings',{peers:{core_url:'https://different.test'}},400,'PUT')
  await owner('/sync',{peer:'core'})
  expect(posted).toHaveLength(0)
  expect((await owner('/sync-status')).peers[0].connected).toBe(false)
})

it('tracks incoming watermarks and will not revive old entries after an offline clear',async()=>{
  const {owner,connect,send,tokens}=await setup()
  await connect()
  await owner('/learn',{entries:[{id:'one',content:'Original'},{id:'two',content:'More'}]})
  const old=(await owner()).entries
  const cleared_at=new Date().toISOString()
  const push=send(tokens.pulse_token)
  await push('/sync',{source_service:'pulse',org_id:'a',user_ref:'alice',entries:[],clear_epoch:3,cleared_at})
  expect(await owner()).toMatchObject({entries:[],revision:4,clear_epoch:3,cleared_at,global_clear_epoch:0})
  expect((await owner('/sync-status')).peers[3]).toMatchObject({app:'pulse',personal_clear_epoch:3,last_sync_at:expect.any(String)})
  await owner('/sync',{entries:[{...old[0],version:6}],clear_epoch:0})
  expect((await owner()).entries).toHaveLength(0)
  await owner('/learn',{content:'  ORIGINAL  ',explicit:false})
  expect((await owner()).entries).toHaveLength(0)
  const {preview_id,items}=await owner('/import/preview',{text:'Original'})
  expect(items).toMatchObject([{status:'forgotten_before',selected:false}])
  await owner('/import/commit',{preview_id,items:[{index:0}],sync:false})
  expect((await owner()).entries).toMatchObject([{active:true,version:7,clear_epoch:3}])
  const after=new Date(Date.parse(cleared_at)+1000).toISOString()
  await owner('/sync',{entries:[{...old[1],version:3,updated_at:after}]})
  expect((await owner()).entries).toHaveLength(2)
})

it('checks a suspended license on peer traffic without erasing state',async()=>{
  const {owner,connect,send,tokens,env}=await setup()
  await connect()
  await owner('/learn',{content:'Saved personal entry'})
  const key=env.BLASTO_LICENSE_KEY
  delete env.BLASTO_LICENSE_KEY
  await send(tokens.core_token)('/sync',{source_service:'core',org_id:'a',user_ref:'alice',entries:[own]},402)
  await owner('',undefined,402)
  env.BLASTO_LICENSE_KEY=key
  expect((await owner()).entries).toMatchObject([{content:'Saved personal entry'}])
})

it('refuses an oversized store atomically and leaves the previous snapshot usable',async()=>{
  const {owner}=await setup()
  await owner('/learn',{content:'Keep this'})
  const entries=Array.from({length:60},(_,i)=>({content:i+' '+ 'a'.repeat(3800)}))
  await owner('/learn',{entries},413)
  expect((await owner()).entries).toMatchObject([{content:'Keep this'}])
  expect(await owner('/clear',{confirm:'CLEAR'})).toMatchObject({cleared_count:1})
})

it('answers every write it saves when the text is not ASCII',async()=>{
  const {owner}=await setup()
  // Fill both stores until each refuses, then use them.
  for(const scope of ['user','global']){
    let refused=0
    for(let i=0;i<40&&!refused;i++){
      const before=(await owner('?scope='+scope)).entries.length
      const content=i+' '+'界'.repeat(4000)
      try{await owner('/learn',{scope,content})}catch{
        await owner('/learn',{scope,content},413)
        expect((await owner('?scope='+scope)).entries).toHaveLength(before)
        refused=before
      }
    }
    expect(refused).toBeGreaterThan(10)
  }
  expect((await owner('?scope=all')).entries.length).toBeGreaterThan(20)
  for(const scope of ['user','global'])expect((await owner('/clear',{scope,confirm:'CLEAR'})).cleared_count).toBeGreaterThan(10)
},120000)

it.each(['user','global'])('can always clear a full %s store, also with a longer actor',async scope=>{
  const {session,owner}=await setup()
  const add=async(content:string)=>{
    try{await owner('/learn',{scope,content});return true}catch{return false}
  }
  let size=4000,saved=0
  while(size>=1){
    if(await add(saved+' '+'a'.repeat(size)))saved++
    else size=Math.floor(size/2)
  }
  expect(saved).toBeGreaterThan(40)
  // A full company store does not stop personal writes, and the reverse.
  await owner('/learn',{scope:scope==='user'?'global':'user',content:'Still fits'})
  const actor=scope==='user'?owner:await session('m'.repeat(100),'admin')
  expect(await actor('/clear',{scope,confirm:'CLEAR'})).toMatchObject({cleared_count:saved})
  expect((await owner('?scope='+scope)).entries).toEqual([])
},120000)

it('reports the tab flags using verified membership or observed people, without exposing other users',async()=>{
  const {owner,send,sign,session,manifest}=await setup()
  expect(await owner('?member_count=4')).toMatchObject({multi_user:false,has_global:false})
  const known=send(await sign({sub:'alice',manifest:{...manifest,member_count:3}}))
  expect(await known()).toMatchObject({multi_user:true,has_global:false})
  await owner('/learn',{scope:'global',content:'Shared with the team'})
  expect(await owner()).toMatchObject({multi_user:false,has_global:true,entries:[]})
  const viewer=await session('bea')
  expect(await viewer()).toMatchObject({multi_user:true,has_global:true,entries:[]})
  expect(await owner()).toMatchObject({multi_user:true,has_global:true,entries:[]})
  const elsewhere=await session('bea','owner','b')
  expect(await elsewhere()).toMatchObject({multi_user:false,has_global:false})
})

it('schedules deletion of scrubbed previews even when the tenant has no other pending work',async()=>{
  vi.useFakeTimers({toFake:['Date']})
  const {request,sign,mockFetch,alarms,tenants}=await coreFixture('ES256')
  vi.stubGlobal('fetch',mockFetch)
  const token=await sign()
  const create=async(text:string)=>{
    const res=await request(token,'context/system/import/preview',{text})
    expect(res.status).toBe(200)
    return Date.parse((await res.json() as {expires_at:string}).expires_at)
  }
  const first=await create('Use tables. OTP: 654321')
  vi.setSystemTime(Date.now()+1000)
  const second=await create('Prefer numbered lists')
  const tenant=tenants.get('a')!
  const saved=()=>JSON.stringify(tenant['memory'].previews??{})
  expect(saved()).not.toContain('654321')
  expect(saved()).toContain('Use tables. [REDACTED]')
  expect(alarms.at(-1)).toBe(first)
  vi.setSystemTime(first)
  await tenant.alarm()
  expect(saved()).not.toContain('Use tables')
  expect(saved()).toContain('Prefer numbered lists')
  expect(alarms.at(-1)).toBe(second)
  vi.setSystemTime(second)
  await tenant.alarm()
  expect(saved()).toBe('{}')
})
