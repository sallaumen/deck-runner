import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("operator follows a filtered run while global admission alerts stay visible",()=>station(async(p,state,open)=>{
  const run=state.jobs.filter(j=>j.state==="running");
  state.jobs=run;
  await open();
  const tile=p.locator('[data-project-select="'+run[0].meta.project+'"]');
  await tile.tap();
  const pilot=p.locator("#pet-action");
  assert.equal(await pilot.getAttribute("data-log-id"),run[0].id);
  await pilot.tap();
  assert.ok(await p.locator("#station-dialog").isVisible());
  await p.locator("#dialog-back").tap();
  state.paused=true;
  await p.evaluate(()=>refresh());
  assert.equal(await pilot.getAttribute("data-log-id"),null);
  assert.match(await p.locator("#pet-title").innerText(),/pausa/);
}));
