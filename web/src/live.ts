// When the page reads its data again. The Worker pushes a signal for each change, so timers are only a fallback.
export const TICK=5000
const POLL=30000,QUIET=90000
/** A stream greets each connection with a signal. A home that is loading or this young needs no second read. */
const FRESH=2000

/** Runs work once after a pause. A hidden tab waits, then catches up as soon as someone returns to it. */
export function later(work:()=>void,ms:number){
  function run(){
    if(document.hidden)return
    stop()
    work()
  }
  const timer=setTimeout(run,ms)
  document.addEventListener('visibilitychange',run)
  function stop(){
    clearTimeout(timer)
    document.removeEventListener('visibilitychange',run)
  }
  return stop
}

/** Runs load for actions and for signals. Signals never overlap: those that arrive during a load share one more. */
export function freshness<T>(load:(early?:Promise<unknown>)=>Promise<T>){
  let running:Promise<T>|null=null,again=false,started=0,ended=0
  /** An action always reads at once, because a load that already runs may be older than the change. */
  function now(early?:Promise<unknown>){
    again=false
    started=Date.now()
    const run=running=load(early)
    const done=()=>{
      if(running!==run)return
      running=null
      ended=Date.now()
      if(again)void now()
    }
    run.then(done,done)
    return run
  }
  // A request that hangs must not stop updates for good.
  const busy=()=>running!==null&&Date.now()-started<POLL
  function signal(){
    if(busy())again=true
    else void now()
  }
  return {
    now,signal,
    greeting(){if(!busy()&&Date.now()-ended>=FRESH)signal()},
    /** Polls slowly while the stream is up and faster without it. Call every TICK. */
    tick(streaming:boolean){if(!document.hidden&&Date.now()-started>=(streaming?QUIET:POLL))signal()}
  }
}
