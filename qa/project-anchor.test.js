import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("project pin survives reload but does not follow a different executor",()=>station(async(p,state,open)=>{
  await open();
  const first=p.locator("#projects .project-tile").first();
  const original=await first.getAttribute("data-project-select");
  const name=state.projects.find(j=>j.name!==original).name;
  await p.locator("#appearance-open").tap();
  await p.locator("#appearance-project").selectOption(name);
  const pin=p.locator("#pin-project");
  assert.equal(await pin.count(),1);
  await pin.tap();
  await p.locator("#appearance-back").tap();
  await open();
  assert.equal(await first.getAttribute("data-project-select"),name);
  assert.equal(await p.locator("#filter").inputValue(),"");
  state.instance="another-executor";
  await p.evaluate(()=>refresh());
  assert.equal(await first.getAttribute("data-project-select"),original);
}));
