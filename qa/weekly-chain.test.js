import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("best run skips unknown days and today and picks the most recent tie",()=>station(async(p,state,open)=>{
  const days={"2026-12-01":1,"2026-12-02":9,"2026-12-08":2,"2026-12-09":3,"2026-12-10":9};
  await p.route("**/api/weekly",r=>r.fulfill({json:{start:"2026-09-18",first:"2026-12-01",days}}));
  await open();
  await p.locator("#weekly-open:enabled").tap();
  assert.match(await p.locator("#weekly-description").innerText(),/2 dias seguidos/);
  const chain=p.locator(".daily-counts .best-run");
  assert.deepEqual(await chain.allTextContents(),["2","3"]);
  await p.evaluate(()=>renderWeeklyDetails(Array(84).fill(null),Array(84).fill("UTC"),0,0));
  assert.equal(await chain.count(),0);
  assert.doesNotMatch(await p.locator("#weekly-description").innerText(),/seguidos/);
}));
