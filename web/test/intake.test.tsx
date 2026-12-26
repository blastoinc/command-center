// @vitest-environment jsdom
import {act,type ReactNode} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {BugQueue,FeatureRequestQueue,Intake,IntakeSettings,SubmissionModal} from '../src/intake'
import {resetRepoCache} from '../src/repo-picker'
import {readFileSync} from 'node:fs'

const catalog=(lang:string)=>JSON.parse(readFileSync('../shared/locales/'+lang+'.json','utf8')) as Record<string,string>
const en=catalog('en'),es=catalog('es')

const t=(key:string)=>en[key as keyof typeof en]??key
const request=vi.fn<(method:string,path:string,body?:any)=>Promise<any>>()
const props={request,t,lang:'en',manage:true}
const bug={id:'x',title:'Inbox',description:'Report',severity:85,source:'cloudflare',status:'open',repo:'a/b',occurrences:1200,
  blast_radius:'3 stores',blastospec_violation:true,stack_trace:'at <Main>',repro:'Refresh',pr_url:''}
const feature={id:'f1',title:'Export',description:'Export CSV',scope:'CSV',target_repo:'a/b',state:'ready',
  scores:{completeness:32,product_fit:30,blastospec_alignment:25},score:87,demand_count:105,duplicate_count:9,
  missing:'More detail',screenshots:['javascript:alert(1)','https://images.r2.dev/a.png','https://evil.test/a.png',
    'https://images.r2.dev.evil.test/a.png','https://a.r2.dev@evil.test/a.png','http://a.r2.dev/b.png'],pr_url:''}
const settings={license:{intake:true,auto_pr:false},settings:{pr_builder_mode:'core_managed',scoring_mode:'deterministic_only',
  provider:'',model:'',key_configured:false,caps:{daily_token_cap:200,requests_per_minute:30,max_open_prs:5,
    queue_backpressure_threshold:100,storm_breaker_window_seconds:60,storm_breaker_error_threshold:4}}}
let root:Root
const find=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!
const all=(selector:string)=>Array.from(document.querySelectorAll<HTMLElement>(selector))
const button=(name:string)=>all('button').find(b=>b.textContent===name) as HTMLButtonElement
const render=async(node:ReactNode)=>act(async()=>root.render(node))
const click=async(name:string)=>act(async()=>button(name).click())
function change(node:HTMLElement,value:string){
  const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value')!.set!
  act(()=>{
    setter.call(node,value)
    node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}))
  })
}
function attach(file:File){
  Object.defineProperty(find('[type=file]'),'files',{configurable:true,value:[file]})
}
beforeEach(async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){}}))
  // @ts-ignore The vendored kit is a classic script without exports.
  await import('../src/blasto-ui/blasto-ui.js')
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  document.body.innerHTML='<div id="root"></div>'
  root=createRoot(find('#root'))
  request.mockReset()
  resetRepoCache()
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('sorts severity, filters by source, repository and status and issues explicit bug actions',async()=>{
  const submit=vi.fn()
  request.mockResolvedValue({bugs:[
    {...bug,title:'Login',severity:10,id:'y',repo:'a/c',source:'sdk',status:'resolved',pr_url:'https://github.com/a/c/pull/4'},
    {...bug,title:'Disk',severity:22,id:'z',source:'webhook',pr_url:'javascript:alert(1)'},bug]})
  await render(<BugQueue {...props} submit={submit}/>)
  expect(all('article h3').map(x=>x.textContent)).toEqual(['Inbox','Disk','Login'])
  for(const text of ['85/100','1,200','3 stores',en.intake_violation,'at <Main>','Refresh'])
    expect(find('article').textContent).toContain(text)
  expect(all('a')).toHaveLength(1)
  expect(find<HTMLAnchorElement>('a').href).toBe('https://github.com/a/c/pull/4')
  const [status,repo,source,sort]=all('select')
  change(sort,'asc')
  expect(find('h3').textContent).toBe('Login')
  change(status,'open')
  expect(all('article')).toHaveLength(2)
  change(repo,'a/c')
  expect(find('[role=status]').textContent).toBe(en.intake_empty)
  change(repo,'a/b');change(source,'cloudflare')
  expect(all('article')).toHaveLength(1)
  await click(en.intake_report)
  expect(submit).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledTimes(1)
  await click(en.intake_fix)
  expect(request).toHaveBeenCalledWith('POST','/intake/bugs/x/auto-fix',{})
  await click(en.dismiss)
  expect(request).toHaveBeenCalledWith('POST','/intake/bugs/x/dismiss',{})
})

