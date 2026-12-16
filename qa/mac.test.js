import assert from "node:assert/strict";
import test from "node:test";
import {station} from "./bench.js";

test("Mac destination is separate from the log and a stale confirmation never moves another task",
  ()=>station(async(p,s,open)=>{
    const [a,b]=s.jobs.filter(j=>j.state==="running");
    s.slots=5;
    const requests=[];
    await p.route("**/mac", async r=>{
      const fields=Object.fromEntries(new URLSearchParams(r.request().postData()));
      requests.push(fields);
      s.mac={...s.mac,phase:"reserved",revision:"new",job:b.id,project:b.meta.project};
      await r.fulfill({status:204});
    });
    for(const width of [800,1280]){
      s.mac={configured:true,online:true,projects:s.projects.map(j=>j.name),free_mib:1900,revision:"old"};
      s.jobs=[a,{...b,state:"queued",started:null}];
      await p.setViewportSize({width,height:width*5/8});
      await open();
      await p.locator("[data-view=waiting]").click();
      const button=p.locator("[data-mac]");
      await button.tap();
      await p.locator("#mac-dialog").waitFor();
      await p.keyboard.press("Escape");
      await p.locator("#waiting .job-title").tap();
      await p.locator("#station-dialog").waitFor();
      await p.keyboard.press("Escape");
      await button.tap();
      s.jobs=[a,b];
      await p.evaluate(()=>refresh());
      const confirm=p.locator("#mac-confirm");
      assert.ok(await confirm.isDisabled());
      await p.keyboard.press("Escape");
      s.jobs=[a,{...b,state:"queued",started:null}];
      await p.evaluate(()=>refresh());
      await p.locator("[data-view=waiting]").click();
      await button.tap();
      assert.equal(await p.locator("#mac-dialog").evaluate(d=>d.scrollHeight<=d.clientHeight+1),true);
      await confirm.tap();
      await p.waitForFunction(()=>data.mac.phase==="reserved");
      assert.equal(requests.at(-1).target,b.id);
      assert.equal(requests.at(-1).revision,"old");
      s.mac.phase="running";
      s.jobs=[a,{...b,meta:{...b.meta,executor:"mac"}}];
      await p.evaluate(()=>refresh());
      assert.equal(await p.locator("#used-count").textContent(),"1");
      assert.equal(await p.locator("#runningCount").textContent(),"2");
      const tile=p.locator(`[data-project-select="${b.meta.project}"].project-tile`);
      assert.match(await tile.innerText(),/Mac \+1/i);
      assert.equal(await tile.locator(".tile-meter").getAttribute("data-used"),a.meta.project===b.meta.project?"1":"0");
      assert.equal(await p.locator(`#running-packs [data-package="${b.id}"] .packet-code`).textContent(),"MAC");
      const lamps=p.locator(".bay-load-lamps i");
      assert.equal(await lamps.evaluateAll(nodes=>nodes.filter(n=>n.classList.contains("lit")).length),
        Math.ceil(await lamps.count()/s.slots));
      await p.locator("#edit-limits").tap();
      assert.equal(await p.locator("#limit-load").innerText(),"1 em execução · 4 vagas nominais");
      await p.locator("#dismiss-limits").tap();
    }
    assert.equal(requests.length,2);
  }));

test("one-shot project selection and offline or insufficient memory",()=>station(async(p,s,open)=>{
  s.jobs=[];
  s.mac={configured:true,online:false,projects:s.projects.map(j=>j.name),free_mib:800};
  await open();
  await p.locator("#mac-open").tap();
  const confirm=p.locator("#mac-confirm");
  assert.ok(await confirm.isDisabled());
  s.mac.online=true;
  await p.evaluate(()=>refresh());
  assert.match(await p.locator("#mac-note").textContent(),/Memória/);
  s.mac.free_mib=1700;
  await p.evaluate(()=>refresh());
  await p.locator("#mac-project").selectOption(s.projects[1].name);
  let sent;
  await p.route("**/mac",async r=>{
    sent=Object.fromEntries(new URLSearchParams(r.request().postData()));
    await r.fulfill({status:204});
  });
  await confirm.press("Enter");
  await p.locator("#mac-dialog").waitFor({state:"hidden"});
  assert.equal(sent.target,s.projects[1].name);
  assert.equal(sent.action,"next");
}));
