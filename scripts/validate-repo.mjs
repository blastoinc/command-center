import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import bridge from '../shared/blasto.js';
import rbac from '../shared/rbac.js';
import engine from '../shared/standards-engine.js';
import ai from '../shared/ai-gateway.js';
import bots from '../shared/bot-control.js';
import {surfaces} from '../shared/control-plane.js';
import {sse} from '../shared/sync-hub.js';
import trust from '../shared/trust-guardrails.js';
import {validateServiceSpec} from './contracts.mjs';
import {storage} from './setup.mjs';

process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const read=file=>readFileSync(file,'utf8');
const json=file=>JSON.parse(read(file));
const banned=['blasto'+'333','fore'+'man'];
// Vendored byte for byte and checked by hash below, so house style does not apply.
const vendored='./web/src/blasto-ui';
const ignored=['.git','node_modules','build','dist','.wrangler','coverage'];
function scan(path){
  for(const entry of readdirSync(path,{withFileTypes:true})){
    if(ignored.includes(entry.name)||entry.isSymbolicLink()) continue;
    const file=path+'/'+entry.name;
    if(file===vendored) continue;
    if(entry.isDirectory()){scan(file);continue;}
    if(/\.(json|blastospec|arb)$/.test(file)) json(file);
    const source=read(file);
    assert(!source.includes(String.fromCodePoint(0x2014)) && !source.includes('\\u'+'2014'),file+' contains an em dash');
    if(!/\.(json|blastospec|arb|md|m?js|tsx?|css|html|dart|ya?ml|xml|plist|kt|swift|toml)$/.test(file))continue;
    assert(!banned.some(name=>source.toLowerCase().includes(name)),file+' contains retired branding');
    assert(!/Command Center (Desktop|App|iOS|Android|CarPlay)|Blasto Command Center (Web|Mobile|Desktop)/i.test(source),file);
  }
}
scan('.');
const s=json('spec/service.blastospec'), i=json('spec/i18n.blastospec');
assert.deepEqual(validateServiceSpec(s).errors??[],[]);
// Rules such as "Roles: owner, admin." hold the values that the code must match.
const rules=new Map(s.invariants.map(x=>[x.id,x.rule]));
const value=id=>{
  assert(rules.has(id),'spec/service.blastospec needs the rule '+id);
  return rules.get(id).replace(/^.*?: /,'').replace(/\.$/,'');
};
const list=id=>value(id).split(', ');
const pairs=id=>Object.fromEntries(list(id).map(x=>x.split(' ')));
const [service,context]=['command-center.api.v1','command-center.context.v1'].map(id=>s.provides.find(x=>x.id===id));
const named=r=>r.method+' '+r.path.replace(/\{(\w+)\}/g,':$1');
const routes=[...service.endpoints,...context.endpoints].map(named);
assert.equal(s.service,'command-center');
assert.equal(s.repo,'blastoinc/command-center');
assert.deepEqual(pairs('repositories'),{
  web:s.repo,
  api:s.repo,
  desktop:'blastoinc/command-center-desktop',
  mobile:'blastoinc/command-center-mobile'
});
assert(rules.get('product').startsWith('Name: Command Center. '));
assert.deepEqual(list('surfaces.names'),['Command Center','Command Center Mobile','Command Center Web']);
assert.equal(value('ai.model_id'),'astra-6.3-ultra');
assert.equal(value('ai.model_id'),ai.MODEL);
assert.equal(value('ai.fallback'),'no');
assert(read('web/wrangler.toml').includes('ASTRA_MODEL_ID = "astra-6.3-ultra"'));
assert.deepEqual(s.architecture.auth.rbac_scopes.toSorted(),rbac.permissions.toSorted());
assert.deepEqual(list('rbac.roles').toSorted(),Object.keys(rbac.roles).sort());
for(const [k,v] of Object.entries(engine.schema))assert.deepEqual(list('standards.'+k),v);
assert.deepEqual(pairs('storage.recommended'),storage.recommended);
// Setup and the spec list the same options with the same settings.
for(const group of ['cloudflare','node','compatibility_flags'])
  assert.deepEqual([...rules].filter(([id])=>id.startsWith('storage.'+group+'.')).map(([,rule])=>rule),
    Object.entries(storage[group]).map(([name,option])=>name+' uses '+Object.entries(option)
      .map(([key,x])=>key+': '+[x].flat().join(', ')).join('; ')+'.'));
assert.deepEqual(Object.keys(storage.cloudflare),['hyperdrive','d1']);
for(const runtime of ['cloudflare','node'])for(const name of Object.keys(storage[runtime]))
  assert(json('shared/locales/en.json')['setup_'+name],name);
for(const option of Object.values(storage.cloudflare))read('web/'+option.main);
const guide=read('docs/self-hosting.md');
for(const name of [...Object.keys(storage.cloudflare),...Object.keys(storage.node),'cloudflare'])
  assert(guide.includes('STORAGE_BACKEND='+name),name);
