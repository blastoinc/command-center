'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {switcher,adminPermission}=require('../app-switcher');

const ids=['command-center','core','vibe','pulse','bots','admin'];
const urls=Object.fromEntries(ids.map(id=>[id,'https://'+id+'.test/']));
const grant={urls,products:[...ids].reverse().concat('core','website')};
const visible=(options={},principal={})=>switcher(principal,{...grant,...options}).entitled_apps.map(app=>app.id);

test('canonical app inventory is unique, ordered and scoped independently of tenant roles',()=>{
  assert.deepEqual(visible({}, {role:'owner'}),ids.slice(0,-1));
  assert.deepEqual(visible({products:['*'],operator:true}),ids);
  assert.deepEqual(visible({}, {product_scopes:[]}),[]);
  assert.deepEqual(visible({products:['core','bots']},{product_scopes:['pulse','bots']}),['bots']);
  assert.deepEqual(visible({operator:true,products:[]},{product_scopes:[]}),['admin']);
  assert.deepEqual(visible({operator:true,urls:{}}),[]);
  assert.deepEqual(visible({operator:true,urls:{},instance_urls:{admin:urls.admin}}),['admin']);
  assert.equal(adminPermission(['command_center:admin','operator','rbac:manage']),false);
  for(const name of ['admin:read','admin:operate','admin:admin'])assert.equal(adminPermission([name]),true);
});

test('the current app also needs an eligible origin and a product grant',()=>{
  const instance_urls={'command-center':'https://tenant.test:8443/'};
  const result=switcher({},{...grant,instance_urls,products:['command-center']});
  assert.deepEqual(result,{
    current_app:'command-center',revision:result.revision,entitled_apps:[{id:'command-center',name:'Command Center',
      icon_key:'command-center',web_url:'https://tenant.test:8443',uri_scheme:'blasto-command-center://',sso_handoff:true}]});
  assert.deepEqual(visible({products:['pulse'],instance_urls:{pulse:'invalid'}}),[]);
  assert.deepEqual(visible({products:['admin','vibe']}),['vibe']);
  assert.deepEqual(switcher({},{...grant,operator:true}).entitled_apps.map(a=>a.uri_scheme),
    ['blasto-command-center://',null,'blasto-vibe://','blasto-pulse://','blasto-bots://',null]);
});

test('origin checks reject placeholders, credentials, normalized paths and nonlocal HTTP',()=>{
  const resolve=(core,local)=>visible({urls:{core},local});
  for(const value of [undefined,null,{},'', 'ftp://host','https://bad host','https://a.test:65536',
    'https://example.com','https://core.example','https://placeholder.test','https://host.invalid',
    'https://a.test/path','https://a.test/..','https://user@a.test','https://a.test?','https://a.test#fragment',
    'https://*.test','http://127.1','http://localhost.test','http://[::1]','http://app.localhost',
    'http://10.0.0.1','http://localhost@a.test'])assert.deepEqual(resolve(value,'true'),[],String(value));
  for(const value of ['http://localhost:8080','http://127.0.0.1/']){
    assert.deepEqual(resolve(value),[]);
    assert.deepEqual(resolve(value,'true'),['core']);
  }
  assert.deepEqual(resolve('https://core.test:8443'),['core']);
});

test('revision tracks only the ordered public switcher state',()=>{
  const {revision,entitled_apps}=switcher({},grant);
  assert.ok(Number.isInteger(revision)&&revision>=0);
  assert.equal(switcher({role:'owner'},{urls,products:['*']}).revision,revision);
  assert.notEqual(switcher({},{...grant,operator:true}).revision,revision);
  assert.notEqual(switcher({},{...grant,instance_urls:{core:'https://other.test'}}).revision,revision);
  assert.notEqual(switcher({product_scopes:[]},grant).revision,revision);
  assert.deepEqual(entitled_apps.map(app=>app.id),ids.slice(0,-1));
});

test('every public destination matches the closed v1 contract',()=>{
  const schema=require('../../contracts/api-v1.json').$defs.Switcher;
  const result=switcher({},{...grant,operator:true});
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(Object.keys(result).sort(),[...schema.required].sort());
  const item=schema.properties.entitled_apps.items;
  assert.equal(item.additionalProperties,false);
  assert.deepEqual(result.entitled_apps,item.oneOf.map(({properties})=>{
    const {id,name,icon_key,uri_scheme}=properties;
    return {id:id.const,name:name.const,icon_key:icon_key.const,uri_scheme:uri_scheme.const,
      web_url:'https://'+id.const+'.test',sso_handoff:true};
  }));
});

test('managed links require the signed address under the workspace label',()=>{
  const instance_urls={core:'https://alpha.core.blasto.dev','command-center':'https://alpha.command.blasto.dev',
    admin:'https://alpha.admin.blasto.dev',bots:'https://beta.bots.blasto.dev'};
  assert.deepEqual(visible({instance_urls,operator:true}),['command-center','core']);
});
