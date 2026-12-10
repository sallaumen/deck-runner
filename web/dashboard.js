const byId = (id) => document.getElementById(id);
const display = new URLSearchParams(location.search).has("screen");
if (display) {
  document.body.classList.add("display");
  byId("switch").href = "/";
  byId("switch").textContent = "Abrir controles";
}
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const labels = {
  passed: "Passou",
  failed: "Falhou",
  cancelled: "Cancelado",
  interrupted: "Interrompido",
  timeout: "Expirou",
  disk_limit: "Disco cheio",
  output_limit: "Limite de log",
};
const gib = (n) =>
  (n / 1073741824).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const clock = (s) =>
  new Date(s * 1000).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
const resultTime = (s) => {
  const date = new Date(s * 1000);
  return date.toDateString() === new Date().toDateString()
    ? clock(s)
    : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) +
        " · " +
        clock(s);
};
function stopwatch(seconds) {
  const pair = (n) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return (
    (minutes >= 60 ? Math.floor(minutes / 60) + ":" : "") +
    pair(minutes % 60) +
    ":" +
    pair(seconds % 60)
  );
}
const bars = (used, total) =>
  Array.from(
    { length: total },
    (_, i) => '<i class="' + (i < used ? "used" : "") + '"></i>',
  ).join("");
let data,
  lastRead,
  pending = false,
  offline = false;
const projectPalette = [
  "#74caff",
  "#ffc278",
  "#bca4ff",
  "#71dbbc",
  "#ff95b6",
  "#d4dd75",
  "#7cdfe1",
  "#ffa08b",
];
const projectInk = (index) =>
  projectPalette[index] ?? `hsl(${Math.round(index * 137.508) % 360} 73% 73%)`;
const projectColors = new Map();
let sampleTime = 0,
  sampleMark = 0,
  advancing = false,
  clockTimer;
function stationTime() {
  return sampleTime + (advancing ? (performance.now() - sampleMark) / 1000 : 0);
}
function syncStopwatches(incoming, previous) {
  const observed = Number.isFinite(incoming.observed_at)
    ? incoming.observed_at
    : Date.now() / 1000;
  const same = previous && previous.instance === incoming.instance;
  const estimate = stationTime();
  if (!incoming.alive && same) sampleTime = estimate;
  else
    sampleTime =
      same && advancing && Math.abs(estimate - observed) < 2
        ? Math.max(estimate, observed)
        : observed;
  sampleMark = performance.now();
  advancing = Boolean(incoming.alive);
}
function tickStopwatches() {
  clearTimeout(clockTimer);
  if (document.hidden) return;
  const now = stationTime();
  let next = Infinity;
  for (const node of document.querySelectorAll(
    "#running:not([hidden]) time[data-started], #waiting:not([hidden]) time[data-started], #station-dialog[open] time[data-started]",
  )) {
    const elapsed = Math.max(0, now - Number(node.dataset.started));
    const seconds = Math.floor(elapsed);
    const value = stopwatch(seconds);
    if (node.textContent !== value) {
      node.textContent = value;
      node.dateTime = "PT" + seconds + "S";
    }
    next = Math.min(next, (1 - (elapsed - seconds)) * 1000);
  }
  if (advancing && Number.isFinite(next))
    clockTimer = setTimeout(tickStopwatches, Math.max(16, Math.ceil(next)));
}

// A result promotes only jobs that were already running in the same live session.
let continuing = new Set();
function trackContinuing(incoming, previous) {
  if (
    !previous?.alive ||
    previous.instance !== incoming.instance ||
    !incoming.alive
  ) {
    continuing.clear();
    return;
  }
  const before = new Set(
    previous.jobs.filter((j) => j.state === "running").map((j) => j.id),
  );
  const now = incoming.jobs.filter((j) => j.state === "running");
  if (
    incoming.jobs.some(
      (j) => before.has(j.id) && Object.hasOwn(labels, j.state),
    )
  ) {
    continuing = new Set(now.filter((j) => before.has(j.id)).map((j) => j.id));
  } else if (now.length !== before.size || now.some((j) => !before.has(j.id))) {
    continuing.clear();
  }
}
function renderCrew(active) {
  const crew = byId("crew");
  const hadFocus = crew.contains(document.activeElement);
  crew.hidden = !active.length;
  crew.dataset.single = String(active.length === 1);
  const dense = active.length > 2 && threeCrewLines.matches;
  crew.dataset.dense = String(dense);
  const visible = crewPage(active, dense ? 3 : 2, "crew-lines");
  writeRows(
    "crew-lines",
    visible
      .map((job) => {
        const { project, owner, label } = job.meta;
        const retained = continuing.has(job.id);
        const description = [
          project,
          owner,
          label,
          retained && "Continua em execução",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          '<a class="crew-line' +
          (retained ? " continues" : "") +
          '" href="/logs/' +
          encodeURIComponent(job.id) +
          '" title="' +
          esc(description) +
          '"><strong>' +
          esc(project) +
          '</strong><span class="crew-owner">' +
          esc(owner) +
          '</span><span class="crew-task">' +
          esc(label) +
          "</span></a>"
        );
      })
      .join(""),
  );
  [...byId("crew-lines").children].forEach((row, index) => {
    row.style.setProperty(
      "--crew-ink",
      projectColors.get(visible[index].meta.project) || "var(--mint)",
    );
  });
  if (
    hadFocus &&
    (!crew.contains(document.activeElement) ||
      !document.activeElement.getClientRects().length)
  ) {
    (crew.querySelector(".crew-line") || byId("edit-limits")).focus({
      preventScroll: true,
    });
  }
}
// The flow recorder keeps only observations from this panel. Missing intervals
// stay blank; the recent-results window is not a complete historical ledger.
const FLOW_STEP = 15;
const FLOW_BUCKETS = 120;
let flowInstance, flowPrevious, flowSamples = new Map();
let hardware, hardwareRead = 0, hardwarePending = false;
let acceleratorSnapshot=null, acceleratorRead=0, acceleratorPending=false;
let durableFlow, durableFlowStale = false;
const validNumber = (value) => Number.isFinite(value) && value >= 0;
const percent = (value) => validNumber(value) && value <= 100 ? value : null;
const freePercent = (free, total) =>
  validNumber(free) && validNumber(total) && total > 0 && free <= total
    ? 100 * (1 - free / total) : null;

