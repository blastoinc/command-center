export function local(url:URL,mode?:string){
  return mode==='true'&&['http:','https:'].includes(url.protocol)&&
    /^(?:localhost|(?:[a-z0-9-]+\.)+localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)
}
export function cookie(value:string,url:URL,mode?:string){
  const plain=value.replace(/;\s*secure\s*(?=;|$)/ig,'')
  return local(url,mode)&&url.protocol==='http:'?plain:plain+'; Secure'
}
