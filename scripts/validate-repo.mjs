import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import rbac from '../shared/rbac.js';
import engine from '../shared/standards-engine.js';
import ai from '../shared/ai-gateway.js';

process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const read=file=>readFileSync(file,'utf8');
const json=file=>JSON.parse(read(file));
const banned=['blasto'+'333','fore'+'man'];
const ignored=['.git','.dart_tool','node_modules','build','dist','.wrangler','coverage'];
function scan(path){
  for(const entry of readdirSync(path,{withFileTypes:true})){
    if(ignored.includes(entry.name)||entry.isSymbolicLink()) continue;
    const file=path+'/'+entry.name;
    if(entry.isDirectory()){scan(file);continue;}
    if(/\.(json|arb)$/.test(file)) json(file);
    if(!/\.(json|arb|md|m?js|tsx?|css|html|dart|ya?ml|xml|plist|kt|swift|toml)$/.test(file))continue;
    const source=read(file);
    assert(!banned.some(name=>source.toLowerCase().includes(name)),file+' contains retired branding');
    assert(!/Command Center (Desktop|App|iOS|Android|CarPlay)|Blasto Command Center (Web|Mobile|Desktop)/i.test(source),file);
  }
}
scan('.');
const s=json('spec/service.json'), i=json('spec/i18n.json');
assert.equal(s.schema,'blasto.service.v5');
assert.equal(s.version,5);
assert.equal(s.id,'command-center');
assert.equal(s.name,'Command Center');
assert.deepEqual(Object.values(s.surfaces).map(x=>x.name),['Command Center','Command Center Mobile','Command Center Web']);
assert.equal(s.ai.model_id,'astra-6.3-ultra');
assert.equal(s.ai.model_id,ai.MODEL);
assert.equal(s.ai.fallback,false);
assert(read('web/wrangler.toml').includes('ASTRA_MODEL_ID = "astra-6.3-ultra"'));
assert(read('mobile/lib/models/control.dart').includes("model = 'astra-6.3-ultra'"));
assert.deepEqual(s.rbac.permissions.toSorted(),rbac.permissions.toSorted());
assert.deepEqual(s.rbac.roles.toSorted(),Object.keys(rbac.roles).sort());
for(const [k,v] of Object.entries(engine.schema))assert.deepEqual(s.standards[k],v);
assert(s.routes.every(r=>/^(GET|PATCH|POST) \/api\/[\w:/-]+$/.test(r)));
assert.equal(new Set(s.routes).size,s.routes.length);
for(const route of ['home','health','capabilities','rbac/me','bots','standards','audit','sync/stream','attention'])
  assert(s.routes.includes('GET /api/'+route));
assert.equal(json('desktop/package.json').productName,s.name);
for(const [path,text] of Object.entries({
  'web/index.html':'<title>Command Center Web</title>',
  'desktop/src/renderer/index.html':'<title>Command Center</title>',
  'desktop/electron-builder.yml':'productName: Command Center\n',
  'mobile/ios/Runner/Info.plist':'<key>CFBundleDisplayName</key><string>Command Center Mobile</string>',
  'mobile/android/app/src/main/AndroidManifest.xml':'android:label="Command Center Mobile"',
  'mobile/lib/main.dart':"title: 'Command Center Mobile'"
}))assert(read(path).includes(text),path);
assert.equal(i.schema,'blasto.i18n.v5');
assert.equal(i.version,5);
assert.equal(i.keyParity,true);
assert.equal(i.placeholderParity,true);
assert.deepEqual(i.locales,['en-US','es-ES']);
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
const common=parity(json('shared/locales/en.json'),json('shared/locales/es.json'));
const mobile=parity(json('mobile/lib/l10n/app_en.arb'),json('mobile/lib/l10n/app_es.arb'));
console.log('Validated v5 specs, names, JSON and EN/ES parity for',common,'shared and',mobile,'mobile keys.');
