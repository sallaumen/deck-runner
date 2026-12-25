import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("train view separates snapshots, projects, logs and live revisions",()=>station(async(p,s,open)=>{
  const [a,b,c,d,e]=s.jobs;
  const now=Date.now()/1000;
  const job=(j,name,label,tree,state,age,dirty=false)=>({...j,state,created:now-age,started:state==="queued"?null:now-age+1,
    finished:state==="failed"?now-10:null,meta:{...j.meta,project:name,label,source_commit:"a".repeat(40),tree:tree.repeat(40),source_dirty:dirty}});
  const [left,right]=s.projects.map(pr=>pr.name);
  s.jobs=[job(a,left,"TREM 2+3 parte 3/5","c","queued",20,true),
    job(b,left,"trem 2+3 lint","c","running",21,true),
    job(c,left,"Trem 2+3 <img src=x>","d","failed",45),
    job(d,right,"Trem 2+3 cobertura","a","failed",50),
    job(e,right,"outro teste","b","running",50)];
  await p.route("**/assets/train-receipts.js",r=>r.fulfill({json:[now,[]]}));
  await p.route("**/logs/*",r=>r.fulfill({body:"linha de teste"}));
  await open();
  await p.locator("#train-open").tap();
  const dlg=p.locator("#train-dialog");
  assert.equal(await p.locator("#train-count").textContent(),"1");
  assert.equal(await dlg.locator("[data-train]").count(),2);
  assert.equal(await dlg.locator(".tr-version").count(),2);
  assert.equal(await dlg.locator(".tr-alert").count(),1);
  assert.equal(await dlg.locator(".tr-job img").count(),0);
  assert.match(await dlg.innerText(),/parte 3\/5/);
  assert.match(await dlg.innerText(),/parte 4\/5/);
  for(const [width,height] of [[1280,800],[390,844],[800,500]]){
    await p.setViewportSize({width,height});
    assert.equal(await dlg.evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.scrollHeight<=d.clientHeight+1),true);
    assert.equal(await p.locator("#train-detail").evaluate(d=>d.scrollWidth<=d.clientWidth+1),true);
  }
  await dlg.locator(".tr-job").first().tap();
  await p.locator("#station-dialog[open]").waitFor();
  await p.locator("#dialog-back").tap();
  await dlg.locator("[data-train]").last().tap();
  s.jobs.reverse();
  await p.evaluate(()=>refresh());
  assert.match(await p.locator("#train-detail").innerText(),/cobertura/);
  await p.keyboard.press("Escape");
  assert.equal(await dlg.isVisible(),false);
  assert.equal(await p.locator("#pause").isDisabled(),true); // The preview is read-only.
}));

test("receipts show a failed stage, pending reviews, and stale data never stays green",()=>station(async(p,s,open)=>{
  const now=Date.now()/1000;
  const row={project:"atlas",slug:"atlas",created:now,head:"d".repeat(40),base:"a".repeat(40),tree:"b".repeat(40),state:"failed",
    cars:[{branch:"bugfix/one",sha:"e".repeat(40),review:true}],steps:[{name:"diff",state:"failed",file:"lib/example.ex:58"}]};
  await p.route("**/assets/train-receipts.js",r=>r.fulfill({json:[now,[row]]}));
  await open();
  await p.locator("#train-open").click();
  await p.getByText("bugfix/one").waitFor();
  assert.match(await p.locator("#train-detail").innerText(),/lib\/example.ex:58/);
  await p.getByText("Falta revisão").waitFor();
  row.state="green";
  row.steps[0].state="passed";
  await p.unroute("**/assets/train-receipts.js");
  await p.route("**/assets/train-receipts.js",r=>r.fulfill({json:[now-200,[row]]}));
  await open();
  await p.locator("#train-open").click();
  await p.getByText("bugfix/one").waitFor();
  assert.match(await p.locator("#train-detail").innerText(),/desatualizada/);
  assert.doesNotMatch(await p.locator("#train-detail").innerText(),/Gate verde/);
}));

test("resume is explicit, sends only resume and waits for the station",()=>station(async(p,s,open)=>{
  s.instance="test-active";
  s.paused=true;
  const writes=[];
  await p.route(/\/(pause|resume)$/,async route=>{
    const path=new URL(route.request().url()).pathname;
    writes.push(path);
    s.paused=false;
    await route.fulfill({status:204});
  });
  await open();
  assert.equal(await p.locator("#connection").textContent(),"Fila pausada");
  await p.locator("#train-open").tap();
  assert.deepEqual(writes,[]);
  await p.locator("#train-resume").tap();
  await p.locator("#train-resume").waitFor({state:"hidden"});
  assert.deepEqual(writes,["/resume"]);
  assert.equal(await p.locator("#connection").textContent(),"Executor ativo");
}));
