const {test}=require('node:test');
const assert=require('node:assert/strict');
const {plan}=require('../web/dispatch-motion.js');
const snap=(jobs,instance='same')=>({instance,jobs});
const j=(id,state,finished)=>({id,state,finished});
test('only observed queued-to-running jobs move between rails',()=>{
  assert.deepEqual(plan(snap([j('a','queued'),j('b','running')]),snap([j('a','running'),j('b','running'),j('c','running')])),[{id:'a',kind:'admit',state:'running'}]);
});
test('only observed running-to-terminal jobs travel to a result',()=>{
  assert.deepEqual(plan(snap([j('a','running'),j('b','queued'),j('c','running')]),snap([j('a','passed',123),j('b','cancelled',124),j('c','failed',125)])),[{id:'a',kind:'finish',state:'passed'},{id:'c',kind:'finish',state:'failed'}]);
});
test('initial load, reconnect, stable snapshots and missing terminal timestamps do not produce phantom movement',()=>{
  const old=snap([j('a','running')]);
  assert.deepEqual(plan(null,old),[]);
  assert.deepEqual(plan(old,snap([j('a','passed',123)],'new')),[]);
  assert.deepEqual(plan(old,old),[]);
  assert.deepEqual(plan(old,snap([j('a','passed')])),[]);
});