function recordFlow(status, interrupted) {
  const at = status.observed_at;
  if (!Number.isFinite(at)) return;
  if (flowInstance !== status.instance) {
    if (flowInstance !== undefined) durableFlow = null;
    flowInstance = status.instance;
    flowSamples.clear();
    flowPrevious = null;
    hardware = null;
    hardwareRead = 0;
    acceleratorSnapshot=null;acceleratorRead=0;
  }
  if (!status.alive) {
    flowPrevious = null;
    return;
  }
  if (flowPrevious && at <= flowPrevious) return;
  const bucket = Math.floor(at / FLOW_STEP);
  const continuous = !interrupted && flowPrevious != null && at - flowPrevious <= 12;
  const prior = flowSamples.get(bucket);
  const completed = continuous
    ? status.jobs.filter(j => Number.isFinite(j.finished) && j.finished > flowPrevious && j.finished <= at).length
    : null;
  flowSamples.set(bucket, {
    queued: status.jobs.filter(j => j.state === "queued").length,
    running: status.jobs.filter(j => j.state === "running").length,
    finished: completed == null ? null : (prior?.finished ?? 0) + completed,
  });
  for (const key of flowSamples.keys()) {
    if (key <= bucket - FLOW_BUCKETS) flowSamples.delete(key);
  }
  flowPrevious = at;
}

// /api/activity.queue is optional while older executors are still deployed.
function updateDurableFlow(result, stale = false) {
  const queue = result?.queue;
  const keys = ["queued", "running", "finished", "queued_peak", "running_peak"];
  if (result && queue && keys.every(key =>
    Array.isArray(queue[key]) && queue[key].length === 24 && queue[key].every(validNumber)
  ) && validNumber(result.bucket_seconds) && result.bucket_seconds > 0) {
    durableFlow = result;
  } else if (!stale) {
    durableFlow = null;
  }
  durableFlowStale = stale;
  if (data) renderFlow(
    data.jobs.filter(j => j.state === "running"),
    data.jobs.filter(j => j.state === "queued"),
    offline || !data.alive
  );
}

function renderFlow(active, queued, stale) {
  const newest = Math.max(0, ...flowSamples.keys());
  const history = durableFlow;
  const interval = history ? history.bucket_seconds / 60 + " min" : "15 s";
  const graphStale = stale || (history && durableFlowStale);
  for (const card of document.querySelectorAll(".flow-card")) {
    const key = card.dataset.series;
    const values = history ? history.queue[key] : [...flowSamples.values()].map(sample => sample[key]).filter(validNumber);
    const peaks = history && key !== "finished" ? history.queue[key + "_peak"] : values;
    const peak = Math.max(1, ...peaks);
    const current = key === "queued" ? queued.length : key === "running" ? active.length :
      history ? values.at(-1) : flowSamples.get(newest)?.finished;
    byId("flow-" + key).textContent = stale || !validNumber(current) ? "—" : current;
    const axis = card.querySelector(".flow-scale");
    axis.textContent = values.length ? "Pico " + Math.max(...peaks) + (key === "finished" ? " / " + interval : history ? " · fim + pico" : "") : "Sem amostras";
    const svg = card.querySelector("svg");
    const path = [], dots = [], peakPath = [];
    let previous;
    const point = (x, value) => x + " " + (29 - value / peak * 25).toFixed(2);
    if (history) {
      values.forEach((value, i) => {
        const x = 2 + i * 116 / (values.length - 1);
        path.push((i ? "L" : "M") + point(x, value));
        if (key !== "finished") peakPath.push((i ? "L" : "M") + point(x, peaks[i]));
      });
    } else {
      for (const [bucket, sample] of flowSamples) {
        const value = sample[key];
        if (!validNumber(value)) { previous = undefined; continue; }
        const x = 119 - (newest - bucket);
        path.push((previous === bucket - 1 ? "L" : "M") + point(x, value));
        dots.push('<circle cx="' + x + '" cy="' + (29 - value / peak * 25).toFixed(2) + '" r="1.3"/>');
        previous = bucket;
      }
    }
    const markup = '<path class="flow-gridline" d="M0 4H120 M0 16H120 M0 29H120"/>' +
      '<path class="flow-peak" d="' + peakPath.join(" ") + '"/>' +
      '<path class="flow-trace" d="' + path.join(" ") + '"/>' + dots.join("");
    if (svg.dataset.markup !== markup) {
      svg.innerHTML = markup;
      svg.dataset.markup = markup;
    }
    svg.setAttribute("aria-label", card.querySelector("figcaption").textContent.trim() +
      " · " + axis.textContent + (history ? " · histórico do executor" : " · observações da sessão") +
      (graphStale ? " · leitura interrompida" : ""));
    card.title = history
      ? "Intervalos de " + interval + " · " + clock(history.start) + "–" + clock(history.end) +
        (key === "finished" ? " · tarefas encerradas por intervalo" : " · linha: fim do intervalo; tracejado: pico")
      : "Observações desta sessão, até 30 min. Lacunas indicam ausência de leitura.";
  }
  byId("flow-period").textContent = graphStale ? "Histórico · sem sinal" :
    history ? "Últimas " + Math.round((history.end - history.start) / 3600) + " h · " + interval : "Sessão · até 30 min";
}

