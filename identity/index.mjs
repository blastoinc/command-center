// Browser sign-in for Command Center Web. Only the IDENTITY service binding reaches this Worker.
const ITERATIONS=100000
const MAX_AGE=86400
const utf8=new TextEncoder()

const json=(data,status=200,cookie)=>Response.json(data,{status,headers:{
  'Cache-Control':'no-store',...(cookie?{'Set-Cookie':cookie}:{})}})
const fail=(error,status)=>json({error},status)
const text=value=>typeof value==='string'?value.trim():''
const validId=value=>/^[a-zA-Z0-9_-]{1,100}$/.test(value)&&!Object.hasOwn(Object.prototype,value)&&value!=='prototype'

function encode(bytes){
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
}
function decode(value){
  return Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))
}
async function derive(password,salt,iterations){
  const key=await crypto.subtle.importKey('raw',utf8.encode(password),'PBKDF2',false,['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations},key,256))
}
function equal(a,b){
  let difference=a.length^b.length
  for(let i=0;i<a.length;i++) difference|=a[i]^b[i]
  return difference===0
}
async function digest(token){
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(token))))
}
function tokens(request){
  const bearer=/^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization')||'')?.[1]
  const cookie=/(?:^|;)\s*cc_session=([^;\s]+)/.exec(request.headers.get('cookie')||'')?.[1]
  return [bearer,cookie].filter(token=>token&&/^[\w-]{43}$/.test(token))
}
function setCookie(request,token,age){
  const secure=new URL(request.url).protocol==='https:'?'; Secure':''
  return `cc_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`
}
function userId(username){
  const id=username.replace(/[^a-zA-Z0-9_-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,100)
  return validId(id)?id:'owner'
}
async function body(request){
  const raw=await request.text()
  if(raw.length>65536) return null
  try{
    const data=JSON.parse(raw)
    return data&&typeof data==='object'&&!Array.isArray(data)?data:null
  }catch{return null}
}
// Returns an error response, or nothing once Admin has consumed the invite.
async function redeem(env,code,email,username){
  const base=env.ADMIN_API_URL||env.ADMIN_PUBLIC_URL||env.BLASTO_ADMIN_URL||'https://admin.blasto.dev'
  let response
  try{
    const url=new URL(base)
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash) throw Error()
    response=await fetch(url.href.replace(/\/+$/,'')+'/api/v1/invites/redeem',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json','X-Blasto-Service-Secret':env.BLASTO_INVITE_SERVICE_SECRET},
      body:JSON.stringify({code,email,username,product:'command-center'})
    })
  }catch{return fail('invite_unavailable',503)}
  if(response.ok) return
  // 401 means that Admin refused the service secret, not the invite.
  return response.status===401||response.status===429||response.status>=500
    ?fail('invite_unavailable',503):fail('invite_rejected',403)
}

