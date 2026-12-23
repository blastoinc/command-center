'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {ControlPlane}=require('../control-plane');
const {flags}=require('../trust-guardrails');

const manifest={tenant_id:'a',products:['pulse'],standards:['pulse'],bots:['qa'],package_tier:'base',
  revision:1,monthly_allowance:20,policy:'fair_use_pause',rpm:20,tpm:20000};
const owner={tenant_id:'a',user_id:'me',role:'owner'};
const v1={api_version:'v1',base:'/api/trust'};
const all={...v1,...Object.fromEntries(flags.map(key=>[key,true]))};
const ok=fields=>Response.json({ok:true,api_version:'v1',...fields});
const forbidden={status:403};
const invalid={status:400};
function fixture(respond=()=>ok({}),block=all) {
  const plane=new ControlPlane({manifest});
  const calls=[];
  const core=async(method,path,body,surface)=>{
    if(path==='/api/capabilities'){
      assert.equal(method,'GET');
      assert.equal(surface,undefined);
      return Response.json({api_version:'2026-12-22',capabilities:{trust_guardrails:block}});
    }
    const call={method,path,body:body&&JSON.parse(JSON.stringify(body)),surface};
    calls.push(call);
    return respond(call);
  };
  const session=(p=owner,surface='web')=>plane.session(p,{surface,core});
  return {plane,calls,session,call:session()};
}
async function standard(call){
  const {result}=await call('POST','/standards',{product:'pulse',name:'Check',severity:'critical',
    enforcement_mode:'enforce',scope:{type:'store',ids:['4']},rules_payload:{field:'stock',op:'gt',value:1}});
  const path='/standards/'+result.standard_id;
  const review=await call('POST',path+'/publish');
  await call('POST','/confirm',review.confirmation);
  const payload={standard_id:result.standard_id,target_id:'4'};
  const challenge=async()=> (await call('POST',path+'/remediate',{target_id:'4'})).confirmation;
  return {path,preview:{action:'standards.remediate',payload},challenge};
}

test('discovery accepts only explicit v1 flags and degrades without changing legacy modules',async()=>{
  for(const block of [null,{}, {...all,api_version:'v2'},{...all,base:'https://example.test'},{...v1,approvals:'true'}]){
    const {call,calls,plane}=fixture(undefined,block);
    const legacy=plane.session(owner,{surface:'web'});
    assert.deepEqual(await call('GET','/capabilities'),await legacy('GET','/capabilities'));
    await assert.rejects(call('GET','/trust/approvals'),{status:404});
    const {challenge}=await standard(call);
    await call('POST','/confirm',await challenge());
    assert.equal(calls.length,0);
  }
  const {call,calls}=fixture(undefined,{...v1,audit:true,undo:false,future:true});
  assert.deepEqual((await call('GET','/capabilities')).trust_guardrails,{...v1,audit:true});
  await assert.rejects(call('POST','/trust/audit/x/undo'),{status:404});
  await assert.rejects(call('POST','/trust/actions/commit'),{status:404});
  assert.deepEqual(calls,[]);
});

test('tenant, store, team and product restrictions protect fleet views and scoped dry runs',async()=>{
  const {plane,calls,session,call}=fixture();
  const {preview}=await standard(call);
  await call('POST','/handoff/desk',{standard_id:preview.payload.standard_id});
  assert.throws(()=>session({...owner,tenant_id:'b'}),forbidden);
  for(const restriction of [{role:'store_manager',store_ids:['7']},{role:'team_lead',team_ids:['red']},
    {store_ids:['7']},{team_ids:['red']},{product_scopes:['vibe']}]){
    const restricted=session({...owner,...restriction});
    const capabilities=await restricted('GET','/capabilities');
    assert.equal(capabilities.trust_guardrails?.audit,undefined);
    for(const path of ['audit','approvals','caps','usage','kill-switch','breakers'])
      await assert.rejects(restricted('GET','/trust/'+path),forbidden);
    await assert.rejects(restricted('POST','/trust/kill-switch/pause',{scope:'user'}),forbidden);
    if(!restriction.team_ids||restriction.role)
      await assert.rejects(restricted('POST','/trust/dry-run',preview),forbidden);
    const home=await restricted('GET','/home');
    assert.deepEqual(home.history,[]);
    assert.deepEqual(home.attention,[]);
  }
  assert.equal(calls.length,0);
  const scoped=session({...owner,role:'store_manager',store_ids:['4']});
  await scoped('POST','/trust/dry-run',preview);
  assert.equal(calls.length,1);
  assert.equal(plane.snapshot().pins.length,1);
});

