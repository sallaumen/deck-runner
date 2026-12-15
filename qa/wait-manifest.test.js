import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("wait groups expose every job in arrival order and follow the live queue",()=>station(async(p,state,open)=>{
  const job=state.jobs.find(j=>j.state==="running");
  state.slots=1;
  state.jobs=[job,...Array.from({length:4},(_,i)=>({...job,id:"wait"+i,state:"queued",started:null,created:i}))];
  await open();
  await p.locator('[data-view="waiting"]').first().tap();
  await p.locator("#attention-action").tap();
  const toggle=p.locator("#wait-groups button");
  assert.equal(await toggle.count(),1);
  await toggle.tap();
  const links=p.locator("#wait-groups a");
  assert.equal(await links.count(),4);
  await links.nth(2).focus();
  state.jobs.splice(1,1);
  await p.evaluate(()=>refresh());
  assert.equal(await links.count(),3);
  assert.equal(await p.evaluate(()=>document.activeElement.getAttribute("href")),"/logs/wait2");
  await toggle.tap();
  assert.equal(await links.count(),1);
}));