export class IdentityDO {
  constructor(ctx,env){
    this.env=env
    this.sql=ctx.storage.sql
    this.pending=Promise.resolve()
    this.sql.exec(`CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY CHECK(id=1), user_id TEXT NOT NULL,
      username TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
      iterations INTEGER NOT NULL)`)
    this.sql.exec('CREATE TABLE IF NOT EXISTS session(token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)')
  }
  owner(){
    return Array.from(this.sql.exec('SELECT * FROM owner WHERE id=1'))[0]
  }
  async current(request){
    for(const token of tokens(request)){
      const hash=await digest(token)
      const rows=this.sql.exec('SELECT token_hash FROM session WHERE token_hash=? AND expires_at>?',hash,Date.now())
      if(Array.from(rows).length) return this.owner()
    }
  }
  async signIn(request,owner){
    const token=encode(crypto.getRandomValues(new Uint8Array(32)))
    const hash=await digest(token)
    const now=Date.now()
    this.sql.exec('DELETE FROM session WHERE expires_at<=?',now)
    this.sql.exec('INSERT INTO session VALUES (?,?)',hash,now+MAX_AGE*1000)
    const {username,email,role}=owner
    return json({ok:true,user:{username,email,role}},200,setCookie(request,token,MAX_AGE))
  }
  async fetch(request){
    try{
      const route=request.method+' '+new URL(request.url).pathname
      switch(route){
        case 'GET /session': return await this.session(request)
        case 'GET /api/auth/me': return await this.me(request)
        case 'POST /api/auth/login': return await this.login(request)
        case 'POST /api/auth/logout': return await this.logout(request)
        case 'POST /api/auth/setup':{
          // One setup at a time, so a second request cannot spend an invite or replace the owner.
          const result=this.pending.then(()=>this.setup(request))
          this.pending=result.then(()=>{},()=>{})
          return await result
        }
        default: return json({},404)
      }
    }catch{return fail('identity_unavailable',503)}
  }
  async session(request){
    const owner=await this.current(request)
    if(!owner) return json({},401)
    const tenant_id=this.env.LICENSE_TENANT_ID||'default'
    if(!validId(tenant_id)) return fail('identity_unavailable',503)
    return json({
      identity:{tenant_id,user_id:owner.user_id,role:owner.role,store_ids:[],team_ids:[]},
      manifest:{tenant_id,revision:1,products:['vibe','pulse'],standards:['vibe','pulse'],
        bots:['chief','engineer'],package_tier:'complete',monthly_allowance:1000,policy:'usage_pack',
        rpm:60,tpm:100000},
      surface:'web'
    })
  }
  async me(request){
    const user=await this.current(request)
    return json({authenticated:Boolean(user),ownerNeeded:!this.owner(),
      inviteRequired:Boolean(this.env.BLASTO_INVITE_SERVICE_SECRET),
      user:user?{username:user.username,email:user.email,role:user.role}:null})
  }
  async setup(request){
    if(this.owner()) return fail('owner_exists',409)
    const data=await body(request)
    if(!data) return fail('invalid_request',400)
    const {password}=data
    const address=text(data.email)
    const username=text(data.username)||address.split('@')[0]
    const email=address||username
    if(!username||username.length>100||email.length>254||(address&&!/^[^\s@]+@[^\s@]+$/.test(address)))
      return fail('invalid_request',400)
    if(typeof password!=='string'||password.length<8||password.length>1024) return fail('invalid_password',400)
    const code=text(data.invite_code)
    const invited=Boolean(this.env.BLASTO_INVITE_SERVICE_SECRET)
    if(invited&&!code) return fail('invite_required',400)
    const salt=crypto.getRandomValues(new Uint8Array(16))
    const hash=await derive(password,salt,ITERATIONS)
    // Redeem last. Nothing after this can reject the request and waste the invite.
    const rejected=invited?await redeem(this.env,code,email,username):undefined
    if(rejected) return rejected
    const owner={user_id:userId(username),username,email,role:'owner'}
    this.sql.exec('INSERT INTO owner VALUES (1,?,?,?,?,?,?,?)',
      owner.user_id,username,email,owner.role,encode(salt),encode(hash),ITERATIONS)
    return this.signIn(request,owner)
  }
  async login(request){
    const data=await body(request)
    if(!data) return fail('invalid_request',400)
    const owner=this.owner()
    const password=typeof data.password==='string'&&data.password.length<=1024?data.password:''
    if(!owner||!password) return fail('invalid_credentials',401)
    const stored=[owner.username,owner.email].map(value=>value.toLowerCase())
    const known=[data.username,data.email].some(value=>stored.includes(text(value).toLowerCase()))
    // Always hash, so timing does not reveal whether the account name is correct.
    const matches=equal(await derive(password,decode(owner.salt),owner.iterations),decode(owner.hash))
    return known&&matches?this.signIn(request,owner):fail('invalid_credentials',401)
  }
  async logout(request){
    for(const token of tokens(request)) this.sql.exec('DELETE FROM session WHERE token_hash=?',await digest(token))
    return json({ok:true},200,setCookie(request,'',0))
  }
}

export default {
  async fetch(request,env){
    try{
      // A fixed name keeps the owner if LICENSE_TENANT_ID changes, so setup cannot reopen.
      const state=env.IDENTITY_STATE
      return await state.get(state.idFromName('identity')).fetch(request)
    }catch{return fail('identity_unavailable',503)}
  }
}
