// @vitest-environment jsdom
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import '../src/blasto-ui/blasto-ui.js'
import {Memory} from '../src/memory'
import en from '../../shared/locales/en.json'
import es from '../../shared/locales/es.json'

let root:Root
const base='/context/system'
const find=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!
const button=(text:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent===text)
const click=async(target:string|HTMLElement)=>act(async()=>{(typeof target==='string'?button(target)!:target).click()})
const openAdvanced=async()=>act(async()=>{
  find('summary').click()
  await new Promise(resolve=>setTimeout(resolve,0))
})
const enter=async(selector:string,value:string)=>act(async()=>{
  const input=find<HTMLInputElement>(selector)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value)
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
})
const peers=['core','vibe','bots','pulse'].map(app=>({
  app,connected:app!=='pulse',last_sync_at:app==='core'?'2026-12-22T11:00:00Z':null,
  personal_count:5,global_count:12,personal_clear_epoch:2,global_clear_epoch:3,
  pending_clears:{personal:app==='vibe',global:app==='bots'}
}))
const items=['new','duplicate','forgotten_before','secret_removed','dropped_secret'].map((status,index)=>({
  index,category:index===1?'goal':'preference',content:index>2?'[REDACTED]':'Item '+index,status,selected:index===0
}))

beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('CSS',{escape:(value:string)=>value})
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  document.body.innerHTML='<div id="root"></div>'
  root=createRoot(find('#root'))
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function render({admin=false,lang='en',multi=false,company=false,count=2}={}){
  const catalog:Record<string,string>=lang==='es'?es:en
  const t=(key:string)=>catalog[key]??key
  const request=vi.fn(async(method:string,path:string,_body?:unknown)=>{
    if(path===base+'/sync-status')return {peers}
    if(path===base+'/sync')return {results:[{app:'vibe',ok:false}]}
    if(path===base+'/import/preview')return {preview_id:'imp_test',format_detected:'text',counts:{skipped:1},items}
    if(path===base+'/import/commit')return {imported_count:1,peers:[{app:'core',ok:true}]}
    if(method!=='GET')return {ok:true,cleared_count:2}
    const global=path.includes('scope=global')
    const entries=Array.from({length:count},(_,i)=>({
      id:'m'+i,category:i===0?'preference':'goal',content:global?'Use metric units '+i:i===0?'<em>My preference</em>':'Goal '+i,
      source_service:i===0?'core':'vibe',updated_by:'admin-id',required:global,status:'approved',active:true,pinned:i===1
    }))
    if(global&&admin)entries.push({...entries[0],id:'s',status:'suggested',content:'Review me'})
    if(path.includes('include_forgotten=true'))entries.push({...entries[0],id:'f',active:false,content:'Forgotten entry'})
    return {auto_learn:true,global_auto_learn:false,can_edit_global:admin,multi_user:multi,has_global:company,entries,
      peers:{core_url:'https://core.example.test'},peer_auth:{core:true}}
  })
  await act(async()=>root.render(<Memory {...{t,lang,request}} close={()=>{}}/>))
  return request
}

it('shows a solo personal list with no tabs or filters and a single explicit Add field',async()=>{
  const request=await render({admin:true})
  expect(find('aside nav')).toBeNull()
  expect(find('aside').textContent).toContain(en.memory_private)
  expect(find('details summary').textContent).toBe(en.memory_advanced)
  expect(find<HTMLDetailsElement>('details').open).toBe(false)
  expect(find('details input[type=search]')).toBeTruthy()
  expect(find('article').textContent).toContain('Goal 1')
  expect(find('article em')).toBeNull()
  expect(find('aside').textContent).toContain('<em>My preference</em>')
  expect(document.querySelectorAll('.memory-add input')).toHaveLength(1)
  expect(find('.memory-add select')).toBeNull()
  expect(button(en.memory_pin)).toBeUndefined()
  expect(find('footer').textContent).toContain(en.memory_import)
  expect(find('footer').textContent).toContain(en.memory_clear)
  await click(find('input[type=checkbox]'))
  expect(request).toHaveBeenCalledWith('PUT',base+'/settings',{auto_learn:false})
  await enter('.memory-add input','Finish the launch')
  await click(en.memory_add)
  expect(request).toHaveBeenCalledWith('POST',base+'/learn',{scope:'user',explicit:true,category:'preference',content:'Finish the launch'})
  expect(find<HTMLInputElement>('.memory-add input').value).toBe('')
})

it('shows search above the list only when it is long and handles no matches',async()=>{
  await render({count:9})
  expect(find('input[type=search]').closest('details')).toBeNull()
  await enter('[type=search]','unmatched')
  expect(find('section').textContent).toBe(en.memory_noMatches+en.memory_import+en.memory_clear)
  await enter('[type=search]','GOAL 2')
  expect(document.querySelectorAll('article')).toHaveLength(1)
})