function setInstrument(id, value, usage, detail, tone) {
  byId(id).textContent = value;
  const card = byId(id + "-instrument");
  card.dataset.tone = tone || (usage == null ? "unknown" : usage >= 90 ? "critical" : usage >= 75 ? "warning" : "normal");
  card.style.setProperty("--resource-load", usage == null ? "0%" : usage + "%");
  if (detail != null) byId(id + "-detail").textContent = detail;
}

// Ambient direction is derived from work, not from animation or fabricated utilization.
byId('yard-open').addEventListener('click',()=>document.querySelector('[data-view=waiting]').click());
function renderStationScene(status, active, queued, stale) {
  const live = !stale && acceleratorSnapshot && Date.now()-acceleratorRead<30000;
  const accelerated = live ? acceleratorSnapshot.active.filter(j=>j.state==='running').length : 0;
  const waiting = live ? acceleratorSnapshot.active.filter(j=>j.state==='waiting'||j.state==='uploading').length : 0;
  const slots = Math.max(1,status.slots||1);
  const backlog = queued.length + waiting;
  const state = stale ? 'offline' : status.paused ? 'paused' : backlog>=slots ? 'congested' : backlog ? 'waiting' : active.length+accelerated ? 'working' : 'idle';
  document.body.dataset.scene=state;
  document.body.style.setProperty('--scene-level',String(stale?0:Math.min(1,(active.length+accelerated+backlog)/slots)));
  const bay=document.querySelector('.bay');
  bay.dataset.operational=String(!stale && active.length+accelerated>0);
  const lamps=bay.querySelectorAll(".bay-load-lamps i");
  const lit=stale?0:Math.min(lamps.length,Math.ceil((active.length+accelerated)/slots*lamps.length));
  lamps.forEach((lamp,index)=>lamp.classList.toggle("lit",index<lit));
  if(!stale&&accelerated>0){bay.dataset.working="true";bay.dataset.intensity=active.length+accelerated>=8||backlog>=slots?"high":active.length+accelerated>=3?"medium":"low";
    if(!active.length&&!queued.length&&!status.paused&&!status.reason){document.body.dataset.load="active";byId("station-load").textContent="Acelerando";byId("bottleneck").textContent="Aceleradores em execução";}
  }
  const lane=byId('queue-cargo');
  byId('yard-count').textContent=stale?'Sem sinal':queued.length===0?'Doca livre':queued.length+' aguardando';
  const signature=stale?'unknown':JSON.stringify(queued.slice(0,8).map(j=>[j.id,j.meta.project]))+'|'+queued.length;
  if(lane.dataset.signature!==signature){
    lane.dataset.signature=signature;lane.replaceChildren();
    if(stale){lane.setAttribute('aria-label','Fila sem leitura');lane.dataset.state='unknown';return;}
    lane.dataset.state=queued.length?'loaded':'empty';
    lane.setAttribute('aria-label',queued.length?`${queued.length} tarefas aguardando execução`:'Nenhuma tarefa aguardando');
    if(!queued.length){for(let i=0;i<5;i++){const cell=document.createElement('i');cell.className='cargo-slot';lane.append(cell);}return;}
    for(const job of queued.slice(0,8)){
      const crate=document.createElement('i');crate.className='cargo-crate';crate.style.setProperty('--cargo-ink',projectColors.get(job.meta.project)||'#76cddd');crate.title=job.meta.project+' · '+job.meta.label;lane.append(crate);
    }
    if(queued.length>8){const more=document.createElement('span');more.className='cargo-overflow';more.textContent='+'+(queued.length-8);lane.append(more);}
  }
}

