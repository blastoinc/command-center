'use strict';
// Model pinning, lanes, budgets and allowances live in web/blasto/gateway.blasto.
// This file keeps the queue, timers, counters and provider call.
const {decide,catalog,errors}=require('./blasto');
class AstraModelViolationError extends Error {
  constructor(){ super('Astra 6.3 Ultra required'); this.name='AstraModelViolationError'; }
}
errors.model=(_status,usage)=>Object.assign(new AstraModelViolationError(),{usage});
const modelKeys=['model','model_id','ASTRA_MODEL_ID'];
const configured=()=>globalThis.process?.env?.ASTRA_MODEL_ID;
/** Every model name a request carries, plus the one the environment sets. */
const models=(request,...others)=>[...others,configured(),
  ...modelKeys.filter(k=>Object.hasOwn(request,k)).map(k=>request[k]??'')].filter(x=>x!==undefined);
function assertModel(id) { decide('gateway.pin',{models:[id??'']}); }
if(configured()!==undefined) assertModel(configured());
const priority=({surface,voice})=>decide('gateway.lane',{surface,voice});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

class PriorityQueue {
  pending=[];
  active=0;
  constructor(slots=3){this.slots=slots;}
  add(lane,task) {
    return new Promise((resolve,reject)=>{
      this.pending.push({lane,task,resolve,reject});
      this.pending.sort((a,b)=>a.lane-b.lane);
      queueMicrotask(()=>this.drain());
    });
  }
  drain() {
    while(this.pending.length && decide('gateway.admits',{lane:this.pending[0].lane,active:this.active,slots:this.slots})) {
      this.active++;
      const job=this.pending.shift();
      Promise.resolve().then(job.task).then(job.resolve,job.reject).finally(()=>{
        this.active--; this.drain();
      });
    }
  }
}
function usage(m,ledger,now) {
  const id=m.tenant_id;
  const fresh=decide('gateway.ledger',{m:{rpm:m.rpm,tpm:m.tpm},now,month:new Date(now).toISOString().slice(0,7),
    u:Object.hasOwn(ledger,id)?{month:ledger[id].month}:undefined});
  if(fresh) ledger[id]=fresh;
  return ledger[id];
}
class Gateway {
  constructor({model=catalog().model,provider,ledger={},log=()=>{},now=Date.now,wait=sleep,slots}={}) {
    assertModel(model);
    Object.assign(this,{model,provider,ledger,log,now,wait,slots});
    this.queues=new Map();
    this.reserved=new WeakMap();
  }
  run(manifest,request) {
    const {surface,voice,kind,locale}=request;
    const plan=decide('gateway.plan',{models:models(request,this.model??''),surface,voice,kind});
    const {lane,max_output_tokens}=plan;
    const {tenant_id:id,monthly_allowance,policy,pack_turns,rpm,tpm}=manifest;
    const m={monthly_allowance,policy,pack_turns,rpm,tpm};
    if (!this.queues.has(id)) this.queues.set(id,new PriorityQueue(this.slots));
    const start=this.now();
    return this.queues.get(id).add(lane,async()=>{
      const t=locale==='es'?require('./locales/es.json'):require('./locales/en.json');
      const model_id=catalog().model;
      const stats={model_id,tenant_id:id,package_tier:manifest.package_tier,surface,
        input_tokens:0,cached_tokens:0,output_tokens:0,rate_limit_outcome:'outage'};
      function fail({key,retry}) {
        stats.rate_limit_outcome=key;
        return {error:key,text:t[key],spoken:t[key+'Voice']||t[key],retry};
      }
      try {
        if(plan.spread) await this.wait(Math.random()*plan.spread);
        const u=usage(manifest,this.ledger,this.now());
        const payload={model_id,prefix:request.prefix,context:request.context,
          prompt:request.prompt,max_output_tokens,locale};
        const estimate=new TextEncoder().encode(JSON.stringify(payload)).length+max_output_tokens;
        const deadline=(plan.from_start?start:this.now())+plan.window;
        const reserve=n=>this.reserved.set(u,(this.reserved.get(u)||0)+n);
        for(const [attempt,delay] of plan.waits.entries()) {
          if (attempt) await this.wait(delay+Math.random()*plan.jitter);
          const step=decide('gateway.attempt',{m,u,now:this.now(),deadline,estimate,reserved:this.reserved.get(u)||0});
          Object.assign(u,step.usage);
          if(step.do==='fail') return fail(step);
          if(step.do==='retry') continue;
          const reply=await this.call(payload,step.remaining,reserve,request.provider);
          let result;
          try {result=decide('gateway.settle',{m,u,estimate,lane,attempt,...reply.facts});}
          catch(error) {
            Object.assign(u,error.usage);
            throw error;
          } finally {reserve(-1);}
          Object.assign(u,result.usage);
          if(result.do==='fail') return fail(result);
          if(result.do==='retry') continue;
          Object.assign(stats,result.tokens,{rate_limit_outcome:result.outcome});
          return {text:result.text,tool:reply.tool};
        }
        return fail({key:'capacity',retry:true});
      } finally {this.log({...stats,latency_ms:this.now()-start});}
    });
  }
  /** One provider call with a deadline. Any failure becomes a fact for the settlement. */
  async call(payload,remaining,reserve,provider=this.provider) {
    let timer;
    const controller=new AbortController();
    reserve(1);
    try {
      assertModel(this.model);
      const result=await Promise.race([
        provider(payload,controller.signal),
        new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error());},remaining);})
      ]);
      const {status,model_id,text,input_tokens,cached_tokens,output_tokens}=result;
      return {tool:result.tool,facts:{status,result:{model_id,input_tokens,cached_tokens,output_tokens,
        text:typeof text==='string'?text.slice(0,8192):text}}};
    } catch(error) {
      if(error instanceof AstraModelViolationError) return {facts:{result:{}}};
      return {facts:{status:error?.status===429?429:undefined,broken:true}};
    } finally {clearTimeout(timer);}
  }
}
module.exports={Gateway,assertModel,models,AstraModelViolationError,priority,PriorityQueue,usage,
  get MODEL(){return catalog().model;}};
