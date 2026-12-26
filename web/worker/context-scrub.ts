import {decide} from './blasto-runtime'

type Patterns={pem:string,secret:string,contact:string,card:string,mask:string}
function compile(){
  const {pem,secret,contact,card,mask}=decide<Patterns>('memory.patterns',{})
  return {pem:new RegExp(pem,'gi'),secret:new RegExp(secret,'gi'),contact:new RegExp(contact,'gi'),card:new RegExp(card,'gi'),mask}
}
let patterns:ReturnType<typeof compile>|undefined

// As with rule predicates, execute the program's regular expressions in the
// host. Send back only the length and Luhn checksum, never a card number.
function cardFacts(value:string) {
  const digits=value.replace(/\D/g,'').split('').reverse().map(Number)
  const sum=digits.reduce((total,n,i)=>total+(i%2===0?n:2*n-(n>4?9:0)),0)
  return {size:digits.length,sum}
}

export function scrub(value:string,company:boolean):string {
  const {pem,secret,contact,card,mask}=patterns??=compile()
  const clean=value.replace(pem,mask).replace(secret,mask)
    .replace(card,candidate=>decide<boolean>('memory.card',cardFacts(candidate))?mask:candidate)
  return company?clean.replace(contact,mask):clean
}
