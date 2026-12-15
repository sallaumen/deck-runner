import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("address a line in the loaded log and go back to literal search",()=>station(async(p,state,open)=>{
  const body=Array.from({length:120},(_,i)=>"saída "+(i+1)).join("\n");
  await p.route("**/logs/*",r=>r.fulfill({body}));
  await open();
  await p.locator(".job-title").first().tap();
  const q=p.locator("#log-query"), hit=p.locator("#log-hit");
  await q.fill(":42");
  await q.press("Enter");
  assert.match(await hit.innerText(),/Linha 42/);
  assert.equal(await p.locator("#dialog-log mark").innerText(),"saída 42");
  await p.locator("#log-next").tap();
  assert.equal(await q.inputValue(),":43");
  await q.fill(":121");
  await q.press("Enter");
  assert.match(await hit.innerText(),/120/);
  await q.fill("saída 112");
  await q.press("Enter");
  assert.equal(await p.locator("#dialog-log mark").innerText(),"saída 112");
  assert.equal(await p.locator("#dialog-log").textContent(),body);
}));
