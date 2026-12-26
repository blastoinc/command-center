'use strict';
// Holds one tenant's state. Every decision comes from web/blasto/plane.blasto, and
// this file only gathers its facts, stores the answer and calls the network.
const {decide,catalog,matches}=require('./blasto');
const {own}=require('./rbac');
const {Gateway,models,usage}=require('./ai-gateway');
const {switcher}=require('./app-switcher');
const trust=require('./trust-guardrails');
const sync=require('./sync-hub');

const uuid=()=>crypto.randomUUID();
const time=value=>Date.parse(value);
const kindOf=r=>r.bot_id?'bot':'standard';
const idOf=r=>r.bot_id||r.standard_id;
const refuse=status=>{throw Object.assign(new Error('Invalid request'),{status});};
/** A resource without its long lists. states holds the first letter of each version's state. */
function slim(r) {
  if(!r) return;
  const {history,drift,exceptions,recent_outcomes,...rest}=r;
  return {...rest,states:history?.map(v=>v.state[0]).join('')};
}
/** Only what visibility and the board need. */
const row=r=>r&&({tenant_id:r.tenant_id,bot_id:r.bot_id,display_name:r.display_name,role_category:r.role_category,
  product_scope:r.product_scope,store_ids:r.store_ids,team_ids:r.team_ids,status:r.status,pending_approvals:r.pending_approvals,
  standard_id:r.standard_id,product:r.product,scope:r.scope,archived:r.archived,enabled:r.enabled,
  live:r.live&&{name:r.live.name,severity:r.live.severity},draft:r.draft?true:undefined});
