'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {switcher}=require('../app-switcher');

const ids=['command-center','core','vibe','pulse','bots'];
const urls=Object.fromEntries(ids.map(id=>[id,'https://'+id+'.test/']));
const grant={urls};
const visible=(options={},principal={})=>switcher(principal,{...grant,...options}).entitled_apps.map(app=>app.id);

test('every app with an address is listed in order and only Core scopes narrow the list',()=>{
  for(const role of ['owner','viewer'])assert.deepEqual(visible({},{role}),ids);
  assert.deepEqual(visible({}, {product_scopes:[]}),[]);
  assert.deepEqual(visible({},{product_scopes:['pulse','bots']}),['pulse','bots']);
  assert.deepEqual(visible({urls:{}}),[]);
  assert.deepEqual(visible({urls:{},instance_urls:{core:urls.core}}),['core']);
  assert.deepEqual(visible({urls:{...urls,admin:'https://admin.test'},instance_urls:{admin:'https://admin.test'}}),ids);
});

test('the address of a tenant wins over the setting of the installation',()=>{
  const instance_urls={'command-center':'https://tenant.test:8443/'};
  const result=switcher({product_scopes:['command-center']},{...grant,instance_urls});
  assert.deepEqual(result,{
    current_app:'command-center',revision:result.revision,entitled_apps:[{id:'command-center',name:'Command Center',
      icon_key:'command-center',web_url:'https://tenant.test:8443',uri_scheme:'blasto-command-center://',sso_handoff:true}]});
  assert.deepEqual(visible({instance_urls:{pulse:'invalid'}}),ids.filter(id=>id!=='pulse'));
  assert.deepEqual(switcher({},grant).entitled_apps.map(a=>a.uri_scheme),
    ['blasto-command-center://',null,'blasto-vibe://','blasto-pulse://','blasto-bots://']);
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
  assert.equal(switcher({role:'owner'},{urls:Object.fromEntries(Object.entries(urls).reverse())}).revision,revision);
  assert.notEqual(switcher({},{...grant,instance_urls:{core:'https://other.test'}}).revision,revision);
  assert.notEqual(switcher({product_scopes:[]},grant).revision,revision);
  assert.deepEqual(entitled_apps.map(app=>app.id),ids);
});

test('every public destination matches the closed v1 contract',()=>{
  const schema=require('../../contracts/api-v1.json').$defs.Switcher;
  const result=switcher({},grant);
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
