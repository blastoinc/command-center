'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {ControlPlane}=require('../control-plane.js');

// One Blasto call holds a limited number of facts, so the control plane must batch large tenants.
const now=Date.parse('2026-01-01T00:00:00Z');
const at=new Date(now).toISOString();
const manifest={tenant_id:'a',products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
  package_tier:'base',monthly_allowance:20,rpm:10,tpm:20000,revision:1};
const bot=(i,extra)=>({bot_id:'b'+i,display_name:'Bot '+i,tenant_id:'a',product_scope:['pulse'],role_category:'qa',status:'error',
  store_ids:['4'],team_ids:[],pending_approvals:0,recent_outcomes:[],last_heartbeat_at:at,...extra});
const open=state=>new ControlPlane({now:()=>now,state:{manifest,bots:[],standards:[],audit:[],pins:[],pending:[],
  conversations:{},ledger:{},dismissed:[],outbox:[],...state}}).session({tenant_id:'a',user_id:'u',role:'owner'},{surface:'web'});

test('lists every issue of a large tenant',async()=>{
  const items=await open({bots:Array.from({length:6000},(_,i)=>bot(i))})('GET','/attention');
  assert.equal(items.length,6000);
  assert.equal(new Set(items.map(x=>x.id)).size,6000);
});
test('shows many bots that each cover many stores',async()=>{
  const store_ids=Array.from({length:100},(_,i)=>'s'+i);
  assert.equal((await open({bots:Array.from({length:300},(_,i)=>bot(i,{store_ids}))})('GET','/bots')).length,300);
});
test('counts a long drift list and its draft once',async()=>{
  const live={name:'Limit',severity:'critical',enforcement_mode:'enforce',state:'published',version:'v1',
    rules_payload:{field:'count',op:'gt',value:0}};
  const drift=Array.from({length:3000},(_,i)=>({target_id:'t'+i,status:i%3?'compliant':'hard_drift',fields:[],observed_at:at,version:'v1'}));
  const home=await open({standards:[{tenant_id:'a',standard_id:'x',product:'pulse',scope:{type:'store',ids:['4']},owner:'u',enabled:true,
    live,draft:live,history:[live],drift,exceptions:[{target_id:'t2997',expires_at:new Date(now+1000).toISOString()}],revision:'r'}]})('GET','/home');
  assert.equal(home.standards[0].drift.length,3000);
  assert.equal(home.standards[0].drift[2997].exempt,true);
  assert.equal(home.summary.pulse.hard_drift,999);
  assert.equal(home.summary.pulse.drafts,1);
});
