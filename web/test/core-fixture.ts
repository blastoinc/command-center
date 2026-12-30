import worker,{Tenant} from '../worker/index.ts'

const model='astra-6.3-ultra'
export const client='command-center-web'
/** Settings of versions that needed a license. They must change nothing. */
export const oldSettings={BLASTO_LICENSE_KEY:'old',LICENSE_ED25519_PUBLIC_KEY:'old',LICENSE_TENANT_ID:'other',
  LICENSE_OFFLINE_GRACE_HOURS:'0',BLASTO_ADMIN_URL:'http://admin.test',ADMIN_PUBLIC_URL:'https://admin.test'}
/** No product feature may contact another host here. */
export const offline=async():Promise<Response>=>{throw Error('Unexpected request')}
export const rule={product:'pulse',name:'Test rule',scope:{type:'store',ids:['4']},
  severity:'warn',enforcement_mode:'enforce',rules_payload:{field:'count',op:'gt',value:0}}
const encode=(data:unknown)=>Buffer.from(JSON.stringify(data)).toString('base64url')

export async function coreFixture(alg='RS256',issuer='https://id.test'){
  const rsa=alg==='RS256'
  const keys=await crypto.subtle.generateKey(rsa?
    {name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'}:
    {name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']) as CryptoKeyPair
  const kid='current'
  const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid,alg,use:'sig'}
  const manifest={tenant_id:'a',products:['pulse'],bots:['qa'],standards:['pulse'],policy:'fair_use_pause',
    package_tier:'base',monthly_allowance:20,rpm:20,tpm:50000,revision:1}
  const now=Math.floor(Date.now()/1000)
  async function sign(overrides:Record<string,unknown>={},header:Record<string,unknown>={}){
    const claims={iss:issuer,aud:client,sub:'x',tenant_id:'a',role:'owner',manifest,
      surface:overrides.cc_surface===undefined?'web':undefined,
      iat:now-120,nbf:now-120,exp:now+600,...overrides}
    const data=encode({alg,kid,...header})+'.'+encode(claims)
    const signature=await crypto.subtle.sign(rsa?'RSASSA-PKCS1-v1_5':{name:'ECDSA',hash:'SHA-256'},
      keys.privateKey,new TextEncoder().encode(data))
    return data+'.'+Buffer.from(signature).toString('base64url')
  }

  const tenants=new Map<string,Tenant>()
  const alarms:number[]=[]
  const ctx={storage:{sql:{exec:()=>[]},transactionSync:(fn:()=>void)=>fn(),
    setAlarm:async(at:number)=>{alarms.push(at)}},blockConcurrencyWhile:<T>(fn:()=>Promise<T>)=>fn()}
  const env:Parameters<typeof worker.fetch>[1]={ASTRA_MODEL_ID:model,SSO_CLIENT_ID:client,SSO_ISSUER_URL:issuer,
    TENANTS:{idFromName:name=>name,get(id){
      const name=String(id)
      if(!tenants.has(name)) tenants.set(name,new Tenant(ctx,env))
      return tenants.get(name)!
    }}}
  const request=(token:string,path='home',body?:unknown,headers:Record<string,string>={})=>
    worker.fetch(new Request('https://example.test/api/'+path,{
      method:body?'POST':'GET',headers:{'content-type':'application/json',
        ...(token?{Authorization:'Bearer '+token}:{}),...headers},
      body:body?JSON.stringify(body):undefined}),env)

  const discovery={issuer,jwks_uri:issuer+'/.well-known/jwks.json'}
  const calls:Request[]=[]
  const mockFetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
    const req=new Request(input,init)
    calls.push(req)
    if(req.url===issuer+'/.well-known/openid-configuration') return Response.json(discovery)
    if(req.url===issuer+'/.well-known/jwks.json') return Response.json({keys:[jwk]})
    if(req.url==='https://astra.test/v1/turn') return Response.json({model_id:model,text:'Summary'})
    if(req.url==='https://adapters.test/dispatch') return Response.json({})
    throw Error('Unexpected request')
  }
  return {sign,request,env,tenants,alarms,manifest,now,mockFetch,calls,discovery}
}
