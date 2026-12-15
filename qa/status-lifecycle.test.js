import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("page exit cancels an in-flight snapshot without publishing a false outage",()=>station(async(p,state,open)=>{
  await open();
  let release;
  const held=new Promise(resolve=>{release=resolve});
  await p.route("**/api/status",async route=>{
    await held;
    await route.fulfill({json:{...state,paused:true}}).catch(()=>{});
  },{times:1});
  try {
    const request=p.waitForRequest("**/api/status");
    await p.evaluate(()=>{fromStream()});
    await request;
    const left=await p.evaluate(async()=>{
      window.dispatchEvent(new Event("pagehide"));
      await new Promise(requestAnimationFrame);
      return [pending,offline,data.paused];
    });
    assert.deepEqual(left,[false,false,false]);
    state.slots=7;
    await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
    await p.waitForFunction(()=>data.slots===7);
    assert.equal(await p.evaluate(()=>data.paused),false);
  } finally { release(); }
}));
