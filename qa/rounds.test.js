import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("arrivals, a real gate and a measured pass get distinct gestures without replay",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  s.jobs=[a];
  await p.emulateMedia({reducedMotion:"no-preference"});
  await open();
  const sync=()=>p.evaluate(()=>refresh());
  const scene=()=>p.evaluate(()=>document.querySelector(".porter")?.dataset.scene);
  s.jobs.push({...b,state:"queued",started:null});
  await sync();
  assert.equal(await scene(),"arrival");
  s.paused=true;
  await sync();
  assert.equal(await scene(),"gate");
  await p.evaluate(()=>window.porter.stop());
  await sync();
  assert.equal(await scene(),undefined);
  s.paused=false;
  s.jobs=[a,b];
  await sync();
  assert.equal(await scene(),"admit");
  s.jobs=[a,{...b,state:"passed",finished:Date.now()/1000}];
  await sync();
  assert.equal(await scene(),"flag");
  await p.evaluate(()=>window.porter.stop());
  await sync();
  assert.equal(await scene(),undefined);
  assert.equal(await p.locator("#pet-action").getAttribute("data-log-id"),b.id);
}));

test("coffee runs once per idle stretch, and the bell never changes the queue",()=>station(async(p,s,open)=>{
  const run=s.jobs.find(j=>j.state==="running");
  s.jobs=s.jobs.filter(j=>j.finished);
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.addInitScript(()=>{
    const schedule=window.setTimeout;
    window.breaks=[];
    window.setTimeout=(fn,ms,...args)=>ms===45000?breaks.push(fn):schedule(fn,ms,...args);
  });
  for (const width of [800,1280]) {
    await p.setViewportSize({width,height:width*5/8});
    s.jobs=s.jobs.filter(j=>j.finished);
    await open();
    await p.waitForFunction(()=>breaks.length===1);
    await p.evaluate(()=>breaks.shift()());
    assert.equal(await p.locator('.porter[data-scene="coffee"]').count(),1);
    const bell=p.locator("#dock-bell");
    const area=await bell.boundingBox();
    assert.ok(area.width>=44 && area.height>=44);
    await bell.tap();
    assert.equal(await p.locator('.porter[data-scene="bell"]').count(),1);
    assert.equal(await p.locator(".pet-rig").count(),1);
    assert.deepEqual(await p.evaluate(()=>data.jobs),s.jobs);
    await p.evaluate(()=>{window.porter.stop();return refresh()});
    assert.equal(await p.evaluate(()=>breaks.length),0);
    await bell.press("Enter");
    assert.equal(await p.locator(".porter").count(),1);
    s.jobs.unshift(run);
    await p.evaluate(()=>refresh());
    await p.locator(".porter").waitFor({state:"detached"});
    assert.equal(await p.locator("#dock-bell").count(),0);
  }
  await p.emulateMedia({reducedMotion:"reduce"});
  s.jobs=[];
  await open();
  assert.ok(await p.locator("#dock-bell").isHidden());
}));

test("waiting for the first admission is not a lock and failures interrupt play",()=>station(async(p,s,open)=>{
  const job=s.jobs.find(j=>j.state==="running");
  s.jobs=[];
  await p.emulateMedia({reducedMotion:"no-preference"});
  await open();
  await p.locator("#dock-bell").tap();
  s.jobs=[{...job,state:"queued",started:null}];
  await p.evaluate(()=>refresh());
  assert.equal(await p.locator(".porter").getAttribute("data-scene"),"arrival");
  s.jobs=[{...job,state:"failed",finished:Date.now()/1000}];
  await p.evaluate(()=>refresh());
  await p.locator(".porter").waitFor({state:"detached"});
  assert.ok(await p.locator("#dock-bell").isHidden());
  // The pad enumerates candidates by their client rectangles.
  assert.equal(await p.locator("#dock-bell").evaluate(b=>b.getClientRects().length),0);
  assert.equal(await p.locator("#pet-action").getAttribute("data-log-id"),job.id);
}));