assert(routes.every(r=>/^(GET|PATCH|POST|PUT|DELETE) \/api\/[\w:/-]+$/.test(r)));
assert.equal(new Set(routes).size,routes.length);
for(const route of ['home','health','capabilities','rbac/me','bots','standards','audit','sync/stream','attention'])
  assert(routes.includes('GET /api/'+route));
assert(read('web/index.html').includes('<title>Command Center Web</title>'));
const kit={...Object.fromEntries(['source','version','path'].map(key=>[key,value('ui.kit.'+key)])),sha256:pairs('ui.kit.sha256')};
assert.equal(json(kit.path+'/version.json').version,kit.version);
for(const [name,hash] of Object.entries(kit.sha256))
  assert.equal(createHash('sha256').update(readFileSync(kit.path+'/'+name)).digest('hex'),hash,name+' differs from '+kit.source);
const page=read('web/index.html');
assert(page.includes('<link rel="icon" type="image/svg+xml" href="/repo-icons/'+s.service+'.svg">'));
assert(page.includes('<head>'+read(kit.path+'/theme-head-snippet.html')),'The theme snippet must come first in <head>');
for(const name of ['data-module','data-blasto-module']){
  assert(rules.get('ui.module').includes(name),name);
  assert(page.includes(name+'="'+s.service+'"'),name);
}
const web=read('web/src/main.tsx');
assert(service.capabilities.includes('help-assistant'));
for(const locale of ['en','es']){
  const file='docs/'+locale+'.md';
  assert(read('web/'+file).includes('Command Center Web'),file);
  assert(web.includes(file+'?raw'),file+' must be bundled');
  assert(json('shared/locales/'+locale+'.json').help);
}
assert.match(web,/<button[^<]*\.help\([^<]*\{t\('help'\)\}<\/button>/);
assert(read('web/src/panels.js').includes("panel(t('help')"));

const api=json('contracts/api-v1.json');
assert.equal(api.version,'v1');
assert.deepEqual(api.routes.map(named).sort(),routes.toSorted());
assert.deepEqual(api.routes.filter(r=>r.public).map(named).sort(),service.endpoints.filter(r=>r.auth==='none').map(named).sort());
assert.equal(context.api_version,'2026-12-22');
assert.equal(api.system_context.api_version,context.api_version);
assert.equal(api.$defs.ContextResponse.properties.api_version.const,context.api_version);
assert.deepEqual(context.endpoints.map(named).sort(),
  routes.filter(route=>route.includes(' /api/context/system')).sort());
assert.deepEqual(context.capabilities,api.$defs.ContextCapabilities.items.enum);
assert.deepEqual(context.capabilities,bridge.catalog().context);
assert.deepEqual(list('context.entry.categories'),api.$defs.ContextCategory.enum);
assert.deepEqual(list('context.entry.source_services'),api.$defs.ContextSource.enum);
assert.deepEqual(list('context.sync.apps'),api.$defs.ContextPeer.enum);
assert.deepEqual(list('context.sync.status_fields'),api.$defs.ContextPeerStatus.required);
assert.deepEqual(list('context.import.formats'),['auto',...api.$defs.ContextImportFormat.enum]);
assert.deepEqual(list('context.import.statuses'),api.$defs.ContextCandidate.properties.status.enum);
const limits=bridge.decide('memory.import.rules',{});
const preview=bridge.decide('memory.open',{method:'POST',path:'/context/system/import/preview',
  tenant:'test',user_id:'reader',role:'viewer',body:{},nonce:'test'});
assert.deepEqual(Object.fromEntries(Object.entries(pairs('context.import.limits')).map(([k,v])=>[k,Number(v)])),{paste_bytes:limits.paste,upload_bytes:limits.upload,
  zip_unpacked_bytes:limits.unpacked,zip_entries:limits.files,candidates:limits.maxItems,
  candidate_length:api.$defs.ContextCandidate.properties.content.maxLength,ttl_seconds:preview.ttl/1000});
assert.equal(api.$defs.ContextPreview.properties.items.maxItems,limits.maxItems);
for(const locale of i.locales){
  const labels=json('shared/locales/'+locale.slice(0,2)+'.json');
  for(const format of list('context.import.formats'))for(const key of ['memory_format_','memory_hint_'])
    assert(labels[key+format],key+format);
  for(const status of list('context.import.statuses'))assert(labels['memory_'+status],status);
}
assert(service.capabilities.includes('trust_guardrails'));
assert.equal(value('trust_guardrails.base'),trust.base);
assert.equal(value('trust_guardrails.api_version'),api.$defs.TrustCapabilities.properties.api_version.const);
assert.deepEqual(list('trust_guardrails.flags'),trust.flags);
for(const flag of trust.flags)assert.equal(api.$defs.TrustCapabilities.properties[flag].type,'boolean');
const forwarded=api.routes.filter(r=>r.path.startsWith(trust.base+'/'));
assert.equal(forwarded.length,Object.keys(trust.routes).length);
for(const route of forwarded){
  const key=route.method+' '+route.path.slice(trust.base.length);
  assert.equal(route.flag,trust.routes[key][0],key);
}
assert(api['help-assistant']);
assert.deepEqual(api.$defs.Surface.enum.toSorted(),surfaces.toSorted());
assert.equal(api.$defs.SurfaceRequired.properties.error.const,'surface_required');
assert(api.errors['403'].oneOf.some(schema=>schema.$ref==='#/$defs/SurfaceRequired'));
for(const file of ['contracts/api-v1.json','README.md']){
  const source=read(file).replace(/[`"']/g,'');
  assert.doesNotMatch(source,/\b(?:defaults? (?:to |surface (?:is )?)?web|web (?:is the |by )?default)\b/i,file);
  assert.match(file==='README.md'?source:api.authentication.surface,/unbound sessions[^.]*403[^.]*surface_required/i,file);
}
assert(!api.headers.required.includes('X-Surface'));
assert(api.headers.properties['X-Surface'].deprecated);
for(const name of ['Authorization','Accept-Language'])
  assert(api.headers.required.includes(name),name);
for(const route of api.routes){
  if(route.method==='GET') assert.equal(route.request,null,route.path);
  else assert(route.request?.$ref,route.path);
  assert(route.response?.$ref,route.path);
}
function checkRefs(value){
  if(!value||typeof value!=='object') return;
  if(Object.hasOwn(value,'$ref')){
    const match=/^#\/\$defs\/(\w+)$/.exec(value.$ref);
    assert(match&&Object.hasOwn(api.$defs,match[1]),'Unknown schema '+value.$ref);
  }
  for(const child of Object.values(value)) checkRefs(child);
}
checkRefs(api);
const stream=api.routes.find(r=>r.path==='/api/sync/stream');
assert.equal(stream.contentType,'text/event-stream');
assert.equal(stream.example,sse({refresh:true}));
assert.equal(api.$defs.ModelId.const,ai.MODEL);
assert.deepEqual(api.$defs.BotAction.properties.action.enum.toSorted(),Object.keys(bots.actions).sort());
assert.deepEqual(api.$defs.Telemetry.properties.role_category.enum.toSorted(),bots.categories.toSorted());
assert.deepEqual(api.$defs.Product.enum,list('standards.products'));
assert.deepEqual(api.$defs.Scope.properties.type.enum,engine.schema.scope);
assert.deepEqual(api.$defs.Severity.enum,engine.schema.severity);
assert.deepEqual(api.$defs.EditStandard.properties.enforcement_mode.enum,engine.schema.enforcement_mode);
assert.deepEqual(api.$defs.Condition.properties.op.enum,engine.schema.operators);

assert.equal(i.schema,'blasto.i18n.v5');
assert.equal(i.version,5);
assert.equal(i.keyParity,true);
assert.equal(i.placeholderParity,true);
assert.deepEqual(i.locales,['en-US','es-ES']);
assert.equal(i.register['es-ES'],'usted');
assert.deepEqual(i.catalogs,['shared/locales']);
const keys=obj=>Object.keys(obj).filter(k=>!k.startsWith('@')).sort();
const placeholders=value=>[...value.matchAll(/\{+\s*([A-Za-z_]\w*)\s*[,}]|%\d*\$?[sdif]/g)].map(x=>x[1]||x[0]).sort();
function parity(en,es){
  assert(keys(en).length>0);
  assert.deepEqual(keys(en),keys(es));
  for(const k of keys(en)){
    assert(typeof en[k]==='string'&&en[k].trim()&&typeof es[k]==='string'&&es[k].trim(),k);
    assert.deepEqual(placeholders(en[k]),placeholders(es[k]),k);
    assert.deepEqual(Object.keys(en['@'+k]?.placeholders||{}).sort(),Object.keys(es['@'+k]?.placeholders||{}).sort(),k);
    assert(!/\b(tú|tu|tus|haz|puedes|tienes|elige|revisa|confirma tú)\b/iu.test(es[k]),k);
  }
  return keys(en).length;
}
const strings=[...read(kit.path+'/blasto-ui.js').match(/en: \{([\s\S]*?)\n    \}/)[1].matchAll(/(\w+): "/g)].map(m=>'ui_'+m[1]);
assert(strings.length>0);
assert.deepEqual(keys(json('shared/locales/en.json')).filter(k=>k.startsWith('ui_')),strings.sort());
const common=parity(json('shared/locales/en.json'),json('shared/locales/es.json'));
console.log('Validated v5 specs, v1 API, names, JSON and EN/ES parity for',common,'shared keys.');
