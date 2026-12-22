'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bridge,preview,badges,shortcut,deepLink}=require('../src/main');
test('shortcut, tray count, persistent notification deduplication and deep links',()=>{
  assert.equal(shortcut,'CommandOrControl+Shift+Space');
  assert.equal(deepLink('blasto-command-center://chief'),'chief');
  assert.equal(deepLink('blasto-command-center://home/../other'),undefined);
  const counts=[],notes=[];
  const update=badges(n=>counts.push(n),s=>notes.push(s));
  const items=['parked','blocked','hard_drift','error'].map(reason=>({id:reason,title:'QA',reason}));
  update(items,{});update(items,{});update([],{});
  assert.deepEqual(counts,[4,4,0]);assert.equal(notes.length,4);
});
test('IPC scopes, EN/ES parity and preview',async()=>{
  const handle=bridge({plane:preview()});
  const en=await handle('settings','en');
  assert.equal((await handle('GET','/home')).attention.length,1);
  const es=await handle('settings','es',{role:'viewer'});
  assert.deepEqual(Object.keys(en.labels),Object.keys(es.labels));
  assert.match(es.help,/Revise/);
  await assert.rejects(handle('POST','/bots/qa/action',{action:'approve'}),{status:403});
  await handle('settings','en',{role:'team_lead'});
  assert.equal((await handle('GET','/home')).attention.length,0);
  await assert.rejects(handle('POST','/bots/qa/action',{action:'pause'}),{status:403});
  const remote=bridge({request:async()=>({})});
  await assert.rejects(remote('settings','en',{role:'owner'}));
  await assert.rejects(remote('GET','//external'));
});
