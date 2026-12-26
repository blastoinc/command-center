import {crc32,deflateRawSync} from 'node:zlib'
import {afterEach,expect,it,vi} from 'vitest'
import worker from '../worker'
import * as runtime from '../worker/blasto-runtime'
import {coreFixture} from './core-fixture'
import vectors from './context_redaction.json'

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()})

async function setup(role='owner'){
  const {env,mockFetch,sign}=await coreFixture('ES256')
  vi.stubGlobal('fetch',mockFetch)
  const authorization='Bearer '+await sign({role,sub:'reader',store_ids:['4']})
  return async(path:string,body?:object,status=200,headers:Record<string,string>={})=>{
    const multipart=body instanceof FormData
    const response=await worker.fetch(new Request('https://example.test/api/context/system'+path,{
      method:body?'POST':'GET',headers:{authorization,...(multipart?{}:{'content-type':'application/json'}),...headers},
      body:multipart?body:JSON.stringify(body)
    }),env)
    expect(response.status,path).toBe(status)
    if(status===413||status===415)return
    const result=await response.json() as any
    if(status===200)expect(result.api_version).toBe('2026-12-22')
    return result
  }
}

const preview='/import/preview',commit='/import/commit'
const chat=JSON.stringify([{mapping:{
  a:{message:{author:{role:'assistant'},content:{parts:['I prefer fiction']}}},
  b:{message:{author:{role:'user'},content:{parts:['Show the weather']}}},
  c:{message:{author:{role:'user'},content:{parts:['I work as a designer']}}},
  d:{message:{author:{role:'user'},content:{parts:['Remember that meetings end early']}}}
}}])
const claude=JSON.stringify([{chat_messages:[
  {sender:'human',text:'I love music'},
  {sender:'assistant',text:'We use drums'},
  {sender:'human',text:'Play some music'}
],project_instructions:'Use short track names'}])
const mdc='---\ndescription: Styles\nglobs: "**/*.ts"\nalwaysApply: true\n---\n# Rules\n- Prefer tabs'

it('binds each edit to a selected preview item and refuses unknown IDs without partial writes',async()=>{
  const api=await setup('viewer')
  const result=await api(preview,{source:'chatgpt',text:'Avoid jargon\nI love gardening'})
  expect(result).toMatchObject({ok:true,scope:'user',source:'chatgpt',format_detected:'chatgpt_memory',
    preview_id:expect.stringMatching(/^imp_/),counts:{new:2},items:[
      {index:0,category:'preference',status:'new',selected:true},
      {index:1,category:'interest',status:'new',selected:true}
    ]})
  const {preview_id,items}=result
  const edit={candidate_id:items[1].candidate_id,category:'goal',content:'Grow basil',source_service:'core',scope:'global'}
  expect(edit.candidate_id).toEqual(expect.any(String))
  await api(commit,{entries:[{content:'Unreviewed'}]},404)
  await api('/import',{entries:[{content:'Unreviewed'}]},404)
  for(const unknown of [{index:2},{index:-1},{candidate_id:'missing'},{index:1},{index:0,candidate_id:edit.candidate_id}]){
    await api(commit,{preview_id,items:[edit,unknown]},400)
  }
  expect(await api('')).toMatchObject({revision:0,entries:[]})
  expect(await api(commit,{preview_id,items:[edit,{index:0,selected:false}]}))
    .toMatchObject({imported_count:1,merged_count:0,revision:1})
  expect((await api('?scope=all')).entries).toMatchObject([{
    scope:'user',category:'goal',content:'Grow basil',source_service:'command-center',source_ref:'import:chatgpt:'+preview_id
  }])
  await api(commit,{preview_id,items:[edit]},404)
})

it('flags only same-scope matches and revives a clear tombstone only on explicit selection',async()=>{
  const api=await setup()
  await api('/learn',{id:'old',category:'goal',content:'My goal is to publish'})
  await api('/clear',{confirm:'CLEAR'})
  await api('/learn',{id:'live',category:'preference',content:'I prefer brevity'})
  await api('/learn',{scope:'global',category:'interest',content:'I love poetry'})
  const {preview_id,items,counts}=await api(preview,{format:'json',text:JSON.stringify([
    'I prefer   BREVITY','My goal is to publish','I love poetry',{category:'background',content:'I prefer brevity'}
  ])})
  expect(counts).toMatchObject({new:2,duplicate:1,forgotten_before:1})
  expect(items).toMatchObject([
    {status:'duplicate',duplicate_of:'live',selected:false},
    {status:'forgotten_before',selected:false},
    {status:'new',selected:true},
    {status:'new',selected:true}
  ])
  expect((await api('')).entries).toMatchObject([{id:'live',version:1}])
  expect(await api(commit,{preview_id,items:[{index:0},{index:1}]})).toMatchObject({merged_count:1,imported_count:1})
  expect((await api('')).entries).toEqual(expect.arrayContaining([
    expect.objectContaining({active:true,id:'old',version:3,clear_epoch:1}),expect.objectContaining({id:'live'})
  ]))
  expect((await api('?scope=all')).entries).toHaveLength(3)
})

