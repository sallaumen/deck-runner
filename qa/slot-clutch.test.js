import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("capacity responds only to real deltas with a stable denominator",()=>station(async(p,state,open)=>{
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.addInitScript(()=>{
    window.changes=[];
    const play=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      if (options?.id==="slot-clutch") changes.push(frames.map(f=>f.transform));
      return play.call(this,frames,options);
    };
  });
  const seed=state.jobs.find(j=>j.state==="running");
  state.jobs=[seed];
  await open();
  const sync=async()=>{await p.evaluate(()=>refresh());return p.evaluate(()=>changes.splice(0))};
  assert.deepEqual(await sync(),[]);
  state.jobs.push({...seed,id:"added"});
  const up=await sync();
  assert.equal(up.length,1);
  assert.equal(up[0].at(-1),"scaleX(1)");
  state.jobs.pop();
  assert.equal((await sync())[0].at(-1),"scaleX(0)");
  state.slots++;
  state.jobs.push({...seed,id:"resized"});
  assert.deepEqual(await sync(),[]);
  await p.emulateMedia({reducedMotion:"reduce"});
  state.jobs.pop();
  assert.deepEqual(await sync(),[]);
}));
