'use strict';
const {check,can}=require('./rbac');

const base='/api/trust';
const flags=['risk_tiers','approvals','hard_caps','audit','undo','scoped_leases','secret_redaction',
  'kill_switch','dry_run','circuit_breakers'];
const audit='actor bot tenant action risk_tier surface from to q limit';
const context='bot_id task_id store_id org_id scopes';
const routes={
  'GET /approvals':['approvals','status bot user risk_tier'],
  'POST /approvals/:id/approve':['approvals','reason spoken_confirmation'],
  'POST /approvals/:id/deny':['approvals','reason'],
  'GET /caps':['hard_caps'],
  'PUT /caps':['hard_caps','scope bot_id daily monthly'],
  'GET /usage':['hard_caps','bot_id'],
  'GET /audit':['audit',audit],
  'GET /audit/export':['audit',audit+' format'],
  'POST /audit/:id/undo':['undo','reason'],
  'POST /leases':['scoped_leases',context+' ttl_seconds'],
  'POST /leases/verify':['scoped_leases',context+' lease_token'],
  'POST /leases/:id/revoke':['scoped_leases','reason'],
  'GET /kill-switch':['kill_switch'],
  'POST /kill-switch/pause':['kill_switch','scope scope_id reason'],
  'POST /kill-switch/resume':['kill_switch','scope scope_id reason'],
  'POST /dry-run':['dry_run','action payload'],
  'GET /breakers':['circuit_breakers'],
  'POST /breakers/:id/reset':['circuit_breakers','reason']
};

class TrustError extends Error {
  constructor(status,code,details={}) {
    super('Core Trust request failed');
    this.status=status;
    this.data={ok:false,api_version:'v1',code,error:code,...details};
  }
}

function capabilities(data) {
  const block=data?.capabilities?.trust_guardrails;
  if(block?.api_version!=='v1'||block.base!==base) return;
  const enabled=flags.filter(key=>block[key]===true);
  if(enabled.length) return {api_version:'v1',base,...Object.fromEntries(enabled.map(k=>[k,true]))};
}

async function discover(core) {
  if(!core) return;
  try {
    const res=await core('GET','/api/capabilities');
    if(res.status===404) return;
    if(res.ok) return capabilities(await res.json());
  } catch {}
  throw new TrustError(503,'unavailable');
}

// Core fleet results do not carry the complete set of Command Center scope dimensions.
function fleetAccess(p) {
  return can(p,'rbac:manage')&&p.account&&!p.store_ids.length&&!p.team_ids.length&&!p.product_scopes;
}

async function available(core,p) {
  const block=await discover(core);
  if(!block||fleetAccess(p)) return block;
  if(block.dry_run&&can(p,'standards:remediate'))
    return {api_version:'v1',base,dry_run:true,...(block.secret_redaction?{secret_redaction:true}:{})};
}

async function request(core,method,path,surface,body,csv=false) {
  try {
    const res=await core(method,base+path,body,surface);
    if(csv&&res.status===200&&res.headers.get('content-type')?.split(';')[0]==='text/csv')
      return await res.text();
    const data=await res.json();
    if(data?.api_version==='v1'){
      if(!csv&&res.status===200&&data.ok===true) return data;
      if(!res.ok&&data.ok===false&&typeof data.code==='string'){
        const {approval,headroom,alerts,frozen,metric,mfa}=data;
        throw new TrustError(res.status,data.code,{approval,headroom,alerts,frozen,metric,mfa});
      }
    }
  } catch(e) {
    if(e instanceof TrustError) throw e;
  }
  throw new TrustError(503,'unavailable');
}

