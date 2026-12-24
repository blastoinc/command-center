'use strict';
// Bot rules live in web/blasto/bots.blasto.
const {catalog}=require('./blasto');
module.exports={
  get categories(){return catalog().bots.categories;},
  get actions(){return catalog().bots.actions;}
};
