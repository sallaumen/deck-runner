import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("the clamp closes before lifting and opens only after arrival",()=>station(async(p,state,open)=>{
  await p.emulateMedia({reducedMotion:"no-preference"});
  const job=state.jobs.find(j=>j.state==="running");
  state.jobs=[{...job,state:"queued",started:null}];
  await open();
  await p.evaluate(()=>{
    const animate=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      const a=animate.call(this,frames,options);
      if(options?.id?.startsWith("dispatch-"))a.pause();
      return a;
    };
  });
  state.jobs=[job];
  await p.evaluate(()=>refresh());
  const path=await p.locator(".dispatch-ghost").evaluate(el=>{
    const clamp=el.querySelector(".receiving-clamp");
    const travel=el.getAnimations()[0], grip=clamp.getAnimations()[0];
    return [0,.08,.24,.5,.76,.92,1].map(t=>{
      for(const a of [travel,grip]) a.currentTime=a.effect.getTiming().duration*t;
      const box=new DOMMatrix(getComputedStyle(el).transform);
      return [box.e,box.f,new DOMMatrix(getComputedStyle(clamp).transform).a];
    });
  });
  assert.deepEqual(path[1],[0,0,1]);
  assert.ok(path[0][2]>1 && path[2][1]<0 && path[3][2]===1);
  assert.deepEqual(path[5].slice(0,2),path[6].slice(0,2));
  assert.ok(path[5][2]===1 && path[6][2]>1);
}));