async function refreshAccelerators(){
  if(!data||offline||!data.alive||acceleratorPending||Date.now()-acceleratorRead<15000)return;
  acceleratorPending=true;acceleratorRead=Date.now();
  const instance=data.instance;
  try{
    const response=await fetch('/api/accelerators?hours=6',{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error();
    const sample=await response.json();
    if(data?.instance===instance&&!offline&&Array.isArray(sample.active)){acceleratorSnapshot=sample;renderInstruments(data,data.jobs.filter(j=>j.state==='running'),data.jobs.filter(j=>j.state==='queued'),!data.alive);}
  }catch{acceleratorSnapshot=null;}finally{acceleratorPending=false;}
}

function renderInstruments(status, active, queued, stale) {
  const extra = !stale && hardware?.instance === status.instance && Date.now() - hardwareRead < 30000 ? hardware : {};
  const cpu = stale ? null : percent(status.cpu_percent);
  const gpu = stale ? null : percent(Object.hasOwn(status, "gpu_percent") ? status.gpu_percent : extra.gpu_percent);
  const vcn = stale ? null : percent(Object.hasOwn(status,"vcn_percent")?status.vcn_percent:extra.vcn_percent);
  const ram = stale ? null : status.available_memory;
  const disk = stale ? null : status.disk_free;
  const ramUse = freePercent(ram, status.memory_total ?? extra.memory_total);
  const diskUse = freePercent(disk, status.disk_total ?? extra.disk_total);
  const gibValue = value => validNumber(value) ? gib(value) + " GiB" : "—";
  const pctValue = value => value == null ? "—" : Math.round(value) + "%";
  const diskBlocked = validNumber(disk) && validNumber(status.disk_admit) && disk < status.disk_admit;
  setInstrument("cpu", pctValue(cpu), cpu, cpu == null ? "Sem leitura" :
    (status.cpu_count ? status.cpu_count + " CPUs lógicas" : "Uso do host"));
  setInstrument("gpu", pctValue(gpu), gpu, gpu == null ? "Sem leitura" : validNumber(status.gpu_vram_used) ? gib(status.gpu_vram_used) + " GiB VRAM" : "Uso do host");
  byId("vcn-value").textContent=pctValue(vcn);
  byId("vcn-readout").setAttribute("aria-label",vcn==null?"Motor de vídeo sem leitura":"Motor de vídeo "+pctValue(vcn));
  setInstrument("ram", gibValue(ram), ramUse, ramUse == null ? "Total indisponível" : Math.round(ramUse) + "% em uso");
  setInstrument("disk", gibValue(disk), diskUse, null, diskBlocked ? "critical" : undefined);
  const reason = status.reason || "";
  const limited = queued.length > 0 && !!reason;
  const pressure = [cpu, ramUse, gpu].some(value => value != null && value >= 90);
  const load = stale ? "offline" : status.paused ? "paused" : diskBlocked || limited || (active.length && pressure) || (queued.length && active.length >= status.slots) ? "saturated" :
    active.length || queued.length ? "active" : "idle";
  const labels = {offline:"Sem sinal", paused:"Pausado", saturated:"Saturado", active:"Operando", idle:"Ocioso"};
  let bottleneck = "Sem bloqueio informado";
  if (stale) bottleneck = "Leitura interrompida";
  else if (status.paused) bottleneck = "Admissão pausada";
  else if (diskBlocked) bottleneck = "Disco · abaixo da reserva de admissão";
  else if (reason) bottleneck = reason;
  else if (queued.length && active.length >= status.slots) bottleneck = "Limite global de concorrência";
  else if (cpu != null && cpu >= 90) bottleneck = "CPU sob alta carga · observado";
  else if (ramUse != null && ramUse >= 90) bottleneck = "RAM sob alta carga · observado";
  else if (gpu != null && gpu >= 90) bottleneck = "GPU sob alta carga · observado";
  else if (queued.length) bottleneck = "Tarefas aguardando admissão";
  document.body.dataset.load = load;
  byId("station-load").textContent = labels[load];
  byId("bottleneck").textContent = bottleneck;
  byId("bottleneck").title = bottleneck;
  const bay = document.querySelector(".bay");
  bay.dataset.intensity = stale || !active.length ? "idle" : active.length >= 8 || load === "saturated" ? "high" : active.length >= 3 ? "medium" : "low";
  renderFlow(active, queued, stale);
  renderStationScene(status, active, queued, stale);
}

async function refreshHardware() {
  if (!data || offline || !data.alive || hardwarePending || Date.now() - hardwareRead < 15000) return;
  // Totals are available on existing telemetry endpoints, independent of the scheduler.
  const instance = data.instance;
  if (validNumber(data.memory_total) && validNumber(data.disk_total) && percent(data.gpu_percent) != null) return;
  hardwarePending = true;
  hardwareRead = Date.now();
  try {
    const response = await fetch("/api/telemetry", {cache:"no-store", signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw Error();
    const sample = await response.json();
    if (sample.instance === instance && data?.instance === instance && !offline) {
      hardware = sample;
      if (!document.hidden) renderInstruments(data, data.jobs.filter(j => j.state === "running"), data.jobs.filter(j => j.state === "queued"), !data.alive);
    }
  } catch {
    hardware = null;
  } finally {
    hardwarePending = false;
  }
}

function updateHeadline(active, queued) {
  const busy = active.length > 0 && data.alive && !offline;
  const scene = document.querySelector(".bay");
  scene.dataset.working = String(busy || scene.dataset.operational === "true");
  const featured = busy
    ? active.at(-1)
    : queued[0] ||
      data.jobs.reduce(
        (last, job) =>
          Number.isFinite(job.finished) &&
          (!last || job.finished > last.finished)
            ? job
            : last,
        null,
      );
  const link = byId("bay-job");
  link.hidden = !featured || offline || !data.alive || (display && busy);
  if (!link.hidden) {
    link.href = "/logs/" + encodeURIComponent(featured.id);
    const caption = busy
      ? featured.meta.owner
      : (labels[featured.state] || "Na fila") + " · " + featured.meta.project;
    byId("bay-owner").textContent = caption;
    byId("bay-label").textContent = featured.meta.label;
    link.title = [featured.meta.project, caption, featured.meta.label].join(
      " · ",
    );
  }
  scene.style.setProperty(
    "--bay-ink",
    (busy && projectColors.get(featured.meta.project)) || "#85f5e5",
  );
  if (display) renderCrew(busy ? active : []);
  const names = [...new Set(active.map((job) => job.meta.project))];
  const summary = byId("summary-name");
  const extra = byId("summary-more");
  const context = byId("run-context");
  byId("summary").querySelector(".runner-emblem").hidden = !busy;
  if (busy) {
    summary.textContent = names.slice(0, 2).join(" / ");
    summary.title = names.join(", ");
    extra.hidden = names.length <= 2;
    if (!extra.hidden) {
      extra.textContent = "+" + (names.length - 2);
      extra.setAttribute(
        "aria-label",
        "Outros projetos: " + names.slice(2).join(", "),
      );
      extra.title = names.slice(2).join(", ");
    }
    context.textContent =
      (display && continuing.size === active.length
        ? active.length === 1
          ? "1 teste continua em execução"
          : active.length + " testes continuam em execução"
        : active.length === 1
          ? "1 teste em execução"
          : active.length + " testes em execução") +
      (data.paused ? " · fila pausada" : "");
  } else {
    extra.hidden = true;
    summary.removeAttribute("title");
    summary.textContent = offline
      ? "Reconectando…"
      : !data.alive
        ? "Executor sem resposta"
        : data.paused
          ? "Fila pausada"
          : data.disk_free < data.disk_admit
            ? "Envios bloqueados"
            : queued.length || data.reason
              ? "Aguardando vaga"
              : "Pronto para testar";
  }
  context.hidden = !busy;
}
function activityLine(job) {
  if (job.cancel) return "Cancelamento solicitado";
  const line = (job.activity || "").trim();
  if (!line) return "Preparando execução";
  if (/^(?:Source|Snapshot|Tree): [0-9a-f]{40,64}$/.test(line))
    return "Cópia do projeto preparada";
  const compile = /^Compiling (\d+) files? \((\.[\w]+)\)$/.exec(line);
  if (compile)
    return (
      "Compilando " +
      compile[1] +
      (compile[1] === "1" ? " arquivo " : " arquivos ") +
      compile[2]
    );
  if (line.startsWith("Resolving Hex dependencies"))
    return "Resolvendo dependências do Mix";
  if (
    line.startsWith("Running ExUnit with seed:") ||
    (/^\.{2,}$/.test(line) && job.meta.command[0] === "mix")
  )
    return "Executando testes do ExUnit";
  return line;
}
function highlightOutput(previous) {
  if (
    !previous ||
    previous.instance !== data.instance ||
    !data.alive ||
    document.hidden ||
    document.documentElement.dataset.effects !== "arcade" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    document.querySelector("dialog[open]")
  )
    return;
  const earlier = new Map(
    previous.jobs
      .filter((j) => j.state === "running")
      .map((j) => [j.id, j.activity]),
  );
  const changed = new Set(
    data.jobs
      .filter(
        (j) =>
          j.state === "running" &&
          j.activity &&
          earlier.has(j.id) &&
          earlier.get(j.id) !== j.activity,
      )
      .map((j) => j.id),
  );
  for (const row of document.querySelectorAll("#running:not([hidden]) .job")) {
    if (!changed.has(row.dataset.job)) continue;
    const line = row.querySelector(".task-output");
    if (line.getClientRects().length)
      line.animate(
        [
          { color: "#fff0be", transform: "translateX(3px)" },
          { color: "#c9ded5", transform: "none" },
        ],
        { duration: 600, easing: "ease-out" },
      );
  }
}
function projectDot(name) {
  const ink = projectColors.get(name) || "none";
  return (
    '<svg class="project-dot" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4" fill="' +
    esc(ink) +
    '"/></svg>'
  );
}
function writeRows(id, html) {
  const box = byId(id);
  if (box.lastMarkup === html) return;
  const focus = document.activeElement;
  const restore =
    box.contains(focus) && (focus.getAttribute("href") || focus.dataset.cancel);
  box.innerHTML = html;
  box.lastMarkup = html;
  if (restore) {
    const next = [...box.querySelectorAll("a,button")].find(
      (el) => (el.getAttribute("href") || el.dataset.cancel) === restore,
    );
    (next || document.querySelector('[data-view="' + id + '"]'))?.focus({
      preventScroll: true,
    });
  }
}
const pages = new Map();
let workView = "running",
  archiveView = "history",
  workChosen = false;
const panelsFit = matchMedia("(min-width: 720px) and (min-aspect-ratio: 6/5)");

const threeCrewLines = matchMedia(
  "(min-width: 720px) and (min-aspect-ratio: 6/5) and (min-height: 681px)",
);
threeCrewLines.addEventListener("change", () => {
  if (display && data) render();
});

function showChange(view) {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    byId(view).animate([{ opacity: 0.68 }, { opacity: 1 }], { duration: 130 });
  }
}
function pager(id, redraw) {
  const nav = byId(id);
  const label = nav.getAttribute("aria-label");
  nav.innerHTML =
    '<button type="button" aria-label="Página anterior · ' +
    label +
    '"><i class="chevron prev"></i></button><span aria-live="polite"></span><button type="button" aria-label="Próxima página · ' +
    label +
    '"><i class="chevron"></i></button>';
  const [prev, next] = nav.querySelectorAll("button");
  const counter = nav.querySelector("span");
  let key, last;
  function turn(delta) {
    const n = (pages.get(key) || 0) + delta;
    if (n < 0 || n > last) return;
    pages.set(key, n);
    redraw();
    showChange(key);
  }
  prev.onclick = () => turn(-1);
  next.onclick = () => turn(1);
  return (items, size, view) => {
    key = view;
    last = Math.max(0, Math.ceil(items.length / size) - 1);
    const page = Math.min(pages.get(key) || 0, last);
    pages.set(key, page);
    nav.hidden = !last;
    if (last) {
      const text = page + 1 + "/" + (last + 1);
      if (counter.textContent !== text) counter.textContent = text;
      prev.setAttribute("aria-disabled", page === 0);
      next.setAttribute("aria-disabled", page === last);
    }
    return items.slice(page * size, (page + 1) * size);
  };
}
const workPage = pager("work-pages", render);
const archivePage = pager("archive-pages", render);
const crewPage = pager("crew-pages", render);
function room(id) {
  if (!panelsFit.matches) return 4;
  const box = byId(id);
  return Math.max(
    1,
    Math.floor(
      box.clientHeight /
        parseFloat(getComputedStyle(box).getPropertyValue("--row-height")),
    ),
  );
}
function activate(view, manual = false) {
  if (view === "running" || view === "waiting") {
    workView = view;
    if (manual) workChosen = true;
  } else archiveView = view;
  for (const button of document.querySelectorAll("[data-view]")) {
    const name = button.dataset.view;
    const visible = name === workView || name === archiveView;
    button.setAttribute("aria-pressed", visible);
    byId(name).hidden = !visible;
  }
}
document.querySelectorAll("[data-view]").forEach((button) => {
  button.onclick = () => {
    const view = button.dataset.view;
    const changed = button.getAttribute("aria-pressed") !== "true";
    activate(view, true);
    if (data) render();
    if (changed) showChange(view);
  };
});
byId("enroll").onclick = () => byId("enroll-dialog").showModal();
function render() {
  const active = data.jobs
    .filter((j) => j.state === "running")
    .sort((a, b) => a.started - b.started);
  const queued = data.jobs
    .filter((j) => j.state === "queued")
    .sort((a, b) => a.created - b.created);
  for (const project of data.projects) {
    if (Number.isInteger(project.color))
      projectColors.set(project.name, projectInk(project.color));
  }
  const allNames = data.projects.map((p) => p.name);
  const filter = byId("filter");
  if (JSON.stringify(allNames) !== filter.dataset.names) {
    const old =
      filter.value ||
      (!display && new URL(location.href).searchParams.get("project"));
    filter.innerHTML =
      '<option value="">Todos os projetos</option>' +
      allNames.map((n) => "<option>" + esc(n) + "</option>").join("");
    filter.value = allNames.includes(old) ? old : "";
    filter.dataset.names = JSON.stringify(allNames);
    if (!display) syncProjectAddress(filter.value);
    document.dispatchEvent(new Event("station-filter"));
  }
  const select = (j) => !filter.value || j.meta.project === filter.value;
  const current = active.filter(select),
    waiting = queued.filter(select);
  const history = data.jobs
    .filter((j) => !["queued", "running"].includes(j.state) && select(j))
    .sort((a, b) => b.finished - a.finished);
  const recent = history
    .filter((j) => allNames.includes(j.meta.project))
    .slice(0, 12)
    .reverse();
  byId("trendSummary").textContent = recent.length
    ? recent.filter((j) => j.state === "passed").length +
      " de " +
      recent.length +
      " passaram"
    : "Sem resultados";
  writeRows(
    "trend",
    recent
      .map((j) => {
        const description = [
          j.meta.project,
          j.meta.label,
          labels[j.state] || j.state,
          resultTime(j.finished),
        ].join(" · ");
        return (
          '<span role="listitem" data-result-id="' +
          esc(j.id) +
          '" class="' +
          esc(j.state) +
          '" title="' +
          esc(description) +
          '"><a href="/logs/' +
          esc(j.id) +
          '" aria-label="' +
          esc(description) +
          '"></a></span>'
        );
      })
      .join(""),
  );
  if (!workChosen && !byId("work-space").contains(document.activeElement))
    activate(!current.length && waiting.length ? "waiting" : "running");
  byId("used-count").textContent = String(active.length);
  byId("slot-count").textContent = " / " + data.slots;
  byId("runningCount").textContent = current.length;
  document.body.dataset.state = data.paused
    ? "paused"
    : active.length
      ? "busy"
      : "idle";
  const slots = byId("slots");
  const occupancy = new Map();
  for (const job of active)
    occupancy.set(job.meta.project, (occupancy.get(job.meta.project) || 0) + 1);
  slots.setAttribute(
    "aria-label",
    active.length
      ? "Ocupação por projeto. " +
          [...occupancy].map(([name, n]) => name + ": " + n).join(", ")
      : "Todas as vagas livres",
  );
  writeRows(
    "slots",
    active
      .map((job) => {
        const title = [job.meta.project, job.meta.label, job.meta.owner].join(
          " · ",
        );
        return (
          '<i class="used" title="' +
          esc(title) +
          '"><svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><rect width="1" height="1" fill="' +
          esc(projectColors.get(job.meta.project) || "var(--mint)") +
          '"/></svg></i>'
        );
      })
      .join("") + bars(0, Math.max(0, data.slots - active.length)),
  );
  renderInstruments(data, active, queued, offline || !data.alive);
  updateHeadline(active, queued);
  if (!offline && byId("message").textContent !== (data.reason || ""))
    byId("message").textContent = data.reason || "";
  byId("policy").textContent =
    "Até " + data.project_slots + " execuções por projeto";
  byId("pause").disabled = !data.alive || data.instance === "preview";
  byId("pause").textContent = data.paused ? "Retomar fila" : "Pausar fila";
  byId("projectCount").textContent = allNames.length;
  byId("waitingCount").textContent = waiting.length;
  const projectsToShow = new Set(allNames);
  const results = display
    ? history.filter((j) => projectsToShow.delete(j.meta.project))
    : history;
  const activeRows = workPage(
    workView === "running" ? current : waiting,
    room("work-space"),
    workView,
  );
  const demand = new Map(
    allNames.map((name) => [name, { running: 0, queued: 0 }]),
  );
  for (const job of [...active, ...queued]) {
    const entry = demand.get(job.meta.project);
    if (entry) entry[job.state]++;
  }
  const roster = [...allNames].sort(
    (a, b) =>
      demand.get(b).running - demand.get(a).running ||
      demand.get(b).queued - demand.get(a).queued ||
      a.localeCompare(b, "pt-BR"),
  );
  const sideRows = archivePage(
    archiveView === "history" ? results : roster,
    room("archive-space"),
    archiveView,
  );
  const empty = (text) => '<p class="empty">' + text + "</p>";
  const cancel = (j) =>
    '<button class="danger" data-cancel="' +
    esc(j.id) +
    '" ' +
    (offline || j.cancel || data.instance === "preview" ? "disabled" : "") +
    ">" +
    (j.cancel ? "Cancelando…" : "Cancelar") +
    "</button>";
  const task = (j) => {
    const name = esc(j.meta.label),
      project = esc(j.meta.project),
      owner = esc(j.meta.owner);
    const running = j.state === "running";
    const title = display
      ? '<a class="job-title" href="/logs/' + esc(j.id) + '">' + name + "</a>"
      : name;
    const status = !running
      ? Number.isFinite(j.created)
        ? '<time role="timer" aria-live="off" aria-label="Tempo na fila" data-started="' +
          j.created +
          '" title="Entrou às ' +
          clock(j.created) +
          '">—</time><small>de espera</small>'
        : "—"
      : Number.isFinite(j.started)
        ? '<time class="stopwatch" role="timer" aria-live="off" aria-label="Tempo em execução" data-started="' +
          j.started +
          '">—</time>'
        : '<time class="stopwatch">—</time>';
    const links = display
      ? ""
      : '<div class="links"><a href="/logs/' +
        esc(j.id) +
        '">Log</a><a href="/result/' +
        esc(j.id) +
        '">Detalhes</a>' +
        cancel(j) +
        "</div>";
    const command = esc(j.meta.command.join(" "));
    const activity = esc(activityLine(j));
    const detail = running
      ? '<div class="task-detail"><span class="task-output" title="Última atividade: ' +
        esc(j.activity || activityLine(j)) +
        '"><b aria-hidden="true">›</b> ' +
        activity +
        '</span><code title="' +
        command +
        '">' +
        command +
        "</code></div>"
      : "";
    return (
      '<div class="task-row ' +
      (running ? "job" : "queued") +
      '" data-job="' +
      esc(j.id) +
      '"><div class="task-main"><strong title="' +
      name +
      '">' +
      title +
      '</strong><small title="' +
      project +
      " · " +
      owner +
      '">' +
      projectDot(j.meta.project) +
      "<b>" +
      project +
      "</b> · " +
      owner +
      '</small></div><div class="task-usage">' +
      status +
      (running
        ? "<small>" + Math.round(j.memory / 1048576) + " MiB</small>"
        : "") +
      "</div>" +
      links +
      detail +
      "</div>"
    );
  };
  writeRows(
    workView,
    activeRows.map(task).join("") ||
      empty(
        workView === "running"
          ? filter.value
            ? "Nenhum teste em execução neste projeto."
            : "Nenhum teste em execução."
          : "Fila vazia.",
      ),
  );
  if (archiveView === "projects") {
    writeRows(
      "projects",
      sideRows
        .map((n) => {
          const { running: count, queued: pending } = demand.get(n);
          return (
            '<div class="project"><strong title="' +
            esc(n) +
            '">' +
            projectDot(n) +
            esc(n) +
            '</strong><span class="legend"><small>' +
            (pending
              ? '<b class="project-wait">' + pending + " na fila</b> · "
              : "") +
            count +
            "/" +
            data.project_slots +
            '</small><span class="meter" aria-hidden="true">' +
            bars(count, data.project_slots) +
            "</span></span></div>"
          );
        })
        .join("") || empty("Nenhum projeto cadastrado."),
    );
  } else {
    writeRows(
      "history",
      sideRows
        .map(
          (j) =>
            '<div class="history-row" data-job="' +
            esc(j.id) +
            '"><b class="' +
            esc(j.state) +
            '">' +
            esc(labels[j.state] || j.state) +
            '</b><div><a href="/logs/' +
            esc(j.id) +
            '" title="' +
            esc(j.meta.label) +
            '">' +
            esc(j.meta.label) +
            '</a><small title="' +
            esc(j.meta.owner) +
            '"><span>' +
            esc(j.meta.project) +
            " · " +
            esc(j.meta.owner) +
            "</span>" +
            (!display
              ? '<a href="/result/' + esc(j.id) + '">Detalhes</a>'
              : "") +
            "</small></div><time>" +
            resultTime(j.finished) +
            "</time></div>",
        )
        .join("") || empty("Nenhum resultado registrado."),
    );
  }
  if (offline) showOffline();
  tickStopwatches();
  byId("updated").textContent =
    (data.instance === "preview"
      ? "Demonstração local · "
      : "Última leitura · ") + clock(lastRead);
}
function showOffline() {
  byId("summary-name").textContent = "Reconectando…";
  document.body.dataset.state = "offline";
  document.body.dataset.load = "offline";
  byId("station-load").textContent = "Sem sinal";
  byId("bottleneck").textContent = "Leitura interrompida";
  byId("connection").textContent = "Sem conexão";
  byId("connection").classList.remove("online");
  byId("pause").disabled = true;
  byId("message").textContent =
    "Tentando reconectar ao Deck. Os dados exibidos são da última leitura.";
}
async function refresh() {
  if (pending) return;
  pending = true;
  try {
    const r = await fetch("/api/status", {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw Error();
    const previous = offline || resync ? null : data;
    const incoming = await r.json();
    if (display) trackContinuing(incoming, previous);
    syncStopwatches(incoming, previous);
    recordFlow(incoming, !previous || previous.instance !== incoming.instance);
    data = incoming;
    lastRead = Date.now() / 1000;
    offline = false;
    render();
    void refreshHardware();
    void refreshAccelerators();
    highlightOutput(previous);
    if (!previous || previous.instance !== data.instance)
      document.dispatchEvent(new Event("station-resync"));
    signalChanges(previous?.instance === data.instance ? previous : null);
    resync = document.hidden;
    const diskBlocked = data.disk_free < data.disk_admit;
    byId("connection").textContent = !data.alive
      ? "Executor sem resposta"
      : diskBlocked ? "Envios bloqueados" : "Executor ativo";
    byId("connection").classList.toggle("online", data.alive && !diskBlocked);
  } catch {
    sampleTime = stationTime();
    advancing = false;
    offline = true;
    flowPrevious = null;
    hardware = null;
    hardwareRead = 0;
    if (data) render();
    else showOffline();
  } finally {
    pending = false;
    document.dispatchEvent(new Event("station-refresh"));
    if (retryRefresh && !document.hidden) {
      retryRefresh = false;
      queueMicrotask(refresh);
    }
  }
}
async function action(path) {
  try {
    const r = await fetch(path, {
      method: "POST",
      body: new URLSearchParams({
        token: document.querySelector("meta[name=action-token]").content,
      }),
    });
    if (r.status === 403) {
      location.reload();
      return;
    }
    if (!r.ok) throw Error();
    await refresh();
  } catch {
    byId("message").textContent =
      "Não foi possível confirmar a ação. Confira a fila.";
  }
}
byId("pause").onclick = () => {
  if (data) action(data.paused ? "/resume" : "/pause");
};
document.addEventListener("click", (e) => {
  const id = e.target.dataset.cancel;
  if (id) action("/cancel/" + id);
});
function syncProjectAddress(name) {
  const url = new URL(location.href);
  if (name) url.searchParams.set("project", name);
  else url.searchParams.delete("project");
  if (url.href !== location.href)
    window.history.replaceState(window.history.state, "", url);
}
byId("filter").onchange = () => {
  if (!display) syncProjectAddress(byId("filter").value);
  pages.clear();
  if (data) render();
};
document.addEventListener("station-colors", () => {
  if (data) render();
});
let layoutFrame = 0;
const observer = new ResizeObserver(() => {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(() => {
    if (data) render();
  });
});
for (const id of ["work-space", "archive-space"]) observer.observe(byId(id));
let events,
  resync = true,
  retryRefresh = false;
// Keep a bounded memory across successive 100-result windows. A result can
// reappear as the latest for a project without representing another finish.
const observedStates = new Map();
function signalChanges(previous) {
  if (!previous) observedStates.clear();
  const known = observedStates;
  const boundary = previous?.observed_at ?? lastRead - 30;
  const changed = previous
    ? data.jobs.filter(
        (j) =>
          known.get(j.id) !== j.state &&
          (known.has(j.id) ||
            j.state === "running" ||
            j.state === "queued" ||
            (j.finished || j.created) >= boundary),
      )
    : data.jobs;
  for (const job of data.jobs) {
    known.delete(job.id);
    known.set(job.id, job.state);
  }
  while (known.size > Math.max(512, data.jobs.length))
    known.delete(known.keys().next().value);
  if (!changed.length) {
    if (!previous) byId("live-note").textContent = "";
    return;
  }
  const latest = changed.reduce((a, b) =>
    (b.finished || b.started || b.created) >
    (a.finished || a.started || a.created)
      ? b
      : a,
  );
  const state =
    { queued: "Entrou na fila", running: "Começou" }[latest.state] ||
    labels[latest.state] ||
    latest.state;
  const note = byId("live-note");
  note.textContent =
    state +
    " · " +
    latest.meta.project +
    " · " +
    clock(latest.finished || latest.started || latest.created) +
    (previous && changed.length > 1 ? "  +" + (changed.length - 1) : "");
  note.title = latest.meta.label;
  note.dataset.state = latest.state;
  if (!previous) return;
  if (
    document.documentElement.dataset.effects !== "off" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    const accent = ["failed", "disk_limit", "timeout", "output_limit"].includes(
      latest.state,
    )
      ? "#ffac9b"
      : latest.state === "queued"
        ? "#ffc278"
        : "#aaf5d2";
    note.animate(
      [
        { color: accent, opacity: 0.55 },
        { color: accent, opacity: 1, offset: 0.3 },
        { color: "var(--muted)", opacity: 1 },
      ],
      { duration: 1100 },
    );
    const ids = new Set(changed.map((j) => j.id));
    for (const row of document.querySelectorAll("[data-job]")) {
      if (ids.has(row.dataset.job) && row.getClientRects().length)
        row.animate(
          [
            { backgroundColor: "rgb(170 245 210 / 16%)" },
            { backgroundColor: "transparent" },
          ],
          { duration: 900 },
        );
    }
  }
  document.dispatchEvent(
    new CustomEvent("station-change", { detail: { jobs: changed, previous } }),
  );
}
function fromStream() {
  if (pending) retryRefresh = true;
  else refresh();
}
function connect() {
  if (document.hidden) {
    clearTimeout(clockTimer);
    events?.close();
    events = null;
    resync = true;
    return;
  }
  if (!events && window.EventSource) {
    events = new EventSource("/api/events");
    events.addEventListener("queue", fromStream);
  }
  fromStream();
}
document.addEventListener("visibilitychange", connect);
window.addEventListener("pagehide", () => {
  clearTimeout(clockTimer);
  resync = true;
  events?.close();
  events = null;
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) connect();
});
connect();
// Metrics and log tails can change without a queue transition. Polling also covers older hosts.
setInterval(() => {
  if (
    !document.hidden &&
    (offline ||
      !lastRead ||
      events?.readyState !== 1 ||
      Date.now() / 1000 - lastRead >= 4)
  )
    fromStream();
}, 4000);
