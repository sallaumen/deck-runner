import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("longest runs use measured duration only and preserve the recent trend",()=>station(async(p,state,open)=>{
  const seed=state.jobs.find(j=>j.state==="passed");
  state.jobs=[10,90,30,null,-10].map((seconds,i)=>({...seed,id:"job"+i,
    started:seconds==null?null:seed.finished-i-seconds,finished:seed.finished-i}));
  await open();
  await p.locator('[data-view="history"]').tap();
  const trend=await p.locator("#trend").innerHTML();
  assert.equal(await p.locator('#outcome option[value=longest]').count(),1);
  await p.locator("#outcome").selectOption("longest");
  const ids=()=>p.locator(".history-row").evaluateAll(rows=>rows.map(r=>r.dataset.job));
  assert.deepEqual((await ids()).slice(0,2),["job1","job2"]);
  assert.equal(await p.locator("#trend").innerHTML(),trend);
  await p.locator("#outcome").selectOption("all");
  assert.equal((await ids())[0],"job0");
}));