it('scrubs all shared secret vectors before parsing or storage, and repeats screening after edits',async()=>{
  const api=await setup()
  const spy=vi.spyOn(runtime,'decide')
  const text=vectors.secret.join('\n')+'\nKeep this sentence. '+vectors.secret[0]
  const result=await api(preview,{format:'text',text})
  expect(result.counts).toMatchObject({dropped_secret:vectors.secret.length,secret_removed:1})
  expect(result.items).toMatchObject([
    ...vectors.secret.map(()=>({status:'dropped_secret',selected:false})),
    {status:'secret_removed',content:'Keep this sentence. [REDACTED]'}
  ])
  const {preview_id}=result
  const saved=await api(commit,{preview_id,items:[
    {index:0,content:'A disabled item cannot be enabled'},
    {index:vectors.secret.length,content:'Keep only this. '+vectors.secret.join('\n')}
  ]})
  expect(saved).toMatchObject({imported_count:1,skipped_count:1})
  const exported=await api('/export')
  expect(exported.entries).toMatchObject([{content:expect.stringContaining('Keep only this. [REDACTED]')}])
  const output=JSON.stringify([result,saved,exported,spy.mock.calls])
  for(const secret of vectors.secret)expect(output.includes(secret)).toBe(false)
  expect(output).not.toMatch(/BEGIN RSA|EXAMPLE|END RSA/)
})

it('marks Company contact details for review and never saves raw contacts added during editing',async()=>{
  const api=await setup('admin')
  const text=vectors.personal.map(value=>'Contact me at '+value).join('\n')
  const personal=await api(preview,{text})
  expect(personal.items).toMatchObject(vectors.personal.map(value=>({content:'Contact me at '+value,status:'new'})))
  const global=await api(preview,{scope:'global',text:text+'\nUse a shared directory'})
  expect(global.items).toMatchObject([
    ...vectors.personal.map(()=>({status:'secret_removed',selected:false,content:'Contact me at [REDACTED]'})),
    {status:'new',selected:true}
  ])
  const saved=await api(commit,{scope:'global',preview_id:global.preview_id,items:[
    {index:vectors.personal.length,content:'Use a directory. Email '+vectors.personal[0]}
  ]})
  const output=JSON.stringify([global,saved,await api('?scope=global')])
  for(const value of vectors.personal)expect(output.includes(value)).toBe(false)
})

it.each([
  ['chatgpt_export',chat,[{category:'background',content:'I work as a designer'},{content:expect.stringContaining('meetings end early')}]],
  ['chatgpt_memory','1. My name is Pat\n- Always use metric units',[{category:'background',content:'My name is Pat'},{category:'convention'}]],
  ['claude',claude,[{category:'interest',content:'I love music'},{category:'convention',content:'Use short track names'}]],
  ['claude','I aim to read more\nAnswer briefly',[{category:'goal'},{category:'preference'}]],
  ['cursor',mdc,[{category:'convention',content:'Prefer tabs'}]],
  ['text','x\nI am interested in birds\nUse plain words',[{category:'interest'},{category:'preference'}]],
  ['markdown','# Heading\n* Our goal is to ship early',[{category:'goal',content:'Our goal is to ship early'}]],
  ['json','["I prefer tea",{"content":"Review recent changes","category":"project_learning"}]',
    [{category:'preference'},{category:'project_learning'}]]
] as const)('categorizes %s and discards non-memory content',async(format,text,expected)=>{
  const api=await setup()
  const result=await api(preview,{format,text})
  expect(result.format_detected).toBe(format)
  expect(result.items).toHaveLength(expected.length)
  for(const item of expected)expect(result.items).toContainEqual(expect.objectContaining(item))
})

