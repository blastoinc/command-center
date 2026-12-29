'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const spec=JSON.parse(readFileSync(join(__dirname,'../../spec/service.blastospec'),'utf8'));
const api=require('../../contracts/api-v1.json');

test('GitHub repository routes stay aligned with the service spec and Core proxy contract',()=>{
  const routes=api.routes.filter(r=>r.path==='/api/github/repos');
  assert.deepEqual(routes.map(r=>r.method).sort(),['GET','POST']);
  assert.deepEqual(spec.provides[0].endpoints.filter(r=>r.path==='/api/github/repos').map(r=>r.method),['GET','POST']);
  assert.equal(routes.find(r=>r.method==='GET').request,null);
  assert.equal(api.$defs.GithubCreate.required.join(),'name');
  assert.equal(api.$defs.GithubCreate.properties.private.default,true);
  assert.equal(api.$defs.GithubCreate.properties.auto_init.default,true);
  assert.deepEqual(api.$defs.GithubCreated.required,['repo','full_name','private','html_url']);
  assert.ok(spec.invariants.find(x=>x.id==='worker_router.source').rule.includes('web/blasto/github.blasto'));
});
