import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("day arrows can skip gaps without changing the calendar or weekly steps",()=>station(async (page,state,open)=>{
  const weekly={start:"2026-09-18",first:"2026-11-25",days:{
    "2026-11-26":4,"2026-12-03":9,"2026-12-09":5,"2026-12-10":100
  }};
  await page.route("**/api/weekly",r=>r.fulfill({json:weekly}));
  await open();
  await page.locator("#weekly-open:enabled").tap();
  const toggle=page.locator("#day-active"), prev=page.locator("#day-before");
  const selected=()=>page.locator(".daily-counts [aria-current]").getAttribute("data-day");
  assert.equal(await toggle.count(),1);
  await toggle.tap();
  await prev.tap();
  assert.equal(await selected(),"82");
  const table=page.locator(".weekly-table");
  await table.press("ArrowLeft");
  assert.equal(await selected(),"76");
  await prev.tap();
  assert.equal(await selected(),"69");
  assert.equal(await prev.getAttribute("aria-disabled"),"true");
  await table.press("ArrowLeft");
  assert.equal(await selected(),"69");
  await table.press("PageDown");
  assert.equal(await selected(),"62");
  await page.locator("#day-after").tap();
  assert.equal(await selected(),"69");
  await toggle.tap();
  await prev.tap();
  assert.equal(await selected(),"68");
  await page.setViewportSize({width:375,height:812});
  assert.ok(await page.locator(".week-reading").evaluate(el=>el.scrollWidth<=el.clientWidth));
}));
