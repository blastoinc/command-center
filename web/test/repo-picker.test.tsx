// @vitest-environment jsdom
import {act,type ReactNode} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {RepoPicker} from '../src/repo-picker'
import {readFileSync} from 'node:fs'

const en=JSON.parse(readFileSync('../shared/locales/en.json','utf8')) as Record<string,string>
const t=(key:string)=>en[key]??key
const request=vi.fn<(method:string,path:string,body?:any)=>Promise<any>>()
const repos=[
  {full_name:'acme/app',private:true,html_url:'https://github.com/acme/app'},
  {full_name:'acme/docs',private:false,html_url:'https://github.com/acme/docs'}
]
let root:Root
const find=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!
const all=(selector:string)=>Array.from(document.querySelectorAll<HTMLElement>(selector))
const button=(name:string)=>all('button').find(b=>b.textContent===name) as HTMLButtonElement
const render=async(node:ReactNode)=>act(async()=>root.render(node))
function change(node:HTMLElement,value:string){
  const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value')!.set!
  act(()=>{
    setter.call(node,value)
    node.dispatchEvent(new Event('input',{bubbles:true}))
  })
}
beforeEach(async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){}}))
  // @ts-ignore The vendored kit is a classic script without exports.
  await import('../src/blasto-ui/blasto-ui.js')
  document.body.innerHTML='<div id="root"></div>'
  root=createRoot(find('#root'))
  request.mockReset()
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('filters repositories as the user types and selects a match',async()=>{
  request.mockResolvedValue(repos)
  const chosen=vi.fn()
  await render(<form><RepoPicker t={t} request={request} onChange={chosen}/></form>)
  expect(request).toHaveBeenCalledWith('GET','/github/repos')
  const box=find<HTMLInputElement>('[role=combobox]')
  act(()=>box.focus())
  expect(all('[role=option]').map(item=>item.textContent)).toEqual([
    'acme/app · '+en.intake_repoPrivate,'acme/docs'
  ])
  change(box,'doc')
  expect(all('[role=option]').map(item=>item.textContent)).toEqual(['acme/docs'])
  act(()=>find('[role=option]').dispatchEvent(new MouseEvent('mousedown',{bubbles:true})))
  expect(find<HTMLInputElement>('[name=target_repo]').value).toBe('acme/docs')
  expect(chosen).toHaveBeenCalledWith('acme/docs')
})

it('creates a private repository and selects it immediately',async()=>{
  request.mockImplementation(async(method,path,body)=>{
    if(method==='GET')return repos
    expect(path).toBe('/github/repos')
    expect(body).toEqual({name:'tools',org:'acme',private:true,auto_init:true})
    return {repo:{full_name:'acme/tools',name:'tools',owner:'acme',private:true,
      html_url:'https://github.com/acme/tools',default_branch:'main'},
      full_name:'acme/tools',private:true,html_url:'https://github.com/acme/tools'}
  })
  await render(<form><RepoPicker t={t} request={request}/></form>)
  act(()=>find<HTMLInputElement>('[role=combobox]').focus())
  await act(async()=>button(en.intake_repoCreate).click())
  const [name,org]=all('.repo-picker-new input:not([type=checkbox])')
  change(name,'tools')
  change(org,'acme')
  expect(find<HTMLInputElement>('.repo-picker-new input[type=checkbox]').checked).toBe(true)
  await act(async()=>button(en.intake_repoCreateSubmit).click())
  expect(find<HTMLInputElement>('[name=target_repo]').value).toBe('acme/tools')
})

it('falls back to a manual owner/repository field when GitHub is not connected',async()=>{
  request.mockRejectedValue({status:403})
  await render(<form><RepoPicker t={t} request={request}/></form>)
  expect(find('[role=combobox]')).toBeNull()
  expect(find('[name=target_repo]')).toBeTruthy()
  expect(document.body.textContent).toContain(en.intake_repoManual)
})