it('shows all nine feature states, score breakdown and safe R2 previews, keeping edits separate from builds',async()=>{
  request.mockResolvedValue({feature_requests:[{...feature,title:'Charts',id:'f2',state:'needs_info',score:40},feature]})
  await render(<FeatureRequestQueue {...props}/>)
  expect(request.mock.calls.filter(([,path])=>path==='/github/repos')).toHaveLength(1)
  expect(find('h3').textContent).toBe('Export')
  expect(all('article:first-of-type dd').map(x=>x.textContent)).toEqual(['32','30','25'])
  expect(find('article').textContent).toContain('105')
  expect(find('article').textContent).toContain('More detail')
  expect(all('img')).toHaveLength(2)
  expect(find('img').getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(find<HTMLImageElement>('img').src).toBe('https://images.r2.dev/a.png')
  act(()=>find('img').click())
  expect(find('img').parentElement?.getAttribute('aria-pressed')).toBe('true')
  const status=find<HTMLSelectElement>('select')
  expect([...status.options].map(o=>o.value)).toEqual(['','new','scored','needs_info','ready','approved_for_pr','building','pr_opened','merged','rejected'])
  change(status,'ready')
  change(find('textarea'),'CSV and PDF')
  change(find('article input'),'a/docs')
  await click(en.intake_save)
  expect(request).toHaveBeenCalledWith('PATCH','/intake/feature-requests/f1',{scope:'CSV and PDF',target_repo:'a/docs'})
  expect(request.mock.calls.some(([method,path])=>method==='POST'&&String(path).includes('build-pr'))).toBe(false)
  expect(button(en.intake_build)).toBeUndefined()
})

it('opens a pull request automatically after approval and retries only on request',async()=>{
  request.mockImplementation(async(method,path)=>{
    if(method==='POST')throw {status:503}
    return {feature_requests:[{...feature,state:'approved_for_pr'}]}
  })
  await render(<FeatureRequestQueue {...props}/>)
  await act(async()=>{await vi.waitFor(()=>expect(request).toHaveBeenCalledWith('POST','/intake/feature-requests/f1/build-pr',{}))})
  expect(request.mock.calls.filter(([method])=>method==='POST')).toHaveLength(1)
  expect(button(en.retry)).toBeTruthy()
  change(find('textarea'),'PDF')
  expect(button(en.retry)).toBeUndefined()
})

it('shows the safety reason and support text when an automatic pull request is blocked',async()=>{
  request.mockImplementation(async(method)=>{
    if(method==='POST')throw {code:'safety_blocked',error:'safety_blocked',reason:'Blocked for safety',
      safe_response:'Support is available\nCall local services'}
    return {feature_requests:[{...feature,state:'approved_for_pr'}]}
  })
  await render(<FeatureRequestQueue {...props}/>)
  await act(async()=>{await vi.waitFor(()=>expect(find('p[role=alert]').textContent).toContain('Blocked for safety'))})
  expect(find('p[role=alert]').textContent).toContain('Support is available\nCall local services')
  expect(find('p[role=alert]').textContent).not.toContain('safety_blocked')
})

it('does not start the same automatic build twice after a refresh',async()=>{
  let release=()=>{}
  const pending=new Promise<void>(resolve=>{release=resolve})
  const approved=[{...feature,id:'a',state:'approved_for_pr'},{...feature,id:'b',title:'Second',state:'approved_for_pr'}]
  request.mockImplementation(async(method,path)=>{
    if(method==='POST'&&String(path).includes('/a/')) await pending
    if(method==='POST') return {ok:true}
    return {feature_requests:approved}
  })
  await render(<FeatureRequestQueue {...props}/>)
  await act(async()=>{await vi.waitFor(()=>expect(request.mock.calls.some(([,path])=>String(path).includes('/a/build-pr'))).toBe(true))})
  await click(en.intake_refresh)
  release()
  await act(async()=>{await vi.waitFor(()=>expect(request.mock.calls.filter(([,path])=>String(path).includes('/b/build-pr'))).toHaveLength(1))})
  expect(request.mock.calls.filter(([,path])=>String(path).includes('/a/build-pr'))).toHaveLength(1)
})

it('hides tenant-wide controls for scoped users and prevents actions for readers',async()=>{
  const me={account:true,permissions:['intake:read'],store_ids:[],team_ids:[]}
  request.mockResolvedValue({bugs:[bug]})
  await render(<Intake {...props} me={me} report={null} setReport={vi.fn()}/>)
  await click(en.intake_bugs)
  expect(find('article')).toBeTruthy()
  expect(button(en.intake_fix)).toBeUndefined()
  expect(button(en.intake_report)).toBeUndefined()
  expect(button(en.intake_settings)).toBeUndefined()
  await render(<Intake {...props} me={{...me,product_scopes:['pulse']}} report={null} setReport={vi.fn()}/>)
  expect(find('article')).toBeNull()
  expect(find('nav')).toBeNull()
})

it('hides scoring, builder and limit controls and keeps Core-managed defaults',async()=>{
  request.mockImplementation(async(method,path,body)=>{
    if(method==='PUT'){
      expect(body).toEqual({scoring_mode:'deterministic_only',pr_builder_mode:'core_managed',byok:{},caps:settings.settings.caps})
      return {ok:true}
    }
    return path.endsWith('settings')?{...settings,settings:{...settings.settings,scoring_mode:'shortlist_ai',pr_builder_mode:'byok'}}:{keys:[]}
  })
  await render(<IntakeSettings {...props}/>)
  expect(document.body.textContent).toContain(en.intake_license_auto_pr+' · '+en.intake_disabled)
  expect(document.body.textContent).toContain(en.intake_defaults)
  expect(all('input[type=number]')).toHaveLength(0)
  expect(document.querySelector('select')).toBeNull()
  expect(find('input[type=password]')).toBeNull()
  expect(button(en.intake_saveSettings)).toBeUndefined()
  await vi.waitFor(()=>expect(request.mock.calls.some(([method])=>method==='PUT')).toBe(true))
  expect(localStorage.length+sessionStorage.length).toBe(0)
})

it('shows only masked intake keys, rotates and reveals once, then revokes',async()=>{
  const secret=crypto.randomUUID()
  request.mockImplementation(async(method,path)=>method==='POST'?{secret}:
    path.endsWith('settings')?settings:{keys:[{id:'id',label:'App',last4:'4567'}]})
  await render(<IntakeSettings {...props}/>)
  expect(document.body.textContent).toContain('••••4567')
  change(find('[name=label]'),'SDK')
  await click(en.intake_createKey)
  expect(request).toHaveBeenCalledWith('POST','/intake/keys',{label:'SDK'})
  const field=find<HTMLInputElement>('input[readonly]')
  expect(field.value===secret).toBe(true)
  await click(en.close)
  expect(field.value).toBe('')
  await click(en.intake_rotate)
  expect(request).toHaveBeenCalledWith('POST','/intake/keys/id/rotate',{})
  expect(field.value===secret).toBe(true)
  await click(en.close)
  await click(en.revoke)
  expect(request).toHaveBeenCalledWith('POST','/intake/keys/id/revoke',{})
  expect(field.value).toBe('')
  expect(localStorage.length+sessionStorage.length).toBe(0)
})

it('submits a feature with image data after switching types and discards the bug steps',async()=>{
  const submitted=vi.fn()
  request.mockResolvedValue({ok:true})
  await render(<SubmissionModal {...props} initial="bugs" close={vi.fn()} submitted={submitted}/>)
  expect(find<HTMLDialogElement>('dialog').open).toBe(true)
  change(find('[name=title]'),'Export')
  change(find('[name=description]'),'Add PDF')
  change(find('[name=target_repo]'),'a/b')
  change(find('[name=detail]'),'Steps')
  change(find('select'),'feature-requests')
  expect(find<HTMLTextAreaElement>('[name=detail]').value).toBe('')
  change(find('[name=detail]'),'Download')
  attach(new File([new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13])],'shot.png',{type:'image/png'}))
  await act(async()=>{
    button(en.intake_send).click()
    await vi.waitFor(()=>expect(submitted).toHaveBeenCalledWith('feature-requests'))
  })
  expect(request).toHaveBeenCalledWith('POST','/intake/feature-requests',{title:'Export',description:'Add PDF',
    target_repo:'a/b',expected_outcome:'Download',screenshot:'data:image/png;base64,iVBORw0KGgoAAAAN'})
})