test('decisions, undo and filtered exports bind the surface, path IDs and allowed query fields',async()=>{
  const {calls,call}=fixture(({path})=>path.endsWith('format=csv')?
    new Response('id,at\n',{headers:{'content-type':'text/csv; charset=utf-8'}}):ok({entries:[]}));
  await call('GET','/trust/approvals',{status:'pending',risk_tier:'high_risk'});
  await call('POST','/trust/approvals/a%2Fb%3F/approve',{reason:'Reviewed'});
  await call('POST','/trust/approvals/other/deny');
  await call('POST','/trust/audit/event%20id/undo');
  assert.deepEqual(calls[1],{method:'POST',path:'/api/trust/approvals/a%2Fb%3F/approve',
    body:{reason:'Reviewed'},surface:'web'});
  assert.deepEqual(calls[2].body,{});
  assert.deepEqual(calls[3].body,{});
  for(const bad of [{actor:'other'},{surface:'admin'},{role:'owner'},{tenant_id:'a'},{reason:'x'.repeat(1001)}])
    await assert.rejects(call('POST','/trust/approvals/id/approve',bad),invalid);
  await assert.rejects(call('POST','/trust/audit/id/undo',{undo:{}}),invalid);
  await assert.rejects(call('GET','/trust/audit',{lease_token:''}),invalid);
  const filters={q:'x & y',action:'jobs.submit',actor:'u',from:'2026-12-01T00:00:00Z',limit:12};
  const query=new URLSearchParams(filters).toString();
  await call('GET','/trust/audit',filters);
  await call('GET','/trust/audit/export',{...filters,format:'json'});
  const csv=await call('GET','/trust/audit/export',{...filters,format:'csv'});
  assert.equal(csv,'id,at\n');
  assert.deepEqual(calls.slice(4).map(c=>c.path),['/api/trust/audit?'+query,
    '/api/trust/audit/export?'+query+'&format=json','/api/trust/audit/export?'+query+'&format=csv']);
});

test('cap replacement preserves zero, decimal USD and both windows, and never records usage',async()=>{
  const {call,calls}=fixture(({path})=>path.includes('/usage')?ok({frozen:true,alerts:[{threshold:75},{threshold:90}]}):ok({}));
  for(const scope of ['user','tenant','bot']){
    const policy={scope,...(scope==='bot'?{bot_id:'bot/1'}:{}),daily:{tokens:0,spend_usd:0.000001},
      monthly:{tool_calls:12,outbound_actions:34}};
    await call('PUT','/trust/caps',policy);
    assert.deepEqual(calls.at(-1).body,policy);
  }
  for(const daily of [{tokens:-1},{tool_calls:1.1},{tokens:2**53},{spend_usd:0.0000001},{x:1}])
    await assert.rejects(call('PUT','/trust/caps',{scope:'tenant',daily}),invalid);
  await assert.rejects(call('PUT','/trust/caps',{scope:'bot'}),invalid);
  const usage=await call('GET','/trust/usage',{bot_id:'bot/1'});
  assert.equal(usage.frozen,true);
  assert.deepEqual(usage.alerts.map(a=>a.threshold),[75,90]);
  assert.equal(calls.at(-1).path,'/api/trust/usage?bot_id=bot%2F1');
  assert.equal(calls.length,4);
});

test('task-scoped owner grants stay out of audit, conversations, handoffs, snapshots and URLs',async()=>{
  const secret=crypto.randomUUID();
  const {call,calls,plane,session}=fixture(({path})=>path.endsWith('/leases')?ok({lease_token:secret}):ok({valid:true}));
  const context={bot_id:'bot',task_id:'task',store_id:'4',org_id:'a',scopes:['email:read']};
  const before=plane.snapshot();
  await assert.rejects(session({...owner,role:'admin'})('POST','/trust/leases',context),forbidden);
  for(const extra of [{scopes:[]},{scopes:['email:*']},{ttl_seconds:901},{ttl_seconds:0},{task_id:''}])
    await assert.rejects(call('POST','/trust/leases',{...context,...extra}),invalid);
  const {lease_token}=await call('POST','/trust/leases',{...context,ttl_seconds:900});
  await call('POST','/trust/leases/verify',{...context,lease_token});
  await call('POST','/trust/leases/l%2F1/revoke');
  assert.equal(calls.length,3);
  assert.deepEqual(calls[1].body,{...context,lease_token:secret});
  assert.ok(calls.every(c=>!c.path.includes(secret)));
  assert.deepEqual(plane.snapshot(),before);
  assert.ok(!JSON.stringify(await call('GET','/home')).includes(secret));
});

