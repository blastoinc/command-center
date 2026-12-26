import {afterEach,expect,it,vi} from 'vitest'
import worker from '../worker'
import {coreFixture} from './core-fixture'

afterEach(()=>vi.unstubAllGlobals())

const legacy={id:'m1',category:'convention',content:'Use tabs',source_service:'vibe',source_ref:'',
  confidence:0.8,pinned:false,active:true,updated_at:'2026-01-01T00:00:00Z',version:1}
const company={...legacy,scope:'global',required:true}

async function setup(){
  const {env,sign,mockFetch}=await coreFixture('ES256')
  vi.stubGlobal('fetch',mockFetch)
  return async(role='owner',permissions?:string[])=>{
    const token=await sign({role,sub:role+'-member',store_ids:['4'],team_ids:['red'],...(permissions&&{permissions})})
    return async(method='GET',path='',body?:object,status=200)=>{
      const response=await worker.fetch(new Request('https://example.test/api/context/system'+path,{
        method,headers:{'content-type':'application/json',authorization:'Bearer '+token},
        body:JSON.stringify(body)
      }),env)
      expect(response.status,method+' '+path+' as '+role).toBe(status)
      if(response.headers.get('content-type')?.startsWith('text/markdown'))return response.text()
      const result=await response.json() as any
      expect(result.api_version).toBe('2026-12-22')
      if(status===403)expect(result.error).toBe('forbidden')
      return result
    }
  }
}

it('keeps absent scope personal and edits, pins and restores only the requested copy',async()=>{
  const api=await (await setup())()
  expect(await api()).toMatchObject({scope:'user',entries:[],can_edit_global:true,auto_learn:true,
    global_auto_learn:false,clear_epoch:0,global_clear_epoch:0,
    capabilities:expect.arrayContaining(['context_global','memory_export','memory_import','memory_clear','clear_epoch'])})
  await api('POST','/learn',{id:'same',category:'goal',content:'Ship today'})
  await api('POST','/learn',{id:'same',scope:'global',category:'goal',content:'Ship today',required:true,
    org_id:'other',updated_by:'other'})
  expect((await api()).entries).toMatchObject([{scope:'user',id:'same',version:1,status:'approved',clear_epoch:0}])
  expect((await api('GET','?scope=global')).entries).toMatchObject([{
    scope:'global',id:'same',required:true,org_id:'a',updated_by:'owner-member'}])
  await api('PATCH','/same?scope=global',{category:'convention',content:'Ship weekly',required:false})
  await api('POST','/same/pin?scope=global',{})
  expect((await api('GET','?scope=all')).entries).toHaveLength(2)
  const filtered=await api('GET','?scope=all&q=WEEK&category=convention&pinned=true&source_service=command-center')
  expect(filtered.entries).toMatchObject([{scope:'global',content:'Ship weekly',required:false,version:3,pinned:true}])
  await api('POST','/same/pin?scope=global',{pinned:false})
  expect((await api('GET','?scope=global&pinned=true')).entries).toEqual([])
  await api('DELETE','/same?scope=global',{})
  expect((await api('GET','?scope=all')).entries).toMatchObject([{scope:'user',content:'Ship today',version:1}])
  expect((await api('GET','?scope=global&include_inactive=true')).entries)
    .toMatchObject([{active:false,pinned:false,version:5}])
  await api('PATCH','/same?scope=global',{active:true})
  expect((await api('GET','?scope=global')).entries).toMatchObject([{active:true,version:6}])
})

it('round trips categories and known clients, and rejects invalid batches atomically',async()=>{
  const api=await (await setup())()
  const services=['core','vibe','bots','vibe-mobile','bots-mobile','vibe-app','bots-app','pulse','command-center',
    'pulse-mobile','pulse-app','command-center-mobile','command-center-app',
    'core-desktop','vibe-desktop','bots-desktop','pulse-desktop','command-center-desktop']
  const categories=['background','interest','preference','convention','project_learning','goal']
  const entries=services.map((source_service,i)=>({category:categories[i%6],source_service,content:'From '+source_service}))
  await api('POST','/learn',{entries})
  const original=await api()
  expect(original.entries).toHaveLength(entries.length)
  expect(original.entries).toEqual(expect.arrayContaining(entries.map(e=>expect.objectContaining(e))))
  for(const invalid of [{source_service:'unknown'},{category:'unknown'},{pinned:1},{scope:'unknown'},
    {confidence:1.1},{required:true},{status:'suggested'},{clear_epoch:-1}]){
    await api('POST','/learn',{content:'Rejected',...invalid},400)
  }
  await api('POST','/learn',{entries:[{content:'First'},{content:'Second',source_service:'unknown'}]},400)
  await api('POST','/sync',{source_service:'unknown',entries:[]},400)
  for(const invalid of [{version:0},{version:1.2},{active:'true'},{updated_at:'yesterday'},{clear_epoch:null}]){
    await api('POST','/sync',{entries:[{...legacy,...invalid}]},400)
  }
  await api('PATCH','/settings',{},404)
  await api('POST','/global/pin',{},404)
  expect((await api()).entries).toEqual(original.entries)
})

