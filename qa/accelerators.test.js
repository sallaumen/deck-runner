import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { webkit } from 'playwright';

test('accelerator console distinguishes hardware sensors, receipts and waiting reasons', {timeout:60000}, async()=>{
  const fixture=fileURLToPath(new URL('../scripts/preview.py',import.meta.url));
  const service=spawn('python3',['-u',fixture,'--port','0'],{stdio:['ignore','pipe','inherit']});
  const output=createInterface({input:service.stdout});let browser;
  try {
    const [line]=await once(output,'line',{signal:AbortSignal.timeout(8000)});
    const url=new URL(line.match(/http:\/\/\S+/)[0]);
    browser=await webkit.launch();const page=await browser.newPage({viewport:{width:1280,height:800}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const now=Date.now()/1000;
    const summary={observed_at:now, engines:[{engine:'vulkan',active:{waiting:1},completed:{passed:1},execution_seconds:Array(24).fill(0),mean_execution_seconds:.6,mean_queue_seconds:1.2,input_bytes:2048,output_bytes:1200}],active:[{id:'active-1',engine:'vulkan',workload:'whisper',state:'waiting',waiting_reason:'shared_memory',created:now-5,input_bytes:2048}],recent:[{id:'recent-1',engine:'vaapi',workload:'video_h264',state:'passed',created:now-3,waiting_at:now-2.9,started:now-2.8,returning_at:now-2.5,finished:now-2.4,input_bytes:2048,output_bytes:1200}]};
    let lastHours='';await page.route('**/api/accelerators?*',route=>{lastHours=new URL(route.request().url()).searchParams.get('hours');return route.fulfill({json:summary});});
    await page.route('**/api/telemetry',route=>route.fulfill({json:{cpu_percent:47,gpu_percent:0,vcn_percent:null,gpu_temperature_c:64,runner:{running:2,queued:3}}}));
    const metric={mean:Array(60).fill(null),peak:Array(60).fill(null),count:Array(60).fill(0)};
    const measured={mean:[...Array(59).fill(null),27],peak:[...Array(59).fill(null),80],count:[...Array(59).fill(0),3]};
    await page.route('**/api/hardware-history?*',route=>route.fulfill({json:{sample_counts:[...Array(59).fill(0),3],start:now-3600,bucket_seconds:60,series:{cpu_percent:measured,gpu_percent:metric,vcn_percent:metric,queued:metric}}}));
    await page.goto(url.origin+'/accelerators');
    await page.getByText('Aguardando · memória',{exact:true}).waitFor();
    assert.equal(await page.locator('.nav-link').getAttribute('href'),'/');
    assert.ok(await page.locator('img.brandmark').evaluate(el=>el.complete&&el.naturalWidth>0));
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.fonts.check('600 24px "Chakra Petch"')));
    await page.locator('#tab-recent').click();
    await page.getByText('Concluído no Deck',{exact:true}).waitFor();
    assert.equal(await page.locator('#active-panel').isVisible(),false);
    await page.getByRole('button',{name:'Ver etapas de Codificação H.264'}).click();
    assert.equal(await page.locator('#detail-phases').innerText(), 'Envio\n0.10 s\nEspera\n0.10 s\nExecução\n0.30 s\nRetorno\n0.10 s');
    await page.getByRole('button',{name:'Fechar detalhes'}).click();
    assert.equal(await page.locator('#receipt-detail').isVisible(),false);
    await page.getByText('3 amostras',{exact:true}).waitFor();
    assert.equal(await page.locator('#hardware-history article').count(),4);
    assert.match(await page.locator('#hardware-history').innerText(),/Pico observado: 80%/);
    assert.equal(await page.locator('#cpu').innerText(),'47%');
    assert.equal(await page.locator('#gpu').innerText(),'0%');
    assert.equal(await page.locator('#vcn').innerText(),'—');
    await page.locator('#tab-active').click();
    assert.match(await page.locator('#active').innerText(),/Aguardando · memória/);
    await page.locator('#tab-recent').click();
    assert.match(await page.locator('#recent').innerText(),/0\.60 s.*2\.0 KiB/s);
    await page.locator('#hours').selectOption('6');
    await page.waitForFunction(()=>document.getElementById('hours').value==='6');
    // The selector refreshes data rather than implying a different period locally.
    for(let i=0;i<30&&lastHours!=='6';i++)await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(lastHours,'6');
    for(const [width,height] of [[1280,800],[800,500],[1920,1080]]){
      await page.setViewportSize({width,height});
      const geometry=await page.evaluate(()=>({width:document.documentElement.scrollWidth, height:document.documentElement.scrollHeight, viewWidth:innerWidth,viewHeight:innerHeight, panels:document.querySelector('.workspace').getBoundingClientRect().bottom, values:[...document.querySelectorAll('.meter strong')].every(el=>el.scrollWidth<=el.clientWidth+1)}));
      assert.equal(geometry.width,geometry.viewWidth);
      assert.ok(geometry.panels<=geometry.viewHeight+1, `instrument workspace fits ${width}x${height}`);
      assert.ok(geometry.values, 'readouts fit');
    }
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.goto(url.origin+'/?screen=1&station=1&unrelated=ignore');
    await page.locator('[data-project-select="atlas"]').click();
    await page.locator('#vcn-readout').click();
    await page.waitForURL('**/accelerators*');
    assert.equal(new URL(page.url()).searchParams.has('unrelated'),false);
    await page.locator(".nav-link").focus();
    await page.keyboard.press("ArrowUp");
    await page.locator('#tab-active').click();
    await page.locator('#active .receipt-link').first().click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#receipt-detail').isVisible(),false);
    await page.keyboard.press('Escape');
    await page.locator('#leave').waitFor({timeout:3000});
    assert.equal(await page.locator('body.display.station').count(),1);
    await page.waitForFunction(()=>document.querySelector('#filter').value==='atlas');
    assert.deepEqual(errors,[]);
  } finally {if(browser)await browser.close();service.kill();output.close();}
});
