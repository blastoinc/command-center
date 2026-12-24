'use strict';
// Trust routes, authorization and validation live in web/blasto/trust.blasto.
// This file calls Core with the caller's session and carries out each decision.
const {decide,catalog,errors}=require('./blasto');

class TrustError extends Error {
  constructor(status,data) {
    super('Core Trust request failed');
    this.status=status;
    this.data=data;
  }
}
errors.trust=(status,data)=>new TrustError(status,data);

async function discover(core,p) {
  if(!core) return decide('trust.discover',{none:true});
  let status,ok,data;
  try {
    const res=await core('GET','/api/capabilities');
    ({status,ok}=res);
    if(ok) data={capabilities:{trust_guardrails:(await res.json())?.capabilities?.trust_guardrails}};
  } catch {ok=false;}
  return decide('trust.discover',{status,ok,data,p,scoped:p!==undefined});
}
const available=(core,p)=>discover(core,p);

async function request(core,method,path,surface,body,csv=false) {
  let status,ok,data,head;
  try {
    const res=await core(method,catalog().trust.base+path,body,surface);
    ({status,ok}=res);
    if(csv&&decide('trust.csv',{status,type:res.headers.get('content-type')})) return await res.text();
    data=await res.json();
    const {api_version,code}=data;
    const {approval,headroom,alerts,frozen,metric,mfa}=ok?{}:data;
    head={api_version,ok:data.ok,code,approval,headroom,alerts,frozen,metric,mfa};
  } catch {}
  decide('trust.reply',{status,ok,csv,data:head});
  return data;
}

async function route(core,p,surface,method,path,input,remediation) {
  try {
    const {feature,pattern,path:target}=decide('trust.open',{p,method,path,input});
    const block=await available(core,p);
    const plan=decide('trust.send',{p,block,feature,pattern,path:target,method,surface,input});
    let body=method==='GET'?undefined:input;
    if(plan.preview) {
      const {standard_id,target_id,revision}=input.payload;
      body=remediation(standard_id,target_id);
      decide('trust.preview',{wanted:revision,revision:body.payload.revision});
    }
    return await request(core,method,plan.path,surface,body,plan.csv);
  } catch(e) {
    if(e instanceof TrustError) throw e;
    return decide('trust.refuse',{status:e.status||400});
  }
}

/** Runs the action through Core approvals. Returns an approval that a person must decide first. */
async function gate(core,build,approval_id) {
  const block=await discover(core);
  const step=decide('trust.gate',{block,approval_id});
  if(step==='skip') return;
  const input=build();
  if(step==='evaluate') {
    const {decision,approval,code}=await request(core,'POST','/evaluate',input.surface,input);
    if(decide('trust.decision',{decision,approval,code})==='approval') return approval;
    build(); // Recheck the manifest and target revision after network I/O.
  }
  const {decision,audit_id,code}=await request(core,'POST','/actions/commit',input.surface,approval_id?{...input,approval_id}:input);
  decide('trust.committed',{decision,audit_id,code});
}

module.exports={available,route,gate,TrustError,
  get base(){return catalog().trust.base;},
  get flags(){return catalog().trust.flags;},
  get routes(){return catalog().trust.routes;}};