it('extracts only user statements across paragraphs and preserves internal quotes, decimals and emoji',async()=>{
  const api=await setup()
  const text=JSON.stringify({conversations:[{messages:[
    {role:'assistant',content:'My name is Bot.'},
    {role:'user',content:'Hello. I prefer Python 3.12. Can you help?\n\nRemember that I love hiking 🥾. Our goal is to ship!'}
  ]}]})
  const chat=await api(preview,{source:'chatgpt',text})
  expect(chat.items).toMatchObject([
    {content:'I prefer Python 3.12.',category:'preference'},
    {content:'I love hiking 🥾.',category:'interest'},
    {content:'Our goal is to ship!',category:'goal'}
  ])
  const lines=await api(preview,{text:'• “Always use kilometres.”\nI prefer "dark mode"\n'+'🍎'.repeat(260)})
  expect(lines.items).toMatchObject([
    {content:'Always use kilometres.'},{content:'I prefer "dark mode"'},{content:'🍎'.repeat(250)}
  ])
})

it('round trips Blasto categories and pins without trusting the exported scope, identity or settings',async()=>{
  const api=await setup()
  await api('/learn',{scope:'global',category:'project_learning',content:'Build on Linux',pinned:true,required:true})
  const text=JSON.stringify(await api('/export?scope=global'))
  const {items,format_detected,preview_id}=await api(preview,{format:'auto',text})
  expect(format_detected).toBe('blasto')
  expect(items).toMatchObject([{category:'project_learning',content:'Build on Linux',selected:true}])
  await api(commit,{preview_id,items:[{index:0}]})
  expect((await api('')).entries).toMatchObject([{category:'project_learning',pinned:true,scope:'user'}])
  expect((await api('?scope=global')).entries).toMatchObject([{version:1,required:true}])
  const member=await setup('viewer')
  const asMember=await member(preview,{format:'blasto',text})
  expect(asMember.items).toMatchObject([{category:'project_learning',selected:true,note:expect.any(String)}])
})

it('splits long text on sentence boundaries, shortens individual candidates, and rejects unsupported formats',async()=>{
  const api=await setup()
  const first='My background is '+'a'.repeat(300)+'.'
  const second='Our goal is '+'b'.repeat(300)+'.'
  const long='c'.repeat(2000)
  const result=await api(preview,{format:'text',text:first+' '+second+'\n'+long})
  expect(result.items).toMatchObject([
    {content:first,category:'background'},{content:second,category:'goal'},
    {content:long.slice(0,500),category:'preference'}
  ])
  await api(preview,{format:'unknown',text:'I prefer tea'},400)
  await api(preview,{format:'json',text:'not JSON'},400)
  await api(preview,upload('document.pdf','I prefer tea'),400)
  expect((await api('')).entries).toEqual([])
})

function upload(name:string,value:string|Uint8Array,scope='user'){
  const form=new FormData()
  form.set('scope',scope)
  form.set('file',new Blob([typeof value==='string'?value:new Uint8Array(value)]),name)
  return form
}

// Build classic ZIP records in memory so the Worker exercises both stored and
// deflated data, real checksums and the size metadata supplied by the sender.
function zip(entries:{path:string,text:string,deflate?:boolean,declared?:number}[]){
  const files:Buffer[]=[],directory:Buffer[]=[]
  let offset=0
  for(const {path,text,deflate,declared} of entries){
    const name=Buffer.from(path),raw=Buffer.from(text)
    const data=deflate?deflateRawSync(raw):raw
    const local=Buffer.alloc(30),central=Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20,4)
    local.writeUInt16LE(deflate?8:0,8)
    local.writeUInt32LE(crc32(raw),14)
    local.writeUInt32LE(data.length,18)
    local.writeUInt32LE(declared??raw.length,22)
    local.writeUInt16LE(name.length,26)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20,4)
    local.copy(central,6,4)
    central.writeUInt32LE(offset,42)
    files.push(local,name,data)
    directory.push(central,name)
    offset+=local.length+name.length+data.length
  }
  const end=Buffer.alloc(22),index=Buffer.concat(directory)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length,8)
  end.writeUInt16LE(entries.length,10)
  end.writeUInt32LE(index.length,12)
  end.writeUInt32LE(offset,16)
  return Buffer.concat([...files,index,end])
}

