import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("same telemetry does not rewrite gauges and flow, changes still propagate",()=>station(async(p,state,open)=>{
  await open();
  await p.waitForFunction(()=>!!durableFlow);
  const readings=await p.evaluate(()=>{
    const observer=new MutationObserver(()=>{});
    const sample=()=>{setInstrument("cpu","45%",45,"8 CPUs");renderFlow([],[],false);};
    sample();
    for(const id of ["cpu-instrument","flow-console"])
      observer.observe(byId(id),{subtree:true,attributes:true,childList:true,characterData:true});
    for(let i=0;i<10;i++) sample();
    const writes=observer.takeRecords().length;
    observer.disconnect();
    setInstrument("cpu","91%",91,"Uso do host");
    renderFlow([{}],[{},{}],false);
    const changed=[byId("cpu").textContent,byId("cpu-instrument").dataset.tone,
      byId("flow-queued").textContent,byId("flow-running").textContent];
    renderFlow([{}],[{},{}],true);
    return {writes,changed,stale:byId("flow-running").textContent};
  });
  assert.deepEqual(readings.changed,["91%","critical","2","1"]);
  assert.equal(readings.stale,"—");
  assert.equal(readings.writes,0);
}));
