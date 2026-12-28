'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const bridge=require('../blasto.js');
const {expects,operations}=require('../answers.js');
const {printing}=require('./program.js');

const real=new WebAssembly.Module(fs.readFileSync(path.join(__dirname,'../../web/generated/blasto/program.wasm')));
/** Run fn while the program always prints this text. */
const using=(module,fn)=>{bridge.bind(module);try {return fn();} finally {bridge.bind(real);}};
const refuses=(text,op='edge.surface',options)=>
  assert.throws(()=>using(printing(text,options),()=>bridge.decide(op,{})),{name:'ProgramError',status:503},op+' '+text);

test('refuses a trap, a missing answer and output that is not one JSON envelope',()=>{
  refuses('{"ok":null}\n','edge.surface',{trap:true});
  for(const text of ['','{"ok":null}','\n','null\n','[]\n','"ok"\n','true\n','{"ok":null\n','{"ok":null}x\n','{}\n',
    '{"ok":null,"fail":403}\n','{"ok":null,"extra":1}\n','{"fail":200}\n','{"fail":"403"}\n','{"fail":600}\n',
    '{"fail":403,"kind":"unknown"}\n','{"fail":403,"kind":"constructor"}\n']) refuses(text);
});
test('passes on well-formed answers and refusals',()=>{
  assert.equal(using(printing('{"ok":null}\n'),()=>bridge.decide('edge.surface',{})),null);
  assert.throws(()=>using(printing('{"fail":403}\n'),()=>bridge.decide('edge.surface',{})),{status:403,message:'Forbidden'});
});
test('refuses an answer of the wrong shape for every operation',()=>{
  for(const op of operations) refuses('{"ok":-1}\n',op);
});
test('never reads an unexpected answer as permission',()=>{
  // Each of these answers used to continue as allowed.
  for(const op of ['identity.issuer','identity.header','identity.discovery','identity.claims','plane.manifest','plane.unpin',
    'gateway.pin','trust.reply','trust.preview','trust.committed','adapter.open']) for(const answer of ['false','null','{}','1','"true"'])
    refuses(`{"ok":${answer}}\n`,op);
  for(const op of ['edge.surface','edge.session','identity.callback','identity.landed','identity.admitted','identity.challenge',
    'identity.fields']) for(const answer of ['false','0','""','{}','{"status":403}','{"status":"403","body":{}}'])
    refuses(`{"ok":${answer}}\n`,op);
  for(const op of ['edge.surface','identity.admitted','identity.challenge']) refuses('{"ok":{"status":200,"body":{}}}\n',op);
  refuses('{"ok":"unknown"}\n','tenant.step');
  refuses('{"ok":{"dirty":false}}\n','tenant.state');
  refuses('{"ok":{}}\n','tenant.open');
  refuses('{"ok":{}}\n','plane.consume');
  refuses('{"ok":"true"}\n','identity.lives');
  refuses('{"ok":"yes"}\n','license.fresh');
  refuses('{"ok":"valid"}\n','license.state');
  refuses('{"ok":{"status":200,"body":{}}}\n','license.suspended');
  refuses('{"ok":{"local":false}}\n','edge.local');
  refuses('{"ok":{"name":"cc_session","attributes":"; Path=/"}}\n','identity.cookie');
  refuses('{"ok":{"sslmode":"verify-full"}}\n','adapter.database');
  refuses('{"ok":true}\n','trust.pending');
});
test('refuses unknown text from the routers and intake checks',()=>{
  const line=(text,op)=>()=>bridge.line(printing(text+'\n'),op,'');
  for(const [op,text] of [['GET','unknown'],['GET',''],['route','session'],['intake-request','pass'],['intake-request','{"status":200,"body":{}}'],
    ['intake-request','{}'],['intake-response','forward'],['intake-response','null'],['preference','"sepia"'],['result','{}']])
    assert.throws(line(text,op),{name:'ProgramError',status:503},op+' '+text);
  assert.equal(line('forward','intake-request')(),'forward');
  assert.equal(line('{"status":403,"body":{}}','intake-response')(),'{"status":403,"body":{}}');
});
test('lists exactly the operations that the program answers',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../../web/blasto/main.blasto'),'utf8');
  const decisions=source.slice(source.indexOf('function catalog()'),source.indexOf('function main('));
  const calls=['services','tenants'].map(name=>fs.readFileSync(path.join(__dirname,'../../web/blasto/'+name+'.blasto'),'utf8').split('\nfunction ask(')[0]).join('');
  const named=new Set([...(decisions+calls).matchAll(/op === "([a-z.]+)"/g)].map(x=>x[1]));
  assert.deepEqual([...named].sort(),operations.toSorted());
  assert.equal(expects('toString',true),false);
  assert.equal(expects('other',true),false);
});
test('matches a Core permission whole and denies a scope without its list',()=>{
  const {fromCore,can,principal}=require('../rbac.js');
  assert.throws(()=>fromCore(['x rbac:manage']),{status:403});
  assert.deepEqual(fromCore(['bots:read','x rbac:manage','command_center:admin intake:read']),['bots:read']);
  const p=principal({tenant_id:'a',user_id:'u',role:'owner'});
  const r={tenant_id:'a',product:'pulse'};
  assert.equal(can(p,'standards:read',{...r,scope:{type:'global',ids:[]}}),true);
  for(const type of ['store','team']) for(const ids of [undefined,null,'4',{}]) assert.equal(can(p,'standards:read',{...r,scope:{type,ids}}),false);
});
test('compiles the program once',()=>{
  const {Module}=WebAssembly;
  let compiled=0;
  WebAssembly.Module=function(...args){compiled++;return new Module(...args);};
  try {for(let i=0;i<5;i++) bridge.decide('tenant.alarm',{event:'ready'});} finally {WebAssembly.Module=Module;}
  assert.equal(compiled,0);
});

test('refuses incomplete memory snapshots, malformed status rows and credentials in a reply',()=>{
  const body={ok:true,scope:'user',service:'command-center',api_version:'2026-12-22',can_edit_global:false,
    capabilities:[],revision:0,global_revision:0,clear_epoch:0,global_clear_epoch:0};
  for(const extra of [{peers:[{app:'core'}]},{peer_tokens:{}},{entry:{content:'incomplete'}}]){
    refuses(JSON.stringify({ok:{status:200,body:{...body,...extra}}})+'\n','memory.reply');
  }
  const payload={source_service:'command-center',scope:'all',org_id:'a',revision:0};
  refuses(JSON.stringify({ok:{requests:[{app:'core',url:'https://core.test'}],payload}})+'\n','memory.outbound');
});

test('refuses incomplete import or cleanup decisions before the host can apply them',()=>{
  for(const [op,value] of [
    ['memory.import.rules',{request:1024,patterns:{}}],
    ['memory.import.source',{source:'claude',format:'claude',decoder:'unknown'}],
    ['memory.import.rows',{entries:[{content:'Missing fields'}],skipped:0}],
    ['memory.preview',{status:200,body:{preview_id:'imp_1',items:[]}}],
    ['memory.commit',{explicit:true,entries:[{content:'Missing fields'}],submitted:1,dropped_secret:0}],
    ['memory.expire',{remove:[-1],next:''}]
  ])refuses(JSON.stringify({ok:value})+'\n',op);
});
