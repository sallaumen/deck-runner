import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("motor history eases both directions only for consecutive windows",()=>station(async(p,state,open)=>{
  await open();
  await p.emulateMedia({reducedMotion:"no-preference"});
  const url=await p.evaluate(()=>location.href);
  await p.goto(new URL("/accelerators",url).href);
  await p.waitForFunction(()=>!!latest);
  const check=await p.evaluate(()=>{
    const readings=(seconds,start)=>render({...latest,start,bucket_seconds:60,engines:[{
      engine:"vulkan",active:{},completed:{},execution_seconds:[10,seconds]
    }]});
    readings(2,0);
    const bar=()=>document.querySelector("#engines .bar:last-child");
    const first=bar();
    const scale=()=>new DOMMatrix(getComputedStyle(bar()).transform).d;
    function change(seconds,start){
      readings(seconds,start);
      const animation=bar().getAnimations()[0];
      if(!animation) return [scale()];
      animation.pause();
      const values=[0,.15,1].map(n=>{
        animation.currentTime=n*animation.effect.getTiming().duration;
        return scale();
      });
      animation.finish();
      return values;
    }
    const initial=scale(), up=change(8,3), down=change(0,6);
    const button = document.querySelector("#engines button");
    button.focus();
    const reused=bar()===first, gap=change(7,600);
    return {initial,up,down,reused,gap,focused:document.activeElement.closest("article")?.dataset.engine};
  });
  assert.equal(check.focused,"vulkan");
  assert.ok(check.reused);
  assert.equal(check.initial,.2);
  assert.ok(check.up[1]>.2 && check.up[1]<.8 && check.up[2]===.8);
  assert.ok(check.down[1]<.8 && check.down[1]>0 && check.down[2]===0);
  assert.deepEqual(check.gap,[.7]);
}));
