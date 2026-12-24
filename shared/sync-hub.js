'use strict';
const {decide}=require('./blasto');
// Invalidate only. Sessions reauthorize and fetch their own projection.
const sse=data=>'data: '+JSON.stringify(data)+'\n\n';
const websocket=data=>JSON.stringify(data);
class SyncHub {
  #listeners=new Set();
  subscribe(tenant,receive,accept=()=>true) {
    const entry={tenant,receive,accept};
    this.#listeners.add(entry);
    return ()=>this.#listeners.delete(entry);
  }
  emit(tenant,event={}) {
    for(const entry of this.#listeners) if(entry.tenant===tenant) {
      try {if(entry.accept(event)) entry.receive({refresh:true});} catch {this.#listeners.delete(entry);}
    }
  }
}
const contextKey=(p,{revision})=>decide('access.context',{p,revision});
module.exports={SyncHub,sse,websocket,contextKey};
