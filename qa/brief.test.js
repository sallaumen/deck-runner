import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("compact head keeps the result, task and clock readable",()=>station(async (page,state,open)=>{
  const job=state.jobs.find(j=>j.state==="passed");
  job.meta.label="Validação das tabelas de atividade";
  job.meta.project="observatorio-de-qualidade";
  state.jobs=[job];
  await open();
  for (const width of [800,1280]) {
    await page.setViewportSize({width,height:width*5/8});
    const fit=await page.evaluate(()=>["bay-owner","bay-label"].map(id=>{
      const el=document.getElementById(id), rect=el.getBoundingClientRect();
      const bay=document.querySelector(".headline").getBoundingClientRect();
      return el.clientWidth>=el.scrollWidth && rect.bottom<=bay.bottom &&
        rect.right<=document.querySelector(".pet-console").getBoundingClientRect().left;
    }));
    assert.deepEqual(fit,[true,true]);
    assert.match(await page.locator("#live-note time").innerText(),/\d\d:\d\d/);
    assert.equal(await page.locator("#bay-job").getAttribute("href"),"/logs/"+job.id);
  }
}));
