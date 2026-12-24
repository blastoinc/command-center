'use strict';
// Roles, permissions and scope rules live in web/blasto/access.blasto.
const {decide,catalog}=require('./blasto');
const own=(map,key)=>typeof key==='string'&&map&&Object.hasOwn(map,key)?{[key]:map[key]}:{};
/** The session identity with its permissions. Throws 403 if it may not enter. */
const principal=(identity,custom)=>decide('access.principal',{identity,custom:own(custom,identity?.role)});
/** Resolve the permissions Core sends, which already include a person's allow and deny lists. */
const fromCore=names=>decide('access.core',{names});
const can=(p,permission,...resource)=>
  decide('access.can',{p,permission,scoped:resource[0]!==undefined,r:resource[0]});
module.exports={principal,fromCore,can,own,
  get permissions(){return catalog().access.permissions;},
  get roles(){return catalog().access.roles;}};
