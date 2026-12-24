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
      s.mac.assist_enabled=true;
      await p.evaluate(()=>refresh());
      assert.equal(await p.locator("#mac-state").textContent(),"Auto");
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
  await p.locator("[data-mac-project]").nth(1).tap();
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

test("Mac picker keeps project identity, position and focus across arrivals",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  s.projects.push({name:"norte",color:4},{name:"sul",color:5});
  s.jobs=[a];
  s.mac={configured:true,online:true,projects:s.projects.map(j=>j.name),free_mib:2600,revision:"one"};
  await open();
  await p.locator("#mac-open").tap();
  const confirm=p.locator("#mac-confirm");
  const cards=p.locator("[data-mac-project]");
  const first=cards.first();
  const project=await first.getAttribute("data-mac-project");
  assert.equal(project,a.meta.project);
  assert.equal(await first.getAttribute("aria-pressed"),"true");
  const tile=p.locator(`#projects [data-project-select="${project}"]`);
  assert.equal(await tile.getAttribute("data-mac-preview"),"");
  assert.equal(await tile.locator(".project-emblem").getAttribute("data-icon"),
    await first.locator(".project-emblem").getAttribute("data-icon"));
  const pos=await confirm.boundingBox();
  const job={...b,state:"queued",started:null,meta:{...b.meta,project}};
  s.jobs.push(job);
  await p.evaluate(()=>refresh());
  assert.ok(await confirm.isDisabled());
  assert.equal(await first.evaluate(el=>el===document.activeElement),true);
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Enter");
  assert.equal(await cards.nth(1).getAttribute("aria-pressed"),"true");
  await p.keyboard.press("ArrowLeft");
  await p.keyboard.press("Enter");
  assert.equal(await confirm.textContent(),"Enviar ao Mac");
  assert.deepEqual(await confirm.boundingBox().then(r=>[r.y,r.height]),[pos.y,pos.height]);
  assert.ok((await p.locator("#mac-meta").textContent()).includes(b.id));
  s.jobs=[a,{...job,id:"another"}];
  await p.evaluate(()=>refresh());
  assert.ok(await confirm.isDisabled());
  await first.tap();
  let sent;
  await p.route("**/mac",async r=>{
    sent=Object.fromEntries(new URLSearchParams(r.request().postData()));
    await r.fulfill({status:204});
  });
  await confirm.tap();
  await p.locator("#mac-dialog").waitFor({state:"hidden"});
  assert.equal(sent.target,"another");
  assert.equal(sent.action,"send");
}));

test("Mac button stays inside the rails and the reservation highlights only its project",()=>station(async(p,s,open)=>{
  const running=s.jobs.find(j=>j.state==="running");
  s.jobs=[running];
  const project=running.meta.project;
  const mac={configured:true,online:true,projects:s.projects.map(j=>j.name),free_mib:2048};
  const trigger=p.locator("#mac-open");
  for (const [width,height] of [[800,500],[1280,800],[375,812]]) {
    await p.setViewportSize({width,height});
    s.mac={...mac,project,phase:"armed",expires:Date.now()/1000+300,revision:"reserved"};
    await open();
    assert.equal(await p.locator("#mac-state").textContent(),"Reservado");
    const selected=p.locator('#projects [data-mac-phase="armed"]');
    assert.equal(await selected.count(),1);
    assert.equal(await selected.getAttribute("data-project-select"),project);
    assert.match(await selected.getAttribute("aria-label"),/Mac reservado até \d\d:\d\d/);
    await trigger.tap();
    assert.equal(await p.locator("#mac-confirm").textContent(),"Desfazer reserva");
    await p.keyboard.press("Escape");
    for (const phase of ["armed","reserved","running",null]) {
      if (phase!=="armed") {
        s.mac=phase?{...mac,phase,project,job:running.id}:mac;
        await p.evaluate(()=>refresh());
      }
      assert.ok(await trigger.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1 &&
          [...el.children].every(child=>{
            const c=child.getBoundingClientRect();
            return c.left>=r.left && c.right<=r.right && c.bottom<=r.bottom && c.top>=r.top;
          });
      }),width+" "+phase);
    }
    assert.equal(await selected.count(),0);
  }
}));

test("only the head of each project can go to the Mac as the queue moves",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  const queued=(source,id,created)=>({...source,state:"queued",started:null,id,created});
  s.jobs=[queued(a,"later",2),queued(b,"other",3),queued(a,"first",1)];
  s.mac={configured:true,online:true,projects:s.projects.map(j=>j.name),free_mib:4096};
  await p.setViewportSize({width:1280,height:800});
  await open();
  await p.locator("[data-view=waiting]").tap();
  const targets=()=>p.locator("#waiting [data-mac]").evaluateAll(nodes=>nodes.map(n=>n.dataset.mac));
  assert.deepEqual(await targets(),["first","other"]);
  assert.ok(await p.locator('[data-job="later"] .job-title').isVisible());
  s.jobs.pop();
  await p.evaluate(()=>refresh());
  assert.deepEqual(await targets(),["later","other"]);
}));

