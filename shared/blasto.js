'use strict';
// Runs the compiled Blasto program. All rules live in web/blasto/*.blasto. This file only
// passes facts in and answers out.
const {expects,expectsLine}=require('./answers');
let program;
let tables;
/** The program stopped or gave an answer that is not a decision. Every caller must refuse. */
class ProgramError extends Error {
  status=503;
  constructor(cause){ super('Invalid Blasto decision',{cause}); this.name='ProgramError'; }
}
/** The Worker and the native server bind the module that they bundle. */
function bind(module) { program=module; }
// Shared tests and scripts read the committed module. Workers never reach this.
function current() {
  if(!program) {
    const fs=globalThis.process.getBuiltinModule('fs');
    program=new WebAssembly.Module(fs.readFileSync(__dirname+'/../web/generated/blasto/program.wasm'));
  }
  return program;
}

// Implement the WASI Preview 1 imports used by generated programs. Give each
// invocation fresh memory, argv and stdout. Never compile code from a request.
function run(module,maxBytes,...values) {
  const encoder=new TextEncoder();
  const args=['blasto',...values].map(s=>encoder.encode(s+'\0'));
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let output='';
  let remaining=maxBytes+1; // Include the final newline from println!
  const exit=new Error('normal exit');
  const memory=()=>new DataView(instance.exports.memory.buffer);
  const instance=new WebAssembly.Instance(module,{
    wasi_snapshot_preview1:{
      args_sizes_get(count,size) {
        memory().setUint32(count,args.length,true);
        memory().setUint32(size,args.reduce((n,s)=>n+s.length,0),true);
        return 0;
      },
      args_get(argv,offset) {
        const view=memory();
        for(const arg of args) {
          view.setUint32(argv,offset,true);
          new Uint8Array(view.buffer,offset,arg.length).set(arg);
          argv+=4;
          offset+=arg.length;
        }
        return 0;
      },
      environ_sizes_get(count,size) {
        memory().setUint32(count,0,true);
        memory().setUint32(size,0,true);
        return 0;
      },
      environ_get() { return 0; },
      clock_time_get(clock,_precision,ptr) {
        const ms=clock===1?performance.now():Date.now();
        memory().setBigUint64(ptr,BigInt(Math.floor(ms))*1000000n,true);
        return 0;
      },
      fd_write(fd,vectors,count,written) {
        if(fd!==1) return 8; // EBADF
        const view=memory();
        let total=0;
        for(let i=0;i<count;i++) {
          const ptr=view.getUint32(vectors+8*i,true);
          const size=view.getUint32(vectors+8*i+4,true);
          if(size>remaining) throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`);
          remaining-=size;
          output+=decoder.decode(new Uint8Array(view.buffer,ptr,size),{stream:true});
          total+=size;
        }
        view.setUint32(written,total,true);
        return 0;
      },
      proc_exit(code) {
        if(code===0) throw exit;
        throw new Error('WASI command failed');
      }
    }
  });
  try { instance.exports._start(); } catch(error) { if(error!==exit) throw error; }
  output+=decoder.decode();
  if(!output.endsWith('\n')) throw new Error('Missing output');
  return output.slice(0,-1);
}

const MAPS=16,ENTRIES=1024,DEPTH=48,LIMIT=900000;
/** Flattens JSON into the tagged paths that facts.blasto reads. */
function facts(value,measure=false) {
  const maps=Array.from({length:MAPS},()=>Object.create(null));
  let used=0,size=0;
  function put(path,fact) {
    size+=path.length+fact.length;
    if(used>=MAPS*ENTRIES||size>LIMIT) throw new RangeError('Too many facts');
    maps[Math.floor(used++/ENTRIES)][path]=fact;
  }
  function walk(path,x,depth) {
    if(x===undefined||typeof x==='function') return;
    if(x===null) return put(path,'z');
    if(typeof x==='string') return put(path,'s'+x.toWellFormed());
    if(typeof x==='boolean') return put(path,x?'b1':'b0');
    if(typeof x==='number') return put(path,Number.isFinite(x)?'n'+x:'x');
    if(depth>DEPTH) return put(path,'j'+JSON.stringify(x,(key,item)=>key==='lease_token'?'set':item));
    if(Array.isArray(x)) {
      put(path,'a'+x.length+(x.length&&x.every(item=>typeof item==='string')?JSON.stringify(x):''));
      x.forEach((item,i)=>walk(path+'/'+i,item??null,depth+1));
      return;
    }
    const keys=Object.keys(x).filter(key=>x[key]!==undefined);
    put(path,'o'+JSON.stringify(keys));
    for(const key of keys) {
      const child=path+'/'+key.toWellFormed().replaceAll('~','~0').replaceAll('/','~1');
      // A lease token never crosses the bridge. Say only whether one was sent.
      if(key==='lease_token'&&typeof x[key]==='string') put(child,x[key].trim()?'sset':'s');
      else walk(child,x[key],depth+1);
    }
  }
  walk('',value,0);
  const input=JSON.stringify(Object.fromEntries(maps.map((map,i)=>[String.fromCharCode(97+i),map])));
  // The program reads up to 1 MiB of this text, so characters outside ASCII and escapes count for more.
  return measure?{facts:used,size,bytes:new TextEncoder().encode(input).length}:input;
}

// Facades register the error classes that callers test for.
const errors={};
const isObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
/** Run one command. A trap, a failed exit, bad UTF-8 or too much output is never an answer. */
function answerOf(module,maxBytes,...values) {
  if(values.some(value=>value.includes('\0'))) throw new Error('Invalid WASI argument');
  try {return run(module,maxBytes,...values);} catch(error) {throw new ProgramError(error);}
}
/** One text command, such as the router. */
function line(module,op,...values) {
  const answer=answerOf(module,65536,op,...values);
  if(!expectsLine(op,answer)) throw new ProgramError();
  return answer;
}
/** Ask the program for one decision. Throws the refusal that it returns. */
function decide(op,input) { return read(op,answerOf(current(),1048576,'decide:'+op,facts(input))); }
/** Check one answer. Programs that contact another service answer in the same way. */
function read(op,output) {
  let answer;
  try {answer=JSON.parse(output);} catch(error) {throw new ProgramError(error);}
  if(!isObject(answer)) throw new ProgramError();
  if(Object.hasOwn(answer,'ok')) {
    if(Object.keys(answer).length!==1||!expects(op,answer.ok)) throw new ProgramError();
    return answer.ok;
  }
  const {fail,kind,data}=answer;
  if(!Number.isInteger(fail)||fail<400||fail>599) throw new ProgramError();
  if(kind!==undefined) {
    if(!Object.hasOwn(errors,kind)) throw new ProgramError();
    throw errors[kind](fail,data);
  }
  throw Object.assign(new Error(fail===403?'Forbidden':'Invalid request'),{status:fail});
}
/** Names and tables, read from the program once. */
function catalog() { return tables??=decide('catalog',null); }
/** Compiled patterns run here, after the program has checked them. */
function matches(patterns) {
  return Object.fromEntries(Object.entries(patterns).map(([leaf,{pattern,text}])=>{
    const compiled=new RegExp(pattern,'u');
    return [leaf,text!==null&&compiled.test(text)];
  }));
}
const measure=value=>facts(value,true);
module.exports={measure,bind,line,facts,read,ProgramError,decide,catalog,matches,errors};
