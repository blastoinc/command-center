// Runs the program that contacts other services. Pass passwords, keys and bindings in env. The
// compiled host reads them there, and they never reach the program.
import program from '#blasto-services'
import bridge from '../../shared/blasto.js'
import {run} from '../generated/blasto/services/host.mjs'

/** One call by web/blasto/services.blasto. Throws a refusal, the message that it returns, or status 503
 * if the program stops or its answer does not have the shape in shared/answers.js. */
export async function call<T=any>(op:string,facts:unknown,env:object,file=''):Promise<T>{
  let output:string
  try{output=await run(program,[op,bridge.facts(facts) as string,file],env)}
  catch(error){throw new bridge.ProgramError(error)}
  // A file arrives alone as base64 text. Every other answer is a JSON envelope.
  if(op==='object.get'&&/^[A-Za-z0-9+/]+={0,2}\n?$/.test(output)) output=JSON.stringify({ok:{state:'found',file:output.trim()}})
  // So does a list of rows, which can be too long for the program to wrap.
  if(output.startsWith('[')) output=`{"ok":${output}}`
  const answer=bridge.read(op,output)
  if(answer.error) throw Error(answer.error)
  return answer as T
}
