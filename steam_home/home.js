function installDeckRunnerHome(art) {
  "use strict";
  const scope = globalThis;
  scope.__deckRunnerHome?.dispose();
  const colors = {
    running: "#81f2db", passed: "#9cf2c6", failed: "#ff9a8e",
    waiting: "#ffca85", offline: "#c3cfda"
  };
  const results = {
    passed: "Passou", failed: "Falhou", timeout: "Tempo esgotado",
    cancelled: "Cancelada", interrupted: "Interrompida",
    output_limit: "Limite de saída", disk_limit: "Disco cheio"
  };
  const common = `
    :host {position:absolute; display:block; pointer-events:none !important; z-index:2;
      color:#f4f9fa; font:500 14px/1.18 "Motiva Sans",Arial,sans-serif;
      text-align:left; text-transform:none; letter-spacing:normal; font-variant-numeric:tabular-nums;}
    *,*::before,*::after {box-sizing:border-box; pointer-events:none}
    .row {display:flex; align-items:center; gap:8px; min-width:0; white-space:nowrap}
    .cut {min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis}
    .logo {width:24px; height:24px; flex:none}
    b {font-weight:700}
    .state {color:var(--accent); font-weight:600}
    .dot {width:7px; height:7px; border-radius:50%; background:var(--accent); flex:none}
    :host(.live) .dot {box-shadow:0 0 8px var(--accent)}
    :host(.live:not([data-deck-runner="strip"])) .dot {background:#9cf2c6; box-shadow:0 0 8px #9cf2c6aa}
    :host(.working) .dot {animation:breathe 1.6s ease-in-out infinite alternate}
    @keyframes breathe {to {opacity:.48}}
    @media (prefers-reduced-motion:reduce) {:host(.working) .dot {animation:none}}
  `;
  const strip = `
    <style>${common}
      :host {left:20px; top:50%; transform:translateY(-50%); container-type:inline-size}
      .bar {width:fit-content; max-width:100%; height:29px; padding:0 11px 0 3px;
        background:rgba(8,23,28,.91); border:1px solid #aecfc72b; border-radius:8px; gap:7px}
      .extra {color:#c0d3d7; border-left:1px solid #72878b77; padding-left:9px; margin-left:3px}
      .state {flex-shrink:0}
      .name {font-weight:700}
      @container (width < 365px) {.name {display:none}}
      @container (width < 235px) {.extra {display:none}}
    </style>
    <div class="row bar"><img class="logo" alt=""><span class="name">Deck Runner</span>
      <i class="dot"></i><span class="state" id="summary"></span><span class="cut extra" id="extra"></span>
    </div>`;
  const tile = `
    <style>${common}
      :host {inset:0; container-type:size; border-radius:inherit; overflow:hidden; background:#0b191d}
      .scene,.body {position:absolute; inset:0; width:100%; height:100%; object-fit:cover; object-position:75% 50%}
      .body {display:flex; flex-direction:column; padding:15px 18px 13px;
        background:linear-gradient(90deg,#07161cf7,#09191fd9 36%,#0c1a1d29 80%),
          linear-gradient(0deg,#08161df7 0%,transparent 68%)}
      .brand {font-size:16px; letter-spacing:-.25px}
      .badge {margin-left:auto; background:#071519db; padding:5px 9px; border-radius:20px;
        font-size:12px; font-weight:600; box-shadow:inset 0 0 0 1px #c5f7ff22}
      .middle {margin:auto 0}
      .state {font-size:clamp(20px,13cqh,30px); letter-spacing:-.6px; font-weight:700}
      .job {gap:6px; margin-top:4px; color:#c7d8da; text-shadow:0 1px 3px #000}
      #project {max-width:55%; color:#fff}
      .metrics {border-top:1px solid #c4eee736; padding-top:10px; gap:15px; color:#b0c4c9; font-size:13px}
      .metrics b {color:#f1f8f6; font-size:14px; margin-left:3px}
      .metrics span:last-child {margin-left:auto; color:#ffcf92}
      @container (width < 350px) {
        .body {padding:11px; background:linear-gradient(0deg,#07161c 3%,#07161ccf 54%,#07161c44)}
        .badge,.ram,.wide,.metrics .gpu {display:none}
        .brand {font-size:14px; flex-wrap:wrap; gap:4px; text-shadow:0 1px 4px #000}
        .state {font-size:17px; letter-spacing:-.25px; white-space:normal}
        .job {flex-direction:column; align-items:flex-start; gap:2px; font-size:12px}
        .job #project {max-width:100%}
        .metrics {font-size:12px; gap:4px; padding-top:6px; flex-wrap:wrap}
        .metrics b {font-size:12px; margin:0}
        .metrics span:last-child {margin:0}
      }
      @container (height < 155px) {.metrics {display:none}}
      @container (height < 110px) {.job,.badge {display:none}}
    </style>
    <img alt="" class="scene">
    <div class="body">
      <div class="row brand"><img alt="" class="logo"><b>Deck Runner</b>
        <span class="row badge"><i class="dot"></i><span id="live"></span></span>
      </div>
      <div class="middle">
        <div class="cut state" id="title"></div>
        <div class="row job"><b class="cut" id="project"></b><span id="detail"></span></div>
      </div>
      <div class="row metrics">
        <span>CPU <b id="cpu"></b></span><span class="gpu">GPU <b id="gpu"></b></span>
        <span class="ram">RAM livre <b id="ram"></b></span><span>Fila <b id="queue"></b></span>
      </div>
    </div>`;

  const detailCard = `
    <style>${common}
      :host {right:24px; bottom:20px; width:min(420px, 51%); background:#08171ced;
        padding:14px 17px; border:1px solid #d5f9e934; border-radius:12px; box-shadow:0 6px 22px #0004}
      .row {justify-content:space-between}
      .state {font-size:20px; letter-spacing:-.3px}
      .job {justify-content:flex-start; margin:5px 0 14px}
      #project {max-width:54%}
      #detail,#record,.metrics {color:#bcd0d5; font-size:13px}
      .metrics {padding:10px 0; border-block:1px solid #d5f9e925; margin-bottom:10px}
      .metrics b {color:#fff; margin-left:3px}
      #history {display:flex; gap:4px; margin-top:7px}
      #history i {height:6px; flex:1; border-radius:2px; background:#273a40}
      @media(max-width:760px) {:host {display:none}}
    </style>
    <div class="row">
      <span class="state" id="title"></span><span class="row"><i class="dot"></i><span id="live"></span></span>
    </div>
    <div class="row job"><b id="project" class="cut"></b><span id="detail" class="cut"></span></div>
    <div class="row metrics">
      <span>CPU <b id="cpu"></b></span><span>GPU <b id="gpu"></b></span>
      <span>RAM livre <b id="ram"></b></span><span>Fila <b id="queue"></b></span>
    </div>
    <div class="row"><b>Últimas execuções</b><span class="cut" id="record"></span></div>
    <div id="history"></div>`;

  function create(parent, type, markup) {
    const host = parent.ownerDocument.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.dataset.deckRunner = type;
    const shadow = host.attachShadow({mode:"open"});
    shadow.innerHTML = markup; // Static template only. All data below uses textContent.
    if (type !== "detail") shadow.querySelector(".logo").src = art.logo;
    if (type === "tile") shadow.querySelector(".scene").src = art.scene;
    parent.appendChild(host);
    return host;
  }

  function elapsed(seconds) {
    if (seconds == null) return "";
    if (seconds < 60) return seconds + " s";
    if (seconds < 3600) return Math.floor(seconds / 60) + " min";
    if (seconds < 86400) return Math.floor(seconds / 3600) + " h";
    return Math.floor(seconds / 86400) + " d";
  }

  function render(host, data) {
    const root = host.shadowRoot;
    function put(id, value) {
      const item = root.getElementById(id);
      if (item && item.textContent !== String(value)) item.textContent = value;
    }
    const {running, queued, slots, project, state, age, cpu, gpu, free} = data || {};
    const busy = running > 0;
    const counts = data?.remote ? running + " rodando" : running + (slots ? "/" + slots : "") + " em uso";
    const waiting = queued + " na fila";
    const time = age == null ? "" : "há " + elapsed(age);
    let tone, title, label, extra, subject, detail;
    if (!data || !data.alive) {
      tone = "offline";
      title = label = data ? "Executor parado" : "Sem conexão";
      extra = subject = data ? "Fila indisponível" : "Reconectando…";
      detail = "";
    } else if (data.paused || busy || queued) {
      tone = data.paused || !busy ? "waiting" : "running";
      title = data.paused ? "Fila pausada" : busy ? running + " em execução" : "Aguardando";
      label = data.paused ? "Pausada" : busy ? counts : "Aguardando";
      extra = (data.paused && busy ? running + " rodando · " : "") + waiting + (project ? " · " + project : "");
      subject = !busy && !queued ? "Sem tarefas" : project || (busy ? "Executando" : queued ? "Na fila" : "Sem tarefas");
      detail = (busy ? "Rodando " : queued ? "Na fila " : "") + (busy || queued ? time : "");
    } else {
      tone = !state || state === "passed" ? "passed" : ["cancelled","interrupted"].includes(state) ? "waiting" : "failed";
      title = label = "Fila livre";
      if (state && state !== "passed") {
        label = results[state];
        title = state === "failed" ? "Última tarefa falhou" : label;
      }
      subject = project || (state ? "Última tarefa" : "Pronto para receber tarefas");
      detail = state === "passed" ? "Passou " + time : time;
      extra = state ? (state === "passed" ? "Passou" : "Fila livre") + " · " + (project || time || "Última tarefa") : counts;
    }
    const history = root.getElementById("history");
    if (history) {
      const entries = data?.history || [];
      const key = entries.join(",");
      if (history.dataset.key !== key) {
        history.dataset.key = key;
        history.replaceChildren();
        for (let i = entries.length - 12; i < entries.length; i++) {
          const segment = host.ownerDocument.createElement("i");
          const state = entries[i];
          if (state) segment.style.background = state === "passed" ? colors.passed :
            ["cancelled","interrupted"].includes(state) ? colors.waiting : colors.failed;
          history.appendChild(segment);
        }
        const good = entries.filter(x => x === "passed").length;
        put("record", entries.length ? good + "/" + entries.length + " com sucesso" : "Sem histórico");
      }
    }
    if (host.style.getPropertyValue("--accent") !== colors[tone]) {
      host.style.setProperty("--accent", colors[tone]);
    }
    host.classList.toggle("live", Boolean(data?.alive));
    host.classList.toggle("working", tone === "running");
    put("summary", label);
    put("extra", extra);
    put("live", data?.alive ? "Ao vivo" : "Offline");
    put("title", title);
    put("project", subject);
    put("detail", detail ? "· " + detail : "");
    put("cpu", cpu == null ? "—" : cpu + "%");
    put("gpu", gpu == null ? "—" : gpu + "%");
    put("ram", free == null ? "—" : free.toFixed(1).replace(".", ",") + " GiB");
    put("queue", queued ?? "—");
  }

  let bar, cover, card, appId, nextLookup = 0, lastBeat = Date.now(), sample, received = 0;
  function remove() {
    bar?.remove();
    cover?.remove();
    card?.remove();
    bar = cover = card = null;
  }
  function detailParent(doc) {
    const image = doc.querySelector('#Main img[src*="/' + appId + '_hero."]');
    const title = Array.from(doc.querySelectorAll("#Main svg text")).find(x => x.textContent === "Deck Runner");
    const hero = (image || title?.parentElement?.parentElement)?.offsetParent?.offsetParent;
    if (!hero) return null;
    const {width, height} = hero.getBoundingClientRect();
    return width >= 760 && height >= 235 && height < width / 2 ? hero : null;
  }
  function sync() {
    const ui = scope.SteamUIStore?.WindowStore?.GamepadUIMainWindowInstance;
    const route = ui?.LocationPathName;
    const onHome = route === "/library/home";
    const doc = ui?.BrowserWindow?.document;
    const now = Date.now();
    if (doc && now >= nextLookup && (onHome || route?.startsWith("/library/app/"))) {
      const matches = scope.appStore?.allApps?.filter(app =>
        app.app_type === 1073741824 && app.display_name === "Deck Runner");
      appId = matches?.length === 1 && Number.isInteger(matches[0].appid) ? matches[0].appid : null;
      nextLookup = now + (appId ? 30000 : 5000);
    }
    if (!doc || doc.hidden || !(onHome || (appId && route === "/library/app/" + appId))) {
      remove();
      received = 0;
      return false;
    }
    const header = doc.getElementById("header");
    const search = header?.querySelector('input[type="search"]');
    if (!search || search.value || search.matches(":focus")) {
      remove();
      return false;
    }
    if (!received) return true;
    const data = now - received < 6500 ? sample : null;
    const parent = onHome ? null : detailParent(doc);
    if (card && card.parentNode !== parent) {
      card.remove();
      card = null;
    }
    if (parent) {
      if (!card) card = create(parent, "detail", detailCard);
      render(card, data);
    }
    const link = onHome && appId && doc.querySelector(
      '#Main [role="list"] [role="listitem"][data-id="' + appId + '"] [role="link"]');
    if (cover && cover.parentNode !== link) {
      cover.remove();
      cover = null;
    }
    if (bar?.parentNode !== header) {
      bar?.remove();
      bar = create(header, "strip", strip);
    }
    const width = Math.floor(search.getBoundingClientRect().right - header.getBoundingClientRect().left - 65);
    const size = Math.max(0, width) + "px";
    if (bar.style.width !== size) bar.style.width = size;
    const display = width < 180 ? "none" : "block";
    if (bar.style.display !== display) bar.style.display = display;
    render(bar, data);
    if (link) {
      if (!cover) cover = create(link, "tile", tile);
      render(cover, data);
    }
    return true;
  }

  function dispose() {
    clearInterval(timer);
    remove();
    delete scope.__deckRunnerHome;
  }
  const timer = setInterval(() => {
    if (Date.now() - lastBeat > 9500) return dispose();
    try { sync(); } catch { remove(); }
  }, 500);
  scope.__deckRunnerHome = {
    playing() {
      const apps = scope.SteamUIStore?.RunningApps;
      if (!Array.isArray(apps)) return null;
      // App, demo, beta or non-Steam shortcut (including emulators).
      return apps.some(app => [1, 8, 65536, 1073741824].includes(app.app_type) &&
        !(app.app_type === 1073741824 && app.display_name === "Deck Runner"));
    },
    visible() {
      lastBeat = Date.now();
      return sync();
    },
    update(value) {
      lastBeat = received = Date.now();
      sample = value;
      sync();
      return true;
    },
    dispose
  };
  return true;
}
