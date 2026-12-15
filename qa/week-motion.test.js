import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("period bars interpolate real comparisons but never a missing period",()=>station(async(p,state,open)=>{
  await open();
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.locator("#weekly-open:enabled").tap();
  const samples=await p.evaluate(()=>{
    const draw=total=>showComparison({periods:[{dates:"A",total},{dates:"B",total:10}],signed:null},7);
    draw(null);
    document.body.offsetWidth;
    draw(2);
    const bar=document.querySelector("#weekly-comparison i span");
    if (!bar) return [];
    const scale=()=>new DOMMatrix(getComputedStyle(bar).transform).a;
    const start=scale();
    draw(8);
    const motion=bar.getAnimations()[0];
    motion.pause();
    motion.currentTime=motion.effect.getTiming().duration*.12;
    const mid=scale();
    motion.finish();
    const end=scale();
    draw(null);
    return [start,mid,end,bar.offsetWidth];
  });
  assert.equal(samples[0],.2);
  assert.ok(samples[1]>.2 && samples[1]<.8);
  assert.deepEqual(samples.slice(2),[.8,0]);
}));
