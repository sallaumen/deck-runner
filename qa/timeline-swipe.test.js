import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("swipes navigate time without turning vertical scrolls into steps",()=>station(async(p,state,open)=>{
  await open();
  const swipe=(selector,x,y)=>p.locator(selector).evaluate((el,[clientX,clientY])=>{
    for(const type of ["touchstart","touchend"]){
      const e=new Event(type,{bubbles:true,cancelable:true});
      e.touches=type==="touchstart"?[{clientX:0,clientY:0}]:[];
      e.changedTouches=[{clientX,clientY}];
      el.dispatchEvent(e);
    }
  },[x,y]);
  await p.locator("#weekly-open:enabled").tap();
  const index=()=>p.locator(".daily-counts [aria-current]").getAttribute("data-day");
  await swipe(".weekly-table",90,75);
  assert.equal(await index(),"83");
  await swipe(".weekly-table",90,10);
  assert.equal(await index(),"82");
  await swipe(".weekly-table",-90,0);
  assert.equal(await index(),"83");
  await p.locator("#weekly-back").tap();
  await p.locator("#inspect-activity:enabled").tap();
  const range=()=>p.locator("#interval-range").innerText();
  const initial=await range();
  await swipe("#interval-rows",82,0);
  assert.notEqual(await range(),initial);
  await swipe("#interval-rows",-82,0);
  assert.equal(await range(),initial);
}));
