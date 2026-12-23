'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const root=join(__dirname,'../..');
const setup=import('../../scripts/setup.mjs');
const wrangler=readFileSync(join(root,'web/wrangler.toml'),'utf8');
const d1='0a1b2c3d-0000-4000-8000-000000000001';
const hyperdrive='0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const count=(source,pattern)=>[...source.matchAll(pattern)].length;

test('existing installations keep their backend until setup runs',()=>{
  assert.match(wrangler,/^STORAGE_BACKEND = "cloudflare"$/m);
  assert.match(wrangler,/^main = "worker\/index\.ts"$/m);
  assert.match(wrangler,/^compatibility_flags = \["fetch_redirect_error"\]$/m);
  assert.doesNotMatch(wrangler,/^\[\[(hyperdrive|d1_databases)\]\]/m);
});
test('setup configures D1 and Hyperdrive and can switch between them',async()=>{
  const {configureWorker}=await setup;
  const first=configureWorker(wrangler,'d1',d1);
  assert.match(first,/^STORAGE_BACKEND = "d1"$/m);
  assert.match(first,/^main = "worker\/index\.ts"$/m);
  assert.match(first,/\[\[d1_databases\]\]\nbinding = "DB"\ndatabase_name = "command-center"\ndatabase_id = "0a1b2c3d-/);
  assert.equal(configureWorker(first,'d1',d1).match(/\[\[d1_databases\]\]/g).length,1);

  const second=configureWorker(first,'hyperdrive',hyperdrive);
  assert.match(second,/^STORAGE_BACKEND = "hyperdrive"$/m);
  assert.match(second,/^main = "worker\/hyperdrive\.ts"$/m);
  assert.match(second,/^compatibility_flags = \["fetch_redirect_error","nodejs_compat"\]$/m);
  assert.ok(second.includes(`[[hyperdrive]]\nbinding = "HYPERDRIVE"\nid = "${hyperdrive}"`));
  assert.ok(second.includes('[[durable_objects.bindings]]\nname = "TENANTS"'));
  assert.equal(count(second,/^\[\[services\]\]/gm),count(wrangler,/^\[\[services\]\]/gm));

  const other=hyperdrive.replace('0a','ff');
  const third=configureWorker(second,'hyperdrive',other);
  assert.equal(count(third,/^\[\[hyperdrive\]\]/gm),1);
  assert.equal(count(third,/^compatibility_flags/gm),1);
  assert.ok(third.includes(`id = "${other}"`)&&!third.includes(hyperdrive));
  assert.ok(third.includes(`database_id = "${d1}"`));
});
test('setup keeps other flags and bindings and supports files without a backend',async()=>{
  const {configureWorker}=await setup;
  const source='main = "worker/index.ts"\ncompatibility_flags = [\n  "global_fetch_strictly_public"\n]\n[vars]\nA = "1"\n'+
    '[[hyperdrive]]\nbinding = "OTHER"\nid = "keep"\n';
  const output=configureWorker(source,'hyperdrive',hyperdrive);
  assert.ok(output.includes('compatibility_flags = ["global_fetch_strictly_public","fetch_redirect_error","nodejs_compat"]'));
  const flags=(date,name,id)=>/^compatibility_flags.*$/m.exec(
    configureWorker(`main = "worker/index.ts"\ncompatibility_date = "${date}"\n[vars]\n`,name,id))?.[0];
  assert.equal(flags('2026-01-01','d1',d1),'compatibility_flags = ["fetch_redirect_error"]');
  assert.equal(flags('2026-09-01','hyperdrive',hyperdrive),'compatibility_flags = ["fetch_redirect_error"]');
  assert.equal(flags('2026-12-22','hyperdrive',hyperdrive),undefined);
  assert.ok(output.includes('[vars]\nSTORAGE_BACKEND = "hyperdrive"\nA = "1"'));
  assert.ok(output.includes('binding = "OTHER"\nid = "keep"'));
  assert.equal(count(output,/^\[\[hyperdrive\]\]/gm),2);
});
test('setup rejects unknown databases and malformed IDs',async()=>{
  const {configureWorker,configureNode}=await setup;
  for(const [name,id] of [['cloudflare',d1],['d1',hyperdrive],['hyperdrive',d1],['hyperdrive','"\n[vars]']])
    assert.throws(()=>configureWorker(wrangler,name,id));
  assert.throws(()=>configureNode('','hyperdrive'));
});
test('setup selects MySQL on Node without changing other settings',async()=>{
  const {configureNode}=await setup;
  const source=readFileSync(join(root,'.env.example'),'utf8');
  assert.equal(configureNode(source,'mysql'),source.replace('STORAGE_BACKEND=sqlite','STORAGE_BACKEND=mysql'));
  assert.equal(configureNode('PORT=1','mysql'),'PORT=1\nSTORAGE_BACKEND=mysql\n');
});
