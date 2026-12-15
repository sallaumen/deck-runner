import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("overflow opens the first unrepresented parcel and tracks a hidden selection",()=>station(async(p,state,open)=>{
  const seed=state.jobs.find(j=>j.state==="running");
  state.jobs=Array.from({length:16},(_,i)=>({...seed,id:"job"+i,started:i}));
  await open();
  const more=p.locator("#running-packs .rail-more");
  const limit=await p.locator("#running-packs [data-package]").count();
  await more.tap();
  assert.equal(await p.evaluate(()=>document.activeElement.closest("[data-job]")?.dataset.job),"job"+limit);
  assert.ok(await more.evaluate(n=>n.classList.contains("tracked")));
  await p.keyboard.press("ArrowLeft");
  assert.equal(await p.locator("#running-packs .rail-pack.tracked").count(),1);
  assert.ok(await more.evaluate(n=>!n.classList.contains("tracked")));
}));
