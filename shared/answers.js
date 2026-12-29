'use strict';
// What a well-formed answer to each decision looks like. The bridge refuses anything else, so a
// broken or mismatched program can never read as permission. These are shapes only, never rules.
const isObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const object=isObject;
const any=()=>true;
const yes=x=>x===true;
const none=x=>x===null;
const flag=x=>typeof x==='boolean';
const text=x=>typeof x==='string';
const filled=x=>text(x)&&x!=='';
const amount=x=>Number.isFinite(x);
const count=x=>Number.isSafeInteger(x)&&x>=0;
const word=(...words)=>x=>words.includes(x);
const either=(...checks)=>x=>checks.some(check=>check(x));
const list=check=>x=>Array.isArray(x)&&x.every(check);
const record=check=>x=>isObject(x)&&Object.values(x).every(check);
const shape=(required,optional={})=>x=>isObject(x)&&
  Object.entries(required).every(([key,check])=>Object.hasOwn(x,key)&&check(x[key]))&&
  Object.entries(optional).every(([key,check])=>!Object.hasOwn(x,key)||check(x[key]));
/** An answer whose "do" picks the shape of the rest. */
const step=steps=>x=>isObject(x)&&text(x.do)&&Object.hasOwn(steps,x.do)&&steps[x.do](x);
const texts=list(text),counts=list(count),never=()=>false;

const reply=shape({status:x=>Number.isInteger(x)&&x>=200&&x<=599,body:object});
const refusal=x=>reply(x)&&x.status>=400;
const passed=either(none,refusal);
/** Settings answer with their values, or with the message of a startup error. */
/** What another service sent, or why the call failed. */
const fetched=check=>either(shape({data:check}),shape({error:filled}));
const setting=(required={})=>either(x=>shape(required)(x)&&!Object.hasOwn(x,'error'),shape({error:filled}));

const principal=shape({tenant_id:filled,user_id:filled,role:filled,store_ids:texts,team_ids:texts,permissions:texts,account:flag},
  {product_scopes:texts});
const names=shape({products:texts,standards:texts,bots:texts});
const patterns=record(shape({pattern:filled,text:either(none,text)}));
const command=shape({kind:filled},{id:text});
const pin=shape({id:filled,kind:filled,parked:flag,rank:count});
const change=shape({},{draft:object,release:shape({from:either(count,word('draft')),set:object}),set:object,unset:texts,
  replace:record(shape({by:filled,value:object})),push:record(object)});
const saved={revision:filled,undo:flag,entry:shape({id:filled,actor:filled,tenant_id:filled,tier:count,action:filled})};
const saving={outbox:shape({id:filled,kind:filled,action:filled}),unpin:shape({kind:filled}),create:object};
const usage=record(any);
const failed=shape({key:word('capacity','allowance','outage'),retry:flag},{usage});

const scope=word('user','global');
const app=word('core','vibe','bots','pulse');
const memoryEntry=shape({scope,id:filled,category:filled,content:filled,source_service:filled,source_ref:text,
  confidence:amount,pinned:flag,active:flag,updated_at:filled,version:count,clear_epoch:count,status:word('suggested','approved')},
  {required:flag,org_id:filled,updated_by:filled});
const memoryPlan={user:text,tenant:filled,actor:filled,admin:flag,service:flag,scope:word('user','global','all')};
const watermark=shape({clear_epoch:count,cleared_at:filled});
const syncMark=shape({at:filled,count,epoch:count});
const snapshot=x=>shape({source_service:filled,scope:word('user','global','all'),org_id:filled,revision:count})(x)&&
  (x.scope==='global'||shape({user_ref:filled,entries:list(memoryEntry),clear_epoch:count})(x))&&
  (x.scope==='user'||shape({global_entries:list(memoryEntry),global_clear_epoch:count})(x));
const memoryRows=list(shape({app,connected:flag,last_sync_at:either(none,filled),personal_count:count,global_count:count,
  personal_clear_epoch:count,global_clear_epoch:count,pending_clears:shape({personal:flag,global:flag})}));
const peerResults=list(shape({app,ok:flag,unsupported_scopes:texts}));
const draft={category:filled,content:filled,confidence:amount,pinned:flag};
const importItem=shape({...draft,index:count,candidate_id:filled,duplicate_of:either(none,filled),redactions:texts,
  status:word('new','duplicate','forgotten_before','secret_removed','dropped_secret'),selected:flag},{note:word('personal_copy')});
const importSkip=shape({index:count,status:word('dropped_secret','secret_removed'),selected:word(false)});
const memoryBase={ok:yes,scope:word('user','global','all'),service:filled,api_version:filled,can_edit_global:flag,
  capabilities:texts,revision:count,global_revision:count,clear_epoch:count,global_clear_epoch:count};
