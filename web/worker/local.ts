import {decide} from './blasto-runtime'

/** The parts of a URL that the program judges. */
export function site(url:URL){
  const {protocol,hostname,origin,pathname}=url
  const open=!url.username&&!url.password
  return {protocol,hostname,origin,pathname,open,plain:open&&!url.search&&!url.hash}
}
const rule=(url:URL,mode?:string)=>decide<{local:boolean,secure:boolean}>('edge.local',{url:site(url),local:mode})
export const local=(url:URL,mode?:string)=>rule(url,mode).local
/** The cookie value stays here. Only the URL decides whether it needs Secure. */
export function cookie(value:string,url:URL,mode?:string){
  const plain=value.replace(/;\s*secure\s*(?=;|$)/ig,'')
  return rule(url,mode).secure?plain+'; Secure':plain
}
