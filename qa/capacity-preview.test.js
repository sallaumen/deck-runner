import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("draft shows occupied capacity without changing actual slots",()=>station(async(p,state,open)=>{
  const seed=state.jobs.find(j=>j.state==="running");
  state.slots=state.project_slots=3;
  state.jobs=Array.from({length:3},(_,i)=>({...seed,id:"run"+i}));
  await open();
  await p.locator("#edit-limits").tap();
  await p.locator('[data-field="slots"][data-step="-1"]').tap();
  const preview=p.locator("#limit-load");
  assert.equal(await preview.count(),1);
  assert.match(await preview.innerText(),/3 em execução · 1 acima/);
  assert.equal(await p.evaluate(()=>data.slots),3);
  await p.locator('[data-field="slots"][data-step="1"]').tap();
  await p.locator('[data-field="slots"][data-step="1"]').tap();
  assert.match(await preview.innerText(),/1 vaga nominal/);
  assert.ok(await p.locator("#save-limits").isDisabled());
}));
