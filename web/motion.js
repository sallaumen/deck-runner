// Station effects consume committed state transitions, never the metrics ticker.
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const launched = new Map();
  function lightLaunch(job) {
    const row = Array.from(
      document.querySelectorAll("#running [data-job]"),
    ).find((el) => el.dataset.job === job.id);
    if (!row) return;
    row.classList.add("launch-glow");
    clearTimeout(launched.get(row));
    launched.set(
      row,
      setTimeout(() => {
        row.classList.remove("launch-glow");
        launched.delete(row);
      }, 1050),
    );
  }
  const scenes = new Map();
  let auditioning = false;
  function dismiss(node) {
    clearTimeout(scenes.get(node));
    scenes.delete(node);
    node.hidden = true;
    node.getAnimations({ subtree: true }).forEach((a) => a.cancel());
  }
  function showFor(node, ms) {
    dismiss(node);
    node.hidden = false;
    if (!reduced.matches) {
      const isResult = node.id === "fx-result";
      const victory = isResult && node.dataset.state === "passed";
      if (isResult) {
        node.animate(
          [
            {
              opacity: 0,
              transform: victory
                ? "translateY(25px) scale(.77) rotate(-3deg)"
                : "translateX(-18px) scale(.98)",
              easing: "cubic-bezier(.16,.8,.22,1)",
            },
            {
              opacity: 1,
              transform: victory
                ? "translateY(-4px) scale(1.035) rotate(.7deg)"
                : "translateX(3px)",
              offset: 0.09,
            },
            { opacity: 1, transform: "none", offset: 0.17 },
            {
              opacity: 1,
              transform: "none",
              offset: 0.91,
              easing: "cubic-bezier(.55,0,.9,.35)",
            },
            { opacity: 0, transform: "translateY(-10px) scale(.97)" },
          ],
          { duration: ms, fill: "both" },
        );
      } else
        node.animate(
          [
            {
              opacity: 0,
              transform: "translateX(-36px) scale(.96)",
              easing: "cubic-bezier(.1,.75,.15,1)",
            },
            { opacity: 1, transform: "none", offset: 0.14 },
            {
              opacity: 1,
              transform: "none",
              offset: 0.88,
              easing: "cubic-bezier(.55,0,.9,.35)",
            },
            { opacity: 0, transform: "translateX(12px)" },
          ],
          { duration: ms, fill: "both" },
        );
    }
    scenes.set(
      node,
      setTimeout(() => dismiss(node), ms),
    );
  }
  const bay = document.querySelector(".bay");
  const courier = bay.querySelector(".bay-courier");
  const wave = bay.querySelector(".bay-wave");
  function clearFlight() {
    for (const node of [wave, courier])
      node.getAnimations().forEach((animation) => animation.cancel());
  }
  function flight(state, project) {
    if (
      !display ||
      reduced.matches ||
      document.hidden ||
      bay.hasAttribute("data-sleeping")
    )
      return;
    clearFlight();
    const inbound = state === "running";
    const approved = state === "passed";
    const color = inbound
      ? projectColor(project) || "#8bead8"
      : approved
        ? "#adffcb"
        : state === "failed"
          ? "#ff897a"
          : "#ffbd78";
    courier.style.color = wave.style.color = color;
    const path = inbound
      ? [
          { opacity: 0, transform: "translate(-230%, -250%) scale(.65)" },
          { opacity: 1, offset: 0.15 },
          {
            opacity: 1,
            transform: "translate(-23%, 2%) scale(1)",
            offset: 0.69,
          },
          { opacity: 0, transform: "translate(4%, -4%) scale(.15)" },
        ]
      : [
          { opacity: 0, transform: "scale(.18)" },
          {
            opacity: 1,
            transform: "translate(-14%, -2%) scaleX(-1)",
            offset: 0.23,
          },
          {
            opacity: 1,
            transform: "translate(-94%, -68%) scaleX(-1)",
            offset: 0.64,
          },
          { opacity: 0, transform: "translate(-265%, -300%) scale(-.6,.6)" },
        ];
    courier.animate(path, {
      id: "bay-flight",
      duration: inbound ? 1140 : 990,
      easing: "cubic-bezier(.22,.62,.38,1)",
    });
    wave.animate(
      [
        { opacity: 0, transform: "scale(.55)" },
        { opacity: 0.9, offset: 0.2 },
        { opacity: 0, transform: "scale(3.1,1.85)" },
      ],
      {
        id: "bay-signal",
        duration: 770,
        delay: inbound ? 600 : 90,
        easing: "ease-out",
      },
    );
  }
  let bayVisible = true;
  function syncBayVisibility() {
    const sleeping = document.hidden || !bayVisible;
    bay.toggleAttribute("data-sleeping", sleeping);
    if (sleeping) clearFlight();
  }
  if (display) {
    new IntersectionObserver(([entry]) => {
      bayVisible = entry.isIntersecting;
      syncBayVisibility();
    }).observe(bay);
    document.addEventListener("visibilitychange", syncBayVisibility);
  }
  function showLaunch(job, batch = [job]) {
    const names = [...new Set(batch.map((j) => j.meta.project))];
    byId("fx-launch-title").textContent =
      batch.length === 1
        ? "Teste iniciado"
        : batch.length + " testes iniciados";
    byId("fx-launch-name").textContent = names.join(" / ");
    byId("fx-launch-task").textContent =
      batch.length === 1
        ? job.meta.label
        : batch.map((j) => j.meta.label).join(" · ");
    showFor(byId("fx-launch"), 1900);
    if (byId("fx-result").hidden) flight("running", job.meta.project);
  }

  function showResult(job, batch = [job], enter = true, preview = false) {
    const node = byId("fx-result");
    node.dataset.state = job.state;
    byId("fx-project").textContent = job.meta.project;
    const ink = byId("fx-project-ink");
    ink.hidden = !projectColor(job.meta.project);
    ink.style.backgroundColor = projectColor(job.meta.project) || "";
    byId("fx-run-id").textContent = "#" + job.id.slice(-6);
    const counts = new Map();
    for (const entry of batch)
      counts.set(entry.state, (counts.get(entry.state) || 0) + 1);
    const summary = byId("fx-batch");
    summary.hidden = batch.length < 2;
    summary.textContent = Array.from(
      counts,
      ([state, count]) => count + " × " + (labels[state] || state),
    ).join("   ·   ");
    const verdict = verdicts[job.state];
    byId("fx-verdict").textContent = verdict.title;
    byId("fx-symbol").textContent = verdict.symbol;
    byId("fx-job-name").textContent = job.meta.label;
    const time = byId("fx-elapsed");
    const seconds =
      Number.isFinite(job.started) && Number.isFinite(job.finished)
        ? Math.max(0, Math.round(job.finished - job.started))
        : null;
    time.hidden = seconds === null;
    if (seconds !== null) {
      time.dateTime = "PT" + seconds + "S";
      time.textContent =
        seconds >= 60
          ? Math.floor(seconds / 60) +
            "m " +
            String(seconds % 60).padStart(2, "0") +
            "s"
          : seconds + "s";
    }
    if (enter) {
      flight(job.state, job.meta.project);
      showFor(node, 3200);
      byId("fx-sparks").replaceChildren();
      if (job.state === "passed" && !reduced.matches) victorySparks();
    } else if (job.state !== "passed") {
      byId("fx-sparks").replaceChildren();
    }
    updateScore(job, preview);
  }

  const verdicts = {
    passed: { title: "Passou!", symbol: "✓" },
    failed: { title: "Falhou", symbol: "×" },
    cancelled: { title: "Cancelado", symbol: "■" },
    interrupted: { title: "Interrompido", symbol: "Ⅱ" },
    timeout: { title: "Tempo esgotado", symbol: "◷" },
    disk_limit: { title: "Limite de disco", symbol: "!" },
    output_limit: { title: "Limite de log", symbol: "!" },
  };
  function mainResult(jobs) {
    return jobs
      .filter((j) => Object.hasOwn(verdicts, j.state))
      .sort(
        (a, b) =>
          resultRank[b.state] - resultRank[a.state] ||
          (b.finished || b.created) - (a.finished || a.created),
      )[0];
  }

  function victorySparks() {
    // Two fans frame the result; the centre stays quiet for reading.
    const host = byId("fx-sparks");
    for (const [index, [x, y, spin]] of [
      [-118, -65, -60],
      [-168, 18, -32],
      [-100, 96, 38],
      [-54, -102, -25],
      [120, -84, 60],
      [166, 6, 22],
      [92, 95, -40],
      [45, -108, 26],
    ].entries()) {
      const spark = document.createElement("i");
      spark.className = index % 3 === 0 ? "fx-star" : "fx-chip";
      host.append(spark);
      const side = x < 0 ? -1 : 1;
      const flight = spark.animate(
        [
          {
            opacity: 0,
            transform: "translate(" + side * 45 + "px,4px) scale(.25)",
          },
          {
            opacity: 1,
            offset: 0.16,
            transform:
              "translate(" +
              x * 0.56 +
              "px," +
              y * 0.52 +
              "px) rotate(" +
              spin * 0.4 +
              "deg) scale(1.05)",
          },
          {
            opacity: 1,
            offset: 0.62,
            transform:
              "translate(" +
              x * 0.9 +
              "px," +
              y * 0.88 +
              "px) rotate(" +
              spin * 0.85 +
              "deg) scale(.9)",
          },
          {
            opacity: 0,
            transform:
              "translate(" +
              x +
              "px," +
              y +
              "px) rotate(" +
              spin +
              "deg) scale(.65)",
          },
        ],
        {
          duration: 680 + (index % 3) * 85,
          delay: [50, 115, 170, 240][index % 4],
          easing: "linear",
          fill: "both",
        },
      );
      flight.finished.then(
        () => spark.remove(),
        () => spark.remove(),
      );
    }
  }

  const resultWindow = new Map();
  function presentResults(jobs) {
    const node = byId("fx-result");
    const enter = node.hidden;
    if (enter) resultWindow.clear();
    for (const job of jobs)
      if (Object.hasOwn(verdicts, job.state)) resultWindow.set(job.id, job);
    const batch = Array.from(resultWindow.values());
    if (batch.length) showResult(mainResult(batch), batch, enter);
  }

  function resetEffects() {
    clearFlight();
    window.dispatchMotion?.stop();
    auditioning = false;
    for (const node of Array.from(scenes.keys())) dismiss(node);
    for (const [row, timer] of launched) {
      clearTimeout(timer);
      row.classList.remove("launch-glow");
    }
    launched.clear();
    resultWindow.clear();
    byId("fx-sparks").replaceChildren();
    for (const selector of [
      "#used-count",
      '[data-view="waiting"]',
      "#live-note",
      "[data-job]",
      "#slots > *",
      "#trend [data-result-id]",
      "#dialog-context",
    ]) {
      for (const node of document.querySelectorAll(selector))
        node.getAnimations().forEach((a) => a.cancel());
    }
  }

  document.addEventListener("station-resync", resetEffects);
  document.addEventListener("station-refresh", () => {
    if (offline && scenes.size) resetEffects();
  });
  window.addEventListener("pagehide", resetEffects);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) resetEffects();
  });

  const dialog = byId("fx-dialog"),
    modeInput = byId("fx-mode");
  const modeKey = "deck-runner:effects:v1";
  const modes = {
    arcade: "Piloto, brilho e placar de resultado.",
    quiet: "Destaques nas linhas e no cabeçalho.",
    off: "Somente os dados da fila.",
  };
  let mode = "arcade";
  function setMode(value) {
    mode = Object.hasOwn(modes, value) ? value : "arcade";
    modeInput.value = mode;
    document.documentElement.dataset.effects = mode;
    byId("fx-audition").disabled = mode !== "arcade";
    byId("fx-mode-help").textContent =
      reduced.matches && mode === "arcade"
        ? "O sistema pediu movimento reduzido. Os avisos aparecem parados."
        : modes[mode];
    resetEffects();
  }
  try {
    setMode(localStorage.getItem(modeKey));
  } catch {
    setMode("arcade");
  }
  modeInput.onchange = () => {
    setMode(modeInput.value);
    try {
      localStorage.setItem(modeKey, mode);
    } catch {
      /* Applies to this window. */
    }
  };
  reduced.addEventListener("change", () => setMode(mode));
  window.addEventListener("storage", (e) => {
    if (e.key === modeKey || !e.key) setMode(e.newValue);
  });
  byId("fx-settings").onclick = () => {
    dialog.showModal();
    modeInput.focus();
  };
  byId("fx-back").onclick = () => dialog.close();
  dialog.addEventListener("close", () =>
    byId("fx-settings").focus({ preventScroll: true }),
  );

  byId("fx-audition").addEventListener("click", (e) => {
    const state = e.target.closest("[data-demo]")?.dataset.demo;
    if (!state || mode !== "arcade") return;
    dialog.close();
    resetEffects();
    auditioning = true;
    const now = Date.now() / 1000;
    const sample = {
      id: "000000000000",
      state,
      started: now - 24,
      finished: now,
      meta: { project: "Demonstração", label: "Prévia dos efeitos do painel" },
    };
    if (state === "running") showLaunch(sample);
    else {
      showResult(sample, [sample], true, true);
      byId("fx-run-id").textContent = "PRÉVIA";
    }
  });

  // Opening a log or an operator dialog gives that surface the user's attention.
  const panels = document.querySelectorAll("dialog");
  const dialogChanges = new MutationObserver(() => {
    if (document.querySelector("dialog[open]")) resetEffects();
  });
  for (const panel of panels)
    dialogChanges.observe(panel, {
      attributes: true,
      attributeFilter: ["open"],
    });

  const journal=byId("journal"), list=byId("fx-recent-list");
  const alerts = byId("journal-alerts");
  const journalProject = byId("journal-project");
  function syncProjects() {
    const selected = journalProject.value;
    const names = new Set([...list.children].map(row => row.dataset.project));
    // A busy project can displace the last entry for the selected project.
    if (selected && journal.open) names.add(selected);
    journalProject.replaceChildren(new Option("Todos os projetos", ""),
      ...[...names].sort().map(name => new Option(name, name)));
    if (names.has(selected)) journalProject.value = selected;
  }
  journalProject.onchange = () => {
    filterJournal();
    list.scrollTop = 0;
  };
  function filterJournal() {
    const onlyAlerts = alerts.getAttribute("aria-pressed") === "true";
    let count = 0, visible = 0;
    for (const row of list.children) {
      if (journalProject.value && row.dataset.project !== journalProject.value) {
        row.hidden = true;
        continue;
      }
      const alert = ["failed","timeout","interrupted","disk_limit","output_limit"].includes(row.firstChild.dataset.state);
      if (alert) count++;
      row.hidden = onlyAlerts && !alert;
      if (!row.hidden) visible++;
    }
    alerts.querySelector("span").textContent = count;
    const empty = byId("fx-no-events");
    empty.hidden = visible > 0;
    empty.textContent = onlyAlerts ? "Nenhum alerta nos últimos movimentos." : "Ainda não há tarefas registradas.";
  }
  alerts.onclick = () => {
    alerts.setAttribute("aria-pressed", String(alerts.getAttribute("aria-pressed") !== "true"));
    filterJournal();
    list.scrollTop = 0;
  };
  let recentInstance;
  function remember(jobs) {
    const stamp=job=>job.finished||job.started||job.created;
    for (const job of [...jobs].sort((a,b)=>stamp(a)-stamp(b)).slice(-12)) {
      if (!Number.isFinite(stamp(job))) continue;
      const row=document.createElement("li"), link=document.createElement("a"),
        when=document.createElement("time"), status=document.createElement("b"),
        title=document.createElement("span");
      row.dataset.at=stamp(job);
      row.dataset.project=job.meta.project;
      link.href="/logs/"+encodeURIComponent(job.id);
      link.dataset.state=job.state;
      when.textContent=clock(stamp(job));
      const date = new Date(stamp(job)*1000);
      when.dateTime = date.toISOString();
      when.title = date.toLocaleString("pt-BR");
      const day = document.createElement("small");
      day.textContent = date.toLocaleDateString("pt-BR",{day:"2-digit",month:"2-digit"});
      when.append(day);
      status.textContent=({running:"Início",queued:"Na fila"})[job.state]||labels[job.state]||job.state;
      title.textContent=job.meta.project+" · "+job.meta.label;
      link.append(when,status,title);
      row.append(link);
      const next=[...list.children].find(item=>Number(item.dataset.at)<=stamp(job));
      list.insertBefore(row,next||null);
    }
    while (list.children.length>12) {
      if (list.lastChild.contains(document.activeElement)) journalProject.focus();
      list.lastChild.remove();
    }
    if (journal.open) syncProjects();
    filterJournal();
    if (journal.open && journal.contains(document.activeElement))
      document.activeElement.closest("li")?.scrollIntoView({block:"nearest"});
  }
  document.addEventListener("station-resync", () => {
    if (recentInstance !== data?.instance) {
      recentInstance = data?.instance;
      list.replaceChildren();
    }
    // A snapshot can supply recorded times without replaying any animation.
    const entries=[...list.querySelectorAll("a")];
    remember(data.jobs.filter(j=>!entries.some(link=>
      link.pathname==="/logs/"+encodeURIComponent(j.id) && link.dataset.state===j.state)));
  });
  byId("journal-open").onclick=byId("fx-recent").onclick=()=>{
    journalProject.value = "";
    syncProjects();
    alerts.setAttribute("aria-pressed","false");
    filterJournal();
    journal.showModal();
    list.scrollTop=0;
    (list.querySelector("a")||byId("journal-back")).focus();
  };
  byId("journal-back").onclick=()=>journal.close();

  function recentWins(job) {
    const sample = data.jobs
      .filter(
        (item) =>
          item.meta.project === job.meta.project &&
          Number.isFinite(item.finished) &&
          Object.hasOwn(verdicts, item.state),
      )
      .sort((a, b) => b.finished - a.finished || b.id.localeCompare(a.id))
      .slice(0, 12);
    if (sample[0]?.id !== job.id) return 0;
    const stop = sample.findIndex((item) => item.state !== "passed");
    return stop < 0 ? sample.length : stop;
  }
  function updateScore(job, preview) {
    const combo = byId("fx-combo"),
      score = byId("fx-score");
    const n = job.state === "passed" ? (preview ? 3 : recentWins(job)) : 0;
    const value = n === 12 ? "12+" : String(n);
    const changed =
      combo.hidden ||
      score.textContent !== value ||
      combo.dataset.job !== job.id;
    combo.hidden = n < 2;
    combo.dataset.job = job.id;
    score.textContent = value;
    if (n >= 2 && changed && !reduced.matches) {
      score.getAnimations().forEach((a) => a.cancel());
      score.animate(
        [
          { transform: "scale(.64) rotate(-8deg)" },
          {
            transform: "translateY(-8px) scale(1.26) rotate(5deg)",
            offset: 0.32,
          },
          { transform: "translateY(2px) scale(.92)", offset: 0.67 },
          { transform: "none" },
        ],
        {
          duration: 520,
          delay: 190,
          easing: "cubic-bezier(.24,.68,.27,1)",
          fill: "backwards",
        },
      );
    }
  }

  document.addEventListener("station-change", (event) => {
    if (document.hidden || !event.detail) return;
    const { jobs, previous } = event.detail;
    if (auditioning) resetEffects();
    remember(jobs);
    if (mode !== "arcade" || document.querySelector("dialog[open]")) return;
    if (
      !reduced.matches &&
      jobs.some(
        (j) =>
          Object.hasOwn(verdicts, j.state) &&
          previous.jobs.some(
            (prior) => prior.id === j.id && prior.state === "running",
          ),
      )
    ) {
      for (const row of document.querySelectorAll("#running:not([hidden]) .job.continues")) {
        row.animate(
          [
            {
              transform: "translateX(7px)",
              boxShadow: "inset 0 0 0 2px var(--mint)",
            },
            {
              transform: "translateX(0)",
              boxShadow: "inset 0 0 0 0 transparent",
            },
          ],
          {
            id: "task-continues",
            duration: 1450,
            easing: "cubic-bezier(.18,.78,.22,1)",
          },
        );
      }
    }
    const busy = (j) => j.state === "running" || j.state === "queued";
    if (
      !reduced.matches &&
      !data.paused &&
      data.alive &&
      previous.jobs.some(busy) &&
      !data.jobs.some(busy)
    ) {
      const release = jobs.some(j => resultRank[j.state] >= 4) ? "#ffac9b" : "#b4ebdc";
      const slots = Array.from(byId("slots").children);
      slots.forEach((slot, index) =>
        slot.animate(
          [
            { opacity: 0.35 },
            { backgroundColor: release, opacity: 0.85, offset: 0.28 },
            { opacity: 1 },
          ],
          {
            duration: 480,
            delay: Math.round((180 * index) / Math.max(1, slots.length - 1)),
            easing: "cubic-bezier(.15,.7,.23,1)",
          },
        ),
      );
    }
    if (!reduced.matches) {
      const completed = new Set(
        jobs.filter((j) => Object.hasOwn(verdicts, j.state)).map((j) => j.id),
      );
      for (const segment of byId("trend").children)
        if (completed.has(segment.dataset.resultId)) {
          segment.animate(
            [
              { transform: "scaleY(1)" },
              { transform: "scaleY(2.4)", offset: 0.22 },
              { transform: "scaleY(1)" },
            ],
            { duration: 640, easing: "cubic-bezier(.21,.75,.3,1)" },
          );
        }
    }
    const result = mainResult(jobs);
    // The pixel HUD delivers real transitions through its rail and pet.
    // Keep score/history, but do not cover the small screen with old popups.
    const pixelHUD=display&&document.body.dataset.pixelArt==="ready";
    if(result&&pixelHUD)showResult(result,jobs.filter(j=>Object.hasOwn(verdicts,j.state)),false);
    else if(result&&display)presentResults(jobs);
    const started = jobs.filter((job) => job.state === "running");
    if (started.length && display && !pixelHUD && !(result && reduced.matches))
      showLaunch(started[0], started);
    if (!reduced.matches && jobs.some((job) => job.state === "queued")) {
      const tab = document.querySelector('[data-view="waiting"]');
      tab
        .getAnimations()
        .filter((a) => a.id === "queue-arrival")
        .forEach((a) => a.cancel());
      tab.animate(
        [
          { color: "#ffc278", boxShadow: "inset 0 -3px #ffc278" },
          { color: "var(--text)", boxShadow: "inset 0 0 transparent" },
        ],
        {
          id: "queue-arrival",
          duration: 760,
          easing: "cubic-bezier(.22,1,.36,1)",
        },
      );
    }
    if (!reduced.matches) {
      const delta =
        data.jobs.filter((j) => j.state === "running").length -
        previous.jobs.filter((j) => j.state === "running").length;
      if (delta) {
        const count = byId("used-count");
        count.getAnimations().forEach((a) => a.cancel());
        const lift = delta > 0 ? -6 : 4;
        count.animate(
          [
            { transform: "scale(1)" },
            {
              transform: "translateY(" + lift + "px) rotate(-6deg) scale(1.32)",
              offset: 0.26,
            },
            { transform: "translateY(1px) scale(.96)", offset: 0.66 },
            { transform: "scale(1)" },
          ],
          { duration: 440, easing: "cubic-bezier(.2,.64,.26,1)" },
        );
      }
    }
    if (!reduced.matches)
      jobs.filter((j) => j.state === "running").forEach(lightLaunch);
  });
})();
