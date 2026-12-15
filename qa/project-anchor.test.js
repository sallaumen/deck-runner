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
  for (const width of [800,1280]) {
    await p.setViewportSize({width,height:width*5/8});
    const offset=await first.evaluate(tile=>{
      const line=tile.querySelector(".tile-label");
      return line.querySelector("strong").getBoundingClientRect().left-line.getBoundingClientRect().left;
    });
    assert.ok(offset>=9 && offset<=16,"The bookmark must stay beside the name");
  }
  state.instance="another-executor";
  await p.evaluate(()=>refresh());
  assert.equal(await first.getAttribute("data-project-select"),original);
}));
