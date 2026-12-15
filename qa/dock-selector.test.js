import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("a single dock selector travels between receipts without moving the hit area",()=>station(async(p,state,open)=>{
  state.jobs=state.jobs.filter(j=>j.finished);
  await open();
  const links=p.locator(".shelf-log");
  await p.emulateMedia({reducedMotion:"no-preference"});
  const info=await links.evaluateAll(boxes=>{
    const rail=boxes[0].parentElement;
    const pos=()=>new DOMMatrix(getComputedStyle(rail,"::after").transform).e;
    const initial=pos();
    boxes[0].focus();
    pos();
    const motion=rail.getAnimations({subtree:true}).find(a=>a.transitionProperty==="transform");
    if(!motion) return [];
    motion.finish();
    return [initial,pos(),boxes.at(-1).offsetLeft-boxes[0].offsetLeft];
  });
  assert.equal(info.length,3);
  assert.ok(Math.abs(info[0]-info[2])<1 && info[1]===0);
  await p.emulateMedia({reducedMotion:"reduce"});
  await links.last().focus();
  assert.equal(await p.locator(".dock-shelf").evaluate(el=>el.getAnimations({subtree:true}).length),0);
}));