it('keeps company memory read-only with export for members when company entries exist',async()=>{
  const request=await render({company:true,lang:'es'})
  await click(es.memory_global)
  expect(request).toHaveBeenCalledWith('GET',base+'?scope=global')
  expect(find('aside').textContent).toContain(es.memory_readOnly)
  expect(find('article').textContent).toContain('Use metric units')
  expect(find('aside').textContent).not.toContain('My preference')
  await openAdvanced()
  for(const text of [es.memory_add,es.approve,es.memory_edit,es.memory_delete,es.memory_clearGlobal,es.memory_import,es.memory_pin])
    expect(button(text)).toBeUndefined()
  expect(find('aside').textContent).not.toContain('admin-id')
  expect(find('input[type=password]')).toBeNull()
  expect(button(es.exportJson)?.closest('details')).toBeTruthy()
  expect(button(es.memory_markdown)?.closest('details')).toBeTruthy()
})

it('exports the current or combined scope and excludes forgotten memories unless requested',async()=>{
  const request=await render({multi:true})
  vi.stubGlobal('URL',{createObjectURL:()=> 'blob:test',revokeObjectURL:()=>{}})
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
  await click(en.memory_global)
  await openAdvanced()
  vi.useFakeTimers()
  await click(en.exportJson)
  expect(request).toHaveBeenCalledWith('GET',base+'/export?scope=global&format=json',undefined)
  await enter('details>label select','all')
  await click(find('[name=export-forgotten]'))
  await click(en.memory_markdown)
  expect(request).toHaveBeenCalledWith('GET',base+'/export?scope=all&format=markdown&include_forgotten=true',undefined)
  vi.advanceTimersByTime(1000)
})

it('edits text and category inline and confirms before forgetting',async()=>{
  const request=await render()
  const prompt=vi.spyOn(window,'prompt')
  await click(en.memory_edit)
  expect(find('article textarea')).toBeTruthy()
  await click(en.cancel)
  expect(find('article textarea')).toBeNull()
  await click(en.memory_edit)
  await enter('article textarea','Use metric units')
  await enter('article select','convention')
  await click(en.memory_save)
  expect(prompt).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledWith('PATCH',base+'/m1?scope=user',{content:'Use metric units',category:'convention'})
  await click(en.memory_delete)
  expect(find('dialog[open]').textContent).toContain(en.memory_deletePersonal)
  await click(en.cancel)
  expect(request.mock.calls.some(([m])=>m==='DELETE')).toBe(false)
  await click(en.memory_delete)
  await click(find('dialog button[type=submit]'))
  expect(request).toHaveBeenCalledWith('DELETE',base+'/m1?scope=user',{})
  expect(find('dialog')).toBeNull()
})

it('filters, groups, pins and restores forgotten items only in Advanced',async()=>{
  const request=await render()
  await openAdvanced()
  await click(en.memory_pin)
  expect(request).toHaveBeenCalledWith('POST',base+'/m0/pin?scope=user',{pinned:true})
  await enter('details .memory-grid label:nth-child(2) select','core')
  expect(document.querySelectorAll('article')).toHaveLength(1)
  await enter('details .memory-grid label:first-child select','goal')
  expect(find('article')).toBeNull()
  await enter('details .memory-grid label:first-child select','preference')
  await click(find('details>label input'))
  expect(find('section h3').textContent).toBe(en.memory_preference)
  await click(find('details>label+label input'))
  expect(request).toHaveBeenCalledWith('GET',base+'?scope=user&include_forgotten=true')
  await click(en.memory_restore)
  expect(request).toHaveBeenCalledWith('PATCH',base+'/f?scope=user',{active:true})
})

it('shows tabs for multi-user organizations and keeps company administration inside Advanced',async()=>{
  const request=await render({admin:true,multi:true})
  await click(en.memory_global)
  expect(find('article').textContent).not.toContain('admin-id')
  expect(find('details').textContent).toContain('Review me')
  await enter('.memory-add input','Always use UTC')
  await click(en.memory_add)
  expect(request).toHaveBeenCalledWith('POST',base+'/learn',{scope:'global',explicit:true,category:'convention',content:'Always use UTC'})
  await openAdvanced()
  expect(find('details article').textContent).toContain('admin-id')
  await click(find('details [name=required]'))
  expect(request).toHaveBeenCalledWith('PATCH',base+'/m1?scope=global',{required:false})
  await click(find('details input[type=checkbox]'))
  expect(request).toHaveBeenCalledWith('PUT',base+'/settings',{global_auto_learn:true})
  await click(en.approve)
  expect(request).toHaveBeenCalledWith('POST',base+'/global/approve',{ids:['s']})
  await click(en.memory_discard)
  expect(find('dialog').textContent).toContain(en.memory_deleteCompany)
  await click(find('dialog button[type=submit]'))
  expect(request).toHaveBeenCalledWith('DELETE',base+'/s?scope=global',{})
})

it.each(['global','user'])('confirms the %s scope and offers to turn learning off before clearing',async scope=>{
  const request=await render({admin:true,multi:true})
  if(scope==='global')await click(en.memory_global)
  const label=scope==='global'?en.memory_clearGlobal:en.memory_clear
  await click(label)
  expect(find('dialog').textContent).toContain(scope==='global'?'3 company memories':'2 personal memories')
  await click(en.cancel)
  expect(request.mock.calls.some(([m])=>m==='POST')).toBe(false)
  await click(label)
  await click(find('[name=disable]'))
  await click(find('dialog button[type=submit]'))
  expect(request).toHaveBeenCalledWith('POST',base+'/clear',{scope,confirm:'CLEAR',disable_auto_learn:true})
  expect(find('aside').textContent).toContain('Cleared 2 memories')
})

