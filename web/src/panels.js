'use strict';
// Shared progressive disclosure controls for both browser and sandboxed desktop.
// Buttons, status strips and toasts come from window.BlastoUI. explain turns any failure into a localized Error.
globalThis.createPanels = function createPanels(root,call,refresh,getHome,translate,openTrust,
  {explain,mayLeave=()=>true,onSection=()=>{}}) {
  const t=translate;
  const can=permission=>getHome().me.permissions.includes(permission);
  // Draws the panel to return to after an action, from the latest home.
  let view=null;
  function el(tag,text,attrs={}) {
    const node=Object.assign(document.createElement(tag),attrs);
    if(text!=null) node.textContent=text;
    return node;
  }
  const btn=(key,action,kind='secondary')=>el('button',t(key),{type:'button',className:'btn btn-'+kind,onclick:action});
  const group=(...nodes)=>{
    const box=el('div',null,{className:'action-group'});
    box.append(...nodes);
    return box;
  };
  const raw=data=>el('pre',JSON.stringify(data,null,2));
  const strip=state=>BlastoUI.statusStrip.create(null,state);
  const label=(key,field)=>{
    const l=el('label',t(key));l.append(field);return l;
  };
  function details(key,...nodes) {
    const box=el('details');
    box.append(el('summary',t(key)),...nodes);
    return box;
  }
  function panel(title,...nodes) {
    openTrust?.(null);
    root.hidden=false;
    root.replaceChildren(btn('close',()=>{if(mayLeave()) close();},'ghost'),el('h2',title),...nodes);
    root.scrollTop=0;
    root.querySelector('button')?.focus();
  }
  function show(name,redraw) {
    view=redraw;
    onSection(name);
  }
  function close(){root.hidden=true;root.replaceChildren();show(null,null);}
  function help(documentText) {
    show('help',null);
    const blocks=documentText.trim().split(/\r?\n\r?\n/);
    panel(t('help'),...blocks.map(block=>block.startsWith('## ')?el('h3',block.slice(3)):el('p',block)));
  }
  /** A button for async work. work returns {label,show} to name the result and draw what follows it. */
  function task(key,work,{kind='secondary',pending,form}={}) {
    const button=btn(key,()=>{
      let next;
      const opts={pendingLabel:pending&&t(pending),onSuccess:()=>next?.show?.(),
        onError:()=>{if(form) BlastoUI.setFormDirty(form,'error');}};
      BlastoUI.runAction(button,async()=>{
        if(form) BlastoUI.setFormDirty(form,'saving');
        try{next=await work();}catch(error){throw explain(error);}
        if(form) BlastoUI.setFormDirty(form,'clean');
        if(next?.label) opts.successLabel=t(next.label);
      },opts);
    },kind);
    return button;
  }
  // Sends one action. input can be a function, so a form is read when the button is used.
  async function send(path,input={},method='POST',force=false) {
    let reply;
    try{
      reply=await call(method,path,typeof input==='function'?input():input);
    }catch(error){
      const {api_version,code,approval,confirmation}=error||{};
      if(api_version==='v1'&&code==='approval_required'&&approval&&confirmation&&openTrust&&getHome()?.trust)
        return {label:'approval_required',show:()=>openTrust({approval,confirm:()=>run('/confirm',{id:confirmation.id})})};
      throw error;
    }
    if(reply.confirmation) return {label:'review',show:()=>review(reply.confirmation)};
    return {label:'saved',show:()=>finish(reply,()=>act('retry',path,input,{method}),force)};
  }
  const act=(key,path,input,opts={})=>task(key,()=>send(path,input,opts.method),opts);
  /** For callers with their own button. Rejects with a localized Error. */
  async function run(path,input,method) {
    try{
      const next=await send(path,input,method,path==='/confirm');
      await next.show();
    }catch(error){throw explain(error);}
  }
  function review({id,scope,impact}) {
    const back=view;
    const risky=['archive','rollback','reject'].includes(impact.action);
    panel(t('review'),el('h3',t(impact.action)),raw(scope),raw(impact),
      group(act('confirm','/confirm',{id},{kind:risky?'danger-confirm':'primary'}),
        btn('cancel',()=>back?back():close())));
  }
  async function finish(reply,retry,force) {
    // An answer does not depend on the home, so it shows while the home loads.
    const loaded=refresh();
    if(!reply.text) await loaded;
    // The session ended or changed, which closed this drawer.
    if(!getHome()) return;
    if(reply.text) {
      show('chief',null);
      panel(t('chief'),el('p',reply.text,{className:'reply'}));
    } else if(root.hidden&&!force) {
      BlastoUI.toast(t('saved'),{kind:'success'});
      return;
    } else {
      if(view) view();
      else panel(t('saved'));
      root.querySelector('h2').after(strip({kind:'success',label:t('saved'),timestamp:new Date()}));
    }
    const next=[];
    if(reply.undo) next.push(act('undo','/undo',{id:reply.undo}));
    if(reply.retry) next.push(retry());
    if(next.length) (root.querySelector('.status-strip,.reply')).after(group(...next));
  }
  function audit(id) {
    return task('audit',async()=>{
      const entries=await call('GET','/audit');
      return {show:()=>panel(t('audit'),btn('cancel',()=>view?view():close()),
        raw(entries.filter(e=>[e.before,e.after].some(r=>r&&(r.standard_id||r.bot_id)===id))))};
    },{pending:'loading'});
  }
  const botKinds={active:'info',idle:'neutral',paused:'neutral',blocked:'danger',error:'danger',needs_approval:'warning'};
  function bot(b) {
    show('bots',()=>{
      const next=getHome().bots.find(x=>x.bot_id===b.bot_id);
      if(next) bot(next);
      else roster();
    });
    const note=el('textarea',null,{rows:3});
    panel(b.display_name,el('span',t(b.status),{className:'pill pill-'+(botKinds[b.status]||'neutral')}),
      el('p',b.current_objective),el('p',b.blocker_summary),el('p',t('needs_approval')+' · '+b.pending_approvals));
    if(can('bots:approve')||can('bots:direct')) root.append(label('note',note));
    const actions=group();
    const add=(action,opts)=>actions.append(act(action,'/bots/'+b.bot_id+'/action',()=>({action,note:note.value}),opts));
    if(can('bots:approve')&&(b.pending_approvals||b.status==='needs_approval')){
      add('approve',{kind:'primary'});add('reject',{kind:'danger'});
    }
    if(can('bots:direct')){
      add('direct',{pending:'sending'});add('redirect',{pending:'sending'});
      if(['blocked','error'].includes(b.status)) add('resolve');
    }
    if(can('bots:pause')) add(...(b.status==='paused'?['resume',{pending:'resuming'}]:['pause',{pending:'pausing'}]));
    root.append(actions,details('inspect',raw(b.recent_outcomes),...(can('audit:read')?[audit(b.bot_id)]:[])));
  }
  async function batch(pending,action) {
    const checks=[];
    for(const b of pending) {
      const result=await call('POST','/bots/'+b.bot_id+'/action',{action});
      if(result.confirmation?.tier!==2) throw Error();
      checks.push(result.confirmation);
    }
    return {label:'review',show(){
      const total=checks.length;
      const progress=strip({kind:'queued',label:t('pending'),progress:{value:0,max:total},summary:'0 / '+total});
      const left=el('p');
      panel(t('review')+' · '+t(action),progress);
      for(const check of checks) root.append(el('h3',check.impact.name),raw(check.scope),raw(check.impact));
      const confirm=task('confirm',async()=>{
        try{
          while(checks.length){
            await call('POST','/confirm',{id:checks[0].id});
            checks.shift();
            const value=total-checks.length;
            BlastoUI.statusStrip.update(progress,{kind:'info',progress:{value,max:total},summary:value+' / '+total});
          }
        }catch(error){
          BlastoUI.statusStrip.update(progress,{kind:'danger',label:t('error')});
          left.textContent=t('remaining')+' · '+checks.map(x=>x.impact.name).join(', ');
          await refresh();
          throw error;
        }
        return {label:'saved',show:()=>finish({})};
      },{kind:action==='reject'?'danger-confirm':'primary'});
      root.append(left,group(confirm,btn('cancel',roster)));
    }};
  }
  function roster(){
    show('bots',roster);
    const bots=getHome().bots;
    panel(t('bots'),...bots.map(b=>btn(b.display_name+' · '+t(b.status),()=>bot(b),'secondary item')));
    const pending=bots.filter(b=>b.status==='needs_approval'||b.pending_approvals);
    if(can('bots:approve')&&pending.length>1){
      const selected=new Set();
      const reviews=[['approve','primary'],['reject','danger']].map(([action,kind])=>
        task(action,()=>batch([...selected],action),{kind,pending:'checking'}));
      const hint=el('small',t('selectFirst'));
      const update=()=>{
        hint.hidden=selected.size>0;
        for(const button of reviews) button.disabled=!selected.size;
      };
      const rows=pending.map(b=>{
        const field=el('input',null,{type:'checkbox'});
        field.onchange=()=>{
          if(field.checked) selected.add(b);
          else selected.delete(b);
          update();
        };
        return label(b.display_name,field);
      });
      update();
      root.append(details('batch',...rows,hint,group(...reviews)));
    }
  }
  function select(options,value) {
    const field=el('select');
    for(const v of options) field.append(el('option',t(v),{value:v,selected:v===value}));
    return field;
  }
  function coerce(text) {
    const value=String(text??'').trim();
    if(value==='true') return true;
    if(value==='false') return false;
    if(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value);
    return value;
  }
  function formatValue(value) {
    if(Array.isArray(value)) return value.join(', ');
    if(value===undefined||value===null) return '';
    return String(value);
  }
  function parseValue(op,text,original) {
    if(op==='in'||op==='not_in') {
      if(original&&Array.isArray(original.value)&&formatValue(original.value)===String(text??'').trim()) return original.value;
      return String(text).split(',').map(part=>part.trim()).filter(Boolean).map((part,i)=>{
        const prior=Array.isArray(original?.value)?original.value[i]:undefined;
        if(typeof prior==='string') return part;
        if(typeof prior==='number'){const n=Number(part);return Number.isFinite(n)?n:part;}
        if(typeof prior==='boolean') return part==='true';
        return coerce(part);
      });
    }
    if(op==='range') {
      if(original&&Array.isArray(original.value)&&formatValue(original.value)===String(text??'').trim()) return original.value;
      const parts=String(text).split(/\s*(?:,|to)\s*/i);
      return [Number(parts[0]),Number(parts[1])];
    }
    if(original&&formatValue(original.value)===String(text??'').trim()&&original.op===op) return original.value;
    if(typeof original?.value==='string') return String(text??'').trim();
    if(typeof original?.value==='number'){const n=Number(String(text??'').trim());return Number.isFinite(n)?n:String(text??'').trim();}
    if(typeof original?.value==='boolean') return String(text??'').trim()==='true';
    return coerce(text);
  }
  function leaf(node) {
    return !!node&&typeof node==='object'&&typeof node.field==='string'&&!!node.op;
  }
  function plain(node) {
    if(!node||typeof node!=='object') return true;
    if(leaf(node)) return true;
    if(node.not||node.field) return false;
    const group=Array.isArray(node.all)?node.all:Array.isArray(node.any)?node.any:null;
    return !!group&&group.length>0&&group.every(leaf);
  }
  function sentence(schema,node={}) {
    const original=leaf(node)?node:null;
    const box=el('div',null,{className:'rule-sentence'});
    const field=el('input',null,{value:node.field||''});
    const op=el('select');
    for(const value of schema.operators) op.append(el('option',t('op_'+value),{value,selected:value===(node.op||'eq')}));
    const value=el('input',null,{value:formatValue(node.value??'')});
    const present=el('select');
    present.append(el('option',t('op_exists'),{value:'true',selected:node.value!==false}),
      el('option',t('absent'),{value:'false',selected:node.value===false}));
    const sync=()=>{
      const exists=op.value==='exists';
      value.hidden=exists;
      present.hidden=!exists;
    };
    op.onchange=sync;
    sync();
    box.append(el('span',t('when')),label('field',field),op,label('value',value),label('value',present));
    return {box,read:()=>{
      const next={field:field.value.trim(),op:op.value};
      if(op.value==='exists'){
        const wanted=present.value==='false'?false:true;
        if(original&&original.field===next.field&&original.op==='exists'&&(original.value===false)===(wanted===false))
          return original;
        return {...next,value:wanted};
      }
      if(original&&original.field===next.field&&original.op===next.op&&formatValue(original.value)===value.value)
        return original;
      return {...next,value:parseValue(op.value,value.value,original&&original.op===next.op?original:null)};
    }};
  }
  function condition(schema,node={}) {
    const box=el('fieldset');
    box.append(el('legend',t('conditions')));
    if(node&&Object.keys(node).length&&!plain(node)){
      box.append(el('p',t('keptRules')));
      return {box,read:()=>node};
    }
    const rows=[];
    const mode=el('select');
    mode.append(el('option',t('matchAll'),{value:'all',selected:!node.any}),el('option',t('matchAny'),{value:'any',selected:!!node.any}));
    const body=el('div');
    box.append(label('match',mode),body);
    function add(child={}) {
      const item=sentence(schema,child);
      rows.push(item);
      body.append(item.box);
      item.box.append(btn('remove',()=>{
        rows.splice(rows.indexOf(item),1);
        item.box.remove();
      },'ghost'));
    }
    const start=leaf(node)?[node]:Array.isArray(node.all)?node.all:Array.isArray(node.any)?node.any:[];
    (start.length?start:[{}]).forEach(add);
    body.append(btn('add',()=>add({})));
    return {box,read:()=>{
      const items=rows.map(item=>item.read()).filter(item=>item.field);
      if(items.length===1) return items[0];
      return {[mode.value]:items.length?items:[{field:'',op:'eq',value:true}]};
    }};
  }
  function editor(product,row,example) {
    const {me,schema,presets}=getHome();
    const base=example||row?.draft||row?.live||{};
    const rule=base.rules_payload;
    const name=el('input',null,{value:base.name||''});
    const description=el('textarea',base.description);
    const severity=select(schema.severity,base.severity||'warn');
    const mode=select(schema.enforcement_mode,base.enforcement_mode||'warn');
    const assignments={store:me.store_ids,team:me.team_ids};
    const allowed=Object.keys(assignments).filter(type=>assignments[type].length);
    const offered=['global','store','team'];
    const choices=allowed.length?allowed.filter(type=>offered.includes(type)):offered;
    const current=row?.scope.type;
    const scope=select(current&&!choices.includes(current)?[current,...choices]:choices,current);
    const defaults=()=>assignments[scope.value]||[];
    const targets=el('input',null,{value:(row?.scope.ids||defaults()).join(',')});
    scope.onchange=()=>{targets.value=defaults().join(',');};
    scope.disabled=targets.disabled=!!row;
    targets.hidden=scope.value==='global';
    scope.addEventListener('change',()=>{targets.hidden=scope.value==='global';});
    const builder=condition(schema,rule);
    show(product,row?()=>latest(row):()=>standards(product));
    panel(t(product)+' · '+t(row?'edit':'create'));
    if(!row) root.append(group(...presets.filter(e=>e.product===product).map(ex=>
      btn(t('preset')+' · '+ex.name,()=>{if(mayLeave()) editor(product,null,ex);}))));
    const form=el('form',null,{className:'editor'});
    const save=act(row?'edit':'create','/standards'+(row?'/'+row.standard_id:''),()=>({
      name:name.value,description:description.value,product,severity:severity.value,enforcement_mode:mode.value,
      rules_payload:builder.read(),
      scope:{type:scope.value,ids:targets.value.split(',').map(x=>x.trim()).filter(Boolean)}
    }),{method:row?'PATCH':'POST',kind:'primary',pending:'ui_saving',form});
    // Enter in a field saves too, through the same button.
    const start=save.onclick;
    save.onclick=null;
    save.type='submit';
    form.onsubmit=e=>{e.preventDefault();start();};
    const footer=el('div',null,{className:'form-actions'});
    footer.append(save);
    form.append(label('name',name),label('description',description),label('severity',severity),
      label('mode',mode),label('scope',scope),label('targets',targets),builder.box,footer);
    const edited=()=>BlastoUI.setFormDirty(form,'dirty');
    form.addEventListener('input',edited);
    form.addEventListener('change',edited);
    form.addEventListener('click',e=>{if(e.target.closest('fieldset button')) edited();});
    root.append(form);
  }
  function latest(row) {
    const next=getHome().standards.find(x=>x.standard_id===row.standard_id);
    if(next) rule(next);
    else standards(row.product);
  }
  function rule(r) {
    const path='/standards/'+r.standard_id+'/';
    show(r.product,()=>latest(r));
    panel((r.draft||r.live).name,el('p',t(r.product)+' · '+t(r.scope.type)+' '+r.scope.ids.join(', ')),
      el('p',r.live?.version||t('draft')),el('p',(r.draft||r.live).description));
    if(r.draft) root.append(el('p',r.draft.change_summary));
    const actions=group();
    if(can('standards:publish')&&r.draft) actions.append(act('publish',path+'publish',{},{kind:'primary'}));
    if(can('standards:author')) actions.append(btn('edit',()=>editor(r.product,r)));
    if(can('standards:publish'))
      actions.append(act(r.enabled?'disable':'enable',path+'toggle',{enabled:!r.enabled}),
        act('archive',path+'archive',{},{kind:'danger'}));
    if(can('standards:rollback')&&r.history.filter(v=>v.state==='published').length>1)
      actions.append(act('rollback',path+'rollback',{},{kind:'danger'}));
    root.append(actions);
    for(const d of r.drift){
      const {target_id}=d;
      root.append(el('h3',target_id+' · '+t(d.status)),raw(d.fields));
      if(can('standards:remediate')) {
        const fixes=group();
        fixes.append(act('remediate',path+'remediate',{target_id}));
        root.append(fixes);
      }
      if(can('standards:exception')){
        const reason=el('input'),expiry=el('input',null,{type:'datetime-local'});
        root.append(details('exceptions',label('reason',reason),label('expiry',expiry),
          act('exceptions',path+'exceptions',()=>({reason:reason.value,expires_at:expiry.value?
            new Date(expiry.value).toISOString():'',target_id}))));
      }
    }
    root.append(details('changes',raw(r.history),raw(r.exceptions),...(can('audit:read')?[audit(r.standard_id)]:[])));
  }
  function standards(product) {
    const h=getHome();
    show(product,()=>standards(product));
    panel(t(product)+' · '+t('standards'));
    for(const [key,n] of Object.entries(h.summary[product]))
      root.append(el('p',t(key)+' · '+(n??'-')+(key==='compliant'&&n!==null?'%':'')));
    if(can('standards:author')) root.append(group(btn('create',()=>editor(product),'primary')));
    for(const r of h.standards.filter(x=>x.product===product))
      root.append(btn((r.draft||r.live).name+' · '+(r.live?.version||t('draft')),()=>rule(r),'secondary item'));
  }
  function item(i) {
    const h=getHome();
    if(i.parked) {
      show(null,null);
      panel(t('parked'),el('p',i.title));
      if(can('attention:act')) root.append(group(act('review','/attention/'+i.id+'/resolve',{},{kind:'primary'})));
    } else if(i.bot_id) bot(h.bots.find(b=>b.bot_id===i.bot_id));
    else rule(h.standards.find(r=>r.standard_id===i.standard_id));
    if(i.rank===0) root.append(group(act('dismiss','/handoff/dismiss',{id:i.id})));
  }
  function history(){
    show('history',history);
    panel(t('history'),...getHome().history.flatMap(x=>[el('strong',x.prompt),el('p',x.text),
      ...(x.undo?[group(act('undo','/undo',{id:x.undo}))]:[])]));
  }
  function voice(locale) {
    const alert=error=>BlastoUI.toast(explain(error).message,{kind:'error'});
    const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Speech) return alert();
    const recognition=new Speech();
    const note=BlastoUI.toast(t('listening'),{durationMs:0});
    recognition.lang=locale;
    recognition.onresult=async e=>{
      note.dismiss();
      const sending=BlastoUI.toast(t('sending'),{durationMs:0});
      try{await run('/chief-of-staff/turn',{voice:true,prompt:e.results[0][0].transcript});}
      catch(error){alert(error);}
      sending.dismiss();
    };
    recognition.onerror=()=>alert();
    recognition.onend=()=>note.dismiss();
    recognition.start();
  }
  return {run,item,standards,roster,history,help,voice,close,panel};
};
