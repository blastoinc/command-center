// Decode HTTP, ZIP and the various document serializations here. The Blasto
// program selects the decoder, archive paths, patterns, limits and categories.
import bridge from '../../shared/blasto.js'
import {decide,isReply,send,type Reply} from './blasto-runtime'
import {scrub} from './context-scrub'

type Data=Record<string,any>
type Rules={request:number,upload:number,paste:number,unpacked:number,files:number,maxItems:number,
  maxFacts:number,batch:number,patterns:Record<string,string>}
type Source={decoder:string,format:string,source:string}
const invalid=new Error('Invalid document')
const oversize=new Error('Input limit')
const utf8=new TextDecoder('utf-8',{fatal:true})
const bytes=(s:string)=>new TextEncoder().encode(s).length
const label=(rules:Rules,s:unknown)=>s===undefined?undefined:
  typeof s==='string'&&new RegExp(rules.patterns.label).test(s)?scrub(s,false):''

// Bound the actual number of bytes, even on chunked requests and ZIPs whose
// directory lies about the length of the DEFLATE output.
function bounded(stream:ReadableStream<Uint8Array>,remaining:number){
  return stream.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(chunk,controller){
      remaining-=chunk.byteLength
      if(remaining<0)throw oversize
      controller.enqueue(chunk)
    }
  }))
}

const crcTable=Uint32Array.from({length:256},(_,index)=>{
  for(let i=0;i<8;i++)index=(index>>>1)^((index&1)?0xedb88320:0)
  return index
})
function crc32(data:Uint8Array){
  let crc=-1
  for(const b of data)crc=(crc>>>8)^crcTable[(crc^b)&255]
  return ~crc>>>0
}

async function inflate(data:Uint8Array<ArrayBuffer>,size:number){
  // Decode directly into a single bounded buffer. Oversized output is
  // cancelled immediately, before it can fill the Worker isolate.
  const stream=new Response(data).body!.pipeThrough(new DecompressionStream('deflate-raw'))
  const reader=stream.getReader()
  const output=new Uint8Array(size)
  let used=0
  for(;;){
    const {done,value}=await reader.read()
    if(done)break
    if(used+value.byteLength>size){
      await reader.cancel()
      throw oversize
    }
    output.set(value,used)
    used+=value.byteLength
  }
  if(used!==size)throw invalid
  return output
}

// Single-volume ZIP, stored or deflated. Nothing is written to disk. Validate
// the entire central directory before opening even one allowlisted file.
async function* archive(buffer:ArrayBuffer,limits:Rules){
  const view=new DataView(buffer)
  const u16=(offset:number)=>view.getUint16(offset,true)
  const u32=(offset:number)=>view.getUint32(offset,true)
  const match=(key:string)=>new RegExp(limits.patterns[key],'i')
  const nested=match('nested'),unsafe=match('unsafe'),allowed=match('allowed')
  let end=buffer.byteLength-22
  const start=Math.max(0,end-0xffff)
  while(end>=start&&(u32(end)!==0x06054b50||end+22+u16(end+20)!==buffer.byteLength))end--
  if(end<start||u32(end+4)!==0||u16(end+8)!==u16(end+10))throw invalid
  const count=u16(end+10),directory=u32(end+16)
  if(count>limits.files)throw oversize
  if(directory+u32(end+12)!==end)throw invalid
  const files=[]
  let total=0,pos=directory
  for(let i=0;i<count;i++){
    if(pos+46>end||u32(pos)!==0x02014b50)throw invalid
    const flags=u16(pos+8),method=u16(pos+10),crc=u32(pos+16),packed=u32(pos+20),size=u32(pos+24)
    const length=u16(pos+28),local=u32(pos+42)
    if((total+=size)>limits.unpacked)throw oversize
    const name=utf8.decode(new Uint8Array(buffer,pos+46,length))
    pos+=46+length+u16(pos+30)+u16(pos+32)
    const path=name.replaceAll('\\','/')
    if(unsafe.test(path))continue
    if(nested.test(path))throw invalid
    if(!allowed.test(path))continue
    if((flags&1)||(method!==0&&method!==8)||u32(local)!==0x04034b50||
      u16(local+6)!==flags||u16(local+8)!==method||u16(local+26)!==length||
      utf8.decode(new Uint8Array(buffer,local+30,length))!==name)throw invalid
    const offset=local+30+length+u16(local+28)
    if(offset+packed>directory||(!(flags&8)&&(u32(local+18)!==packed||u32(local+22)!==size)))throw invalid
    files.push({name,method,offset,packed,size,crc})
  }
  if(pos!==end||!files.length)throw invalid
  for(const {name,method,offset,packed,size,crc} of files){
    let data=new Uint8Array(buffer,offset,packed)
    if(method===8)data=await inflate(data,size)
    if(data.byteLength!==size||crc32(data)!==crc)throw invalid
    if(size>=4&&new DataView(data.buffer,data.byteOffset).getUint32(0,true)===0x04034b50)throw invalid
    yield {name,text:utf8.decode(data)}
  }
}

