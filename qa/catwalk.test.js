import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("one operator lands on the running tab while the original log stays operable",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  await p.emulateMedia({reducedMotion:"no-preference"});
  for (const width of [800,1280]) {
    await p.setViewportSize({width,height:width*5/8});
    s.jobs=[a,{...b,state:"queued",started:null}];
    await open();
    await p.evaluate(()=>{
      const play=Element.prototype.animate;
      Element.prototype.animate=function(frames,options){
        const animation=play.call(this,frames,options);
        if(options?.id==="porter-trip")animation.pause();
        return animation;
      };
    });
    const button=p.locator("#pet-action"),before=await button.boundingBox();
    assert.ok(await p.locator(".task-tab-label > span").evaluateAll(labels=>
      labels.every(label=>label.scrollWidth<=label.clientWidth+1)));
    s.jobs=[a,b];
    await p.evaluate(()=>refresh());
    const landing=await p.evaluate(()=>{
      const rig=document.querySelector(".porter");
      if (!rig) return false;
      const a=rig.getAnimations().find(a=>a.id==="porter-trip");
      a.currentTime=1000;
      const r=rig.getBoundingClientRect(),tab=document.querySelector('[data-view=running]').getBoundingClientRect();
      return r.right<=tab.right && r.left>=tab.left && Math.abs(r.bottom-tab.top)<2 &&
        getComputedStyle(rig).pointerEvents==="none";
    });
    assert.ok(landing);
    assert.equal(await p.locator(".pet-rig").count(),1);
    assert.deepEqual(await button.boundingBox(),before);
    assert.equal(await button.getAttribute("data-log-id"),b.id);
    await button.tap();
    await p.locator("#station-dialog").waitFor();
    assert.equal(await p.locator(".porter,.dispatch-ghost").count(),0);
    await p.keyboard.press("Escape");
  }
}));

test("a later passing timestamp in the same batch does not steal the failure or its log",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  s.jobs=[a,b];
  await p.emulateMedia({reducedMotion:"no-preference"});
  await open();
  const t=Date.now()/1000;
  s.jobs=[{...a,state:"passed",finished:t+.1},{...b,state:"failed",finished:t}];
  await p.evaluate(()=>refresh());
  const issue=p.locator("#recent-issue");
  assert.equal(await p.locator(".porter.pointing").count(),1);
  assert.equal(await issue.getAttribute("href"),"/logs/"+b.id);
  assert.equal(await p.locator(".shelf-log:has(.delivery:visible)").getAttribute("href"),"/logs/"+b.id);
  const received=p.waitForRequest("**/logs/"+b.id);
  await issue.tap();
  await received;
  assert.equal(await p.locator(".porter").count(),0);
  s.jobs.unshift({...a,id:"changed",state:"failed",finished:t+1});
  await p.evaluate(()=>refresh());
  await p.keyboard.press("Escape");
  await p.waitForFunction(id=>document.activeElement.getAttribute("href")==="/logs/"+id,b.id);
}));

test("reading a line through a queue change keeps its scroll and follows the job on return",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  const q={...a,id:"new",state:"queued",started:null};
  s.jobs=[a,b,q];
  await p.emulateMedia({reducedMotion:"no-preference"});
  const body=Array.from({length:120},(_,i)=>"Linha "+(i+1)).join("\n");
  await p.route("**/logs/*",r=>r.fulfill({body}));
  await open();
  const link=p.locator('#running [data-job="'+b.id+'"] .job-title');
  await link.press("Enter");
  const query=p.locator("#log-query");
  await query.fill(":42");
  await query.press("Enter");
  const log=p.locator("#dialog-log");
  await log.locator("mark").waitFor();
  const top=await log.evaluate(el=>el.scrollTop);
  s.jobs=[{...a,state:"passed",finished:Date.now()/1000},b,{...q,state:"running",started:Date.now()/1000}];
  await p.evaluate(()=>refresh());
  assert.equal(await p.locator(".porter,.dispatch-ghost").count(),0);
  assert.equal(await log.evaluate(el=>el.scrollTop),top);
  assert.equal(await log.locator("mark").innerText(),"Linha 42");
  await p.keyboard.press("Escape");
  await p.waitForFunction(id=>document.activeElement.closest("[data-job]")?.dataset.job===id,b.id);
  assert.equal(await p.locator("#running .job").first().getAttribute("data-job"),b.id);
}));

test("a project meter retargets from its visible position, with exact counts",()=>station(async(p,s,open)=>{
  const seed=s.jobs.find(j=>j.state==="running");
  s.jobs=[seed];
  s.project_slots=4;
  await p.emulateMedia({reducedMotion:"no-preference"});
  await open();
  const values=await p.evaluate(()=>{
    const read=()=>document.querySelector(".tile-meter .meter-fill");
    const scale=()=>new DOMMatrix(getComputedStyle(read()).transform).a;
    scale();
    data.jobs.push({...data.jobs[0],id:"two"});
    render(null,true);
    scale();
    const motion=read().getAnimations()[0];
    motion.pause();
    motion.currentTime=motion.effect.getTiming().duration*.12;
    const current=scale();
    data.jobs.push({...data.jobs[0],id:"three"});
    render(null,true);
    scale();
    const next=read().getAnimations()[0];
    next.pause();
    next.currentTime=0;
    return [current,scale(),document.querySelector(".tile-state").textContent];
  });
  assert.ok(values[0]>.25 && values[0]<.5);
  assert.ok(Math.abs(values[0]-values[1])<.001);
  assert.match(values[2],/^3\/4/);
}));

test("a burst has a single operator and releases the rails on suspension, expansion or reduced motion",()=>station(async(p,s,open)=>{
  await p.emulateMedia({reducedMotion:"no-preference"});
  const seed=s.jobs.find(j=>j.state==="running");
  const batch=Array.from({length:6},(_,i)=>({...seed,id:String(i+1)}));
  const queued=batch.map(j=>({...j,state:"queued",started:null}));
  s.slots=s.project_slots=8;
  s.jobs=queued;
  await open();
  const sync=async jobs=>{s.jobs=jobs;await p.evaluate(()=>refresh())};
  const actors=p.locator(".porter,.dispatch-ghost");
  await sync(batch);
  assert.equal(await actors.count(),4);
  await p.locator("#expand-tasks").tap();
  assert.equal(await actors.count(),0);
  await sync(queued);
  await sync(batch);
  await p.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
  assert.equal(await actors.count(),0);
  s.jobs=batch.map(j=>({...j,state:"passed",finished:Date.now()/1000}));
  await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
  await p.waitForFunction(()=>data.jobs.every(j=>j.state==="passed"));
  assert.equal(await actors.count(),0);
  await sync(queued);
  await sync(batch);
  await p.emulateMedia({reducedMotion:"reduce"});
  await p.waitForFunction(()=>!document.querySelector(".porter,.dispatch-ghost"));
  assert.equal(await p.locator("#pet-action .pet-rig").count(),1);
}));
