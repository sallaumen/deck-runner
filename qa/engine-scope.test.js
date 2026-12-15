import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("engine selection scopes table, counts and receipt navigation together",()=>station(async(p,state,open)=>{
  await open();
  await p.goto(new URL("/accelerators?station=1",p.url()).href);
  await p.waitForFunction(()=>!!latest);
  await p.evaluate(()=>{
    const engines=["vulkan","vaapi"].map(engine=>({engine,active:{},completed:{},execution_seconds:[2]}));
    const active=["vulkan","vaapi","vulkan"].map((engine,i)=>({engine,id:"r"+i,workload:"whisper",state:"running",created:100}));
    render({...latest,engines,active,recent:[],start:100,bucket_seconds:60});
  });
  await p.locator("#tab-active").tap();
  const toggle=p.locator('#engines [data-engine="vulkan"] button');
  assert.equal(await toggle.count(),1);
  await toggle.tap();
  assert.equal(await p.locator("#active-count").innerText(),"2");
  await p.locator("#active .receipt-link").first().tap();
  await p.locator("#next-receipt").tap();
  assert.equal(await p.locator("#receipt-number").innerText(),"2 / 2");
  assert.equal(await p.locator("#active [aria-expanded=true]").getAttribute("data-receipt"),"r2");
  await p.locator("#close-detail").tap();
  await toggle.tap();
  assert.equal(await p.locator("#active .receipt-link").count(),3);
}));