it('keeps automatic company learnings private to admins until approved',async()=>{
  const session=await setup()
  const owner=await session()
  const admin=await session('admin')
  const viewer=await session('viewer')
  const suggestion={scope:'global',id:'guide',content:'Include a change log',explicit:false}
  await owner('POST','/learn',suggestion)
  expect((await admin('GET','?scope=global')).entries).toEqual([])
  await admin('PUT','/settings',{global_auto_learn:true})
  await owner('POST','/learn',suggestion)
  expect((await admin('GET','?scope=global')).entries).toMatchObject([{status:'suggested'}])
  expect((await viewer('GET','?scope=global&include_suggested=true')).entries).toEqual([])
  await admin('POST','/global/approve',{ids:['guide']})
  const visible=await viewer('GET','?scope=all')
  expect(visible.entries).toMatchObject([{status:'approved',scope:'global',org_id:'a'}])
  expect(visible.entries[0]).not.toHaveProperty('updated_by')
  expect((await owner('GET','?scope=global')).entries[0].updated_by).toBe('admin-member')
})

// Permissions from Core replace those of the role, also for owners and admins.
const reduced=['command_center:read','command_center:operate','command_center:manage']
it.each<[string,string[]?]>([['store_manager'],['team_lead'],['operator'],['viewer'],['owner',reduced],['admin',['command_center:read']]])(
'%s with %j reads company context but can manage personal entries only',async(role,permissions)=>{
  const session=await setup()
  const owner=await session()
  const api=await session(role,permissions)
  await owner('POST','/learn',{scope:'global',id:'one',content:'Release weekly'})
  expect(await api('GET','?scope=global')).toMatchObject({can_edit_global:false,entries:[{id:'one'}]})
  await api('POST','/learn',{id:'one',content:'My schedule'})
  await api('PATCH','/one',{content:'My new schedule'})
  await api('PUT','/settings',{auto_learn:false})
  for(const [method,path,body] of [
    ['POST','/learn',{scope:'global',role:'owner',content:'Untrusted'}],
    ['PATCH','/one?scope=global',{required:true}],
    ['DELETE','/one?scope=global',{}],
    ['POST','/one/pin?scope=global',{}],
    ['PUT','/settings',{global_auto_learn:true}],
    ['PUT','/settings',{peers:{}}],
    ['PUT','/settings',{peer_tokens:{}}],
    ['POST','/clear',{scope:'global',confirm:'CLEAR'}],
    ['POST','/sync',{global_entries:[company]}],
    ['POST','/sync',{global_clear_epoch:1,global_cleared_at:legacy.updated_at}],
    ['POST','/global/approve',{ids:['one']}],
    ['POST','/import/preview',{scope:'global',text:'Untrusted'}],
    ['POST','/import/commit',{scope:'global',text:'Untrusted'}]
  ] as const)await api(method,path,body,403)
  for(const scope of ['global','all']){
    const exported=await api('GET','/export?scope='+scope)
    expect(exported.entries).toContainEqual(expect.objectContaining({scope:'global',content:'Release weekly'}))
    expect(JSON.stringify(exported)).not.toContain('updated_by')
  }
  expect((await owner('GET','?scope=global')).entries).toMatchObject([{version:1,content:'Release weekly'}])
  expect(await api()).toMatchObject({auto_learn:false,entries:[{scope:'user',content:'My new schedule'}]})
})

it('learns a repeat within one batch once, as it does across requests',async()=>{
  const api=await (await setup())()
  const {entries}=await api('POST','/learn',{entries:[{content:'Use tabs'},{content:' use  TABS '},{id:'named',content:'Use tabs'},
    {category:'goal',content:'Use tabs'}]})
  expect(entries).toHaveLength(2)
  await api('POST','/learn',{explicit:false,entries:[{content:'Tea at four'},{content:'tea at four'}]})
  expect((await api()).entries).toHaveLength(3)
})

it('lets an admin with the administration permission from Core manage company entries',async()=>{
  const api=await (await setup())('admin',['command_center:read','command_center:admin'])
  await api('POST','/learn',{scope:'global',id:'one',content:'Release weekly'})
  expect(await api('GET','?scope=global')).toMatchObject({can_edit_global:true,entries:[{updated_by:'admin-member'}]})
})

it('rejects company secrets in writes and peer references before saving',async()=>{
  const api=await (await setup())('admin')
  await api('POST','/learn',{scope:'global',id:'one',content:'Use a shared calendar'})
  const global='?scope=global'
  const original=await api('GET',global)
  for(const [method,path,body] of [
    ['POST','/learn',{scope:'global',entries:[{content:'Valid'},{content:'OTP: 654321'}]}],
    ['PATCH','/one'+global,{content:'Call (202) 555-0137'}],
    ['POST','/sync',{entries:[legacy],global_entries:[{...company,source_ref:'password=synthetic'}]}]
  ] as const){
    const error=await api(method,path,body,400)
    expect(error.error).toBe('secret_detected')
    expect(JSON.stringify(error)).not.toMatch(/654321|0137|synthetic|example\.test/)
  }
  expect((await api()).entries).toEqual([])
  expect((await api('GET',global)).entries).toEqual(original.entries)
})