test("Mac preparation opens the exact log outside the filter and restores focus",()=>station(async(p,s,open)=>{
  const [a,b]=s.jobs.filter(j=>j.state==="running");
  s.jobs=[a,{...b,state:"queued",started:null}];
  s.mac={configured:true,online:true,projects:s.projects.map(j=>j.name),free_mib:4096,
    project:b.meta.project,job:b.id,phase:"reserved",revision:"preparing"};
  await p.route("**/logs/"+b.id,r=>r.fulfill({body:"Saída do Mac"}));
  await open();
  await p.locator('#projects [data-project-select="'+a.meta.project+'"]').tap();
  const trigger=p.locator("#mac-open");
  await trigger.tap();
  assert.equal(await p.locator("#mac-title").innerText(),"Preparando no Mac");
  assert.ok(await p.locator("#mac-confirm").isVisible());
  s.jobs[1]={...b,meta:{...b.meta,executor:"mac"}};
  await p.locator("#mac-confirm").focus();
  s.mac={...s.mac,phase:"running",revision:"running"};
  await p.evaluate(()=>refresh());
  assert.ok(await p.locator("#mac-confirm").isHidden());
  assert.equal(await p.evaluate(()=>document.activeElement.id),"mac-close");
  await p.locator("#mac-log").tap();
  await p.locator("#dialog-log").getByText("Saída do Mac").waitFor();
  assert.match(await p.locator("#dialog-context").innerText(),/MacBook/);
  assert.equal(await p.locator("dialog[open]").count(),1);
  await p.keyboard.press("Escape");
  await p.waitForFunction(()=>document.activeElement.id==="mac-open");
  assert.equal(await p.locator("#filter").inputValue(),a.meta.project);
  await trigger.tap();
  s.mac={...s.mac,job:a.id,project:a.meta.project,revision:"other"};
  await p.evaluate(()=>refresh());
  assert.ok(await p.locator("#mac-log").isHidden());
  assert.match(await p.locator("#mac-note").innerText(),/destino mudou/);
}));

test("Mac picker reports a blocked worker and keeps a rejection through polling",()=>station(async(p,s,open)=>{
  s.jobs=[];
  s.mac={configured:true,online:true,projects:[],free_mib:0,reason:"Docker indisponível"};
  await open();
  assert.equal(await p.locator("#mac-state").innerText(),"Bloqueado");
  await p.locator("#mac-open").tap();
  const confirm=p.locator("#mac-confirm");
  assert.ok(await confirm.isDisabled());
  assert.equal(await p.locator("#mac-note").innerText(),s.mac.reason);
  s.mac={...s.mac,projects:s.projects.map(j=>j.name),free_mib:3000,reason:""};
  await p.evaluate(()=>refresh());
  let attempts=0;
  await p.route("**/mac",r=>{
    attempts++;
    return r.fulfill({status:409,body:"Reserva recusada pelo executor"});
  });
  await confirm.tap();
  await p.waitForFunction(()=>byId("mac-note").textContent.includes("recusada"));
  await p.evaluate(()=>refresh());
  assert.equal(await p.locator("#mac-note").innerText(),"Reserva recusada pelo executor");
  assert.equal(attempts,1);
  await p.locator("[data-mac-project]").nth(1).tap();
  assert.ok(await confirm.isEnabled());
  assert.doesNotMatch(await p.locator("#mac-note").innerText(),/recusada/);
  s.instance="replacement";
  await p.evaluate(()=>refresh());
  assert.ok(await p.locator("#mac-dialog").isHidden());
  assert.equal(attempts,1);
}));

test("Mac clock follows station time, leaves expiry to the Deck and switches to elapsed time",()=>station(async(p,s,open)=>{
  const stamp=1700000000;
  await p.clock.install({time:new Date("2030-01-01T00:00:00Z")});
  const job=s.jobs.find(j=>j.state==="running");
  const project=job.meta.project;
  s.jobs=[];
  s.observed_at=stamp-20;
  s.mac={configured:true,online:true,projects:[project],free_mib:4096,project,
    phase:"armed",revision:"armed",expires:stamp+2};
  await open();
  await p.clock.pauseAt(new Date("2030-01-01T00:00:05Z"));
  // Advancing the browser clock can start a poll with the previous fixture.
  // Ask for a follow-up and wait for the station to publish this exact sample.
  async function observe() {
    await p.evaluate(()=>fromStream());
    await p.waitForFunction(({observed_at,mac})=>!offline && data.observed_at===observed_at &&
      data.mac.revision===mac.revision && data.mac.online===mac.online, s);
  }
  s.observed_at=stamp+0.25;
  await observe();
  const read=()=>p.locator("#mac-clock").textContent();
  const trigger=p.locator("#mac-open");
  await trigger.evaluate(el=>el.click());
  assert.equal(await read(),"00:02");
  await p.clock.runFor(1000);
  assert.equal(await read(),"00:01");
  await p.clock.runFor(1100);
  assert.equal(await read(),"00:00");
  assert.equal(await p.locator("#mac-state").textContent(),"Reservado");
  await p.locator("#mac-close").evaluate(el=>el.click());
  s.observed_at=stamp+10.25;
  s.jobs=[{...job,state:"queued",started:null}];
  s.mac={...s.mac,phase:"reserved",revision:"preparing",job:job.id,expires:stamp+130};
  await observe();
  await trigger.evaluate(el=>el.click());
  assert.equal(await read(),"02:00");
  s.jobs=[{...job,started:stamp-49,meta:{...job.meta,executor:"mac"}}];
  s.mac={...s.mac,phase:"running",revision:"running",expires:stamp+900};
  await observe();
  assert.equal(await read(),"00:59");
  await p.clock.runFor(1000);
  assert.equal(await read(),"01:00");
  s.mac.online=false;
  await observe();
  assert.ok(await p.locator("#mac-clock").isHidden());
  assert.equal(await p.locator("#mac-status").innerText(),"Sem sinal");
  assert.ok(await p.locator("#mac-log").isVisible());
}));
