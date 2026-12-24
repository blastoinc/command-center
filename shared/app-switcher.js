'use strict';

const catalog=[
  ['command-center','Command Center','blasto-command-center://'],
  ['core','Blasto Core',null],
  ['vibe','Blasto Vibe','blasto-vibe://'],
  ['pulse','Blasto Pulse','blasto-pulse://'],
  ['bots','Blasto Bots','blasto-bots://'],
  ['admin','Blasto Admin',null]
];

function adminPermission(permissions) {
  return Array.isArray(permissions) &&
    ['admin:read','admin:operate','admin:admin'].some(name=>permissions.includes(name));
}

function origin(value,local) {
  if(typeof value!=='string'||!/^https?:\/\/(?:[\w.-]+|\[[\da-f:]+\])(?::\d+)?\/?$/i.test(value)) return;
  if(!URL.canParse(value)) return;
  const url=new URL(value);
  const host=url.hostname;
  if(!host.startsWith('[') && (host.length>253 ||
    host.split('.').some(label=>!/^([a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/.test(label)))) return;
  if(['0.0.0.0','[::]'].includes(host)||url.port==='0') return;
  if(/(?:^|\.)(?:example(?:\.(?:org|net|com))?|invalid)$/.test(host)) return;
  if(/(?:^|[.-])(?:placeholder|changeme|your-?domain|replace-?me)(?:[.-]|$)/.test(host)) return;
  if(url.protocol==='http:' && !(local==='true' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(value))) return;
  return url.origin;
}

// Only the license verifier supplies products. Tenant roles never confer Admin access.
function switcher(principal,{products=[],instance_urls,operator,urls={},local}={}) {
  const apps=[];
  for(const [id,name,uri_scheme] of catalog) {
    if(id==='admin') {
      if(operator!==true) continue;
    } else if(!(products.includes('*')||products.includes(id)) ||
      (principal.product_scopes && !principal.product_scopes.includes(id))) continue;
    const web_url=origin(instance_urls?.[id]??urls[id],local);
    if(web_url) apps.push({id,name,icon_key:id,web_url,uri_scheme,sso_handoff:true});
  }
  const current_app='command-center';
  // FNV-1a over the canonical public state. This is a change marker, not a sequence.
  const state=JSON.stringify([current_app,apps]);
  let hash=0x811c9dc5;
  for(let i=0;i<state.length;i++) hash=Math.imul(hash^state.charCodeAt(i),0x01000193);
  return {current_app,revision:hash>>>0,entitled_apps:apps};
}
module.exports={switcher,adminPermission};
