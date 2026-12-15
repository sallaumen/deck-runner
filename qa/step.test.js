import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("follow the filtered belt across pages by keyboard and standard pad",()=>station(async(p,state,open)=>{
  const job=state.jobs.find(j=>j.state==="running");
  const other=state.projects.find(s=>s.name!==job.meta.project).name;
  state.jobs=Array.from({length:6},(_,i)=>({
    ...job,id:"run"+i,started:job.started+i,
    meta:{...job.meta,lane:i,project:i===2?other:job.meta.project}
  })).reverse();
  state.slots=state.project_slots=6;
  await p.addInitScript(()=>{
    window.button=-1;
    Object.defineProperty(navigator,"getGamepads",{value:()=>[{
      mapping:"standard",axes:[0,0],buttons:Array.from({length:16},(_,i)=>({pressed:i===window.button}))
    }]});
  });
  const press=key=>p.evaluate(async key=>{
    window.button=key;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    window.button=-1;
    await new Promise(requestAnimationFrame);
  },key);
  await open();
  await p.locator('#projects [data-project-select="'+job.meta.project+'"]').tap();
  await p.locator("#running .job-title").first().focus();
  const focused=()=>p.evaluate(()=>document.activeElement.closest("[data-job]")?.dataset.job);
  assert.equal(await focused(),"run0");
  await p.keyboard.press("ArrowRight");
  assert.equal(await focused(),"run1");
  await press(15);
  assert.equal(await focused(),"run3");
  assert.equal(await p.locator(".task-rail .tracked").getAttribute("data-package"),"run3");
  await press(14);
  assert.equal(await focused(),"run1");
  await p.keyboard.press("ArrowLeft");
  await p.keyboard.press("ArrowLeft");
  assert.notEqual(await focused(),"run5");
  assert.equal(await p.locator("#filter").inputValue(),job.meta.project);
  state.jobs=state.jobs.map((j,i)=>({...j,state:"queued",created:job.started+i,started:null}));
  await p.evaluate(()=>refresh());
  await p.locator('[data-view="waiting"]').first().tap();
  await p.locator('#waiting-packs [data-package="run5"]').tap();
  assert.equal(await focused(),"run5");
  await press(15);
  assert.equal(await focused(),"run4");
  await press(15);
  assert.equal(await focused(),"run3");
}));
