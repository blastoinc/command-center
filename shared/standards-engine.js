'use strict';
// Rule checks live in web/blasto/rules.blasto and standards.blasto.
const {decide,catalog,matches}=require('./blasto');
/** Evaluate a rule tree. Patterns run only after the whole tree has been checked. */
function evaluate(rules,data) {
  let result=decide('access.rule',{rules,data});
  if(result.do==='match') result=decide('access.rule',{rules,data,matches:matches(result.patterns)});
  return {ok:result.ok,fields:result.fields};
}
module.exports={evaluate,get schema(){return catalog().rules;}};