it('keeps per-peer status, manual sync and write-only credentials in one closed disclosure',async()=>{
  const request=await render({admin:true})
  const table=find('table')
  const details=table.closest('details')!
  expect(details.open).toBe(false)
  expect(details.querySelector('summary')!.textContent).toBe(en.memory_advanced)
  expect(details.textContent).toContain('Vibe, Bots')
  const rows=table.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(4)
  for(const [index,name] of ['Core','Vibe','Bots','Pulse'].entries())expect(rows[index].textContent).toContain(name)
  expect(rows[0].textContent).toContain(en.memory_connected)
  expect(rows[0].textContent).toContain(en.memory_epoch+' 2')
  expect(rows[0].textContent).toContain(en.memory_epoch+' 3')
  expect(rows[3].querySelector('button')!.disabled).toBe(true)
  await openAdvanced()
  await click(rows[1].querySelector('button')!)
  expect(request).toHaveBeenCalledWith('POST',base+'/sync',{peer:'vibe'})
  expect(find('[role=alert]:not([hidden])').textContent).toContain(en.memory_syncIncomplete)
  await click(en.memory_syncAll)
  expect(request).toHaveBeenCalledWith('POST',base+'/sync',{peer:'all'})
  const token=crypto.randomUUID()
  await enter('details [name=vibe_url]','https://vibe.example.test')
  await enter('details #memory-vibe',token)
  await click(find('[name=remove-core]'))
  await click(en.memory_savePeers)
  expect(request).toHaveBeenCalledWith('PUT',base+'/settings',{peers:{vibe_url:'https://vibe.example.test'},peer_tokens:{vibe_token:token,core_token:''}})
  expect(find<HTMLInputElement>('#memory-vibe').value).toBe('')
})

it('reviews scrubbed items by category, commits only checked edits and reports peer status',async()=>{
  const request=await render()
  await click(en.memory_import)
  expect(find('dialog [name=scope]')).toBeNull()
  expect(find('dialog').textContent).toContain(en.memory_targetPersonal)
  await enter('dialog textarea','First\nSecond')
  await enter('dialog [name=format]','chatgpt_memory')
  await click(en.memory_preview)
  expect(request).toHaveBeenCalledWith('POST',base+'/import/preview',{scope:'user',format:'chatgpt_memory',text:'First\nSecond'})
  expect([...document.querySelectorAll('dialog h3')].map(h=>h.textContent)).toEqual([en.memory_preference,en.memory_goal])
  expect(find('dialog').textContent).toContain(en.memory_youForgot)
  expect(find('dialog').textContent).toContain(en.memory_dropped_secret)
  expect(find('dialog [name=content-4]').matches(':disabled')).toBe(true)
  expect(find('dialog').textContent).toContain(en.memory_secret_removed)
  await click(find('dialog input[type=checkbox]'))
  expect(find<HTMLButtonElement>('dialog [type=submit]').disabled).toBe(true)
  await click(find('dialog [name=content-2]').closest('fieldset')!.querySelector('input')!)
  await enter('dialog [name=content-2]','Remember only this edit')
  await enter('dialog [name=category-2]','background')
  await click('Import 1 memory')
  expect(request).toHaveBeenCalledWith('POST',base+'/import/commit',{scope:'user',preview_id:'imp_test',
    items:[{index:2,category:'background',content:'Remember only this edit'}]})
  expect(find('dialog')).toBeNull()
  expect(find('aside').textContent).toContain('Imported 1 memory')
  expect(find('table').textContent).toContain(en.memory_synced)
})

it('drops a ZIP into a Company preview and requests a fresh upload after expiry',async()=>{
  const request=await render({admin:true})
  await click(en.memory_import)
  await enter('dialog [name=scope]','global')
  await enter('dialog [name=format]','claude')
  const file=new File(['example'],'export.zip',{type:'application/zip'})
  await act(async()=>{find('.memory-drop').dispatchEvent(Object.assign(new Event('drop',{bubbles:true}),{dataTransfer:{files:[file]}}))})
  await click(en.memory_preview)
  const data=request.mock.calls.at(-1)![2] as FormData
  expect(data.get('scope')).toBe('global')
  expect(data.get('format')).toBe('claude')
  expect(data.get('file')).toBe(file)
  expect(find('dialog').textContent).toContain(en.memory_targetCompany)
  expect(find('dialog').textContent).toContain(en.memory_adminForgot)
  request.mockRejectedValueOnce({status:404,error:'not_found'})
  await click('Import 1 memory')
  expect(find('dialog [role=alert]').textContent).toBe(en.memory_expired)
  expect(find('dialog input[type=file]')).toBeTruthy()
  expect(find('dialog [name=content-0]')).toBeNull()
})
