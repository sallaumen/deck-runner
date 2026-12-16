import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { webkit } from "playwright";

test(
  "arcade scenes follow committed jobs and release the screen",
  { timeout: 55000 },
  async () => {
    const service = spawn(
      "python3",
      [
        "-u",
        fileURLToPath(new URL("../scripts/preview.py", import.meta.url)),
        "--port",
        "0",
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const output = createInterface({ input: service.stdout });
    let browser, context;
    try {
      const [banner] = await once(output, "line", {
        signal: AbortSignal.timeout(8000),
      });
      const origin = new URL(banner.match(/http:\/\/\S+/)[0]).origin;
      browser = await webkit.launch();
      context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => {
        window.flights = 0;
        window.handoffs = 0;
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          if (options?.id === "dispatch-flight") window.flights++;
          if (options?.id === "dispatch-flight" && this.dataset.transfer === "finish") window.handoffs++;
          const animation = animate.call(this, frames, options);
          if (window.holdTransfer && options?.id?.startsWith("dispatch-")) {
            animation.pause();
            animation.currentTime = options.duration / 2;
          }
          return animation;
        };
        window.mediaStarts = 0;
        HTMLMediaElement.prototype.play = () => {
          window.mediaStarts++;
          return Promise.resolve();
        };
        if (window.AudioContext)
          window.AudioContext = class extends AudioContext {
            constructor(...args) {
              super(...args);
              window.mediaStarts++;
            }
          };
      });
      const status = await (
        await context.request.get(origin + "/api/status")
      ).json();
      const seed = status.jobs.find((job) => job.state === "running");
      const t = Math.floor(Date.now() / 1000);
      function job(id, state, offset = 0) {
        return {
          ...seed,
          id: id.toString(16).padStart(12, "0"),
          state,
          created: t + offset - 15,
          started: state === "queued" ? null : t + offset - 12,
          finished: ["queued", "running"].includes(state) ? null : t + offset,
          meta: {
            ...seed.meta,
            project: "estudio",
            label: "Verificar sincronização da biblioteca",
          },
        };
      }
      let jobs = [job(1, "passed", -3)];
      await page.route("**/api/status", (route) =>
        route.fulfill({ json: { ...status, observed_at: t, jobs } }),
      );
      await page.goto(origin + "/?screen=1&station=1");
      await page.locator("#connection.online").waitFor();
      await page.waitForFunction(() => document.body.dataset.pixelArt === "ready");
      const result = page.locator("#fx-result"),
        launch = page.locator("#fx-launch");
      const update = async (next) => {
        jobs = next;
        await page.evaluate(() => refresh());
        await page.waitForFunction(
          (expected) => JSON.stringify(data.jobs) === expected,
          JSON.stringify(next),
        );
      };
      const expression = () => page.locator('.pet-portrait g path:visible').evaluateAll(paths=>paths.map(p=>p.getAttribute('class')));
      assert.deepEqual(await expression(),['ready']);
      const opened = page.locator("#fx-dialog");
      const settings = page.locator("#fx-settings");
      const mode = page.locator("#fx-mode");
      const geometry = () =>
        page.evaluate(() =>
          [".work", ".archive", ".project-activity"].map((s) => {
            const r = document.querySelector(s).getBoundingClientRect();
            return [r.x, r.y, r.width, r.height];
          }),
        );
      const before = await geometry();
      assert.ok(await result.isHidden());
      await page.locator("#switch").focus();
      await update([jobs[0], job(2, "queued")]);
      assert.deepEqual(await expression(),['waiting']);
      await update([jobs[0], job(2, "running")]);
      assert.deepEqual(await expression(),['watch']);
      assert.ok(await launch.isHidden());
      assert.equal(await page.locator("#used-count").innerText(), "1");
      assert.equal(await page.locator("#running-packs [data-package]").count(), 1);
      assert.ok(await page.locator("#running .cargo-stamp").isVisible());
      assert.equal(await page.locator("#running .cargo-stamp path[transform]").getAttribute("d"),
        await page.locator("#running-packs .packet-project path").getAttribute("d"));
      assert.match(await page.locator("#pet-title").innerText(), /Iniciei/);
      await page.getByRole('button',{name:/Abrir log:/}).click();
      assert.equal(await page.locator('#station-dialog').isVisible(),true);
      await page.getByText(/resultado é fictício/).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'pet-action');
      await page.evaluate(() => { petEvent.until = Date.now() - 1; });
      await update(jobs);
      assert.match(await page.locator('#pet-detail').textContent(), /estudio · Verificar sincronização/);
      const runningLog = page.waitForRequest(origin + "/logs/" + job(2, "running").id);
      await page.locator('#pet-action').click();
      await runningLog;
      await page.keyboard.press('Escape');
      await page.locator('#switch').focus();
      const pilot = page.locator(".bay-runner .fx-pilot");
      const stride = () =>
        pilot.evaluate((el) => getComputedStyle(el).animationName);
      assert.equal(await stride(), "operator-stride");
      const tread = () => page.locator("#running-packs").evaluate(el => getComputedStyle(el, "::before").animationName);
      assert.equal(await tread(), "processing-treads");
      const belt = await page.locator("#running-packs").evaluate(el => {
        const layer = getComputedStyle(el, "::before");
        const [motion] = el.getAnimations({subtree:true}).filter(a => a.animationName==="processing-treads");
        return [parseFloat(layer.height), el.clientHeight, motion.effect.getKeyframes().at(-1).transform];
      });
      assert.equal(belt[0],belt[1]);
      assert.equal(belt[2],"translateX(-16px)");
      const loops = () => page.locator(".task-rail").evaluateAll(rails =>
        rails.flatMap(rail => rail.getAnimations({subtree:true}))
          .filter(a => a.effect.getTiming().iterations === Infinity).map(a => a.animationName));
      assert.deepEqual(await loops(), ["processing-treads"]);
      await page.locator("#edit-limits").click();
      assert.equal(await tread(), "none");
      assert.deepEqual(await loops(), []);
      assert.equal(await page.locator(".dispatch-ghost").count(),0);
      await page.keyboard.press("Escape");
      assert.equal(await tread(), "processing-treads");
      await page.locator("#switch").focus();
      assert.equal(await page.evaluate(() => window.flights), 1);
      assert.equal(
        await page.locator("#running .job-title").getAttribute("href"),
        "/logs/" + jobs[1].id,
      );
      await update([
        jobs[0],
        { ...jobs[1], activity: "Compiling 7 files (.ex)" },
      ]);
      const latest = page.locator("#running .task-output");
      assert.ok(await latest.evaluate((el) => el.getAnimations().length > 0));
      assert.equal(await page.evaluate(() => window.flights), 1);
      await update([job(1, "passed", -3), job(2, "passed")]);
      assert.equal(await stride(), "none");
      assert.equal(await tread(), "none");
      assert.equal(await page.evaluate(() => window.flights), 2);
      assert.ok(await result.isHidden());
      assert.deepEqual(await expression(),['happy']);
      assert.ok(await page.locator('.pet-cheer').isVisible());
      assert.ok(await page.locator('.pet-arms').isHidden());
      assert.equal(await page.locator("#fx-verdict").textContent(), "Passou!");
      assert.equal(await page.locator("#fx-score").textContent(), "2");
      assert.equal(await page.locator("#fx-elapsed").textContent(), "12s");
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "switch",
      );
      assert.deepEqual(await geometry(), before);
      // Force the flag away from the cabin, even on a fast machine. The dock
      // is rebuilt before the new alert is announced, while the robot returns.
      await page.locator('.porter[data-scene="flag"]').evaluate(el=>{
        const flight=el.getAnimations().find(a=>a.id==="porter-trip");
        flight.pause();
        flight.currentTime=650;
      });
      await update([...jobs, job(3, "failed", 1), job(6, "passed", 2)]);
      assert.equal(await page.locator("#fx-verdict").textContent(), "Falhou");
      assert.deepEqual(await expression(),['alert']);
      assert.ok(await page.locator('.pet-cheer').isHidden());
      assert.ok(await page.locator('.pet-arms').isVisible());
      assert.equal(await page.locator('#pet-title').textContent(),'O teste falhou');
      assert.equal(await page.locator('#pet-action').getAttribute('data-log-id'),job(3,'failed').id);
      assert.ok(await page.locator("#fx-combo").isHidden());
      const deadline = await page.evaluate(() => petEvent.until);
      status.gpu_percent = 98;
      await update([...jobs, job(4, "passed", 2)]);
      assert.equal(await page.locator("#pet-console").getAttribute("data-tone"), "critical");
      assert.equal(await page.locator("#pet-title").innerText(), "O teste falhou");
      assert.match(await page.locator("#pet-detail").innerText(), /Verificar sincronização/);
      assert.match(await page.locator("#attention-detail").innerText(), /GPU 98%/);
      assert.equal(await page.evaluate(() => petEvent.until), deadline);
      await page.setViewportSize({ width: 800, height: 500 });
      assert.ok(await page.locator("#pet-title").evaluate(el => el.scrollWidth <= el.clientWidth));
      const failedLog = page.waitForRequest(origin + "/logs/" + job(3, "failed").id);
      await page.locator(".pet-speech").click();
      await failedLog;
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1280, height: 800 });
      status.paused = true;
      await update(jobs);
      assert.equal(await page.locator("#pet-action").getAttribute("data-log-id"), null);
      assert.equal(await page.locator("#attention-title").innerText(), "Fila pausada");
      status.paused = false;
      await page.evaluate(() => { petEvent.until = Date.now() - 1; });
      await update(jobs);
      assert.equal(await page.locator("#pet-title").innerText(), "Estação sob alta carga");
      status.gpu_percent = 12;
      assert.ok(await result.isHidden());
      await update(jobs);
      assert.ok(await result.isHidden());
      await settings.click();
      await page.locator("#fx-recent").click();
      assert.ok((await page.locator("#fx-recent-list li").count()) >= 4);
      const entry=page.locator('#fx-recent-list [data-state="failed"]').first();
      await page.locator("#journal-alerts").click();
      assert.ok(await entry.isVisible());
      assert.equal(await page.locator('#fx-recent-list [data-state="passed"]:visible').count(),0);
      await entry.focus();
      await update([...jobs, job(5, "passed", 3)]);
      assert.ok(await entry.evaluate(e=>document.activeElement===e));
      const logRequest=page.waitForRequest(origin+"/logs/"+job(3,"failed").id);
      await entry.press("Enter");
      await logRequest;
      await page.keyboard.press("Escape");
      assert.ok(await page.locator("#journal").isVisible());
      assert.equal(await page.locator("#journal-alerts").getAttribute("aria-pressed"),"true");
      await page.keyboard.press("Escape");
      assert.ok(await result.isHidden());
      await mode.selectOption("off");
      await page.locator("#fx-back").click();
      await page.reload();
      await page.locator("#connection.online").waitFor();
      await settings.click();
      assert.equal(await mode.inputValue(), "off");
      await mode.selectOption("arcade");
      const current = JSON.stringify(jobs);
      await page.locator('[data-demo="passed"]').click();
      await result.waitFor();
      assert.equal(
        await page.locator("#fx-project").textContent(),
        "Demonstração",
      );
      assert.equal(
        await page.evaluate(() => JSON.stringify(data.jobs)),
        current,
      );
      assert.ok(await opened.isHidden());
      await update([...jobs, job(9, "failed", 8)]);
      assert.equal(await page.locator("#fx-verdict").textContent(), "Falhou");
      assert.equal(await page.locator("#fx-project").textContent(), "estudio");
      assert.ok(await page.locator("#fx-batch").isHidden());
      await page.emulateMedia({ reducedMotion: "reduce" });
      await result.waitFor({ state: "hidden" });
      for (const [width, height, state, title] of [
        [1280, 800, "timeout", "Tempo esgotado"],
        [800, 500, "disk_limit", "Limite de disco"],
        [375, 812, "output_limit", "Limite de log"],
      ]) {
        await page.setViewportSize({ width, height });
        await settings.click();
        await page.locator("#fx-back").click();
        await update([...jobs, job(jobs.length + 10, state, 10)]);
        assert.ok(await result.isHidden());
        assert.equal(await page.locator("#fx-verdict").textContent(), title);
        assert.equal(await page.locator(".dispatch-ghost").count(), 0);
      }
      const active = job(90, "running", 15);
      const beforeReduced = await page.evaluate(() => window.flights);
      await update([...jobs, active]);
      assert.equal(await stride(), "none");
      assert.equal(await tread(), "none");
      assert.equal(await page.evaluate(() => window.flights), beforeReduced);
      await update(
        jobs.map((j) =>
          j.id === active.id
            ? { ...j, activity: "Running ExUnit with seed: 7" }
            : j,
        ),
      );
      assert.equal(await latest.evaluate((el) => el.getAnimations().length), 0);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForFunction(
        () =>
          matchMedia(
            "(min-width: 720px) and (min-height: 681px) and (min-aspect-ratio: 6/5)",
          ).matches,
      );
      const peer = job(91, "running", 16);
      peer.meta = {
        ...peer.meta,
        project: "orbita",
        owner: "Claude",
        label: "Catálogo",
      };
      const sibling = job(92, "running", 17);
      await update([active, peer, job(89, "running", 16), sibling]);
      const rows = page.locator("#running .job");
      assert.ok(await rows.count() > 0);
      const seen = new Set();
      for (let i = 0; i < 4; i++) {
        for (const href of await rows.locator('.job-title').evaluateAll(links => links.map(link => link.getAttribute('href')))) seen.add(href);
        const next = page.locator('#work-pages button').last();
        if (await next.isHidden() || await next.getAttribute('aria-disabled') === 'true') break;
        await next.click();
      }
      assert.equal(seen.size, 4);
      await update([
        job(90, "passed", 18), peer,
        { ...sibling, state: "failed", finished: t + 18 },
      ]);
      assert.equal(await rows.count(), 1);
      assert.equal(await rows.locator('.job-title').getAttribute('href'), '/logs/' + peer.id);
      assert.equal(await page.locator('#run-context').textContent(), '1 teste continua em execução');
      assert.equal(await rows.evaluate(el => el.getAnimations().length), 0);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const remaining = job(93, "running", 19);
      await update([peer, remaining]);
      const beforeHandoff = await page.evaluate(() => window.handoffs);
      await update([{ ...peer, state: "passed", finished: t + 20 }, remaining]);
      assert.equal(
        await page.evaluate(() => window.handoffs),
        beforeHandoff + 1,
      );
      await update(jobs);
      assert.equal(
        await page.evaluate(() => window.handoffs),
        beforeHandoff + 1,
      );
      // Freeze the transfer between the lanes, then finish before touchdown.
      await page.evaluate(() => { window.holdTransfer = true; });
      await update([job(102,"running",20),job(103,"running",20)]);
      await update([job(102,"passed",21),job(103,"failed",21)]);
      const stamped=page.locator(".dispatch-ghost:has(.result-plate)");
      assert.equal(await stamped.getAttribute("data-result"),"failed");
      assert.equal(await stamped.getAttribute("data-cargo"),await page.locator("#pet-action").getAttribute("data-log-id"));
      assert.equal(await page.locator("#live-note").getAttribute("data-state"),"failed");
      assert.equal(await stamped.locator(".stamp-ram").count(),1);
      const timing = await stamped.evaluate(el=>Object.fromEntries(el.getAnimations({subtree:true}).map(anim=>[anim.id,anim.effect.getTiming().delay])));
      assert.equal(timing["dispatch-impact"],timing["dispatch-seal"]);
      assert.equal(timing["dispatch-impact"]-timing["dispatch-press"],160);
      assert.equal(await stamped.locator(".result-plate svg").count(),1);
      await page.evaluate(()=>window.dispatchMotion.stop());
      const head = job(100, "queued", 21), tail = job(101, "queued", 22);
      await update([head, tail]);
      const admitted = job(100, "running", 23);
      admitted.meta.lane = 3;
      await update([admitted, tail]);
      const carriage = page.locator(".dispatch-ghost");
      assert.equal(await carriage.getAttribute("data-transfer"), "admit");
      assert.equal(await carriage.locator(".packet-rank").count(),0);
      assert.equal(await carriage.locator(".packet-code.numbered").textContent(),"04");
      assert.equal(await page.locator("#running-packs .loaded").evaluate(el => getComputedStyle(el).opacity), "0");
      const travel = await page.locator("#waiting-packs .loaded, .queue-chain")
        .evaluateAll(nodes => nodes.map(node => getComputedStyle(node).transform));
      assert.equal(travel.length, 2);
      assert.notEqual(travel[0], "none");
      assert.equal(travel[0], travel[1]);
      assert.equal(await carriage.locator('.receiving-clamp').count(),1);
      assert.ok(await page.locator('.feed-gear').evaluate(e=>getComputedStyle(e).transform!=='none'));
      // Sample the actual rendered matrices. The waiting chain must not
      // shove the next parcel underneath the clamp, even for a fast job.
      const path = await page.evaluate(() => {
        const parts = ["#waiting-packs .loaded", ".queue-chain", ".feed-gear"].map(selector =>
          document.querySelector(selector));
        const animations = parts.map(el => el.getAnimations().find(a => a.id === "dispatch-index"));
        const {delay, duration} = animations[0].effect.getTiming();
        const samples = [0, 150, delay + duration * .5, delay + duration * .72, delay + duration].map(t => {
          for (const animation of animations) animation.currentTime = t;
          const [parcel, chain, gear] = parts.map(el => new DOMMatrix(getComputedStyle(el).transform));
          return {x:parcel.e, chain:chain.e, angle:Math.atan2(gear.b, gear.a)};
        });
        return {samples, radius:parts[2].offsetWidth / 2};
      });
      const [start, lift, glide, brake, rest] = path.samples;
      assert.ok(start.x > 0 && lift.x === start.x);
      assert.ok(glide.x > 0 && glide.x < start.x);
      assert.ok(brake.x < 0 && brake.x >= -2 && rest.x === 0);
      for (const point of path.samples) {
        assert.equal(point.x, point.chain);
        const rotation = (point.x - start.x) / path.radius;
        assert.ok(Math.cos(point.angle - rotation) > .99999, JSON.stringify(path));
      }
      const crossing = await carriage.boundingBox();
      await update([job(100, "passed", 24), tail]);
      assert.equal(await carriage.count(), 1);
      assert.equal(await carriage.getAttribute("data-transfer"), "finish");
      assert.equal(await carriage.locator('.result-plate b').count(),1);
      assert.equal(await carriage.getAttribute('data-result'),'passed');
      assert.equal(await page.locator('.feed-gear').count(),0);
      const plate = await carriage.locator('.result-plate').boundingBox();
      const track = await page.locator('#running-packs').boundingBox();
      assert.ok(plate.width>=54 && plate.y+plate.height<=track.y+track.height+14);
      const originX = await carriage.evaluate(node => parseFloat(node.style.left));
      assert.ok(Math.abs(originX - crossing.x) < 1);
      await page.locator("#filter").evaluate(el => {
        el.value = "atlas";
        el.dispatchEvent(new Event("change"));
      });
      assert.equal(await carriage.count(), 0);
      await page.route("**/api/status", (route) =>
        route.fulfill({ status: 503, body: "Offline" }),
      );
      await page.evaluate(() => refresh());
      assert.ok(await result.isHidden());
      assert.deepEqual(await expression(),['lost']);
      await page.unroute("**/api/status");
      await page.route("**/api/status", (route) =>
        route.fulfill({ json: { ...status, jobs } }),
      );
      await page.evaluate(() => refresh());
      assert.ok(await result.isHidden());
      assert.equal(await page.evaluate(() => window.mediaStarts), 0);
      assert.deepEqual(errors, []);
    } finally {
      try {
        await context?.close();
      } finally {
        try {
          await browser?.close();
        } finally {
          output.close();
          service.kill();
        }
      }
    }
  },
);
