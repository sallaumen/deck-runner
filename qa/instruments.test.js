import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { webkit } from "playwright";

test("command deck: durable history, resource pressure, 32 active and 76 queued, offline", {timeout: 45000}, async () => {
  const fixture = fileURLToPath(new URL("../scripts/preview.py", import.meta.url));
  const service = spawn("python3", ["-u", fixture, "--port", "0"], {stdio: ["ignore", "pipe", "inherit"]});
  const output = createInterface({input:service.stdout});
  let browser, context;
  try {
    const [line] = await once(output, "line", {signal: AbortSignal.timeout(8000)});
    const url = new URL(line.match(/http:\/\/\S+/)[0]);
    browser = await webkit.launch();
    context = await browser.newContext({viewport:{width:1280,height:800}, reducedMotion:"reduce",hasTouch:true});
    const page = await context.newPage();
    const base = await (await page.request.get(url.origin + "/api/status")).json();
    const activity = await (await page.request.get(url.origin + "/api/activity?hours=6")).json();
    const series = n => Array.from({length:24}, (_, i) => i % n);
    const queue = {queued:series(7), running:series(5), finished:series(11),
      queued_peak:series(7).map(n=>n+4), running_peak:series(5).map(n=>n+1)};
    let history = {...activity, queue};
    let shown = {...base, instance:"qa", jobs:[],vcn_percent:0};
    let acceleratorActive=[];
    await page.route("**/api/telemetry", r=>r.fulfill({json:{
      instance:"qa",gpu_clock_mhz:1500,battery:{percent:98,status:"idle",external_power:true}
    }}));
    await page.route("**/api/accelerators?hours=6", route=>route.fulfill({json:{active:acceleratorActive}}));
    await page.route("**/api/activity?hours=*", route => route.fulfill({json:history}));
    await page.route("**/api/status", route => shown ? route.fulfill({json:{...shown, observed_at:Date.now()/1000}}) : route.abort());
    const observe = async () => {
      await page.evaluate(()=>fromStream());
      await page.waitForFunction(expected => expected === null ? offline :
        data && !offline && Object.entries(expected).every(([key,value]) => key === 'observed_at' || JSON.stringify(data[key]) === JSON.stringify(value)), shown);
    };
    const first = '2026-11-25', today = '2026-12-10', start = '2026-09-18';
    const days = {'2026-11-26':4,'2026-12-03':9,'2026-12-09':5,'2026-12-10':100};
    await page.route('**/api/weekly', route => route.fulfill({json:{today,start,first,days}}));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url.href);
    await page.waitForFunction(() => document.body.dataset.load === "idle");
    await page.waitForFunction(() => document.querySelector("#flow-period").textContent.includes("6 h"));
    assert.equal(await page.locator("#flow-queued").innerText(), "0");
    assert.equal(await page.locator('.shelf-log').count(),0);
    // Inspect the transition timeline directly, without depending on polling speed.
    // Let the initial telemetry and resize renders finish before injecting
    // successive values into the same CPU instrument.
    await page.waitForFunction(() => hardware && !hardwarePending && !acceleratorPending);
    await page.evaluate(() => document.fonts.ready);
    const cpu = page.locator('#cpu-instrument .meter-fill');
    // Keep each sequence in one browser turn. Otherwise a telemetry or
    // ResizeObserver render can inject the fixture's 37% between samples.
    const seriesAt = values => cpu.evaluate((fill, values) => {
      const scale = () => new DOMMatrix(getComputedStyle(fill).transform).a;
      return values.map(value => {
        scale();
        setInstrument("cpu", value == null ? "—" : value + "%", value);
        const motion = fill.getAnimations()[0];
        if (!motion) return [fill.offsetWidth ? scale() : null];
        motion.pause();
        const samples = [0, .12, .72, 1].map(t => {
          motion.currentTime = motion.effect.getTiming().duration * t;
          return scale();
        });
        motion.finish();
        return samples;
      });
    }, values);
    assert.deepEqual(await seriesAt([25]), [[.25]], "Reduced motion");
    await page.emulateMedia({reducedMotion:"no-preference"});
    const [,initial,meterUp,meterDown,repeated,missing,resumed] = await seriesAt([null,25,75,25,25,null,50]);
    assert.deepEqual(initial, [.25]);
    const [low, rising, above, high] = meterUp;
    assert.ok(low === .25 && low < rising && rising < high && high === .75 && above > high);
    const [, falling, below, settled] = meterDown;
    assert.ok(high > falling && falling > settled && settled === .25 && below < settled);
    assert.deepEqual(repeated, [.25], "Repeated sample");
    assert.deepEqual(missing, [null], "Missing signal");
    assert.deepEqual(resumed, [.5], "No interpolation across a gap");
    await page.emulateMedia({reducedMotion:"reduce"});
    await observe();
    const receipts = base.jobs.filter(j=>Number.isFinite(j.finished));
    shown = {...shown, jobs:receipts};
    await observe();
    await page.locator('[data-view=history]').tap();
    const ticket = page.locator('.history-row').first();
    const firstId = await ticket.getAttribute("data-job");
    const record = receipts.find(j=>j.id===firstId);
    assert.equal(await ticket.locator('.ticket-runtime').innerText(),await page.evaluate(j=>stopwatch(Math.floor(j.finished-j.started)),record));
    assert.equal(await ticket.locator('small svg path').getAttribute('d'),
      await page.evaluate(name=>projectGlyphs[projectIcon(name)],record.meta.project));
    await page.locator('[data-view=projects]').tap();
    const shelf = page.locator('.shelf-log');
    assert.equal(await shelf.count(),Math.min(5,receipts.length));
    assert.equal(await shelf.last().getAttribute('href'),await page.locator('#trend a').last().getAttribute('href'));
    const extra = {...receipts[0],id:'old',finished:Math.min(...receipts.map(j=>j.finished))-86400,
      meta:{...receipts[0].meta,label:'<b>Integração</b> ' + 'arquivos'.repeat(20)}};
    shown = {...shown,jobs:[extra,...receipts]};
    await observe();
    assert.equal(await shelf.count(),5);
    assert.equal(await shelf.first().locator('.delivery span').textContent(),extra.meta.label+' · '+extra.meta.project);
    const checkDelivery = async link => {
      assert.equal(await page.locator('.delivery:visible').count(),1);
      const receipt = link.locator('.delivery');
      assert.ok(await receipt.isVisible());
      const title = await link.getAttribute('aria-label');
      for (const field of await receipt.locator('time,strong,span').allTextContents())
        for (const word of field.split(' · ')) assert.ok(title.includes(word));
      assert.ok(await receipt.evaluate(el=>{
        const bay = el.closest('.idle-dock').getBoundingClientRect();
        const row = el.closest('.dock-shelf').getBoundingClientRect();
        const bounds = el.getBoundingClientRect();
        return bounds.top>=row.bottom && bounds.bottom<=bay.bottom && bounds.right<=bay.right &&
          row.top>=bay.top && row.right<=bay.right;
      }));
    };
    for (const width of [320,800,1280]) {
      await page.setViewportSize({width,height:width===320 ? 812 : width*5/8});
      await page.mouse.move(0,0);
      await checkDelivery(shelf.last());
      await shelf.first().hover();
      await checkDelivery(shelf.first());
      await shelf.nth(1).focus();
      await checkDelivery(shelf.nth(1));
      await page.mouse.move(0,0);
      await shelf.nth(1).press('Enter');
      await page.locator('#dialog-log').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.shelf-log:focus').waitFor();
      await checkDelivery(shelf.nth(1));
      await page.locator('[data-view=running]').focus();
      await checkDelivery(shelf.last());
    }
    await shelf.last().tap();
    await page.locator('#dialog-log').waitFor();
    await page.keyboard.press('Escape');
    shown = {...shown, jobs:[]};
    await observe();
    await page.locator('#weekly-open').waitFor();
    await page.waitForFunction(()=>!document.getElementById('weekly-open').disabled);
    await page.locator('.weekly-cell').first().tap();
    assert.match(await page.locator('#weekly-date').innerText(),/Sem histórico/);
    assert.equal(await page.locator('#day-before').getAttribute('aria-disabled'),'true');
    assert.equal(await page.locator('#weekdays span').count(),7);
    await page.locator('.daily-counts .today').tap();
    assert.equal(await page.locator('#day-after').getAttribute('aria-disabled'),'true');
    await page.locator('#day-before').tap();
    assert.match(await page.locator('#weekly-date').innerText(),/5 envios/);
    await page.locator('#day-after').tap();
    assert.match(await page.locator('#weekly-date').innerText(),/100 envios/);
    await page.locator('.weekly-table').press('ArrowLeft');
    assert.match(await page.locator('#weekly-date').innerText(),/5 envios/);
    await page.locator("#day-peak").tap();
    assert.match(await page.locator("#weekly-date").innerText(),/9 envios/);
    assert.equal(await page.locator(".peak-day[aria-current]").count(),1);
    assert.match(await page.locator('#day-change').innerText(),/^\+5 vs/);
    assert.equal(await page.locator('.same-weekday').count(),12);
    await page.locator('.weekly-table').press('PageDown');
    assert.match(await page.locator('#weekly-date').innerText(),/4 envios/);
    assert.equal(await page.locator('#day-change').innerText(),'');
    await page.locator("#day-today").tap();
    assert.match(await page.locator('#day-change').innerText(),/parcial/);
    assert.match(await page.locator("#weekly-date").innerText(),/100 envios/);
    const comparison = page.locator('#weekly-comparison');
    assert.deepEqual(await comparison.locator('b').allTextContents(),['14 envios','4 envios']);
    assert.match(await comparison.innerText(),/\+10 .*2 de 7 dias ativos .*pico de 9/);
    await page.getByRole('button',{name:'14 dias',exact:true}).tap();
    assert.deepEqual(await comparison.locator('b').allTextContents(),['18 envios','Sem série completa']);
    await page.getByRole('button',{name:'28 dias',exact:true}).tap();
    assert.match(await comparison.innerText(),/Histórico insuficiente/);
    assert.equal(await page.locator('#weekly-period [aria-pressed=true]').innerText(),'28 dias');
    assert.equal(await page.locator('#weekly-totals tr').count(),12);
    const daily=page.locator('.daily-counts span');
    assert.equal(await daily.count(),84);
    assert.equal(await daily.last().textContent(),'–');
    assert.equal(await daily.nth(6).textContent(),'100');
    assert.equal(await daily.nth(5).textContent(),'5');
    assert.equal(await daily.nth(4).textContent(),'0');
    assert.match(await page.locator('#weekly-totals tr').last().innerText(), /Sem histórico/);
    await page.evaluate(()=>renderWeeklyDetails(Array.from({length:84},(_,i)=>i===83?500:i>=55?2:1),Array(84).fill('UTC'),611,84));
    assert.deepEqual(await comparison.locator('b').allTextContents(),['56 envios','28 envios']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#weekly-dialog').isVisible(),false);

    await page.locator("#flow-toggle").tap();
    await page.locator("#inspect-activity").tap();
    const flowValues = page.locator("#interval-rows td");
    assert.deepEqual(await flowValues.allTextContents(),["2","6","3","4","1"]);
    await page.locator("#interval-prev").tap();
    assert.deepEqual(await flowValues.allTextContents(),["1","5","2","3","0"]);
    await page.keyboard.press("Escape");
    await page.locator("#flow-toggle").tap();
    const inspect = page.locator("#inspect-activity");
    assert.equal(await page.locator('[data-peak=requests]').evaluate(el=>getComputedStyle(el).opacity),'1');
    await page.locator('#request-plot [data-bucket="0"]').tap();
    assert.equal(await page.locator('#interval-prev').getAttribute('aria-disabled'), 'true');
    const readings = page.locator('#interval-rows tr');
    const counts = i => Object.fromEntries(activity.projects.map(r=>[r.name, r.requests[i]]));
    const visibleCounts = () => readings.evaluateAll(rows =>
      Object.fromEntries(rows.map(r=>[r.cells[0].textContent, Number(r.cells[1].textContent)])));
    assert.deepEqual(await visibleCounts(), counts(0));
    await page.locator('#interval-next').tap();
    assert.deepEqual(await visibleCounts(), counts(1));
    await page.keyboard.press('Escape');
    await inspect.press('Enter');
    assert.deepEqual(await visibleCounts(), counts(23));
    assert.equal(await page.locator('#interval-next').getAttribute('aria-disabled'), 'true');
    await page.locator('#interval-back').tap();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'inspect-activity');
    await inspect.tap();
    const lastTrace = readings.filter({has:page.locator("button:enabled")}).last();
    const project = await lastTrace.locator("button").textContent();
    assert.ok(!(await page.locator("#activity-totals button").allTextContents()).includes(project));
    await lastTrace.locator("td").last().tap();
    assert.equal(await page.locator("#activity-totals [aria-pressed=true]").textContent(),project);
    assert.equal(await page.locator("#request-plot .lit").first().getAttribute("data-project"),project);
    const seriesPeak=activity.projects.find(r=>r.name===project).requests;
    const bucket=seriesPeak.lastIndexOf(Math.max(...seriesPeak));
    await page.locator('[data-peak=requests]').tap();
    assert.deepEqual(await visibleCounts(),counts(bucket));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator("#filter").inputValue(),"");
    await page.locator("#activity-totals tr:has([aria-pressed=true]) td").first().tap();
    assert.equal(await page.locator("#request-plot .lit").count(),0);
    assert.equal(await page.locator("#running-packs .rail-pack.vacant").count(),5);
    assert.equal(await page.locator(".bay-load-lamps .lit").count(),0);
    assert.equal(await page.locator("#vcn-value").innerText(),"0%");
    await page.getByText("Fonte externa",{exact:true}).waitFor();
    assert.equal(await page.locator('#battery-value').innerText(),'98%');
    assert.equal(await page.locator('#thermal-detail').innerText(),'1500 MHz');
    shown = {...shown, disk_free:null};
    await observe();
    assert.equal(await page.locator("#connection").innerText(), "Executor ativo");
    assert.equal(await page.locator("#summary-name").textContent(), "Pronto para testar");
    assert.equal(await page.locator("#disk").innerText(), "—");
    await page.locator("#open-storage").tap();
    const leader = page.locator("#storage-projects th").first();
    assert.equal(await leader.textContent(),"sinal");
    await page.locator('.storage-projects [data-disk-sort="0"]').tap();
    assert.equal(await leader.textContent(),"atlas");
    await page.locator('.storage-projects [data-disk-sort="1"]').tap();
    assert.equal(await leader.textContent(),"sinal");
    assert.equal(await leader.locator("progress").evaluate(el=>el.position),1);
    assert.match(await page.locator("#disk-headroom").innerText(), /indisponível/);
    assert.doesNotMatch(await page.locator("#disk-policy").innerText(), /0 B livres/);
    shown = {...shown, disk_free:base.disk_admit - 256 * 1024 ** 2};
    await observe();
    assert.equal(await page.locator("#connection").innerText(), "Envios bloqueados");
    assert.equal(await page.locator("#station-load").textContent(), "Disco baixo");
    assert.match(await page.locator("#disk-headroom").innerText(), /256 MiB/);
    assert.match(await page.locator("#pet-detail").textContent(), /256 MiB/);
    await page.keyboard.press("Escape");
    shown = {...shown, disk_free:base.disk_admit};
    await observe();
    assert.equal(await page.locator("#connection").innerText(), "Executor ativo");
    assert.equal(await page.locator("#disk-instrument").getAttribute("data-blocked"), "false");
    assert.equal(await page.locator("#disk-instrument").getAttribute("data-tone"), "critical");
    shown = {...shown, disk_free:base.disk_free};
    await observe();
    acceleratorActive=[{state:"running",engine:"vulkan"}];
    await page.evaluate(()=>{acceleratorRead=0;return refreshAccelerators();});
    await page.waitForFunction(()=>document.body.dataset.scene==="working");
    assert.equal(await page.locator("#station-load").textContent(),"Acelerando");
    assert.equal(await page.locator(".bay").getAttribute("data-working"),"true");
    assert.equal(await page.locator('.idle-dock').count(),0);
    assert.equal(await page.locator('#summary-name').textContent(),'Acelerando');
    assert.equal(await page.locator('#running-packs .loaded').count(),0);
    for (const [state,signal] of [['waiting','Aguardando'],['uploading','Enviando'],['returning','Retornando']]) {
      acceleratorActive=[{state,engine:'vaapi',waiting_reason:'shared_memory'}];
      await page.evaluate(()=>{acceleratorRead=0;return refreshAccelerators();});
      assert.equal(await page.locator('#station-load').textContent(),signal);
      assert.equal(await page.locator('#attention-action').getAttribute('data-action'),'motors');
      assert.equal(await page.locator('.bay').getAttribute('data-working'),'false');
      if(state==='waiting') assert.match(await page.locator('#pet-detail').textContent(),/memória/);
    }
    acceleratorActive=[];
    await page.evaluate(()=>{acceleratorRead=0;return refreshAccelerators();});
    assert.equal(await page.locator('#station-load').textContent(),'Ocioso');
    assert.equal(await page.locator("#flow-running").innerText(), "0");
    shown={...shown,cpu_percent:96};
    await observe();
    assert.equal(await page.locator('body').getAttribute('data-scene'),'pressure');
    assert.equal(await page.locator('body[data-hot]').count(),1);
    assert.equal(await page.locator('#station-load').textContent(),'Carga alta');
    assert.equal(await page.locator('.bay-load-lamps .lit').count(),0);
    assert.match(await page.locator('#attention-title').textContent(),/alta carga/);
    assert.equal(await page.locator('#summary-name').textContent(),'Carga elevada');
    assert.equal(await page.locator('.idle-dock').count(),0);
    assert.equal(await page.locator('#pet-detail').textContent(),'CPU 96%');
    shown={...shown,gpu_percent:99,vcn_percent:92};
    await observe();
    assert.equal(await page.locator('#pet-detail').textContent(),'GPU 99% · CPU 96% · VCN 92%');
    assert.equal(await page.locator('#vcn-readout').getAttribute('data-tone'),'critical');
    assert.equal(await page.locator('#attention-action').getAttribute('data-action'),'motors');
    await page.setViewportSize({width:375,height:812});
    await page.locator('body[data-art="ready"]').waitFor();
    assert.ok(await page.locator('#pet-title').evaluate(el=>el.scrollWidth<=el.clientWidth));
    const bubble=await page.locator('#pet-console').boundingBox();
    const heading=await page.locator('#summary').boundingBox();
    assert.ok(heading.width>=290 && heading.y+heading.height<=bubble.y);
    await page.setViewportSize({width:1280,height:800});
    shown={...shown,cpu_percent:base.cpu_percent,gpu_percent:base.gpu_percent,vcn_percent:0};
    await observe();

    assert.equal(await page.locator("#gpu").innerText(), "12%");
    assert.match(await page.locator('[data-series="queued"] .flow-peak').getAttribute("d"), /^M.*L/);
    assert.match(await page.locator('[data-series="queued"] .flow-scale').innerText(), /Pico 10/);
    assert.equal(await page.locator("#flow-finished").innerText(), String(queue.finished.at(-1)));
    const job = base.jobs.find(j => j.state === "running");
    const now = Date.now()/1000;
    shown={...shown,jobs:[5,1,4,2,0,3].map(i=>({...job,id:String(i),state:i===4?'failed':'passed',finished:now-5+i}))};
    await observe();
    assert.deepEqual(await page.locator('.tile-record i').evaluateAll(marks=>marks.map(mark=>mark.className)),
      ['passed','passed','passed','failed','passed']);
    for (const [command,output,expected] of [
      [['python3','-m','unittest'],'Ran 3 tests in 0.31s\r\n\r\nOK','unittest · 3 testes em 0.31s · OK'],
      [['node','--test'],'# tests 5\n# suites 1\n# pass 4\n# fail 1','Node · testes 5 · suítes 1 · aprovações 4 · falhas 1'],
      [['npm','test'],'# tests 5\n# suites 1',''],
      [['node','script.js'],'Ran 1 test in 1s\n\nOK',''],
    ]) {
      shown={...shown,jobs:[{...job,state:'passed',finished:now,meta:{...job.meta,command}}]};
      await observe();
      await page.route('**/logs/*',r=>r.fulfill({body:output}));
      await page.locator('#trend a').first().click();
      await page.locator('#dialog-log').waitFor();
      assert.equal(await page.locator('#suite-summary').isVisible(),!!expected);
      if(expected) assert.equal(await page.locator('#suite-summary').innerText(),expected);
      await page.keyboard.press('Escape');
      await page.unroute('**/logs/*');
    }
    const pair = ['mecanica','observador-x'];
    shown = {...shown,jobs:pair.map((project,i)=>({...job,id:String(i),meta:{...job.meta,project}}))};
    await observe();
    for (const width of [800,1280]) {
      await page.setViewportSize({width,height:width*5/8});
      const heading = page.locator('#summary-name span');
      assert.deepEqual(await heading.allTextContents(),pair);
      assert.ok(await heading.evaluateAll(items=>items.every(e=>e.scrollWidth<=e.clientWidth)));
    }
    const longNames=['observatorio-de-qualidade','laboratorio-de-integracao','atlas'];
    shown={...shown,jobs:longNames.map((project,i)=>({...job,id:String(i),meta:{...job.meta,project}}))};
    await observe();
    for(const width of [800,1280]) {
      await page.setViewportSize({width,height:width*5/8});
      const labels = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const items = [...document.querySelectorAll('#summary-name span')];
        render();
        return items.map(el => ({name:el.textContent, width:el.clientWidth, attached:el.isConnected}));
      });
      assert.deepEqual(labels.map(item => item.name), longNames.slice(0, 2));
      assert.ok(labels.every(item => item.attached && item.width >= 70), JSON.stringify(labels));
      assert.equal(await page.locator('#summary-more').innerText(),'+1');
    }
    const active = Array.from({length:32}, (_,i)=>({...job,id:"active-"+i,started:now-70-i,created:now-100-i}));
    const waiting = Array.from({length:76}, (_,i)=>({...job,id:"queued-"+i,state:"queued",started:null,created:now-40-i}));
    // Four similar jobs in non-sequential lanes. A departure changes the
    // page, but must never renumber the workers or their log headers.
    {
      const snapshot = shown;
      const jobs = [3,0,5,1].map((lane,i)=>({
        ...active[i],started:now-50+i,meta:{...active[i].meta,lane}
      }));
      const tags = page.locator('#running-packs .numbered');
      const badges = page.locator('#running .task-lane');
      await page.route('**/logs/*',route=>route.fulfill({body:'ok'}));
      for (const width of [800,1280]) {
        await page.setViewportSize({width,height:width*5/8});
        shown = {...snapshot,jobs,slots:8,project_slots:6};
        await observe();
        await page.locator('[data-view=running] .task-tab-label').tap();
        assert.deepEqual(await tags.allTextContents(),['04','01','06','02']);
        assert.deepEqual(await badges.allTextContents(),width===800 ? ['04','01'] : ['04','01','06','02']);
        assert.equal(await tags.locator('svg').count(),width===800 ? 0 : 4);
        assert.ok(await tags.evaluateAll(nodes=>nodes.every(el=>{
          const pack = el.parentElement.getBoundingClientRect(), box = el.getBoundingClientRect();
          return box.bottom<=pack.bottom && box.left>=pack.left && el.scrollWidth<=el.clientWidth;
        })));
        await page.locator('#running .job-title').first().tap();
        assert.match(await page.locator('#dialog-context').innerText(),/Vaga 04/);
        await page.locator('#dialog-back').tap();
        shown = {...shown,jobs:jobs.slice(1)};
        await observe();
        assert.deepEqual(await tags.allTextContents(),['01','06','02']);
        assert.equal(await badges.first().textContent(),'01');
        shown = {...shown,alive:false};
        await observe();
        assert.equal(await tags.count(),0);
        assert.equal(await badges.count(),0);
      }
      await page.unroute('**/logs/*');
      shown = snapshot;
      await observe();
    }
    // Twelve active tasks are only three quarters of a sixteen-slot project.
    const meter = page.locator('.tile-meter .meter-fill').first();
    const occupied = async (n, limit = 16) => {
      shown = {...shown, slots:32, project_slots:limit, jobs:[...active.slice(0,n),...waiting]};
      await observe();
      return meter.evaluate(fill => {
        const scale = () => new DOMMatrix(getComputedStyle(fill).transform).a;
        const motion = fill.getAnimations()[0];
        if (!motion) return [scale()];
        motion.pause();
        const result = [0, .12, 1].map(fraction => {
          motion.currentTime = fraction * motion.effect.getTiming().duration;
          return scale();
        });
        motion.finish();
        return result;
      });
    };
    const beforeMeter = shown;
    assert.deepEqual(await occupied(12), [.75]);
    assert.match(await page.locator('.tile-state').first().textContent(), /^12\/16/);
    assert.equal(await page.locator('.tile-queue').first().textContent(), "▣ 76");
    await page.emulateMedia({reducedMotion:"no-preference"});
    const down = await occupied(4);
    assert.ok(down[0] === .75 && down[1] < .75 && down[1] > .25 && down[2] === .25);
    assert.deepEqual(await occupied(4), [.25]);
    assert.deepEqual(await occupied(4, 32), [.125], "Changed denominator");
    await page.emulateMedia({reducedMotion:"reduce"});
    shown = {...beforeMeter, jobs:[...active,...waiting], slots:32, cpu_percent:96, gpu_percent:83, available_memory:512*1024**2, reason:"Limite do Deck atingido (32 em execução, limite de 32)."};
    await observe();
    await page.waitForFunction(() => document.body.dataset.load === "saturated");
    assert.equal(await page.locator("#flow-queued").innerText(), "76");
    const jump = page.locator('#work-pages .page-counter');
    assert.ok((await jump.boundingBox()).width>=44);
    assert.ok((await jump.boundingBox()).height>=22);
    await page.locator('[data-view=waiting] .task-tab-label').tap();
    await page.locator("#attention-action").tap();
    assert.equal(await page.locator("#wait-groups strong").innerText(),"76");
    assert.match(await page.locator("#wait-groups").innerText(),/Limite Deck/);
    await page.locator('#wait-groups a').first().tap();
    assert.equal(await page.locator('#wait-dialog').isVisible(),false);
    assert.match(await page.locator('#dialog-log').innerText(),/Chegada #1/);
    await page.locator('#dialog-back').tap();
    assert.ok(await page.locator('[data-view=waiting]').evaluate(el=>el===document.activeElement));
    const swipe = (x,y=0) => page.locator('.work').evaluate((el,[clientX,clientY])=>{
      for (const type of ['touchstart','touchend']) {
        const event = new Event(type,{bubbles:true,cancelable:true});
        event.touches = type==='touchstart' ? [{clientX:0,clientY:0}] : [];
        event.changedTouches = [{clientX,clientY}];
        el.dispatchEvent(event);
      }
    },[x,y]);
    await swipe(-90,80);
    await swipe(-15);
    assert.match(await jump.innerText(),/^1\//);
    await swipe(-90);
    assert.match(await jump.innerText(),/^2\//);
    await swipe(90);
    assert.match(await jump.innerText(),/^1\//);
    await jump.tap();
    const target = page.locator('#page-range');
    const lastPage = await target.getAttribute('max');
    await page.locator('#page-last').tap();
    assert.equal(await target.inputValue(), lastPage);
    await page.locator('#page-go').tap();
    assert.equal(await jump.innerText(), lastPage+'/'+lastPage);
    await jump.press('Enter');
    await page.locator('#page-first').tap();
    await page.locator('#page-dialog [data-step="10"]').tap();
    assert.equal(await target.inputValue(),'11');
    await page.keyboard.press('Escape');
    assert.equal(await jump.innerText(), lastPage+'/'+lastPage);
    await jump.tap();
    await target.press('Home');
    await target.press('Enter');
    assert.equal(await jump.innerText(), '1/'+lastPage);
    await jump.tap();
    await page.locator('#page-last').tap();
    shown = {...shown, jobs:[...active, ...waiting.slice(0,20)]};
    await observe();
    assert.ok(Number(await target.inputValue()) < Number(lastPage));
    shown = {...shown, jobs:active};
    await observe();
    assert.equal(await page.locator('#page-dialog').isVisible(),false);
    shown = {...shown, jobs:[...active,...waiting]};
    await observe();
    await page.locator('[data-view=running]').tap();
    const name = job.meta.project;
    shown.appearance = {[name]:{icon:'robot'}};
    await observe();
    assert.equal(await page.locator('#running-packs .packet-project').first().getAttribute('data-icon'),'robot');
    shown.appearance = {[name]:{icon:'cargo'}};
    await observe();
    assert.equal(await page.locator('#running-packs .packet-project').first().getAttribute('data-icon'),'cargo');
    assert.equal(await page.locator(`#projects [data-project-select="${name}"] .project-emblem`).getAttribute('data-icon'),'cargo');
    const identity = page.locator('#appearance-open');
    await identity.tap();
    await page.locator('#appearance-project').selectOption(name);
    await page.locator('#station-machine').selectOption('mac');
    assert.equal(await identity.textContent(),'Mac');
    await page.locator('#station-machine').selectOption('windows');
    assert.equal(await identity.textContent(),'Windows');
    await page.locator('#station-alias').fill('Bancada 2');
    await page.locator('#ink-grid button[aria-label="Rosa"]').tap();
    const ink = ()=>page.locator("#running-packs .loaded").first().evaluate(el=>el.style.getPropertyValue("--pack-ink"));
    assert.equal(await ink(),"#ff95b6");
    const symbols = await page.locator('#icon-grid svg path').evaluateAll(paths=>paths.map(p=>p.getAttribute('d')));
    assert.equal(new Set(symbols).size,15);
    await page.locator('#icon-grid [value=bolt]').tap();
    assert.equal(await page.locator('#cargo-preview path[transform]').getAttribute('d'),symbols[10]);
    assert.equal(await page.locator('#cargo-preview svg').getAttribute('color'),await ink());
    await page.getByRole('button',{name:'Dado',exact:true}).tap();
    await page.locator('#appearance-back').tap();
    const symbol=page.locator('#running-packs .packet-project').first();
    assert.equal(await symbol.getAttribute('data-icon'),'dice');
    shown={...shown,instance:'second'};
    await observe();
    assert.notEqual(await ink(),"#ff95b6");
    assert.equal(await identity.textContent(),'Steam Deck');
    assert.equal(await symbol.getAttribute('data-icon'),'cargo');
    shown={...shown,instance:'qa'};
    await observe();
    assert.equal(await identity.textContent(),'Bancada 2');
    assert.equal(await page.locator('#station-machine').inputValue(),'windows');
    for(const width of [800,1280]) {
      await page.setViewportSize({width,height:width*5/8});
      await observe();
      const symbols = page.locator("#running-packs .packet-code svg");
      assert.equal((await symbols.count())>0, width===800);
      if(width===800) assert.equal(await symbols.first().locator("path").getAttribute("d"),
        await page.locator("#running .task-kind-label path").first().getAttribute("d"));
      assert.ok(await page.locator('.task-rail [data-package]').evaluateAll(packs=>packs.length && packs.every(pack=>{
        const icon=pack.querySelector('svg').getBoundingClientRect();
        const text=(pack.querySelector('.packet-rank') || pack.querySelector('.packet-code')).getBoundingClientRect();
        return icon.width>=12 && text.width>0 && (icon.right<=text.left || icon.bottom<=text.top);
      })));
    }
    assert.equal(await symbol.getAttribute('data-icon'),'dice');
    await identity.tap();
    await page.locator('#appearance-project').selectOption(name);
    assert.equal(await ink(),"#ff95b6");
    await page.locator('#ink-grid button').first().tap();
    assert.notEqual(await ink(),"#ff95b6");
    await page.locator('#restore-icon').tap();
    await page.locator('#appearance-back').tap();
    assert.equal(await symbol.getAttribute('data-icon'),'cargo');
    const cargo = page.locator('#running-packs [data-package]');
    const parcel = cargo.last();
    await parcel.tap();
    assert.equal(await page.evaluate(()=>document.activeElement.closest('[data-job]')?.dataset.job),
      await parcel.getAttribute('data-package'));
    assert.ok(await parcel.evaluate(el=>el.classList.contains('on-page')));
    await cargo.first().tap();
    const parcels = await page.locator("#waiting-packs .rail-pack.loaded").count();
    assert.ok(parcels > 0 && parcels <= 7);
    assert.equal(await page.locator(".bay-load-lamps .lit").count(),8);
    assert.equal(await page.locator("#waiting-packs .rail-more").innerText(), "+" + (76 - parcels));
    assert.equal(await page.locator("body").getAttribute("data-scene"),"congested");
    assert.equal(await page.locator("#flow-running").innerText(), "32");
    // A tap targets the parcel even on the other rail. The same job can
    // cross both a page boundary and the gantry while its log is open.
    const focused = () => page.evaluate(() => document.activeElement.closest('[data-job]')?.dataset.job);
    const queuePacks = page.locator('#waiting-packs [data-package]');
    const picked = queuePacks.nth(4);
    const id = await picked.getAttribute('data-package');
    await picked.tap();
    assert.equal(await focused(), id);
    assert.equal(await page.locator('.task-rail .tracked').getAttribute('data-package'),id);
    const saved = shown;
    const ordered = [...waiting].reverse();
    shown = {...shown, jobs:[...active,...ordered.slice(1)]};
    await observe();
    assert.equal(await focused(),id);
    assert.match(await jump.innerText(),/^1\//);
    await page.keyboard.press("Enter");
    await page.locator('#station-dialog[open]').waitFor();
    shown = {...shown, jobs:[...active.slice(1),{...ordered[4],state:"running",started:now},...ordered.slice(5)]};
    await observe();
    assert.equal(await page.locator('#station-dialog[open]').count(),1);
    await page.locator('#dialog-back').tap();
    await page.locator('#running .job-title:focus').waitFor();
    assert.equal(await focused(),id);
    await swipe(90);
    assert.notEqual(await focused(),id);
    await observe();
    assert.notEqual(await focused(),id);
    shown=saved;
    await observe();
    await page.locator('[data-view="waiting"] .task-tab-label').tap();
    await page.locator('#waiting .job-title').first().click();
    await page.locator('#dialog-log').waitFor();
    assert.match(await page.locator('#dialog-log').textContent(),/Chegada #1 .*projeto #1.*Todas as vagas/s);
    shown={...shown,paused:true};
    await observe();
    assert.match(await page.locator('#dialog-log').textContent(),/Admissão pausada/);
    shown={...shown,paused:false};
    await observe();
    await page.keyboard.press('Escape');
    let outputText="amostra A";
    const feed = route=>route.fulfill({body:outputText});
    await page.route("**/logs/*",feed);
    await page.locator('[data-view="running"]').click();
    await page.locator('#running .job-title').first().click();
    await page.locator('#hold-log').tap();
    outputText="amostra B";
    await page.evaluate(()=>refresh());
    await page.locator('#log-end').waitFor();
    assert.equal(await page.locator('#dialog-log').textContent(),"amostra A");
    await page.locator('#hold-log').tap();
    assert.equal(await page.locator('#dialog-log').textContent(),"amostra B");
    await page.locator('#dialog-back').tap();
    await page.unroute("**/logs/*",feed);

    // Both Deck landscape sizes expose the real global flow without moving tasks.
    for (const [width,height] of [[1280,800],[800,500]]) {
      await page.setViewportSize({width,height});
      await page.locator('[data-view="running"]').click();
      const before = await page.locator('#work-space').boundingBox();
      await page.locator('#running .job').first().tap({position:{x:12,y:33}});
      assert.equal(await page.locator('#station-dialog').isVisible(),true);
      await page.locator('#dialog-back').tap();
      await page.locator('#disk-instrument').tap({position:{x:10,y:12}});
      assert.equal(await page.locator('#storage-dialog').isVisible(),true);
      await page.locator('#storage-back').tap();
      await page.getByRole('button',{name:'Mostrar fluxo global da estação'}).click();
      assert.equal(await page.locator('#flow-console').isVisible(),true);
      assert.equal(await page.locator('#request-plot').isVisible(),false);
      assert.equal(await page.locator('#flow-running').innerText(),'32');
      assert.ok(await page.locator('#flow-console svg').evaluateAll(nodes => nodes.every(n => n.getBoundingClientRect().height >= 16)), 'flow traces remain visible at '+width);
      assert.deepEqual(await page.locator('#work-space').boundingBox(),before);
      await page.getByRole('button',{name:'Mostrar ritmo por projeto'}).click();
      assert.equal(await page.locator('#request-plot').isVisible(),true);
      assert.equal(await page.locator('#flow-console').isVisible(),false);
    }

    assert.equal(await page.locator("#cpu-instrument").getAttribute("data-tone"), "critical");
    assert.equal(await page.locator("#gpu-instrument").getAttribute("data-tone"), "warning");
    assert.equal(await page.locator("#ram-instrument").getAttribute("data-tone"), "critical");
    assert.match(await page.locator("#bottleneck").innerText(), /Limite do Deck/);
    assert.equal(await page.locator(".bay").getAttribute("data-intensity"), "high");
    for (const mode of ["?screen=1", ""]) {
      await page.goto(url.origin + "/" + mode);
      await page.waitForFunction(() => document.body.dataset.load === "saturated");
      for (const [width,height] of [[1280,800],[1440,900],[1920,1080],[800,500],[375,812]]) {
        await page.setViewportSize({width,height});
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const geometry = await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          instrumentFits: [...document.querySelectorAll(".instrument > b")].every(e => e.scrollWidth <= e.clientWidth + 1),
          footer: document.querySelector("footer").getBoundingClientRect().bottom,
          overlap: document.querySelector(".command-deck").getBoundingClientRect().bottom > document.querySelector(".layout").getBoundingClientRect().top + 1,
        }));
        assert.equal(geometry.width,width, mode + " " + width);
        assert.ok(geometry.instrumentFits, "readouts fit at " + width);
        assert.ok(!geometry.overlap, "instruments do not overlap tasks at " + width);
        if(width >= 800) assert.ok(geometry.footer <= height+1, "footer fits at " + width + " " + geometry.footer);
      }
    }
    shown = {...base, instance:"qa", gpu_percent:null, cpu_percent:null, jobs:[job], reason:"", disk_free:base.disk_admit-1};
    await observe();
    assert.equal(await page.locator("#gpu").innerText(), "—");
    assert.equal(await page.locator("#cpu").innerText(), "—");
    assert.match(await page.locator("#bottleneck").innerText(), /Disco/);
    assert.equal(await page.locator("#disk-instrument").getAttribute("data-tone"), "critical");
    assert.equal(await page.locator('body').getAttribute('data-scene'),'blocked');
    shown = {...shown, paused:true};
    await observe();
    assert.equal(await page.locator("#station-load").textContent(), "Pausado");
    shown = null;
    await observe();
    assert.equal(await page.locator("#station-load").textContent(), "Sem sinal");
    assert.equal(await page.locator("#waiting-packs").getAttribute("data-stale"),"true");
    assert.equal(await page.locator("#flow-queued").innerText(), "—");
    assert.equal(await page.locator("body[data-hot]").count(),0);
    assert.equal(await page.locator("#ram").innerText(), "—");
    assert.equal(await page.locator("#disk-instrument").getAttribute("data-blocked"), "false");
    assert.equal(await page.locator("#disk-instrument").getAttribute("data-tone"), "unknown");
    assert.equal(await page.locator(".bay").getAttribute("data-intensity"), "idle");
    shown = {...base, instance:"qa", jobs:[]};
    await page.evaluate(() => {
      events.dispatchEvent(new Event("error"));
      events.dispatchEvent(new Event("open"));
    });
    await page.waitForFunction(()=>!offline && data.jobs.length===0,null,{timeout:1200});
    assert.equal(await page.locator('#used-count').textContent(),'0');
    assert.equal(await page.locator('#pet-action').getAttribute('data-log-id'),null);
    assert.deepEqual(errors, []);
  } finally {
    await context?.close();
    await browser?.close();
    output.close();
    service.kill();
  }
});
