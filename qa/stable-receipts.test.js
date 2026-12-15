import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("new and unchanged receipts preserve row identity, focus and elapsed values",()=>station(async(p,state,open)=>{
  await open();
  await p.goto(new URL("/accelerators?station=1",p.url()).href);
  await p.waitForFunction(()=>!!latest);
  const make=id=>({id,engine:"vulkan",workload:"whisper",created:100,started:102,state:"running",input_bytes:100});
  const show=items=>p.evaluate(items=>render({...latest,observed_at:110,active:items}),items);
  await show([make("one"),make("two")]);
  await p.locator("#tab-active").tap();
  const link=p.locator('[data-receipt="two"]');
  await link.focus();
  const original=await link.elementHandle();
  await show([make("three"),make("one"),{...make("two"),state:"returning"}]);
  assert.ok(await original.evaluate(el=>el===document.activeElement));
  assert.equal(await p.locator("#active .returning").count(),1);
  await show([make("two")]);
  assert.ok(await original.evaluate(el=>el===document.activeElement));
  assert.equal(await p.locator("#active tr").count(),1);
}));
