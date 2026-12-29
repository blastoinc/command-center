'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {fromCore,principal,can}=require('../rbac.js');
const {contextKey}=require('../sync-hub.js');
const spec=JSON.parse(readFileSync(join(__dirname,'../../spec/service.blastospec'),'utf8'));
const rule=id=>spec.invariants.find(x=>x.id===id).rule;
const api=require('../../contracts/api-v1.json');

test('Core grants map independently to intake operations, replacing role permissions',()=>{
  const expected={read:'read',operate:'submit',manage:'manage',admin:'settings'};
  for(const [grant,operation] of Object.entries(expected)){
    const name='command_center:'+grant;
    const permissions=fromCore([name]);
    assert.equal(rule('rbac.core_permissions.'+name),name+': '+permissions.join(', ')+'.');
    assert.deepEqual(permissions.filter(x=>x.startsWith('intake:')),['intake:'+operation]);
    const p=principal({user_id:'one',tenant_id:'a',role:'owner',permissions});
    for(const op of Object.values(expected))assert.equal(can(p,'intake:'+op),operation===op);
  }
  assert.throws(()=>fromCore(['intake:other']));
  const routes=api.routes.filter(r=>r.path.startsWith('/api/intake/'));
  assert.equal(routes.length,13);
  for(const route of routes){
    assert.ok(rule('intake.permissions').includes(route.permission+': '));
    assert.deepEqual(fromCore([route.permission]),[route.permission]);
  }
  assert.equal(rule('intake.states'),'States: '+api.$defs.IntakeFeature.properties.state.enum.join(', ')+'.');
  assert.deepEqual(api.$defs.IntakePreferences.required,['ok','tenant_id','license']);
  assert.equal(api.$defs.IntakeSettings,undefined);
  assert.equal(api.routes.some(route=>route.method==='PUT'&&route.path==='/api/intake/settings'),false);
});

test('intake grants preserve existing history and handoff keys without relaxing local scope or audit',()=>{
  const manifest={revision:2};
  const p=principal({tenant_id:'a',user_id:'one',role:'owner'});
  const original=p.permissions.filter(name=>!name.startsWith('intake:'));
  const key=contextKey(p,manifest);
  assert.equal(key,JSON.stringify(['a','one','owner',original,[],[],null,2]));
  for(const change of [{tenant_id:'b'},{user_id:'two'},{store_ids:['store']},{team_ids:['team']},
    {product_scopes:['pulse']},{permissions:original.filter(name=>name!=='audit:read')}]){
    assert.notEqual(contextKey({...p,...change},manifest),key);
  }
  const restricted=principal({...p,permissions:fromCore(['intake:settings'])});
  assert.equal(can(restricted,'audit:read'),false);
  assert.equal(can(restricted,'bots:read'),false);
  assert.equal(can(restricted,'chief_of_staff:tier0'),false);
});
