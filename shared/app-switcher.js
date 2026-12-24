'use strict';
// The app catalog, origin checks and grants live in web/blasto/navigation.blasto.
const {decide}=require('./blasto');
function site(value) {
  if(typeof value!=='string') return value;
  if(!URL.canParse(value)) return {value};
  const {protocol,hostname,port,origin}=new URL(value);
  return {value,protocol,hostname,port,origin};
}
const sites=urls=>Object.fromEntries(Object.entries(urls||{}).map(([id,value])=>[id,site(value)]));
const adminPermission=names=>decide('access.admin',{names});
/** Only the license verifier supplies products. */
const switcher=(principal,{products=[],instance_urls,operator,urls,local}={})=>decide('access.switcher',{
  scopes:principal.product_scopes,products,operator,local,instances:sites(instance_urls),urls:sites(urls)});
module.exports={switcher,adminPermission};
