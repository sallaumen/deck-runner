import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("expanded floor preserves a task from the current page across resizes and reloads",()=>station(async(p,state,open)=>{
  const job=state.jobs.find(j=>j.state==="running");
  state.jobs=Array.from({length:12},(_,i)=>({...job,id:String(i),meta:{...job.meta,lane:i}}));
  state.slots=state.project_slots=12;
  const button=p.locator("#expand-tasks"), rows=p.locator("#running .job");
  for (const width of [800,1280]) {
    await p.setViewportSize({width,height:width*5/8});
    await open();
    const count=await rows.count();
    await p.locator("#work-pages button").last().tap();
    const first=await rows.first().getAttribute("data-job");
    assert.ok(await button.isVisible());
    await button.tap();
    assert.ok(await rows.count()>=count+2);
    assert.ok(await p.locator('[data-job="'+first+'"]').first().isVisible());
    assert.ok(await p.locator("#project-activity").isHidden());
    await open();
    assert.equal(await button.getAttribute("aria-pressed"),"true");
    await p.setViewportSize({width:375,height:812});
    assert.ok(await p.locator("#project-activity").isVisible());
    await p.setViewportSize({width,height:width*5/8});
    await button.tap();
    assert.equal(await rows.count(),count);
    assert.ok(await p.locator("#project-activity").isVisible());
  }
}));
