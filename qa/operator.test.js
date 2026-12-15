import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("operator explains blocked work outside the filter without opening an empty queue",()=>station(async(p,state,open)=>{
  const jobs=state.jobs.filter(j=>j.state==="running");
  jobs[1].state="queued";
  jobs[1].started=null;
  state.jobs=jobs;
  state.slots=1;
  await open();
  await p.evaluate(name=>{
    const filter=document.getElementById("filter");
    filter.value=name;
    filter.dispatchEvent(new Event("change"));
  },jobs[0].meta.project);
  assert.equal(await p.locator("#attention-action").getAttribute("data-action"),"reasons");
  assert.match(await p.locator("#pet-action").getAttribute("aria-label"),/Motivos/);
  await p.locator(".pet-speech").tap();
  assert.ok(await p.locator("#wait-dialog").isVisible());
  assert.equal(await p.locator("#wait-groups a").getAttribute("href"),"/logs/"+jobs[1].id);
  await p.keyboard.press("Escape");
  assert.equal(await p.locator("#filter").inputValue(),jobs[0].meta.project);
}));