test('scope-specific stops, CarPlay restrictions and breaker reset require explicit inputs',async()=>{
  const {call,calls,session}=fixture(()=>ok({drained:{jobs:2,approvals:1,leases:3}}));
  const car=session(owner,'carplay');
  for(const scope of ['bot','user','org','store']){
    const stop=scope==='user'?{scope}:{scope,scope_id:'4'};
    const {drained}=await car('POST','/trust/kill-switch/pause',stop);
    assert.equal(drained.leases,3);
    assert.equal(calls.at(-1).surface,'carplay');
    await assert.rejects(car('POST','/trust/kill-switch/resume',{...stop,reason:'OK'}),forbidden);
    await assert.rejects(call('POST','/trust/kill-switch/resume',{...stop,reason:' '}),invalid);
    await call('POST','/trust/kill-switch/resume',{...stop,reason:'Checked'});
  }
  await assert.rejects(call('POST','/trust/kill-switch/pause',{scope:'user',scope_id:'4'}),invalid);
  await assert.rejects(call('POST','/trust/kill-switch/pause',{scope:'org'}),invalid);
  await assert.rejects(session({...owner,role:'admin'})('POST','/trust/kill-switch/pause',{scope:'global'}),forbidden);
  await assert.rejects(car('POST','/trust/approvals/id/approve'),forbidden);
  await car('POST','/trust/approvals/id/deny');
  await assert.rejects(call('POST','/trust/breakers/id/reset',{}),invalid);
  await call('POST','/trust/breakers/id/reset',{reason:'Repaired'});
  assert.equal(calls.at(-1).path,'/api/trust/breakers/id/reset');
});

test('preview is read-only, and only a bound approval plus a successful Core commit queues remediation',async()=>{
  const approval={id:'opaque/id',status:'pending'};
  const {plane,call,calls}=fixture(({path})=>{
    if(path.endsWith('/evaluate'))return ok({decision:'approval_required',approval});
    return ok({decision:'allow',audit_id:'event'});
  });
  const {preview,challenge}=await standard(call);
  const before=plane.snapshot();
  await call('POST','/trust/dry-run',preview);
  assert.deepEqual(before,plane.snapshot());
  assert.equal(calls[0].path,'/api/trust/dry-run');
  const action=calls[0].body;
  assert.equal(action.risk_tier,'high_risk');
  assert.equal(action.store_id,'4');
  assert.equal(action.payload.revision,before.standards[0].revision);
  assert.deepEqual(action.usage,{tool_calls:1,outbound_actions:1});
  const first=await challenge();
  let confirmation;
  await assert.rejects(call('POST','/confirm',{...first,approval_id:'caller'}),e=>{
    assert.equal(e.status,409);
    assert.equal(e.data.code,'approval_required');
    confirmation=e.data.confirmation;
    return true;
  });
  await assert.rejects(call('POST','/confirm',first),forbidden);
  assert.deepEqual(calls[1].body,action);
  assert.deepEqual(before.outbox,plane.snapshot().outbox);
  await call('POST','/trust/approvals/opaque%2Fid/approve');
  await call('POST','/confirm',{...confirmation,approval_id:'wrong'});
  assert.equal(calls[3].path,'/api/trust/actions/commit');
  assert.deepEqual(calls[3].body,{...action,approval_id:approval.id});
  assert.equal(plane.snapshot().outbox.length,before.outbox.length+1);
  await assert.rejects(call('POST','/confirm',confirmation),forbidden);
  assert.equal(calls.length,4);
});

test('denials, malformed replies and concurrent changes never dispatch or retry a commit',async()=>{
  for(const respond of [
    ()=>ok({decision:'deny',code:'paused'}),
    ()=>Response.json({ok:true,api_version:'v2',decision:'allow'}),
    ()=>Response.json({ok:false,api_version:'v1',code:'cap_exceeded',frozen:true},{status:429}),
    ()=>{throw Error();}
  ]){
    const {call,plane,calls}=fixture(c=>c.path.endsWith('/evaluate')?ok({decision:'allow'}):respond());
    const {challenge}=await standard(call);
    const before=plane.snapshot();
    await assert.rejects(call('POST','/confirm',await challenge()));
    assert.deepEqual(plane.snapshot().outbox,before.outbox);
    assert.equal(calls.length,2);
  }
  const {call,plane,calls}=fixture(async()=>{
    await call('PATCH',path,{name:'Changed'});
    return ok({decision:'allow'});
  });
  const {challenge,path}=await standard(call);
  await assert.rejects(call('POST','/confirm',await challenge()),{status:409});
  assert.equal(calls.length,1);
  assert.equal(plane.snapshot().outbox.at(-1).action,'publish');
});

test('stale previews and discovery outages cannot turn a simulation into a write',async()=>{
  const {call,plane,calls}=fixture();
  const {path,preview,challenge}=await standard(call);
  const revision=plane.snapshot().standards[0].revision;
  preview.payload.revision=revision;
  await call('POST','/trust/dry-run',preview);
  await call('PATCH',path,{name:'Updated'});
  await assert.rejects(call('POST','/trust/dry-run',preview),{status:409});
  await assert.rejects(call('POST',path+'/remediate',{target_id:'4',revision}),{status:409});
  assert.equal(calls.length,1);
  const outage=plane.session(owner,{surface:'web',core:async()=>new Response(null,{status:503})});
  assert.equal((await outage('GET','/capabilities')).trust_guardrails,undefined);
  await assert.rejects(outage('POST','/confirm',await challenge()),{status:503});
  assert.equal(plane.snapshot().outbox.at(-1).action,'publish');
});