const DRIFT=100;
/** A long drift list becomes several rows. Each brings only its own exceptions, and the draft counts once. */
function* boardRows(r) {
  const drift=r.drift||[];
  for(let start=0;start===0||start<drift.length;start+=DRIFT) {
    const part=drift.slice(start,start+DRIFT);
    const targets=new Set(part.map(d=>d.target_id));
    yield {...row(r),...(start&&{draft:undefined}),
      drift:part.map(d=>({target_id:d.target_id,status:d.status,at:time(d.observed_at)})),
      exceptions:r.exceptions?.filter(e=>targets.has(e.target_id)).map(e=>({target_id:e.target_id,until:time(e.expires_at)}))};
  }
}
/** Split rows so one call stays well inside the program's limits. */
function* batches(rows,limit=200) {
  let batch=[],size=0;
  for(const item of rows) {
    // Every value follows one of these marks, so their number covers the facts in the row.
    const text=JSON.stringify(item);
    const weight=Math.max(text.replace(/[^,:[{]+/g,'').length+1,text.length/40);
    if(batch.length&&(batch.length>=limit||size+weight>5000)) {yield batch;batch=[];size=0;}
    batch.push(item);
    size+=weight;
  }
  if(batch.length) yield batch;
}
/** Apply one change to a copy of a resource. */
function apply(resource,change={}) {
  const r=structuredClone(resource);
  if(change.draft) {
    r.draft=structuredClone(change.draft);
    r.history.push(structuredClone(change.draft));
  }
  if(change.release) {
    const {from,set}=change.release;
    r.live={...structuredClone(from==='draft'?r.draft:r.history[from]),...set};
    r.history.push(structuredClone(r.live));
  }
  for(const [list,{by,value}] of Object.entries(change.replace||{}))
    r[list]=[...r[list].filter(x=>x[by]!==value[by]),value];
  for(const [list,value] of Object.entries(change.push||{})) r[list].push(value);
  Object.assign(r,change.set);
  for(const key of change.unset||[]) delete r[key];
  return r;
}

class ControlPlane {
  #state;
  constructor({manifest,state,now=Date.now,provider,log,model=catalog().model,wait}) {
    if(!state) decide('plane.manifest',{m:manifest});
    this.#state=structuredClone(state||{manifest,bots:[],standards:[],audit:[],
      pins:[],pending:[],conversations:{},ledger:{},dismissed:[],outbox:[]});
    this.now=now;
    this.gateway=new Gateway({now,provider,model,log,wait,ledger:this.#state.ledger});
    this.hub=new sync.SyncHub();
  }
  // Trusted persistence and adapter boundary. Never expose these methods via IPC.
  snapshot(){return structuredClone(this.#state);}
  checkpoint(auditOffset){
    const {audit:entries,...state}=this.#state;
    if(!Number.isSafeInteger(auditOffset)||auditOffset<0||auditOffset>entries.length) refuse(400);
    return structuredClone({state,appended:entries.slice(auditOffset)});
  }
  nextDispatch(){
    const entry=this.#state.outbox[0];
    if(!entry) return null;
    return structuredClone({entry,record:this.#state.audit.find(r=>r.id===entry.id)});
  }
  manifest(){return structuredClone(this.#state.manifest);}
  hasWork(){return this.#state.outbox.length>0;}
  acknowledge(id){this.#state.outbox=this.#state.outbox.filter(x=>x.id!==id);}
  changed(event){this.hub.emit(this.#state.manifest.tenant_id,event);}
  #open(identity,custom,surface) {
    return decide('plane.open',{identity,custom:own(custom,identity?.role),surface,m:{tenant_id:this.#state.manifest.tenant_id}});
  }
  subscribe(identity,custom,receive) {
    const p=this.#open(identity,custom,'web');
    return this.hub.subscribe(p.tenant_id,receive,({resource,key,admins})=>
      decide('plane.notifies',{p,m:this.#state.manifest,event:{key,admins,resource:row(resource)}}));
  }
  provision(next) {
    const s=this.#state;
    const {activation,advance}=decide('plane.provision',{m:s.manifest,next});
    s.manifest=structuredClone(next);
    s.activation=activation;
    if(advance) {
      const {from,to}=advance;
      const move=key=>key.endsWith(from)?key.slice(0,-from.length)+to:key;
      s.conversations=Object.fromEntries(Object.entries(s.conversations).map(([key,value])=>[move(key),value]));
      for(const pin of s.pins) pin.key=move(pin.key);
    }
    s.pending=[];
    s.dismissed=[];
    this.changed();
  }
  ingest(input) {
    const s=this.#state;
    const outcomes=input?.recent_outcomes;
    const bot=decide('plane.ingest',{input,m:s.manifest,id:uuid(),heartbeat:time(input?.last_heartbeat_at),
      times:Array.isArray(outcomes)?outcomes.map(o=>time(o?.timestamp)):undefined});
    s.bots=[...s.bots.filter(x=>x.bot_id!==bot.bot_id),bot];
    this.changed({resource:bot});
  }
  /** @param {{surface:string, locale?:string, custom?:object, adapter?:boolean, core?:Function, navigation?:object}} options */
  session(identity,options) {
    const {surface,locale='en',custom={},adapter=false,core,navigation}=options||{};
    const s=this.#state;
    const p=this.#open(identity,custom,surface);
    const {key,modules,tools}=decide('plane.session',{p,m:s.manifest});
    const t=locale==='es'?require('./locales/es.json'):require('./locales/en.json');
    const ask=(op,facts)=>decide('plane.'+op,{p,m:s.manifest,key,surface,...facts});
    const find=(kind,id)=>typeof id==='string'?
      (kind==='bot'?s.bots:kind==='standard'?s.standards:[]).find(r=>idOf(r)===id&&!r.archived):undefined;
    const facts=()=>{
      const now=this.now();
      return {now,at:new Date(now).toISOString(),ids:[uuid(),uuid(),uuid(),uuid()]};
    };
    // Score the rows in batches. Hidden rows come back as 0 and are dropped here.
    const board=(list,totals={})=>{
      const rows=new Map(),issues=[];
      for(const batch of batches(list.filter(r=>!r.archived).flatMap(r=>[...boardRows(r)]))) {
        const result=ask('board',{rows:batch,totals,now:this.now()});
        totals=result.totals;
        for(const [i,shown] of result.rows.entries()) if(shown) {
          const id=idOf(batch[i]);
          const drift=[...rows.get(id)?.drift||[],...shown.drift||[]];
          rows.set(id,{...shown,drift:shown.drift&&drift});
          issues.push(...shown.issues);
        }
      }
      const byId=new Map(list.map(r=>[idOf(r),r]));
      return {totals,issues,rows:[...rows].map(([id,shown])=>{
        const r=structuredClone(byId.get(id));
        if(shown.drift) r.drift=shown.enabled?r.drift.map((d,i)=>Object.assign(d,shown.drift[i]||{})):[];
        return r;
      })};
    };
    const attention=(bots=board(s.bots),standards=board(s.standards))=>{
      const pins=s.pins.filter(x=>x.key===key);
      const issues=[...bots.issues,...standards.issues];
      const open=[],ranked=[[],[],[]];
      let start=0;
      for(const batch of batches(pins.map(x=>row(find(x.kind,x.resource_id))??null))) {
        open.push(...ask('pins',{pins:batch}).map(i=>pins[start+i]));
        start+=batch.length;
      }
      const sources=[...new Set(open.map(x=>x.source).filter(x=>typeof x==='string'))];
      start=0;
      for(const batch of batches(issues.map(({id,rank})=>sources.length?{id,rank}:{rank}),1000)) {
        for(const [i,found] of ask('attention',{sources,issues:batch}).entries())
          ranked[i].push(...found.map(n=>issues[start+n]));
        start+=batch.length;
      }
      return [...open.map(({key:_key,command:_command,...item})=>item),...ranked.flat()];
    };
    const home=()=>{
      const bots=board(s.bots),standards=board(s.standards);
      const {history,...rest}=ask('home',{totals:standards.totals,activation:s.activation,dismissed:s.dismissed.includes(key),
        warnings:p.account?usage(s.manifest,s.ledger,this.now()).warnings:[]});
      return {me:p,modules,attention:attention(bots,standards),bots:bots.rows,standards:standards.rows,...rest,
        history:history?s.conversations[key]?.slice(-history)||[]:[]};
    };
    const pinned=pin=>{
      s.pins.push({...pin,key});
      this.changed({key});
      return {id:pin.id,parked:pin.parked};
    };
    const save=(plan,before,after)=>{
      const {entry,outbox,revision,unpin}=plan;
      const list=kindOf(after||before)==='bot'?s.bots:s.standards;
      if(after) after.revision=revision;
      if(!before) list.push(after);
      else if(!after) list.splice(list.indexOf(before),1);
      else list[list.indexOf(before)]=after;
      s.audit.push(structuredClone({...entry,before,after}));
      if(outbox) s.outbox.push({...outbox,revision:after?.revision});
      if(unpin) s.pins=s.pins.filter(x=>Object.entries(unpin).some(([name,value])=>x[name]!==value));
      this.changed({resource:after||before});
      return {result:after,audit_id:entry.id,undo:plan.undo?entry.id:undefined};
    };
    const challenge=({pending,restore},r)=>{
      if(restore!==undefined) pending.confirmation.impact.restore=structuredClone(r.history[restore]);
      s.pending=s.pending.filter(x=>x.expires>this.now());
      s.pending.push({...pending,key});
      return {confirmation:pending.confirmation};
    };
    const execute=(command,consent,approval_id)=>{
      const r=find(command.kind,command.id);
      const c=command;
      const input={c,r:slim(r),adapter,locale,approval_id,...facts(),
        consent:consent&&{revision:consent.revision},observed:time(c.input?.observed_at),expires:time(c.input?.expires_at)};
      let plan=ask('command',input);
      if(plan.do==='match') plan=ask('command',{...input,matches:matches(plan.patterns)});
      if(plan.do==='pin') return {...pinned(plan.pin),text:t[plan.say]};
      if(plan.do==='confirm') return challenge(plan,r);
      return save(plan,plan.create?null:r,apply(plan.create||r,plan.change));
    };
    const undo=id=>{
      const e=s.audit.find(x=>x.id===id);
      const kind=e?.after&&kindOf(e.after);
      const rid=e?.after&&idOf(e.after);
      const r=find(kind,rid);
      const plan=ask('undo',{c:{kind,id:rid},r:row(r),unchanged:JSON.stringify(r)===JSON.stringify(e?.after),...facts(),
        e:e&&{id:e.id,actor:e.actor,tier:e.tier,action:e.action,after:row(e.after)}});
      const next=structuredClone(e.before);
      if(next&&plan.restore==='history') next.history=structuredClone(r.history);
      return save(plan,r,next);
    };
    const desk=(id,standard_id)=>pinned(ask('desk',standard_id?
      {standard:true,r:slim(find('standard',standard_id)),...facts()}:{item:attention().find(x=>x.id===id),...facts()}));
    const turn=async input=>{
      const open=ask('turn',{models:models(input,this.gateway.model??''),prompt:input.prompt,modules});
      const {limits}=open;
      const h=structuredClone(home());
      if(open.do==='say') return {text:t[open.say]};
      const warned=usage(s.manifest,s.ledger,this.now()).warnings.length;
      const {prefix,context}=ask('context',{modules,tools,attention:h.attention.slice(0,limits.attention),
        history:h.history.slice(-limits.history).map(({prompt,text})=>({prompt,text}))});
      const briefs=rows=>[...batches(rows)].flatMap(batch=>ask('briefs',{rows:batch}));
      context.bots=briefs(h.bots.slice(0,limits.bots).map(b=>({...b,recent_outcomes:b.recent_outcomes.slice(-limits.outcomes)})));
      context.standards=briefs(h.standards.slice(0,limits.standards).map(({standard_id,product,scope,live,drift,draft})=>({standard_id,
        product,scope,live:live&&{name:live.name,version:live.version},drift:drift.slice(0,limits.drift),
        draft:draft&&{name:draft.name,change_summary:draft.change_summary}})));
      const answer=await this.gateway.run(s.manifest,{kind:'conversation',prompt:input.prompt,locale,surface,
        voice:input.voice===true,prefix,context});
      if(usage(s.manifest,s.ledger,this.now()).warnings.length>warned) this.changed({admins:true});
      const {tool,text}=answer;
      const shown=tool&&(tool.kind==='bot'?h.bots:h.standards).find(r=>idOf(r)===tool.id);
      const current=tool&&find(tool.kind,tool.id);
      const plan=ask('reply',{answer:{error:answer.error,text,tool:tool&&(typeof tool==='object'?
        {kind:tool.kind,action:tool.action,review:tool.review}:true)},modules,tools,
        shown:shown&&{revision:shown.revision},current:current&&{revision:current.revision}});
      if(plan.do==='answer') return answer;
      if(plan.do==='say') return {text:t[plan.say]};
      let result={};
      if(plan.do==='desk') result=desk(tool.id);
      if(plan.do==='execute')
        result=execute({kind:tool.kind,id:tool.id,action:tool.action,input:tool.input||{},chief:true});
      if(plan.review&&result.result) desk(null,result.result.standard_id);
      (s.conversations[key]||=[]).push({prompt:input.prompt,text:result.text||text,undo:result.undo,surface,at:this.now()});
      this.changed({key});
      return {text,...result};
    };
    const remediation=(id,target,consent)=>ask('remediation',{r:slim(find('standard',id)),target,
      consent:consent&&{revision:consent.revision,chief:consent.command.chief}});
    const confirm=async input=>{
      const index=s.pending.findIndex(x=>x.key===key&&x.confirmation.id===input.id);
      const item=s.pending[index];
      const plan=ask('consume',{spoken:input.spoken,now:this.now(),item:item&&{expires:item.expires,surface:item.surface,
        kind:item.command.kind,action:item.command.action}});
      s.pending.splice(index,1);
      const {command}=item;
      if(plan.remediate) {
        const build=()=>remediation(command.id,command.input.target_id,item);
        const approval=await trust.gate(core,build,item.approval_id);
        build();
        if(approval) decide('trust.pending',{approval,...execute(command,undefined,approval.id)});
      }
      return execute(command,item);
    };
    const resolve=(id,input)=>{
      const pin=s.pins.find(x=>x.key===key&&x.id===id);
      const plan=ask('resolve',{input:{action:input.action},item:attention().find(x=>x.id===id),
        pin:pin&&{parked:pin.parked,revision:pin.revision},r:pin&&slim(find(pin.kind,pin.resource_id))});
      return execute(plan.do==='parked'?pin.command:{kind:plan.kind,id:plan.id,action:plan.action,input:plan.input??input});
    };
    const audit=()=>{
      const entries=[];
      let start=0;
      for(const batch of batches(s.audit.map(e=>({...row(e.after||e.before),owner:e.tenant_id})))) {
        entries.push(...ask('visible',{rows:batch}).map(i=>s.audit[start+i]));
        start+=batch.length;
      }
      return entries;
    };
    const route=async(method,path,body={})=>{
      const input=structuredClone(body);
      const plan=ask('route',{method,path,input});
      switch(plan.do) {
        case 'trust':return trust.route(core,p,surface,method,path.slice('/trust'.length),input,remediation);
        case 'home':return home();
        case 'me':return p;
        case 'capabilities':{
          const block=await trust.available(core,p).catch(()=>null);
          return {...modules,tools,model_id:catalog().model,...(block?{trust_guardrails:block}:{})};
        }
        case 'entitlements':{
          const limits=decide('entitlements.limits',{plan:navigation?.plan,package_tier:s.manifest.package_tier});
          return {...modules,package_tier:s.manifest.package_tier,plan:limits.plan??s.manifest.package_tier,
            upgrade_url:navigation?.renewUrl,permanent:limits.permanent,billed_separately:limits.billed_separately,
            ...(limits.max_users===undefined?{}:{limits:{max_users:limits.max_users,
              max_active_projects:limits.max_active_projects,max_workers:limits.max_workers}}),
            api_version:'1',switcher:switcher(p,navigation)};
        }
        case 'bots':return board(s.bots).rows;
        case 'standards':return board(s.standards).rows;
        case 'attention':return attention();
        case 'audit':return audit();
        case 'turn':return turn(input);
        case 'confirm':return confirm(input);
        case 'undo':return undo(input.id);
        case 'unpin':{
          const index=s.pins.findIndex(x=>x.key===key&&x.id===input.id);
          const pin=s.pins[index];
          ask('unpin',{r:pin&&row(find(pin.kind,pin.resource_id))});
          s.pins.splice(index,1);
          this.changed({key});
          return {};
        }
        case 'desk':return desk(input.id,input.standard_id);
        case 'dismiss':
          if(!s.dismissed.includes(key)) s.dismissed.push(key);
          this.changed({key});
          return {};
        case 'resolve':return resolve(plan.id,input);
        case 'execute':return execute({kind:plan.kind,id:plan.id,action:plan.action,input:plan.input??input});
        default:refuse(503);
      }
    };
    return async(...args)=>structuredClone(await route(...args));
  }
}
module.exports={ControlPlane,get surfaces(){return catalog().surfaces;}};
// Node finds named exports by reading the source and skips getters, so list them here.
0&&(module.exports={ControlPlane,surfaces});