it('detects uploaded conversations, Cursor rules and compressed exports, ignoring unrelated and unsafe paths',async()=>{
  const api=await setup()
  expect((await api(preview,upload('conversations.json',chat))).format_detected).toBe('chatgpt_export')
  expect((await api(preview,upload('.cursorrules','Prefer tabs'))).items).toMatchObject([{category:'convention'}])
  expect((await api(preview,upload('style.mdc',mdc))).items).toMatchObject([{category:'convention',content:'Prefer tabs'}])
  for(const [text,format] of [[chat,'chatgpt_export'],[claude,'claude']]){
    const archive=zip([{path:'conversations.json',text,deflate:true}])
    const result=await api(preview,upload('export.zip',archive))
    expect(result.format_detected).toBe(format)
    expect(result.items).toHaveLength(2)
  }
  const archive=zip([
    {path:'.cursor/rules/code.mdc',text:mdc},
    ...['../.cursorrules','/root/.cursorrules','C:\\rules\\.cursorrules','a/../../.cursorrules','notes.txt','other.mdc']
      .map(path=>({path,text:'Do not import'}))
  ])
  const result=await api(preview,upload('rules.zip',archive))
  expect(result.items).toMatchObject([{content:'Prefer tabs',category:'convention'}])
  expect((await api('')).entries).toEqual([])
})

it('bounds pasted and uploaded bytes, archive members and unpacked size, and rejects nested or malformed files',async()=>{
  const api=await setup()
  const mib=1024*1024
  const route=(path:string)=>runtime.decide('adapter.route',{path:'/api/context/system'+path,extension:''})
  expect(route(preview).limit).toBeGreaterThan(20*mib)
  expect(route(commit).limit).toBeLessThan(20*mib)
  await api(preview,{text:'a'.repeat(mib+1)},413)
  await api(preview,upload('large.zip',new Uint8Array(20*mib+1)),413)
  const many=zip(Array.from({length:2001},(_,i)=>({path:i+'.txt',text:''})))
  await api(preview,upload('many.zip',many),413)
  const huge=zip([{path:'conversations.json',text:chat,deflate:true,declared:50*mib+1}])
  await api(preview,upload('huge.zip',huge),413)
  const invalidSize=zip([{path:'conversations.json',text:chat,deflate:true,declared:8}])
  await api(preview,upload('invalid.zip',invalidSize),413)
  const nested=zip([{path:'inner.zip',text:'not an allowed member'},{path:'conversations.json',text:chat}])
  await api(preview,upload('nested.zip',nested),400)
  await api(preview,upload('bad.zip','not a zip'),400)
  await api(preview,upload('bad.json','[{'),400)
  expect((await api('')).entries).toEqual([])
})

it('protects multipart previews with the same session, origin and Company checks as JSON writes',async()=>{
  const api=await setup('viewer')
  await api(preview,upload('rules.md','Use tabs','global'),403)
  await api(preview,upload('rules.md','Use tabs'),403,{origin:'https://other.test'})
  expect((await api(preview,upload('rules.md','Use tabs'))).scope).toBe('user')
})

it('honors unchecked items and revalidates edits before merging into an active entry',async()=>{
  const api=await setup()
  await api('/learn',{entries:[
    {category:'preference',id:'first',content:'Keep notes'},
    {category:'goal',id:'second',content:'Keep notes',pinned:true}
  ]})
  await api('/clear',{confirm:'CLEAR'})
  // Restore one copy, leaving the other category forgotten.
  const live={id:'second',category:'goal',content:'Keep notes',version:3,active:true,pinned:true,clear_epoch:1,
    updated_at:new Date().toISOString(),confidence:1,source_service:'vibe',source_ref:''}
  await api('/sync',{entries:[live]})
  const {preview_id,items}=await api(preview,{entries:[
    {category:'goal',content:'Keep notes'}, {content:'Do not save'}, {content:'Edit me'}
  ]})
  expect(items[0]).toMatchObject({duplicate_of:'second',status:'duplicate',selected:false})
  await api(commit,{preview_id,items:[{index:0,candidate_id:'c2'}]},400)
  await api(commit,{preview_id,items:[{index:0},{index:0}]},400)
  const result=await api(commit,{preview_id,items:[
    {index:0,selected:true},{index:1,selected:false},{index:2,content:vectors.secret[0]}
  ]})
  expect(result).toMatchObject({merged_count:1,imported_count:0,skipped_count:2,dropped_secret:1})
  expect((await api('')).entries).toMatchObject([{id:'second',content:'Keep notes',pinned:true,version:4}])
})
