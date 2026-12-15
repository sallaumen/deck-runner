import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("log diagnostics skip summaries and keep literal search independent",()=>station(async(p,state,open)=>{
  let output = "0 errors\n0 failures\nERROR: fixture missing\nCompiling\nFAIL tests/ui.js\n";
  await p.route("**/logs/*",r=>r.fulfill({body:output}));
  await open();
  await p.locator(".job-title").first().tap();
  await p.locator("#dialog-log").waitFor();
  const jump=p.locator("#log-issues"), mark=p.locator("#dialog-log mark");
  assert.ok(await jump.isVisible());
  await jump.tap();
  assert.equal(await mark.textContent(),"ERROR: fixture missing");
  await p.locator("#log-next").tap();
  assert.equal(await mark.textContent(),"FAIL tests/ui.js");
  await p.locator("#log-query").fill("0 errors");
  await p.locator("#log-query").press("Enter");
  assert.equal(await mark.textContent(),"0 errors");
  assert.equal(await jump.getAttribute("aria-pressed"),"false");
  await p.locator("#dialog-back").tap();
  output="0 failures, 0 errors";
  await p.locator(".job-title").first().tap();
  await p.locator("#dialog-log").waitFor();
  assert.ok(await jump.isHidden());
}));
