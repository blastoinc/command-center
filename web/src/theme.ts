import {kit,type Theme,type Translate} from './ui'

type Request=(method:string,path:string,body?:unknown)=>Promise<any>
/** Keeps theme_preference in step with the Core profile. The kit already applied and cached each choice here. */
export function themeSync(request:Request,t:Translate){
  let user='',chosen:Theme|undefined
  let queue=Promise.resolve()
  function save(pref:Theme){
    chosen=pref
    const owner=user
    if(!owner)return
    // One write at a time, and only the latest choice, so an older reply can never win.
    queue=queue.then(async()=>{
      const current=()=>chosen===pref&&user===owner
      if(!current())return
      const synced=await request('PUT','/profile/theme',{theme_preference:pref}).then(r=>r.synced===true,()=>false)
      if(current())kit().toast(t(synced?'themeSaved':'themeLocal'),{kind:synced?'success':'info'})
    })
  }
  /** Call with the signed-in user, or an empty string after sign-out. The device keeps its last value. */
  async function signedIn(id:string){
    if(id===user)return
    user=id
    chosen=undefined
    if(!id)return
    const saved=await request('GET','/profile/theme').then(r=>r.theme_preference,()=>null)
    if(user===id&&!chosen&&['system','light','dark'].includes(saved))kit().setPreference(saved,{notify:false})
  }
  return {save,signedIn}
}