function validate(path,input,p) {
  const {scope,bot_id,reason,scope_id,ttl_seconds,scopes}=input;
  if(reason!==undefined) check(typeof reason==='string'&&reason.length<=1000);
  if(path==='/kill-switch/resume'||path==='/breakers/:id/reset') check(reason?.trim());
  const present=x=>typeof x==='string'&&x.trim();
  if(path.startsWith('/kill-switch/')){
    check(['user','bot','tenant','org','store','global'].includes(scope));
    if(scope==='global') check(p.role==='owner',403);
    check(['bot','org','store'].includes(scope)?present(scope_id):scope_id===undefined);
  }
  if(path==='/caps'){
    check(['user','bot','tenant'].includes(scope));
    check(scope==='bot'?present(bot_id):bot_id===undefined);
    for(const values of [input.daily,input.monthly]){
      if(values===undefined) continue;
      check(values&&typeof values==='object'&&!Array.isArray(values));
      for(const [metric,value] of Object.entries(values)){
        check(typeof value==='number'&&Number.isFinite(value)&&value>=0);
        check(metric==='spend_usd'?Number(value.toFixed(6))===value:
          ['tokens','tool_calls','outbound_actions'].includes(metric)&&Number.isSafeInteger(value));
      }
    }
  }
  if(path==='/leases'||path==='/leases/verify'){
    if(path==='/leases') check(p.role==='owner',403);
    else check(present(input.lease_token));
    check(present(bot_id)&&present(input.task_id));
    check(Array.isArray(scopes)&&scopes.length&&scopes.every(x=>typeof x==='string'&&/^[a-z_]+:[a-z_]+$/.test(x)));
    if(ttl_seconds!==undefined) check(Number.isInteger(ttl_seconds)&&ttl_seconds>=1&&ttl_seconds<=900);
  }
}

async function route(core,p,surface,method,path,input,remediation) {
  const match=/^\/(approvals|audit|leases|breakers)\/([^/]+)\/(approve|deny|undo|revoke|reset)$/.exec(path);
  const pattern=match?'/'+match[1]+'/:id/'+match[3]:path;
  const spec=routes[method+' '+pattern];
  check(spec,404);
  if(match) {
    const id=decodeURIComponent(match[2]);
    check(id!=='.'&&id!=='..');
    path='/'+match[1]+'/'+encodeURIComponent(id)+'/'+match[3];
  }
  if(path!=='/dry-run') check(fleetAccess(p),403);
  const fields=spec[1]?.split(' ')||[];
  check(Object.keys(input).every(key=>fields.includes(key)));
  const block=await available(core,p);
  if(!block?.[spec[0]]||spec[0]==='undo'&&!block.audit) throw new TrustError(404,'not_found');
  if(method==='GET'){
    const params=new URLSearchParams(input).toString();
    return request(core,method,path+(params?'?'+params:''),surface,undefined,input.format==='csv');
  }
  if(surface==='carplay'&&!['/dry-run','/kill-switch/pause','/approvals/:id/deny'].includes(pattern)
    &&!(pattern==='/approvals/:id/approve'&&input.spoken_confirmation===true))
    throw new TrustError(403,'carplay_forbidden');
  validate(pattern,input,p);
  if(path==='/dry-run'){
    check(input.action==='standards.remediate'&&input.payload);
    const {standard_id,target_id,revision}=input.payload;
    input=remediation(standard_id,target_id);
    if(revision!==undefined&&revision!==input.payload.revision) throw new TrustError(409,'approval_invalid');
  }
  return request(core,method,path,surface,input);
}

function action(r,target_id,surface) {
  return {action:'standards.remediate',surface,risk_tier:'high_risk',
    payload:{standard_id:r.standard_id,target_id,product:r.product,version:r.live.version,revision:r.revision},
    ...(r.scope.type==='store'?{store_id:target_id}:{}),usage:{tool_calls:1,outbound_actions:1}};
}

async function gate(core,build,approval_id) {
  const block=await discover(core);
  if(!block?.approvals) {
    if(approval_id) throw new TrustError(409,'approval_invalid');
    return;
  }
  const input=build();
  if(!approval_id){
    const decision=await request(core,'POST','/evaluate',input.surface,input);
    if(decision.decision==='approval_required'&&typeof decision.approval?.id==='string'&&decision.approval.id)
      return decision.approval;
    if(decision.decision!=='allow') throw new TrustError(409,decision.code||'forbidden');
    build(); // Recheck the manifest and target revision after network I/O.
  }
  const result=await request(core,'POST','/actions/commit',input.surface,approval_id?{...input,approval_id}:input);
  if(result.decision!=='allow'||typeof result.audit_id!=='string'||!result.audit_id)
    throw new TrustError(409,result.code||'forbidden');
}

module.exports={base,flags,routes,available,route,action,gate,TrustError};
