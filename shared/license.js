'use strict'
function suspended(renewUrl){
  return {error:'suspended_unpaid',code:'LICENSE_SUSPENDED',renewUrl}
}
module.exports={suspended}
