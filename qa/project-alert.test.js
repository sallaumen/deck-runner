import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("last issue uses spare project space and follows the current filter",()=>station(async(p,state,open)=>{
  const seed=state.jobs.find(j=>j.state==="passed");
  const [a,b]=state.projects;
  state.projects=[a,b];
  state.jobs=[{...seed,state:"failed",meta:{...seed.meta,project:a.name,label:"Falha de execução"}}];
  await open();
  const issue=p.locator("#recent-issue");
  assert.ok(await issue.isVisible());
  assert.equal(await issue.getAttribute("href"),"/logs/"+seed.id);
  await p.locator('[data-project-select="'+b.name+'"]').tap();
  assert.ok(await issue.isHidden());
  await p.locator("#clear-project").tap();
  await issue.tap();
  assert.ok(await p.locator("#station-dialog").isVisible());
}));
