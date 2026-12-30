'use strict';
// The app catalog, origin checks and revision live in web/blasto/navigation.blasto.
const {decide}=require('./blasto');
function site(value) {
  if(typeof value!=='string') return value;
  if(!URL.canParse(value)) return {value};
  const {protocol,hostname,port,origin}=new URL(value);
  return {value,protocol,hostname,port,origin};
}
const sites=urls=>Object.fromEntries(Object.entries(urls||{}).map(([id,value])=>[id,site(value)]));
/** Every app with an address. product_scopes from Core can narrow the list for one person. */
const switcher=(principal,{instance_urls,urls,local}={})=>decide('access.switcher',{
  scopes:principal.product_scopes,local,instances:sites(instance_urls),urls:sites(urls)});
module.exports={switcher};
