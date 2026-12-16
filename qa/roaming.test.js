import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("the operator explores on a quiet queue and starts the next outing from the cabin",()=>station(async(p,s,open)=>{
  s.jobs=[];
  await p.emulateMedia({reducedMotion:"no-preference"});
  await open();
  const actor=p.locator('.porter[data-scene="stroll"]');
  await actor.waitFor({timeout:8000});
  await actor.evaluate(el=>el.getAnimations().forEach(a=>a.finish()));
  await actor.waitFor({state:"detached"});
  assert.equal(await p.locator("#pet-action .pet-rig").count(),1);
  await actor.waitFor({timeout:20000});
  await p.emulateMedia({reducedMotion:"reduce"});
  await actor.waitFor({state:"detached"});
  assert.ok(await p.locator("#porter-call").isHidden());
  assert.deepEqual(await p.evaluate(()=>data.jobs),[]);
}));

test("a walk, a run and a seated pause stay visible on three real ledges",()=>station(async(p,s,open)=>{
  await p.emulateMedia({reducedMotion:"no-preference"});
  for (const width of [800,1280]) {
    await p.setViewportSize({width,height:width*5/8});
    await open();
    for (const floor of ['[data-view="running"]',".archive","#project-activity"]) {
      await p.locator("#fx-settings").tap();
      await p.locator("#porter-call").tap();
      const stats=await p.locator(".porter").evaluate((el,floor)=>{
        const a=el.getAnimations().find(a=>a.id==="porter-trip");
        const parts=el.getAnimations({subtree:true});
        for (const part of parts) part.pause();
        const duration=a.effect.getTiming().duration;
        const rim=document.querySelector(floor).getBoundingClientRect().top;
        const feet=()=>{const r=el.getBoundingClientRect();return [r.left+r.width/2,r.bottom]};
        const at=t=>{a.currentTime=t;return feet()};
        const start=at(0);
        let prev=start, max=0, reach=0, seated=0, steps=0, run=0;
        for (let t=16;t<duration;t+=16) {
          const [x,y]=at(t), dx=Math.abs(x-prev[0]);
          max=Math.max(max,Math.hypot(dx,y-prev[1]));
          reach=Math.max(reach,Math.abs(x-start[0]));
          const size=el.getBoundingClientRect().width;
          if (dx<.01 && Math.abs(y-rim-size/8)<1) seated+=16;
          if (Math.abs(y-rim)<size*.07) {
            if (dx/size>.05) run++;
            else if (dx/size>.02) steps++;
          }
          prev=[x,y];
        }
        const end=at(duration-1);
        return {max,reach,seated,steps,run,home:Math.hypot(end[0]-start[0],end[1]-start[1]),
          solid:a.effect.getKeyframes().every(k=>!k.clipPath && k.opacity===undefined),
          joints:parts.filter(part=>part.id.startsWith("porter-")).map(part=>part.id)};
      },floor);
      const label=JSON.stringify({floor,width,...stats});
      assert.ok(stats.max<42 && stats.home<1 && stats.reach>width*.21 && stats.solid,label);
      assert.ok(stats.seated>=2500 && stats.steps>20 && stats.run>10,label);
      for (const part of ["boot.left","boot.right","arm.left","arm.right","visor","pet-portrait"])
        assert.ok(stats.joints.includes("porter-"+part),label);
      assert.equal(await p.locator(".pet-rig").count(),1);
    }
  }
}));

test("an admission redirects an outing from the visible position without jumping home",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  s.jobs=[a,{...b,state:"queued",started:null}];
  await p.emulateMedia({reducedMotion:"no-preference"});
  await open();
  await p.locator("#fx-settings").tap();
  await p.locator("#porter-call").tap();
  const position=el=>{
    const a=el.getAnimations().find(a=>a.id==="porter-trip");
    a.pause();
    a.currentTime=el.dataset.scene==="stroll"?a.effect.getTiming().duration/2:0;
    const r=el.getBoundingClientRect();
    return [r.x+r.width/2,r.bottom];
  };
  const before=await p.locator('.porter[data-scene="stroll"]').evaluate(position);
  s.jobs=[a,b];
  await p.evaluate(()=>refresh());
  const after=await p.locator('.porter[data-scene="admit"]').evaluate(position);
  assert.ok(Math.hypot(before[0]-after[0],before[1]-after[1])<1);
  assert.equal(await p.locator(".pet-rig").count(),1);
  assert.equal(await p.locator("#pet-action").getAttribute("data-log-id"),b.id);
}));
