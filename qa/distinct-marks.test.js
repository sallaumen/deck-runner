import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("local picker reports identical marks without changing the other project",()=>station(async(p,state,open)=>{
  await open();
  await p.locator("#appearance-open").tap();
  const [one,two]=state.projects;
  const choose=p.locator("#appearance-project");
  for (const project of [one,two]) {
    await choose.selectOption(project.name);
    await p.locator('#icon-grid [value="dice"]').tap();
    await p.locator("#ink-grid button").nth(1).tap();
  }
  assert.equal(await p.locator('#icon-grid [value="dice"]').getAttribute("data-taken"),"true");
  assert.ok((await p.locator("#mark-conflict").innerText()).includes(one.name));
  await p.locator("#ink-grid button").nth(2).tap();
  assert.ok(await p.locator("#mark-conflict").isHidden());
  await choose.selectOption(one.name);
  assert.equal(await p.locator("#ink-grid button").nth(1).getAttribute("aria-pressed"),"true");
}));