const memoryBody=shape(memoryBase,
  {entries:list(memoryEntry),entry:memoryEntry,global_entries:list(memoryEntry),auto_learn:flag,global_auto_learn:flag,
    cleared_at:either(none,filled),global_cleared_at:either(none,filled),peer_auth:record(flag),peer_tokens:never,
    peers:either(record(text),x=>memoryRows(x)&&x.length===4,peerResults),results:peerResults,
    multi_user:flag,has_global:flag,imported_count:count,skipped_count:count,dropped_secret:count,
    merged_count:count,cleared_count:count,acknowledged_count:count,unsupported_scopes:texts});
const answers={
  catalog:shape({context:list(filled),access:shape({permissions:texts,roles:record(texts)}),bots:shape({categories:texts,actions:record(filled)}),
    rules:record(texts),trust:shape({base:filled,flags:texts,routes:record(texts)}),surfaces:texts,model:filled,
    identity:shape({native_clients:list(filled),session_cookie:filled,state_cookie:filled,cooldown_cookie:filled,callback:filled,scope:filled,app:filled,
      body_limit:count,check_ms:count,ended_ms:count,timeout_ms:count})}),

  'memory.import.rules':either(refusal,shape({request:count,upload:count,paste:count,unpacked:count,files:count,
    maxItems:count,maxFacts:count,batch:count,patterns:shape(Object.fromEntries(
      'extension archive label candidate unsafe nested allowed json markdown frontMatter heading trim lines sentences user learning remember long'.split(' ').map(k=>[k,filled])))})),
  'memory.import.source':either(refusal,shape({format:filled,source:filled,decoder:word('archive','chatgpt','claude','array','lines','cursor')})),
  'memory.import.rows':shape({entries:list(shape({...draft,contact:flag},{scope})),skipped:count}),
  'memory.preview':either(refusal,shape({status:word(200),body:shape({...memoryBase,scope,preview_id:filled,expires_at:filled,
    format_detected:filled,source:filled,items:list(importItem),candidates:list(importItem),entries:list(shape(draft)),
    counts:shape({new:count,duplicate:count,forgotten_before:count,previously_forgotten:count,secret_removed:count,redacted:count,
      dropped_secret:count,skipped:count}),skipped:list(importSkip),dropped_secret:count},{peer_tokens:never})})),
  'memory.commit':either(refusal,shape({explicit:yes,submitted:count,dropped_secret:count,
    entries:list(shape({category:filled,content:filled,confidence:amount,source_service:word('command-center'),source_ref:filled},{pinned:yes}))})),
  'memory.expire':shape({remove:counts,next:text}),
  'memory.patterns':shape({pem:filled,secret:filled,contact:filled,card:filled,mask:filled}),
  'memory.card':flag,
  'memory.capacity':passed,
  'memory.change':either(refusal,shape({entries:list(memoryEntry),grows:shape({},{user:flag,global:flag})},{user:watermark,global:watermark,
    received:shape({app},{user:syncMark,global:syncMark}),auto_learn:flag,global_auto_learn:flag,peers:record(text),remove:texts,save:texts,merged_count:count})),
  'memory.audit':list(shape({id:filled,tenant_id:filled,actor:filled,role:filled,surface:filled,timestamp:filled,
    tier:count,action:filled,before:none,after:none,details:shape({entry_id:filled})})),
  'memory.outbound':x=>shape({requests:list(shape({app,url:filled},{pending:scope})),payload:object})(x)&&
    (x.requests.length===0||snapshot(x.payload)),
  'memory.ack':x=>shape({ok:flag,unsupported_scopes:texts},{user:syncMark,global:syncMark,merge:object,plan:shape({...memoryPlan,action:word('sync')})})(x)&&
    (!x.merge||!!x.plan),
  'memory.reply':either(refusal,shape({status:word(200),body:memoryBody}),
    shape({markdown:text,headers:shape({'Content-Type':filled,'Cache-Control':filled,'Content-Disposition':filled})})),
  'memory.hint':either(none,filled),
  'memory.open':either(refusal,x=>shape({action:word('list','sync-status','settings','read-settings','learn','preview','commit','approve',
    'delete','patch','pin','clear','export','push','sync'),id:text,apply:flag,send:flag,...memoryPlan})(x)&&
    (x.action!=='preview'||shape({key:filled,preview_id:filled,ttl:count})(x))&&
    (x.action!=='commit'||shape({key:filled,preview_id:text})(x))),
  'access.principal':principal,
  'access.core':x=>list(filled)(x)&&x.length>0,
  'access.can':flag,
  'access.context':filled,
  'access.admin':flag,
  'access.switcher':shape({current_app:filled,revision:count,
    entitled_apps:list(shape({id:filled,name:filled,web_url:filled,uri_scheme:either(none,filled)}))}),
  'access.rule':step({match:shape({patterns}),verdict:shape({ok:flag,fields:list(object)})}),

  'plane.manifest':yes,
  'plane.open':principal,
  'plane.session':shape({key:filled,modules:shape({included:yes,products:texts,standards:texts,bots:flag,chief:flag}),
    tools:shape({},{bot:texts,standard:texts})}),
  'plane.provision':shape({activation:names},{advance:shape({from:filled,to:filled})}),
  'plane.ingest':shape({tenant_id:filled,bot_id:filled,revision:filled}),
  'plane.visible':counts,
  'plane.notifies':flag,
  'plane.board':shape({rows:list(either(x=>x===0,shape({issues:list(shape({id:filled,rank:count}))},{enabled:flag,drift:list(any)}))),
    totals:record(counts)}),
  'plane.pins':counts,
  'plane.attention':x=>list(counts)(x)&&x.length===3,
  'plane.home':shape({activated:texts,warnings:counts,summary:record(object),history:count,presets:list(object)},{schema:object}),
  'plane.route':step({trust:any,home:any,me:any,capabilities:any,entitlements:any,bots:any,standards:any,attention:any,audit:any,
    turn:any,confirm:any,undo:any,unpin:any,desk:any,dismiss:any,resolve:shape({id:text}),execute:command}),
  'plane.resolve':step({parked:any,execute:shape({kind:filled,id:filled,action:filled})}),
  'plane.unpin':yes,
  'plane.desk':pin,
  'plane.consume':shape({remediate:flag}),
  'plane.command':step({match:shape({patterns}),pin:shape({say:filled,pin}),
    confirm:shape({pending:shape({confirmation:shape({id:filled,scope:object,impact:object,tier:count,spoken:flag}),
      command:shape({kind:filled,action:filled}),expires:amount,surface:filled})},{restore:count}),
    save:shape({...saved,change},saving)}),
  'plane.undo':step({save:shape({...saved,restore:word('history','all')},saving)}),
  'plane.remediation':shape({action:filled,surface:filled,risk_tier:filled,payload:object,usage:object}),
  'plane.turn':step({say:shape({say:filled}),
    ask:shape({limits:shape({attention:count,bots:count,standards:count,drift:count,outcomes:count,history:count})})}),
  'plane.briefs':list(object),
  'plane.context':shape({prefix:object,context:object}),
  'plane.reply':step({answer:any,text:any,desk:any,say:shape({say:filled}),execute:shape({review:flag})}),

  'gateway.pin':yes,
  'gateway.plan':shape({lane:word(1,2,3),spread:count,max_output_tokens:count,waits:counts,jitter:count,window:count,from_start:flag}),
  'gateway.lane':word(1,2,3),
  'gateway.admits':flag,
  'gateway.ledger':either(none,shape({month:filled,turns:count,warnings:counts,rpm:amount,tpm:amount,at:amount})),
  'gateway.attempt':step({fail:failed,retry:shape({usage}),send:shape({usage,remaining:x=>count(x)&&x>0})}),
  'gateway.settle':step({fail:failed,retry:shape({usage}),answer:shape({text,outcome:filled,tokens:record(count),
    usage:shape({tpm:amount,turns:count,warnings:counts})})}),

  'trust.discover':either(none,shape({api_version:filled,base:filled})),
  'trust.open':shape({feature:filled,pattern:filled,path:filled}),
  'trust.send':shape({path:filled,csv:flag},{preview:flag}),
  'trust.preview':yes,
  'trust.csv':flag,
  'trust.reply':yes,
  'trust.refuse':never,
  'trust.pending':never,
  'trust.gate':word('skip','evaluate','commit'),
  'trust.decision':word('approval','commit'),
  'trust.committed':yes,

  'identity.settings':shape({issuer:text,base:text,client:text,core:flag,browser:flag,bearer:flag}),
  'identity.issuer':yes,
  'identity.header':yes,
  'identity.discovery':yes,
  'identity.key':count,
  'identity.claims':yes,
  'identity.project':shape({identity:object,manifest:object,adminOperator:flag,adapter:flag}),
  'identity.lives':flag,
  'identity.session':shape({status:word(200),body:shape({authenticated:flag,sso_enabled:flag,sso_silent_check:flag,user:either(none,object)})}),
  'identity.outcome':refusal,
  'identity.refusal':refusal,
  'identity.browser':either(none,shape({location:filled})),
  'identity.cookie':shape({name:filled,attributes:x=>text(x)&&x.includes('; HttpOnly')&&x.includes('; SameSite=')}),
  'identity.authorize':shape({location:filled}),
  'identity.silent':either(none,shape({location:filled,cooldown:flag})),
  'identity.callback':passed,
  'identity.landed':passed,
  'identity.admitted':passed,
  'identity.challenge':passed,
  'identity.fields':passed,
  'identity.login':either(refusal,step({challenge:any,password:any})),
  'identity.signedin':shape({cookie:flag,body:object}),
  'identity.logout':reply,
  'identity.backchannel':reply,

  'license.plan':shape({checkin:filled,renewUrl:filled,tenant:text,offline:flag}),
  'license.terms':shape({products:list(any)}),
  'license.state':word('active','grace','suspended_unpaid'),
  'license.fresh':flag,
  'license.outage':either(word('read','previous'),shape({status:word(503),body:shape({error:word('license_unavailable')})})),
  'license.answer':shape({grant:flag},{renewUrl:text}),
  'license.suspended':shape({status:word(402),body:object}),

  'edge.local':shape({local:flag,secure:flag}),
  'edge.open':shape({mode:filled,preview:flag,preflight:flag},{headers:record(text)}),
  'edge.route':either(reply,word('auth','theme','session')),
  'edge.session':either(none,reply),
  'edge.surface':passed,
  'edge.forward':either(refusal,shape({headers:list(filled),session_only:flag,core_ai:flag,locale:filled})),
  'edge.core':list(filled),
  'edge.turn':shape({method:word('POST'),path:x=>filled(x)&&x.startsWith('/api/'),redirect:word('error'),authorization:word('Basic'),
    session_header:filled,content_type:filled,api_version:filled,task:filled}),
  'edge.failure':refusal,
  'edge.service':filled,
  'edge.storage':setting({use:word('bound','d1','local')}),
  'edge.native':setting({use:word('sqlite','postgres','mysql')}),
  'edge.mail':yes,
  'tenant.open':shape({force:flag,navigation:flag}),
  'tenant.state':either(refusal,shape({dirty:flag,provision:flag,audience:text})),
  'tenant.step':either(refusal,word('stream','entitlements','telemetry','call')),
  'tenant.export':either(none,record(text)),
  'tenant.alarm':x=>count(x)&&x>0,

  'adapter.hyperdrive':setting(),
  'adapter.database':setting({sslmode:filled,verify:flag}),
  'adapter.tenant':setting(),
  'adapter.objects':setting({use:word('s3','local')}),
  'adapter.bucket':setting(),
  'adapter.key':setting(),
  'adapter.smtp':setting({url:filled,relay:flag,starttls:flag}),
  'adapter.identity':setting(),
  'adapter.open':yes,
  'adapter.reply':step({send:any,unchanged:any}),
  'adapter.route':step({health:any,missing:any,api:shape({limit:count}),file:shape({path:filled,type:filled,cache:filled})}),

  // web/blasto/services.blasto answers these. It contacts another service itself.
  'mail.send':setting(),
  'admin.checkin':either(shape({status:count},{signed:filled}),shape({error:filled})),
  'license.open':either(shape({manifest:filled}),shape({error:filled})),
  'core.discovery':fetched(object),'core.keys':fetched(object),'core.revoke':fetched(none),'theme.read':fetched(any),'theme.save':fetched(any),
  'turnstile.check':fetched(any),'peer.send':fetched(any),
  'object.get':either(shape({state:word('missing','empty')}),shape({state:word('found'),file:filled}),shape({error:filled})),
  'object.put':setting(),'object.delete':setting(),
  'store.prepare':setting(),'store.stage':setting(),'store.save':setting(),'store.license':setting(),
  'store.open':either(shape({revision:count,license:either(none,text)}),shape({error:filled})),
  'store.tenants':either(list(shape({tenant:filled})),shape({error:filled})),
  'store.page':either(list(shape({part:count,value:text},{seq:count})),shape({error:filled}))
};

const json=value=>{try{return JSON.parse(value);}catch{return undefined;}};
/** The text commands: the two routers, the intake checks and the theme preference. */
const routes=word('missing','forbidden','public-health','health','session','start','callback','login','logout','backchannel',
  'intake','github','trust','confirm','tenant','memory');
const lines={
  'intake-request':x=>x==='forward'||refusal(json(x)),
  'intake-response':x=>x==='pass'||refusal(json(x))||
    shape({ok:yes,tenant_id:filled,license:shape({intake:flag,auto_pr:flag})})(json(x)),
  'github-request':x=>x==='forward'||refusal(json(x)),
  'github-response':x=>x==='pass'||refusal(json(x)),
  route:word('tenant','theme-read','theme-write','missing'),
  preference:x=>['"system"','"light"','"dark"','null'].includes(x),
  result:x=>shape({theme_preference:either(none,text),synced:flag})(json(x))
};
const expects=(op,answer)=>Object.hasOwn(answers,op)&&answers[op](answer);
const expectsLine=(op,line)=>(Object.hasOwn(lines,op)?lines[op]:routes)(line);
module.exports={expects,expectsLine,operations:Object.keys(answers)};
