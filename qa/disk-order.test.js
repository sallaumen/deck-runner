import test from "node:test";
import assert from "node:assert/strict";
import {station} from "./bench.js";

test("reverse disk ordering keeps the scale anchored at the largest measurement",()=>station(async(p,state,open)=>{
  await open();
  await p.locator("#open-storage").tap();
  const total=p.locator('[data-disk-sort="4"]'), bars=p.locator("#storage-projects progress");
  await bars.first().waitFor();
  const before=await bars.evaluateAll(nodes=>nodes.map(n=>n.value));
  await total.tap();
  assert.equal(await total.evaluate(n=>n.parentNode.ariaSort),"ascending");
  assert.deepEqual(await bars.evaluateAll(nodes=>nodes.map(n=>n.value)),before.reverse());
  assert.ok(await bars.evaluateAll(nodes=>nodes.every(n=>n.max===Math.max(...nodes.map(b=>b.value)))));
  await total.tap();
  assert.equal(await total.evaluate(n=>n.parentNode.ariaSort),"descending");
}));
