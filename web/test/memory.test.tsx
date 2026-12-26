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
const peers=['core','vibe','bots','pulse'].map(app=>({
  app,connected:app!=='pulse',last_sync_at:app==='core'?'2026-12-22T11:00:00Z':null,
  personal_count:5,global_count:12,personal_clear_epoch:2,global_clear_epoch:3,
  pending_clears:{personal:app==='vibe',global:app==='bots'}
}))

beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('CSS',{escape:(value:string)=>value})
  document.body.innerHTML='<div id="root"></div>'
  root=createRoot(find('#root'))
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function render(admin=false,lang='en'){
  const catalog:Record<string,string>=lang==='es'?es:en
  const t=(key:string)=>catalog[key]??key
  const request=vi.fn(async(method:string,path:string,_body?:unknown)=>{
    if(path===base+'/sync-status')return {peers}
    if(path===base+'/sync')return {results:[{app:'vibe',ok:false}]}
    if(path===base+'/import/preview')return {entries:[{content:'First'},{content:'Second'}]}
    if(method!=='GET')return {ok:true}
    const global=path===base+'?scope=global'
    return {auto_learn:true,global_auto_learn:false,can_edit_global:admin,entries:[
      {id:'m1',category:'preference',content:global?'Use metric units':'<em>My preference</em>',
        required:global,status:global&&admin?'suggested':'approved',pinned:false}
    ]}
  })
  await act(async()=>root.render(<Memory {...{t,lang,request}} close={()=>{}}/>))
  return request
}

it('keeps company memory read-only for members and escapes personal content',async()=>{
  const request=await render(false,'es')
  expect(find('article').textContent).toContain('<em>My preference</em>')
  expect(find('article em')).toBeNull()
  await click(es.memory_global)
  expect(request).toHaveBeenCalledWith('GET',base+'?scope=global')
  expect(find('aside').textContent).toContain(es.memory_readOnly)
  expect(find('article').textContent).toContain(es.memory_required)
  expect(find('aside').textContent).not.toContain('My preference')
  for(const text of [es.memory_add,es.approve,es.memory_edit,es.memory_delete,es.memory_clear,es.exportJson,es.memory_import])
    expect(button(text)).toBeUndefined()
  expect(find('input')).toBeNull()
})

it('targets personal memory by default, including settings, pins, additions and deletion',async()=>{
  const request=await render()
  await click(find('input[type=checkbox]'))
  expect(request).toHaveBeenCalledWith('PUT',base+'/settings',{auto_learn:false})
  await click(en.memory_pin)
  expect(request).toHaveBeenCalledWith('POST',base+'/m1/pin?scope=user',{pinned:true})
  await click(en.memory_delete)
  expect(request).toHaveBeenCalledWith('DELETE',base+'/m1?scope=user',{})
  await click(en.memory_add)
  find<HTMLTextAreaElement>('textarea').value='Finish the launch'
  find<HTMLSelectElement>('select').value='goal'
  await click(en.memory_add)
  expect(request).toHaveBeenCalledWith('POST',base+'/learn',{scope:'user',category:'goal',content:'Finish the launch'})
})

it('lets an admin review suggestions and mark company rules required',async()=>{
  const request=await render(true)
  await click(en.memory_global)
  expect(find('article').textContent).toContain(en.memory_suggested)
  await click(en.approve)
  expect(request).toHaveBeenCalledWith('POST',base+'/global/approve',{ids:['m1']})
  await click(find('input[type=checkbox]'))
  expect(request).toHaveBeenCalledWith('PUT',base+'/settings',{global_auto_learn:true})
  await click(en.memory_edit)
  await click(find('[name=required]'))
  await click(en.memory_save)
  expect(request).toHaveBeenCalledWith('PATCH',base+'/m1?scope=global',expect.objectContaining({required:false}))
  await click(en.memory_add)
  find<HTMLTextAreaElement>('textarea').value='Always use UTC'
  await click(find('[name=required]'))
  await click(en.memory_add)
  expect(request).toHaveBeenCalledWith('POST',base+'/learn',{scope:'global',category:'convention',content:'Always use UTC',required:true})
})

it('requires confirmation before clearing the chosen scope and offers to disable learning',async()=>{
  const request=await render(true)
  await click(en.memory_global)
  await click(en.memory_clear)
  expect(find('form').textContent).toContain(en.memory_clearCompany)
  await click(en.memory_clear)
  expect(request.mock.calls.some(([m])=>m==='POST')).toBe(false)
  find<HTMLInputElement>('[name=confirm]').value='CLEAR'
  await click(find('[name=disable]'))
  await click(en.memory_clear)
  expect(request).toHaveBeenCalledWith('POST',base+'/clear',{scope:'global',confirm:'CLEAR',disable_auto_learn:true})
})

it('shows a collapsed sync table with pending peers and allows one or all connected apps',async()=>{
  const request=await render()
  const table=find('table')
  const details=table.closest('details')!
  expect(details.open).toBe(false)
  expect(details.querySelector('summary')!.textContent).toContain('Vibe, Bots')
  const rows=table.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(4)
  for(const [index,name] of ['Core','Vibe','Bots','Pulse'].entries())expect(rows[index].textContent).toContain(name)
  expect(rows[0].textContent).toContain(en.memory_connected)
  expect(rows[0].textContent).toContain(en.memory_epoch+' 2')
  expect(rows[0].textContent).toContain(en.memory_epoch+' 3')
  expect(rows[3].querySelector('button')!.disabled).toBe(true)
  await click(rows[1].querySelector('button')!)
  expect(request).toHaveBeenCalledWith('POST',base+'/sync',{peer:'vibe'})
  expect(find('[role=alert]:not([hidden])').textContent).toContain(en.memory_syncIncomplete)
  await click(en.memory_syncAll)
  expect(request).toHaveBeenCalledWith('POST',base+'/sync',{peer:'all'})
})

it('commits only the entries selected from the server preview',async()=>{
  const request=await render()
  await click(en.memory_import)
  find<HTMLTextAreaElement>('textarea').value='First\nSecond'
  await click(en.memory_preview)
  expect(request).toHaveBeenCalledWith('POST',base+'/import/preview',{scope:'user',text:'First\nSecond'})
  await click(find('form input[type=checkbox]'))
  await click(en.memory_save)
  expect(request).toHaveBeenCalledWith('POST',base+'/import/commit',{scope:'user',entries:[{content:'Second'}]})
})
