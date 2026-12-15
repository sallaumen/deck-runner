import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("cab lighting follows pressure and clears on lost readings without fake occupancy",()=>station(async(p,state,open)=>{
  state.cpu_percent=91;
  state.gpu_percent=10;
  state.jobs=[];
  await open();
  const measure=()=>p.evaluate(()=>[Number(getComputedStyle(document.querySelector(".bay-world"),"::after").opacity),document.querySelectorAll(".bay-load-lamps .lit").length]);
  const low=await measure();
  state.cpu_percent=99;
  await p.evaluate(()=>refresh());
  const high=await measure();
  assert.ok(low[0]>0 && high[0]>low[0]);
  assert.equal(high[1],0);
  const title=p.locator("#pet-title");
  assert.ok(await title.evaluate(el=>el.scrollWidth<=el.clientWidth));
  state.alive=false;
  await p.evaluate(()=>refresh());
  assert.deepEqual(await measure(),[0,0]);
}));
