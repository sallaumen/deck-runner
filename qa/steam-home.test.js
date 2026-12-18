import assert from "node:assert/strict";
import test from "node:test";
import {webkit} from "playwright";

async function fixture(check) {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({viewport:{width:854,height:534}, reducedMotion:"reduce"});
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", e => errors.push(e));
    await page.goto(new URL("./steam-home.html",import.meta.url).href);
    await page.evaluate(() => clearInterval(heartbeat));
    await check(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

test("Home keeps native focus, replaces only the shortcut and shows its own detail history", () =>
  fixture(async page => {
    assert.equal(await page.locator("[data-deck-runner]").count(), 2);
    assert.equal(await page.locator('[data-id="91"] [data-deck-runner]').count(), 0);
    assert.equal(await page.locator("#summary").innerText(), "2/5 em uso");
    const tile = page.locator('[data-deck-runner="tile"]');
    assert.equal(await tile.evaluate(e=>getComputedStyle(e).pointerEvents), "none");
    assert.equal(await tile.evaluate(e=>e.shadowRoot.querySelector(".scene").naturalWidth), 1200);
    await page.locator('[data-id="72"] [role=link]').click();
    assert.equal(await tile.count(), 0);
    assert.equal(await page.locator("#record").innerText(), "9/12 com sucesso");
    assert.equal(await page.locator("#history i").count(), 12);
    await page.evaluate(() => navigate("/library/app/91"));
    assert.equal(await page.locator("[data-deck-runner]").count(), 0);
    await page.evaluate(() => navigate("/library/home"));
    await page.locator("input").focus();
    assert.equal(await page.evaluate(() => __deckRunnerHome.visible()), false);
    assert.equal(await page.locator("[data-deck-runner]").count(), 0);
    await page.evaluate(() => { document.activeElement.blur(); show(sample); });
    assert.equal(await tile.count(), 1);
  }));

test("Queue states, narrow capsule, missing data and idempotent removal", () =>
  fixture(async page => {
    await page.evaluate(() => {
      const link = document.querySelector('[data-id="72"] [role=link]');
      const next = link.cloneNode(false);
      next.style.width = "132px";
      link.replaceWith(next);
      show({...sample,paused:true,project:"<b>demo</b>",gpu:null});
    });
    assert.equal(await page.locator("#project").textContent(), "<b>demo</b>");
    assert.equal(await page.locator("#project b").count(),0);
    assert.equal(await page.locator("#title").innerText(),"Fila pausada");
    assert.equal(await page.locator("#gpu").textContent(),"—");
    assert.equal(await page.locator(".body").evaluate(e=>e.scrollWidth <= e.clientWidth),true);
    await page.evaluate(() => show({...sample,running:0,queued:0,state:"failed"}));
    assert.equal(await page.locator("#title").innerText(),"Última tarefa falhou");
    await page.evaluate(() => show({...sample,alive:false}));
    assert.equal(await page.locator("#title").innerText(),"Executor parado");
    await page.evaluate(() => show(null));
    assert.equal(await page.locator("#summary").innerText(),"Sem conexão");
    await page.evaluate(() => { installDeckRunnerHome(art); show(sample); });
    assert.equal(await page.locator("[data-deck-runner]").count(),2);
    await page.evaluate(() => __deckRunnerHome.dispose());
    assert.equal(await page.locator("[data-deck-runner]").count(),0);
  }));

test("No shortcut or ambiguous name keeps the strip alone. Missing heartbeat expires the view", () =>
  fixture(async page => {
    await page.evaluate(() => {
      appStore.allApps.push({...appStore.allApps[0],appid:91});
      installDeckRunnerHome(art);
      show(sample);
    });
    assert.equal(await page.locator("[data-deck-runner]").count(),1);
    await page.evaluate(() => {
      const now = Date.now();
      Date.now = () => now + 7000;
      __deckRunnerHome.visible();
    });
    assert.equal(await page.locator("#summary").innerText(),"Sem conexão");
    await page.evaluate(() => { Date.now = () => 9e12; });
    await page.locator("[data-deck-runner]").waitFor({state:"detached"});
    assert.equal(await page.evaluate(() => typeof window.__deckRunnerHome),"undefined");
  }));

test("Games and emulators count away from Home, the dashboard and tools do not", () =>
  fixture(async page => {
    const states = await page.evaluate(() => {
      navigate("/library/app/91");
      return [[], [appStore.allApps[0]], [{app_type:4}], [{app_type:1}],
        [appStore.allApps[0], {app_type:1073741824, display_name:"Emulador"}], []].map(apps => {
        SteamUIStore.RunningApps = apps;
        return __deckRunnerHome.playing();
      });
    });
    assert.deepEqual(states, [false,false,false,true,true,false]);
  }));
