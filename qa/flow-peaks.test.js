import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("flow finds the last tied peak without leaving the frozen interval",()=>station(async(p,state,open)=>{
  await open();
  await p.locator("#flow-toggle").tap();
  await p.waitForFunction(()=>!!durableFlow);
  await p.evaluate(()=>{
    const zeros=Array(24).fill(0);
    const queued_peak=zeros.map((_,i)=>[0,22].includes(i)?8:0);
    updateDurableFlow({...durableFlow,queue:{queued:zeros,running:zeros,queued_peak,
      running_peak:zeros,finished:zeros.map((_,i)=>i===3?11:0)}});
  });
  await p.locator("#inspect-activity").tap();
  const jump=p.locator("[data-flow-peak]");
  assert.equal(await jump.count(),3);
  assert.ok(await jump.nth(1).isDisabled());
  await jump.first().focus();
  await p.keyboard.press("Enter");
  assert.equal(await p.locator("#interval-rows td").nth(1).innerText(),"8");
  assert.equal(await p.locator("[data-flow-peak]:focus").count(),1);
  await p.locator("#interval-next").tap();
  assert.equal(await p.locator("#interval-next").getAttribute("aria-disabled"),"true");
  await jump.last().tap();
  assert.equal(await p.locator("#interval-rows td").last().innerText(),"11");
  await p.locator("#interval-back").tap();
  assert.ok(await p.locator("#request-plot").isHidden());
}));