it('rejects invalid files and displays Core safety reasons and S4 resources as text in the Spanish modal',async()=>{
  const close=vi.fn()
  request.mockRejectedValue({code:'safety_blocked',error:'Motivo',safe_response:'Apoyo\n<recursos>'})
  await render(<SubmissionModal {...props} t={key=>es[key as keyof typeof es]} initial="bugs" close={close} submitted={vi.fn()}/>)
  change(find('[name=title]'),'Error')
  change(find('[name=description]'),'No carga')
  change(find('[name=target_repo]'),'a/b')
  for(const file of [new File(['<svg/>'],'x.svg',{type:'image/svg+xml'}),
    new File([new Uint8Array(524289)],'big.png',{type:'image/png'})]){
    attach(file)
    await click(es.intake_send)
    expect(find('[role=alert]:not([hidden]) .action-error-message').textContent).toBe(es.intake_imageError)
  }
  expect(request.mock.calls.every(([,path])=>path==='/github/repos')).toBe(true)
  Object.defineProperty(find('[type=file]'),'files',{value:[]})
  await click(es.intake_send)
  expect(request).toHaveBeenCalledWith('POST','/intake/bugs',expect.objectContaining({title:'Error'}))
  expect(find('[role=alert]').textContent).toContain('Motivo')
  expect(find('[role=alert]').textContent).toContain('Apoyo\n<recursos>')
  expect(find('recursos')).toBeNull()
  act(()=>{find('dialog').dispatchEvent(new Event('cancel',{cancelable:true}))})
  expect(close).toHaveBeenCalledOnce()
})