it('previews without saving, redacts again at commit, and exports JSON and Markdown',async()=>{
  const api=await (await setup())('admin')
  const preview=await api('POST','/import/preview',{text:'Use tabs\nRotate credentials. OTP 123456\n4111 1111 1111 1111\nContact support'})
  expect(preview.entries).toMatchObject([{content:'Use tabs'},{content:'Rotate credentials. [REDACTED]'},{content:'Contact support'}])
  expect((await api()).entries).toEqual([])
  await api('POST','/import/commit',{preview_id:preview.preview_id,items:[
    {index:0},{index:1},{index:3,content:'Contact support. SSN 123-45-6789'}]})
  await api('POST','/learn',{scope:'global',entries:[{category:'convention',content:'Publish weekly',required:true}]})
  const json=await api('GET','/export?scope=all&format=json')
  expect(json.entries).toHaveLength(4)
  expect(json.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({content:'Contact support. SSN [REDACTED]'}),
    expect.objectContaining({content:'Publish weekly',scope:'global',required:true})]))
  const markdown=await api('GET','/export?scope=all&format=markdown')
  expect(markdown).toContain('Publish weekly')
  expect(markdown).toContain('Use tabs')
  expect(markdown).toContain('[REDACTED]')
  expect(JSON.stringify([preview,json,markdown])).not.toMatch(/123456|4111|6789|peer_tokens/)
})

it('compares versions before times and tombstones before pins independently in each scope',async()=>{
  const api=await (await setup())()
  const forgotten={...legacy,version:2,active:false,pinned:true}
  const later={...legacy,version:2,updated_at:'2026-02-01T00:00:00Z'}
  const sync=(entry:object)=>api('POST','/sync',{source_service:'pulse',revision:0,entries:[entry]})
  await api('POST','/sync',{entries:[legacy],global_entries:[company]})
  await sync(forgotten)
  const rejected=await sync(later)
  expect(rejected.entries).toMatchObject([{active:false,pinned:false,version:2}])
  expect((await api('GET','?scope=global')).entries).toMatchObject([{version:1,active:true}])
  const current={...later,version:3}
  expect((await sync(current)).entries).toMatchObject([{active:true,version:3}])
  await sync({...current,pinned:true})
  expect((await sync(current)).entries).toMatchObject([{pinned:true}])
  expect((await sync({...current,updated_at:'2026-02-01T00:00:00.001Z'})).entries).toMatchObject([{pinned:false}])
  await api('DELETE','/m1',{})
  await api('POST','/learn',{category:'convention',content:'Use tabs',explicit:false})
  expect((await api()).entries).toEqual([])
  await api('POST','/learn',{category:'convention',content:'Use tabs',explicit:true})
  expect((await api()).entries).toMatchObject([{id:'m1',version:5,active:true}])
})

it('audits only committed company changes, without including private text or rejected values',async()=>{
  const {request,mockFetch,sign}=await coreFixture('ES256')
  vi.stubGlobal('fetch',mockFetch)
  const admin=await sign({sub:'editor',role:'admin',surface:'desktop'})
  const submit=(path:string,body:object)=>request(admin,'context/system/'+path,body)
  expect((await submit('learn',{id:'private',content:'My preference'})).status).toBe(200)
  expect((await submit('import/preview',{scope:'global',text:'Review weekly'})).status).toBe(200)
  expect((await submit('learn',{scope:'global',id:'bad',content:'OTP 123456'})).status).toBe(400)
  expect((await submit('learn',{scope:'global',id:'schedule',content:'Review weekly'})).status).toBe(200)
  const audit=await (await request(await sign(),'audit')).json()
  expect(audit).toEqual([{id:expect.any(String),timestamp:expect.any(String),tenant_id:'a',actor:'editor',
    role:'admin',surface:'desktop',action:'memory.learn',tier:1,before:null,after:null,details:{entry_id:'schedule'}}])
  const manager=await sign({sub:'manager',role:'store_manager',store_ids:['4']})
  expect(await (await request(manager,'audit')).json()).toEqual([])
})

it('supports nested drafts, encoded entry IDs and contact removal before company import',async()=>{
  const api=await (await setup())()
  await api('POST','/learn',{required:true,entry:{scope:'global',id:'cc:one',content:'Use metric units'}})
  expect((await api('POST','/cc%3Aone/pin?scope=global',{})).entry).toMatchObject({required:true,pinned:true})
  const preview=await api('POST','/import/preview',{scope:'global',text:'Release each Friday\nCall (202) 555-0137\nOTP 123456'})
  expect(preview.entries).toMatchObject([{content:'Release each Friday'}])
  expect(preview.skipped).toEqual([{index:1,status:'secret_removed',selected:false},{index:2,status:'dropped_secret',selected:false}])
  expect(JSON.stringify(preview)).not.toMatch(/0137|123456/)
})