async function input(request:Request,rules:Rules){
  if(!request.body)throw invalid
  if(Number(request.headers.get('content-length'))>rules.request)throw oversize
  const response=new Response(bounded(request.body,rules.request),{headers:request.headers})
  if(request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data')){
    const fields=await response.formData()
    const file=fields.get('file')
    return {scope:fields.get('scope')??undefined,format:fields.get('format')??fields.get('source')??undefined,
      file:fields.getAll('file').length===1?file:null} as Data
  }
  const doc=await response.json() as Data
  if(doc===null||typeof doc!=='object'||Array.isArray(doc))throw invalid
  const text=Array.isArray(doc.entries)?JSON.stringify({entries:doc.entries}):doc.text
  return {scope:doc.scope,format:doc.format??doc.source,text} as Data
}

const array=(value:unknown):any[]=>Array.isArray(value)?value:[]
const first=(...values:unknown[])=>values.find(value=>typeof value==='string') as string|undefined
function messageText(msg:Data){
  const parts=array(msg?.content?.parts??msg?.content)
  return first(msg?.text,msg?.content)??parts.map(part=>first(part,part?.text)).join('\n')
}

function readDocuments(rules:Rules,format?:string,scope?:string){
  const pattern=(key:string,flags='i')=>new RegExp(rules.patterns[key],flags)
  const lines=pattern('lines','gu'),sentences=pattern('sentences','gu')
  const trim=pattern('trim','gu'),heading=pattern('heading'),long=pattern('long','u'),candidate=pattern('candidate','u')
  const author=pattern('user'),learning=pattern('learning'),remember=pattern('remember')
  const entries:Data[]=[],rows:Data[]=[]
  let skipped=0,detected:Source|undefined
  function flush(){
    if(!rows.length)return
    const batch=decide<{entries:Data[],skipped:number}>('memory.import.rows',{rows})
    entries.push(...batch.entries)
    if(entries.length>rules.maxItems)throw oversize
    skipped+=batch.skipped
    rows.length=0
  }
  function row(kind:string,value:string,meta?:Data){
    const plain=value.trim().replace(trim,'')
    const clean=scope==='global'?scrub(plain,true):plain
    const content=candidate.exec(clean)?.[0]
    if(!content){skipped++;return}
    rows.push({kind,content,contact:plain!==clean,category:label(rules,meta?.category),pinned:meta?.pinned===true,
      global:meta?.scope==='global'})
    if(rows.length>=rules.batch)flush()
  }
  function split(kind:string,value:unknown,meta?:Data){
    if(typeof value!=='string')return
    const clean=scrub(value,false)
    // Scrub before splitting so a multi-line credential is never fragmented.
    if(meta&&!long.test(clean))return row(kind,clean,meta)
    for(const [line] of clean.matchAll(lines)){
      if(heading.test(line))continue
      if(kind!=='message'&&!long.test(line))row(kind,line,meta)
      else for(const [part] of line.matchAll(sentences)){
        if(kind==='message'&&!learning.test(part)){skipped++;continue}
        row(kind,kind==='message'?part.replace(remember,''):part,meta)
      }
    }
  }
  function message(msg:Data){
    if(!author.test(first(msg?.author?.role,msg?.sender,msg?.role)??'')){skipped++;return}
    const text=messageText(msg)
    if(!learning.test(text)){skipped++;return}
    split('message',text)
  }
  function project(value:Data){
    split('project',first(value?.project_instructions,value?.instructions,value?.prompt_template,value?.project?.instructions))
  }

  function decode(name:string,text:string){
    const ext=name?pattern('extension').exec(name)?.[1]?.toLowerCase():''
    if(ext===undefined)throw invalid
    let document:unknown
    if(pattern('json').test(text)){
      try{document=JSON.parse(text)}catch{if(ext==='json')throw invalid}
    }
    const doc=Array.isArray(document)?undefined:document as Data|undefined
    const groups=array(doc?.conversations??document)
    if(doc&&!doc.conversations)groups.push(doc)
    const source=decide<Source|Reply>('memory.import.source',{format,ext,document:!!document,array:Array.isArray(document),
      entries:Array.isArray(doc?.entries),mapping:groups.some(group=>group?.mapping),
      chats:groups.some(group=>Array.isArray(group?.messages)),
      claude:!!doc?.projects||groups.some(group=>group?.chat_messages||group?.project_instructions||
        group?.project?.instructions||group?.prompt_template||group?.messages?.[0]?.sender),
      markdown:pattern('markdown').test(text)})
    if(isReply(source))throw source
    if(source.decoder==='archive')return source.decoder
    detected??=source
    switch(source.decoder){
      case 'cursor':split('cursor',text.replace(pattern('frontMatter'),''));break
      case 'lines':split('lines',text);break
      case 'array':
        for(const entry of array(doc?.entries??document)){
          split(source.format,first(entry,entry?.content),entry??{})
        }
        break
      case 'claude':
      case 'chatgpt':
        if(source.decoder==='claude'){
          for(const group of array(doc?.projects))project(group)
          if(doc?.conversations)project(doc)
        }
        for(const group of groups){
          for(const node of Object.values<Data>(group?.mapping??{}))message(node?.message)
          for(const msg of array(group?.chat_messages??group?.messages))message(msg)
          if(source.decoder==='claude')project(group)
        }
        break
      default:throw invalid
    }
    return source.decoder
  }
  function result(){
    flush()
    if(!detected)throw invalid
    const body={scope,format_detected:detected.format,source:detected.source,entries,skipped_count:skipped}
    if((bridge.measure({body}) as {size:number}).size>rules.maxFacts)throw oversize
    return body
  }
  return {decode,result}
}

export async function readImport(request:Request,query?:string,person?:{role:string,permissions:string[]}):Promise<Data|Response>{
  try{
    const initial=decide<Rules>('memory.import.rules',{})
    const {file,format,text,scope=query}=await input(request,initial)
    const rules=decide<Rules|Reply>('memory.import.rules',{role:person?.role,permissions:person?.permissions,query:label(initial,query),scope:label(initial,scope)})
    if(isReply(rules))return send(rules)
    const reader=readDocuments(rules,label(rules,format),scope)
    if(file instanceof File){
      if(file.size>rules.upload)throw oversize
      const buffer=await file.arrayBuffer()
      if(new RegExp(rules.patterns.archive,'i').test(file.name)){
        reader.decode(file.name,'')
        for await(const part of archive(buffer,rules))reader.decode(part.name,part.text)
      }else reader.decode(file.name,utf8.decode(buffer))
    }else{
      if(typeof text!=='string')throw invalid
      if(bytes(text)>rules.paste)throw oversize
      reader.decode('',text)
    }
    return reader.result()
  }catch(error){
    if(isReply(error))return send(error)
    if(error instanceof bridge.ProgramError)throw error
    return send(decide<Reply>('memory.import.rules',{oversize:error===oversize,invalid:true}))
  }
}
