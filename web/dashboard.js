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
const localInks = new Map();
const projectColor = name => localInks.get(name) || projectColors.get(name);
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
    "#running:not([hidden]) time[data-started], #waiting:not([hidden]) time[data-started], #station-dialog[open] time[data-started], #mac-dialog[open] #mac-clock:not([hidden])",
  )) {
    const countdown = node.dataset.expires !== undefined;
    const elapsed = countdown ? Number(node.dataset.expires) - now : now - Number(node.dataset.started);
    const seconds = Math.max(0, countdown ? Math.ceil(elapsed) : Math.floor(elapsed));
    const value = stopwatch(seconds);
    if (node.textContent !== value) {
      node.textContent = value;
      node.dateTime = "PT" + seconds + "S";
    }
    // A zero countdown never releases the slot. Wait for the next server snapshot.
    if (countdown && !seconds) continue;
    const untilChange = countdown ? elapsed - seconds + 1 : 1 - (elapsed - seconds);
    next = Math.min(next, untilChange * 1000);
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
const diskUnits = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
function diskBytes(n) {
  if (!validNumber(n)) return "—";
  if (n >= 1024 ** 3) return diskUnits.format(n / 1024 ** 3) + " GiB";
  if (n >= 1024 ** 2) return diskUnits.format(n / 1024 ** 2) + " MiB";
  return n ? "< 1 MiB" : "0 B";
}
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

// Durable history is replaced as a whole on each activity fetch. Live
// occupancy and signal loss can change between those fetches.
let drawnFlow;
function renderFlow(active, queued, stale) {
  const newest = Math.max(0, ...flowSamples.keys());
  const history = durableFlow;
  const interval = history ? history.bucket_seconds / 60 + " min" : "15 s";
  const graphStale = stale || (history && durableFlowStale);
  if (history && drawnFlow?.history === history && drawnFlow.stale === stale &&
      drawnFlow.graphStale === graphStale && drawnFlow.active === active.length &&
      drawnFlow.queued === queued.length) return;
  // Session samples are mutable and may have gaps even at the same occupancy.
  drawnFlow = history ? {history,stale,graphStale,active:active.length,queued:queued.length} : null;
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

function usageTone(usage) {
  return usage == null ? "unknown" : usage >= 90 ? "critical" : usage >= 75 ? "warning" : "normal";
}

function instrumentText(id, text) {
  const el = byId(id);
  if (el.textContent !== text) el.textContent = text;
}
function instrumentLevel(el, level) {
  const next = String(level);
  if (el.style.getPropertyValue("--level") !== next) el.style.setProperty("--level", next);
}
function setInstrument(id, value, usage, detail, tone) {
  instrumentText(id, value);
  const card = byId(id + "-instrument");
  const next = tone || usageTone(usage);
  if (card.dataset.tone !== next) card.dataset.tone = next;
  instrumentLevel(card, (usage ?? 0) / 100);
  if (detail != null) instrumentText(id + "-detail", detail);
}

// Ambient direction is derived from work, not from animation or fabricated utilization.

byId("wait-back").onclick = () => byId("wait-dialog").close();
const openReasons = new Set();
byId("wait-groups").onclick = event => {
  const button=event.target.closest("[data-wait]");
  if (!button) return;
  const code=button.dataset.wait;
  if (openReasons.has(code)) openReasons.delete(code);
  else openReasons.add(code);
  renderWaitGroups();
};
byId("wait-dialog").addEventListener("close",()=>openReasons.clear());
function renderWaitGroups() {
  const jobs = new Map(data.jobs.map(job=>[job.id,job]));
  const groups = new Map();
  for (const [id,fact] of currentQueueFacts) {
    const group = groups.get(fact.code) || { ...fact, count:0, members:[] };
    group.count++;
    group.members.push({job:jobs.get(id),rank:fact.rank});
    groups.set(fact.code, group);
  }
  const total = currentQueueFacts.size;
  byId("wait-total").textContent = offline || !data.alive ? "Sem sinal · última fila conhecida" :
    total ? total + " na fila · todos os projetos" : "A fila está vazia.";
  const html = [...groups.values()].sort((a,b)=>b.count-a.count).map(group => {
    const expanded = openReasons.has(group.code);
    const members = group.code==="offline" ? [] : group.members;
    const link = members.slice(0,expanded ? members.length : 1).map(({job,rank})=>
      `<a href="/logs/${encodeURIComponent(job.id)}">#${rank} · ${esc(job.meta.project)} · ${esc(job.meta.label)} ›</a>`
    ).join("");
    const toggle = members.length<2 ? "" :
      `<button data-wait="${esc(group.code)}" aria-expanded="${expanded}">${expanded?"Recolher":"Ver todas · "+group.count}</button>`;
    return `<section><strong>${group.count}</strong><div><b>${esc(group.short)}</b>
      <p>${esc(group.detail)}</p><svg aria-hidden="true" width="100%" height="4"><rect width="${100*group.count/total}%" height="4" fill="currentColor"/></svg>${toggle}${link}</div></section>`;
  }).join("");
  writeRows("wait-groups",html);
}
const attentionAction=byId('attention-action');
attentionAction.addEventListener('click',()=>{
  const action=attentionAction.dataset.action;
  if(action==='motors')byId('vcn-readout').click();
  else if(action==='reasons') {
    renderWaitGroups();
    byId("wait-dialog").showModal();
  }
  else if(action==='queue')document.querySelector('[data-view=waiting]').click();
  else if(action==='projects'){const tab=document.querySelector('[data-view=projects]');tab.click();tab.focus();}
  else if(action==='storage')byId('open-storage').click();
  else if(action==='controls'){if(display)byId('switch').click();else byId('pause').focus();}
  else if(action==='limits')byId('edit-limits').click();
});
const resultRank = {failed:5, disk_limit:4, output_limit:4, timeout:4, interrupted:3, cancelled:2, passed:1};
function noticeOrder(a,b) {
  return (resultRank[b.state]||0)-(resultRank[a.state]||0) ||
    (b.finished||b.started||b.created)-(a.finished||a.started||a.created);
}
let petEvent=null,petLastMessage='',dispatchScene=null;
function renderPet(title,detail,tone,solo,scope=''){
  const pet=byId('pet-console');
  // The sensor strip still shows high load. Admission blockers take precedence here.
  const urgent = resultRank[petEvent?.state] >= resultRank.interrupted;
  const available = tone === 'normal' || tone === 'idle' || (urgent && title === 'Estação sob alta carga');
  const event = available && petEvent && Date.now() < petEvent.until ? petEvent : null;
  if (event && urgent) tone = event.state === 'interrupted' ? 'warning' : 'critical';
  const log=event||solo;
  const guidance = {
    "Estação sob alta carga":innerHeight<=680 ? "Carga alta" : title,
    "Todas as vagas ocupadas":"Estou sem vagas",
    "Fila pausada":"Fila em pausa",
    "Fila sem execução":"Aguardando admissão",
    "Armazenamento insuficiente":"Preciso de espaço",
    "Conexão interrompida":"Sem sinal",
    "Admissão aguardando":"Aguardando admissão"
  };
  const speechTitle=event?.title||scope||(solo?'Estou de olho!':'')||guidance[title]||(['Aceleradores','Estação sob alta carga','RAM para testes','Margem extra restrita'].includes(title)?title:({idle:'Estou pronto!',warning:'Preciso de atenção',critical:'Preciso da sua ajuda',normal:'Processando tarefas'}[tone]||title));
  const speechDetail=event?.detail||(solo?solo.meta.project+' · '+solo.meta.label:detail||title);
  const signature=speechTitle+'|'+speechDetail.replace(/\d+(?:[.,]\d+)?%/g,'%')+'|'+tone;
  pet.dataset.expression=offline||!data?.alive?'offline':event?.state||({warning:'warning',critical:'critical',idle:'idle',normal:'focused'}[tone]||'idle');
  pet.dataset.tone=tone;
  byId('pet-title').textContent=speechTitle;byId('pet-detail').textContent=speechDetail;byId('pet-detail').title=speechDetail;
  const action=byId('pet-action');
  if (log) action.dataset.logId=log.id; else delete action.dataset.logId;
  const target = log ? 'Log' : attentionAction.hidden ? '' : attentionAction.textContent;
  const speech = pet.querySelector('.pet-speech');
  if (target) speech.dataset.target = target + ' ›';
  else delete speech.dataset.target;
  const verb = log ? 'Abrir log' : target || 'Em execução';
  action.title = verb + ' · ' + speechDetail;
  action.setAttribute('aria-label',(log?'Abrir log: ':verb+' · ')+speechTitle+' · '+speechDetail);
  if(!action.dataset.away&&!document.hidden&&!document.querySelector("dialog[open]")&&petLastMessage&&petLastMessage!==signature&&document.documentElement.dataset.effects==='arcade'&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
    speech.getAnimations().filter(a=>a.id==='pet-speech').forEach(a=>a.cancel());
    speech.animate([{opacity:.76},{opacity:1}],{id:'pet-speech',duration:330,easing:'ease-out'});
    const pose=pet.dataset.expression,head=document.querySelector('.pet-portrait');
    head.getAnimations().filter(a=>a.id==='pet-gesture').forEach(a=>a.cancel());
    const frames=pose==='passed'?
      [{transform:'none'},{transform:'translateY(-6px) scale(1.08)',offset:.35},{transform:'translateY(1px) scale(.97)',offset:.72},{transform:'none'}]:
      ['warning','critical'].includes(tone)?
      [{transform:'none'},{transform:'rotate(-5deg)',offset:.25},{transform:'rotate(4deg)',offset:.55},{transform:'none'}]:
      [{transform:'none'},{transform:'translateY(-2px) rotate(-3deg)',offset:.45},{transform:'none'}];
    head.animate(frames,{id:'pet-gesture',duration:550,easing:'cubic-bezier(.18,.75,.3,1)'});
  }
  petLastMessage=signature;
}
byId('pet-action').addEventListener('click',()=>{
  if(byId('pet-action').dataset.logId)return; // the shared log reader handles this action
  if(!attentionAction.hidden)attentionAction.click();
  else {const tab=document.querySelector('[data-view=running]');tab.click();tab.focus();}
});
function renderAttention(status,active,queued,stale,motor,pressure=''){
  const free=Math.max(0,(status.slots||0)-active.filter(j=>j.meta.executor!=="mac").length),waiting=queued.length,
    reason=String(status.reason||''),margin=diskMargin(status);
  let title,detail,tone='normal',action='',label='';
  if(stale){title='Conexão interrompida';detail='Aguardando a estação voltar';tone='critical';}
  else if(status.paused){title='Fila pausada';detail=waiting?waiting+' aguardando admissão':'Executor não admite novos testes';tone='warning';action='controls';label='Controles';}
  else if(margin < 0){title='Armazenamento insuficiente';detail='Libere '+diskBytes(-margin)+' para novos testes';tone='critical';action='storage';label='Ver disco';}
  else if(status.cpu_guard){title='CPU saturada';detail='Novas execuções locais em espera';tone='warning';}
  else if(waiting&&reason){
    title='Admissão aguardando';detail=reason;tone='warning';action='queue';label='Ver fila';
    const memory = memoryWait(status);
    if (memory) {
      title = memory.title;
      detail = memory.detail;
    }
  }
  else if(waiting&&!active.length){title='Fila sem execução';detail=waiting+' aguardando · '+free+' vagas nominais';tone='warning';action='queue';label='Ver fila';}
  else if(waiting&&free===0){title='Todas as vagas ocupadas';detail=waiting+' aguardando · revise carga antes de ampliar';tone='warning';action='queue';label='Ver fila';}
  else if(waiting){title='Fila em movimento';detail=waiting+' aguardando · '+free+' vagas nominais';action='queue';label='Ver fila';}
  else if(pressure){
    title='Estação sob alta carga';detail=pressure;tone='warning';
    if(/CPU|GPU|VCN/.test(pressure)){action='motors';label='Histórico';}
  }
  else if(motor&&!active.length){
    title='Aceleradores';detail=motor.detail;action='motors';label='Ver motores';
    if(motor.label==='Aguardando')tone='warning';
  }
  else if(active.length){
    title='Estação trabalhando';
    detail=free+' vagas nominais'+(motor?' · '+motor.detail:'');
  }
  else{title='Executor de testes livre';detail=free+' vagas nominais para novos testes';tone='idle';action='projects';label='Ver projetos';}
  const strip=byId('station-attention');strip.dataset.tone=tone;
  byId('attention-title').textContent=title;const copy=byId('attention-detail');copy.textContent=detail;copy.title=reason||detail;
  const filter = byId("filter").value;
  const outside = filter && !queued.some(job => job.meta.project === filter);
  if (action === "queue" && (workView === "waiting" || outside)) {
    action = "reasons";
    label = "Motivos";
  }
  attentionAction.hidden=!action;attentionAction.dataset.action=action;attentionAction.textContent=label;
  const watching = !action && tone==="normal";
  const scoped = watching && filter ? active.filter(job=>job.meta.project===filter) : active;
  const solo = watching && scoped.length===1 ? scoped[0] : null;
  let scope = "";
  if (watching && filter) {
    scope = !scoped.length ? "Sem execução aqui" : solo ? "De olho no teste" : scoped.length+" em execução";
    if (!solo) detail = filter+" · "+active.length+" no total";
  }
  renderPet(title,detail,tone,solo,scope);
}

function renderStationScene(status, active, queued, stale, resourceLoad, diskBlocked, pressure, deckCount) {
  const live = !stale && acceleratorSnapshot && Date.now()-acceleratorRead<30000;
  const accelerated = live ? acceleratorSnapshot.active.filter(j=>j.state==='running').length : 0;
  const motors = live ? acceleratorSnapshot.active : [];
  const video=motors.filter(m=>m.engine==='vaapi').length;
  byId('vcn-detail').textContent=live ? video+' '+(video===1?'tarefa':'tarefas')+' VAAPI' : 'Aceleradores';
  const waiting = motors.filter(j=>j.state==='waiting').length;
  const phases = {running:'Acelerando',waiting:'Aguardando',uploading:'Enviando',returning:'Retornando'};
  const task = motors.find(j=>j.state==='running') || motors.find(j=>j.state==='waiting') || motors[0];
  const label = phases[task?.state];
  const motor = label && {
    label,
    detail: (task.engine==='vaapi'?'VCN':task.engine==='vulkan'?'Vulkan':'Motor')+' · '+
      (task.state==='waiting'&&task.waiting_reason==='shared_memory'?'Aguardando memória':label)+
      (motors.length>1?' +'+(motors.length-1):'')
  };
  const slots = Math.max(1,status.slots||1);
  const backlog = queued.length + waiting;
  const localLoad = deckCount + accelerated;

  const state = stale ? 'offline' : status.paused ? 'paused' : diskBlocked ? 'blocked' : backlog>=slots ? 'congested' : pressure ? 'pressure' : backlog ? 'waiting' : active.length||motor ? 'working' : 'idle';
  document.body.dataset.scene=state;
  document.body.toggleAttribute("data-hot",!stale && !!pressure);
  document.body.style.setProperty('--scene-level',String(stale?0:Math.min(1,Math.max(diskBlocked?1:resourceLoad/100,(localLoad+backlog)/slots))));
  const bay=document.querySelector('.bay');
  bay.dataset.operational=String(!stale && localLoad>0);
  // Pressure is independent of work slots. Only the leading measured sensor
  // controls the furnace, with no extrapolation below the warning threshold.
  const heat = !stale && pressure && !diskBlocked && !status.paused
    ? Math.min(1,.25+.075*(resourceLoad-90)) : 0;
  if (bay.style.getPropertyValue("--heat")!==String(heat))
    bay.style.setProperty("--heat",String(heat));
  const lamps=bay.querySelectorAll(".bay-load-lamps i");
  const lit=stale?0:Math.min(lamps.length,Math.ceil(localLoad/slots*lamps.length));
  lamps.forEach((lamp,index)=>lamp.classList.toggle("lit",index<lit));
  if (accelerated) {
    bay.dataset.intensity = localLoad>=8||backlog>=slots?"high":localLoad>=3?"medium":"low";
  }
  if(motor&&!active.length&&!queued.length&&!status.paused&&!status.reason&&!pressure&&!diskBlocked){
    document.body.dataset.load='active';
    byId('station-load').textContent=motor.label;
    byId('bottleneck').title=byId('bottleneck').textContent=motor.detail;
  }
  renderAttention(status,active,queued,stale,motor,pressure);
}

async function refreshAccelerators(){
  if(!data||offline||!data.alive||acceleratorPending||Date.now()-acceleratorRead<15000)return;
  acceleratorPending=true;acceleratorRead=Date.now();
  const instance=data.instance;
  try{
    const response=await fetch('/api/accelerators?hours=6',{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error();
    const sample=await response.json();
    if(!Array.isArray(sample.active))throw Error();
    if(data?.instance===instance&&!offline)acceleratorSnapshot=sample;
  }catch{acceleratorSnapshot=null;}finally{acceleratorPending=false;}
  if(data?.instance===instance&&!offline&&!document.hidden)render();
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
  const diskBlocked = !stale && diskMargin(status) < 0;
  setInstrument("cpu", pctValue(cpu), cpu, cpu == null ? "Sem leitura" :
    (status.cpu_count ? status.cpu_count + " CPUs lógicas" : "Uso do host"));
  setInstrument("gpu", pctValue(gpu), gpu, gpu == null ? "Sem leitura" : validNumber(status.gpu_vram_used) ? gib(status.gpu_vram_used) + " GiB VRAM" : "Uso do host");
  instrumentText("vcn-value", pctValue(vcn));
  byId("vcn-readout").dataset.tone=usageTone(vcn);
  const temp=stale?null:(status.gpu_temperature_c??extra.gpu_temperature_c);
  const battery=stale?null:extra.battery;
  instrumentText("thermal-value", Number.isFinite(temp)?Math.round(temp)+"°":"—");
  instrumentText("thermal-detail", validNumber(extra.gpu_clock_mhz)?extra.gpu_clock_mhz+" MHz":"");
  instrumentText("battery-value", pctValue(percent(battery?.percent)));
  const state={charging:"Carregando",discharging:"Em uso",full:"Carga completa"}[battery?.status];
  instrumentText("battery-detail", state||(battery?.external_power?"Fonte externa":""));
  byId("battery-value").parentElement.toggleAttribute("data-plugged",!!battery?.external_power);
  for (const [id, reading] of [["vcn", vcn], ["thermal", temp], ["battery", percent(battery?.percent)]]) {
    const meter = byId(id + "-meter");
    const known = Number.isFinite(reading);
    instrumentLevel(meter, known ? reading / 100 : 0);
    meter.parentElement.toggleAttribute("data-missing", !known);
  }
  byId("vcn-readout").setAttribute("aria-label","Abrir aceleradores · "+
    (vcn==null?"Motor de vídeo sem leitura":"Motor de vídeo "+pctValue(vcn)));
  setInstrument("ram", gibValue(ram), ramUse, ramUse == null ? "Total indisponível" : Math.round(ramUse) + "% em uso");
  byId("disk-instrument").dataset.blocked = String(diskBlocked);
  setInstrument("disk", gibValue(disk), diskUse, null, diskBlocked ? "critical" : undefined);
  const reason = status.reason || "";
  const limited = queued.length > 0 && !!reason;
  const readings = Object.entries({CPU:cpu, GPU:gpu, VCN:vcn, RAM:ramUse})
    .filter(([,value]) => validNumber(value))
    .sort((a,b) => b[1] - a[1]);
  const resourceLoad = readings[0]?.[1] ?? 0;
  const pressure = readings.filter(([,value]) => value >= 90)
    .map(([name,value]) => name + " " + pctValue(value)).join(" · ");
  const deckCount = active.filter(j=>j.meta.executor!=="mac").length;
  const load = stale ? "offline" : status.paused ? "paused" : diskBlocked || limited || (queued.length && deckCount >= status.slots) ? "saturated" : pressure ? "pressure" :
    active.length || queued.length ? "active" : "idle";
  const labels = {offline:"Sem sinal", paused:"Pausado", saturated:diskBlocked?"Disco baixo":"Saturado", pressure:"Carga alta", active:"Operando", idle:"Ocioso"};
  let bottleneck = "Sem bloqueio informado";
  if (stale) bottleneck = "Leitura interrompida";
  else if (status.paused) bottleneck = "Admissão pausada";
  else if (diskBlocked) bottleneck = "Disco · abaixo da reserva de admissão";
  else if (reason) bottleneck = reason;
  else if (queued.length && deckCount >= status.slots) bottleneck = "Limite global de concorrência";
  else if (pressure) bottleneck = "Carga alta · " + pressure;
  else if (queued.length) bottleneck = "Tarefas aguardando admissão";
  document.body.dataset.load = load;
  byId("station-load").textContent = labels[load];
  byId("bottleneck").textContent = bottleneck;
  byId("bottleneck").title = bottleneck;
  const bay = document.querySelector(".bay");
  bay.dataset.intensity = stale || !deckCount ? "idle" : deckCount >= 8 || load === "saturated" ? "high" : deckCount >= 3 ? "medium" : "low";
  renderFlow(active, queued, stale);
  renderStationScene(status, active, queued, stale, resourceLoad, diskBlocked, pressure, deckCount);
}

async function refreshHardware() {
  if (!data || offline || !data.alive || hardwarePending || Date.now() - hardwareRead < 15000) return;
  // Totals are available on existing telemetry endpoints, independent of the scheduler.
  const instance = data.instance;
  // Battery and full hardware telemetry are needed even when basic readings exist.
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
          (!last || job.finished > last.finished || (job.finished === last.finished && noticeOrder(job,last)<0))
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
    (busy && projectColor(featured.meta.project)) || "#85f5e5",
  );
  const names = [...new Set(active.map((job) => job.meta.project))];
  const summary = byId("summary-name");
  const extra = byId("summary-more");
  const context = byId("run-context");
  byId("summary").querySelector(".runner-emblem").hidden = !busy;
  if (busy) {
    // Resize and telemetry updates can redraw the same pair several times.
    // Keep both labels attached while their widths and local colors settle.
    const pair = names.slice(0, 2);
    if (summary.childElementCount !== pair.length) {
      summary.replaceChildren(document.createElement("span"));
      if (pair.length === 2) summary.append(" / ", document.createElement("span"));
    }
    pair.forEach((name, i) => {
      const label = summary.children[i];
      if (label.textContent !== name) label.textContent = name;
      label.style.boxShadow = "inset 0 -2px " + (projectColor(name) || "var(--mint)");
    });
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
          : diskMargin(data) < 0
            ? "Envios bloqueados"
            : queued.length || data.reason
              ? "Aguardando vaga"
              : document.body.dataset.load === "active" ? byId("station-load").textContent
              : document.body.dataset.load === "pressure" ? "Carga elevada" : "Pronto para testar";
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
// Sprite atlas and scene are assets, not external requests. Keep the vector
// fallback until the entire art set is decoded.
Promise.all(['station-atlas.webp','skyline.webp','station-pilot.webp'].map(src=>new Promise((resolve,reject)=>{
  const asset=new Image();asset.onload=resolve;asset.onerror=reject;asset.src='/assets/'+src;
}))).then(()=>document.body.dataset.art='ready').catch(()=>{});
const pixelAtlas=new Image();pixelAtlas.onload=()=>document.body.dataset.pixelArt='ready';pixelAtlas.src='/assets/station-pixel-atlas.webp';
// One silhouette per project. The smallest carrier has room for 12 pixels.
const projectGlyphs = {
  robot: "M5 0h2v3h3v2h2v4h-2v2H2V9H0V5h2V3h3z M3 5v3h2V5z M7 5v3h2V5z",
  dice: "M1 1h10v10H1z M2 2v2h2V2z M8 2v2h2V2z M5 5v2h2V5z M2 8v2h2V8z M8 8v2h2V8z",
  audio: "M0 5h2v3H0z M3 1h2v10H3z M6 3h2v6H6z M9 4h2v4H9z",
  cargo: "M1 3h4v3h2V3h4v8H1z M0 1h12v2H0z",
  music: "M4 1h7v8H7V6h2V4H6v7H1V8h3z",
  hive: "M4 0h4v1h1v3H8v1H4V4H3V1h1z M1 6h3v1h1v3H4v1H1v-1H0V7h1z M8 6h3v1h1v3h-1v1H8v-1H7V7h1z",
  terminal: "M1 1h2v2h2v2h2v2H5v2H3v2H1V8h2V7h1V5H3V4H1z M6 9h6v2H6z",
  orbit: "M4 1h4v1h1v2H7v1H5v1H3V3h1z M0 7h4V6h3V5h3V4h2v2h-2v1H7v1H4v1H0z M4 9h3V8h2V7h1v2H9v1H8v1H4z",
  layers: "M5 0h2v1h2v1h2v2H9v1H7v1H5V5H3V4H1V2h2V1h2z M1 6h2v1h2v1h2V7h2V6h2v3H9v1H7v1H5v-1H3V9H1z",
  grid: "M1 1h4v4H1z M7 1h4v4H7z M1 7h4v4H1z M7 7h4v4H7z"
};
// Keep default emblems stable when the local picker gains more options.
const automaticIcons = Object.keys(projectGlyphs);
Object.assign(projectGlyphs, {
  bolt:"M6 0H10L7 5H11L3 12L5 7H1Z",
  flag:"M1 0H3V1H11V7H3V12H1Z",
  moon:"M3 1H7V2H5V4H4V7H5V8H7V9H10V8H11V10H9V11H3V10H2V9H1V3H2V2H3Z",
  chip:"M2 2H10V10H2Z M4 4V8H8V4Z M3 0H5V2H3Z M7 0H9V2H7Z M3 10H5V12H3Z M7 10H9V12H7Z M0 3H2V5H0Z M0 7H2V9H0Z M10 3H12V5H10Z M10 7H12V9H10Z",
  heart:"M1 2H5V3H7V2H11V3H12V6H11V7H10V8H9V9H8V10H7V11H5V10H4V9H3V8H2V7H1V6H0V3H1Z"
});
const machines = {
  deck: "M1 3h10v1h1v5h-1v1H1V9H0V4h1z M3 4v5h6V4z M1 5v1h1V5z M10 7v1h1V7z",
  windows: "M1 1h7v7H5v1h2v1H2V9h2V8H1z M2 2v4h5V2z M9 1h3v9H9z M10 3v1h1V3z",
  mac: "M1 2h10v6H1z M2 3v4h8V3z M0 9h12v1H0z"
};
function glyph(path, ink = "currentColor") {
  return `<svg aria-hidden="true" viewBox="0 0 12 12" shape-rendering="crispEdges"><path fill="${esc(ink)}" fill-rule="evenodd" d="${path}"/></svg>`;
}
const gaugeIcons = {
  cpu: "M2 2h8v8H2z M4 4v4h4V4z M0 3h2v2H0z M0 7h2v2H0z M10 3h2v2h-2z M10 7h2v2h-2z M3 0h2v2H3z M7 0h2v2H7z M3 10h2v2H3z M7 10h2v2H7z",
  gpu: "M0 2h12v7H9v2H3V9H0z M2 4v3h3V4z M7 4v3h3V4z",
  ram: "M0 2h12v7h-2v2H7V9H5v2H2V9H0z M2 4v3h1V4z M5 4v3h2V4z M9 4v3h1V4z",
  disk: "M2 1h8v2h1v8H1V3h1z M3 6v2h6V6z",
  vcn: "M1 2h7v3h2V4h2v5h-2V8H8v2H1z",
  thermal: "M4 0h4v7h1v4H8v1H4v-1H3V7h1z M5 1v4h2V1z",
  battery: "M0 2h10v2h2v4h-2v2H0z M2 4v4h6V4z"
};
for (const [id, path] of Object.entries(gaugeIcons)) {
  const reading = byId(id + "-value") || byId(id);
  reading.previousElementSibling.insertAdjacentHTML("afterbegin", glyph(path));
}
const machine = byId("station-machine");
function identify(name, type) {
  machine.value = Object.hasOwn(machines,type) ? type : "deck";
  const label = machine.selectedOptions[0].text;
  appearanceButton.dataset.alias = name;
  appearanceButton.innerHTML = glyph(machines[machine.value]);
  appearanceButton.append(name || label);
  appearanceButton.title = label + " · Personalizar nome e ícones";
}
const appearanceButton = byId("appearance-open");
const appearanceDialog = byId("appearance-dialog");
const choice = byId("appearance-project");
const alias = byId("station-alias");
const iconGrid = byId("icon-grid");
const inkGrid = byId("ink-grid");
const inkNames = ["Azul","Damasco","Lavanda","Menta","Rosa","Lima","Turquesa","Coral"];
projectPalette.forEach((ink,i) => {
  const button = document.createElement("button");
  button.value = ink;
  button.style.setProperty("--swatch",ink);
  button.setAttribute("aria-label",inkNames[i]);
  button.title = inkNames[i];
  inkGrid.append(button);
});
inkGrid.onclick = event => {
  const button = event.target.closest("button");
  if (!button || !choice.value) return;
  if (button.value) localInks.set(choice.value,button.value);
  else localInks.delete(choice.value);
  saveAppearance();
  document.dispatchEvent(new Event("station-ink"));
};
const iconLabels = {robot:"Robô", dice:"Dado", audio:"Áudio", cargo:"Carga", music:"Música",
  hive:"Colmeia", terminal:"Terminal", orbit:"Órbita", layers:"Camadas", grid:"Grade",
  bolt:"Raio", flag:"Bandeira", moon:"Lua", chip:"Chip", heart:"Coração"};
let appearanceKey, pinnedProject="", localIcons = new Map();

function loadAppearance() {
  const key = "deck-runner:appearance:" + data.instance;
  if (appearanceKey === key) return;
  if (appearanceDialog.open) appearanceDialog.close();
  appearanceKey = key;
  pinnedProject="";
  localIcons = new Map();
  localInks.clear();
  let name = "", type;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (typeof saved?.pinnedProject === "string") pinnedProject=saved.pinnedProject;
    if (typeof saved?.machine === "string") type = saved.machine;
    if (typeof saved?.name === "string") name = saved.name.slice(0,24);
    for (const [project, ink] of Object.entries(saved?.inks || {}))
      if (projectPalette.includes(ink)) localInks.set(project, ink);
    for (const [project, icon] of Object.entries(saved?.icons || {}))
      if (typeof icon === "string" && Object.hasOwn(projectGlyphs, icon)) localIcons.set(project, icon);
  } catch { /* Storage is optional on the dedicated display. */ }
  identify(name, type);
  document.dispatchEvent(new Event("station-ink"));
  appearanceButton.disabled = !data.instance;
}

function markIcon() {
  const icon = projectIcon(choice.value);
  byId("cargo-preview").innerHTML = choice.value ? cargoStamp(choice.value) : "";
  iconGrid.style.setProperty("--project-ink",projectColor(choice.value) || "var(--mint)");
  for (const button of inkGrid.children) {
    button.disabled = !choice.value;
    button.setAttribute("aria-pressed",String(button.value === (localInks.get(choice.value)||"")));
  }
  const users = new Map();
  for (const {name} of data.projects) {
    if (name===choice.value) continue;
    const key=projectIcon(name);
    if (!users.has(key)) users.set(key,[]);
    users.get(key).push(name);
  }
  const clash = (users.get(icon)||[]).filter(name=>projectColor(name)===projectColor(choice.value));
  const note=byId("mark-conflict");
  note.hidden=!clash.length;
  note.textContent=clash.length ? "Mesmo símbolo e cor de "+clash.join(", ")+"." : "";
  for (const button of iconGrid.children) {
    const taken=users.get(button.value);
    button.dataset.taken=String(!!taken);
    button.title=taken ? "Em uso por "+taken.join(", ") : iconLabels[button.value];
    button.disabled = !choice.value;
    button.setAttribute("aria-pressed", String(button.value === icon));
  }
  const pin=byId("pin-project");
  pin.disabled=!choice.value;
  const pinned=!!choice.value && choice.value===pinnedProject;
  pin.setAttribute("aria-pressed",String(pinned));
  pin.textContent=pinned ? "Desafixar" : "Fixar no topo";
  byId("restore-icon").disabled = !localIcons.has(choice.value);
}
appearanceButton.onclick = () => {
  choice.replaceChildren(...data.projects.map(p => new Option(p.name, p.name)));
  if (byId("filter").value) choice.value = byId("filter").value;
  alias.value = appearanceButton.dataset.alias;
  byId("appearance-note").textContent = "Só neste navegador e neste executor.";
  if (!iconGrid.childElementCount) {
    for (const [icon,label] of Object.entries(iconLabels)) {
      const button = document.createElement("button");
      button.type = "button";
      button.value = icon;
      button.innerHTML = projectEmblem("", icon) + label;
      button.onclick = () => { localIcons.set(choice.value, icon); saveAppearance(); };
      iconGrid.append(button);
    }
  }
  markIcon();
  appearanceDialog.showModal();
  choice.focus();
};
function saveAppearance(event) {
  if (appearanceKey !== "deck-runner:appearance:" + data.instance) return;
  const name = alias.value.trim();
  identify(name, machine.value);
  try {
    localStorage.setItem(appearanceKey, JSON.stringify({name, pinnedProject, machine:machine.value, icons:Object.fromEntries(localIcons), inks:Object.fromEntries(localInks)}));
    byId("appearance-note").textContent = "Salvo neste navegador para este executor.";
  } catch {
    byId("appearance-note").textContent = "Armazenamento indisponível. Vale até recarregar.";
  }
  markIcon();
  if (event?.target !== alias) render();
}
choice.onchange = markIcon;
byId("pin-project").onclick=()=>{
  pinnedProject = pinnedProject===choice.value ? "" : choice.value;
  pages.delete("projects");
  saveAppearance();
};
alias.oninput = machine.onchange = saveAppearance;
byId("restore-icon").onclick = () => { localIcons.delete(choice.value); saveAppearance(); };
byId("appearance-back").onclick = () => appearanceDialog.close();

function projectIcon(name){
  if(localIcons.has(name))return localIcons.get(name);
  const configured=data.appearance?.[name]?.icon,keys=automaticIcons;
  let hash=0;for(const char of name)hash=(Math.imul(hash,31)+char.codePointAt(0))>>>0;
  return Object.hasOwn(projectGlyphs,configured)?configured:keys[hash%keys.length];
}
function projectEmblem(name, icon=projectIcon(name)){
  return '<span class="project-art-shell" aria-hidden="true"><span class="project-emblem" data-icon="'+icon+'" aria-hidden="true">'+glyph(projectGlyphs[icon])+'</span></span>';
}
// Derive a readable category from the submitted argv, never from a
// project name or by executing the command. Ambiguous wrappers stay generic.
function packetKind(job){
  let argv=Array.isArray(job.meta?.command)?job.meta.command.map(String):[];
  const basename=value=>(value||'').split('/').at(-1).toLowerCase();
  const entry=basename(argv[0]);
  // Explicit argv interfaces only; shell scripts and ambiguous wrappers remain generic.
  if(/^python(?:3(?:\.\d+)?)?$/.test(entry)&&argv[1]==='-m'&&argv[2])argv=argv.slice(2);
  else if(entry==='node'&&argv[1]==='--test')argv=['test',...argv.slice(2)];
  else if(entry==='npx'&&argv[1]&&!argv[1].startsWith('-'))argv=argv.slice(1);
  const executable=basename(argv[0]);
  let task=(argv[1]||'').toLowerCase(),rest=argv.slice(2);
  if(['npm','pnpm','yarn','bun'].includes(executable)&&task==='run'){task=(argv[2]||'').toLowerCase();rest=argv.slice(3);}
  if(!['mix','npm','pnpm','yarn','bun','cargo','go','make','just','task','ruff','playwright'].includes(executable)){task=executable;rest=argv.slice(1);}
  if(executable==='ruff'&&task==='check')task='lint';
  const target=rest.some(x=>!x.startsWith('-')&&(/[/.]/.test(x)||x.includes(':')));
  const plain=rest.length===0;
  if(/^(lint|clippy|eslint|pylint|flake8|golangci-lint|checkstyle|rubocop)$/.test(task))return {id:'lint',code:'LINT',label:plain?'Lint geral':target?'Lint direcionado':'Lint'};
  if(/^(test|pytest|vitest|jest|rspec|unittest)$/.test(task))return {id:'test',code:'TESTE',label:plain?'Testes gerais':target?'Testes direcionados':'Testes'};
  if(/^(build|compile|compileall|tsc|esbuild|webpack|cmake)$/.test(task))return {id:'build',code:'BUILD',label:'Compilação'};
  if(/^(format|fmt|prettier|black|gofmt)$/.test(task))return {id:'format',code:'FMT',label:'Formatação'};
  if(/^(docs|doc|typedoc|sphinx-build)$/.test(task))return {id:'docs',code:'DOC',label:'Documentação'};
  return {id:'generic',code:'TASK',label:'Tarefa'};
}
// The executor assigns zero-based lanes per project. A list index changes
// with filtering and completion, and is never a substitute for a missing lane.
function projectLane(job) {
  const lane = job?.meta?.lane;
  return job?.state === "running" && Number.isInteger(lane) && lane >= 0 && lane < 32
    ? String(lane + 1).padStart(2, "0") : "";
}

function diskMargin({disk_free, disk_admit}) {
  if (!Number.isFinite(disk_free) || disk_free < 0 || !Number.isFinite(disk_admit) || disk_admit < 0) return null;
  return disk_free - disk_admit;
}
function memoryWait({reason, scheduler}) {
  if (typeof reason !== 'string' || !reason.includes('Aguardando memória')) return null;
  const {nominal_pool_mib:pool, hard_reserved_mib:reserved, pressure} = scheduler || {};
  const restricted = reason.includes('Margem elástica indisponível') && scheduler?.elastic_allowed === false;
  const cpu = restricted && Number.isFinite(pressure?.cpu_some_avg60) && pressure.cpu_some_avg60 >= 25;
  const ram = restricted && Number.isFinite(pressure?.memory_full_avg10) && pressure.memory_full_avg10 >= 1;
  const parts = [];
  const room = scheduler?.admission_mib, need = scheduler?.waiting_mib;
  const measured = reason.includes('próxima tarefa') && Number.isInteger(room) && room >= 0 &&
    Number.isInteger(need) && need > 0;
  if (measured) {
    const source = {host:'RAM do Deck',pool:'Limite dos testes',cgroup:'Limite do Linux'}[scheduler.memory_bound];
    parts.push('Cabem ' + room + ' MiB · mínimo ' + need + ' MiB');
    if (source && !restricted) parts.push(source);
  } else if (reason.includes('próxima tarefa') && Number.isInteger(pool) && pool > 0 &&
      Number.isInteger(reserved) && reserved >= 0) {
    const gib = pool % 1024 === 0 && reserved % 1024 === 0;
    const unit = gib ? 1024 : 1;
    const suffix = gib ? ' GiB' : ' MiB';
    parts.push(reserved <= pool
      ? (reserved / unit) + ' de ' + (pool / unit) + suffix + ' reservados'
      : (reserved / unit) + suffix + ' reservados · nominal ' + (pool / unit) + suffix);
  }
  if (!parts.length && restricted) parts.push('Aguardando memória');
  if (cpu) parts.push('CPU sob pressão (' + pressure.cpu_some_avg60.toLocaleString('pt-BR') + '% PSI)');
  if (ram) parts.push('RAM sob pressão');
  if (restricted && !cpu && !ram) parts.push('Margem extra indisponível');
  return {
    title: restricted ? 'Margem extra restrita' : 'RAM para testes',
    short: cpu && ram ? 'CPU + RAM' : cpu ? 'CPU · margem' : ram ? 'RAM · margem' : 'Memória',
    code: cpu ? 'cpu' : 'memory',
    detail: parts.join(' · ') || reason,
  };
}
// The current executor guarantees FIFO per project, not across all projects.
// Blockers are derived from the published reason and limits; pressure alone
// is not a claim that a specific job was refused.
let currentQueueFacts = new Map();
function queueFacts(status,active,queued,stale){
  const counts=new Map(),positions=new Map(),facts=new Map();
  for(const j of active)counts.set(j.meta.project,(counts.get(j.meta.project)||0)+1);
  const reason = String(status.reason || '');
  const memory = memoryWait(status);
  const blockedDisk = diskMargin(status) < 0;
  for(const [index,j] of queued.entries()){
    const p=j.meta.project,within=(positions.get(p)||0)+1;positions.set(p,within);
    let code='waiting',short=within>1?'Anterior do projeto':'Admissão',detail=within>1?'Aguarda tarefas anteriores do mesmo projeto':'Aguardando admissão do executor';
    if(stale){code='offline';short='Sem sinal';detail='Motivo indisponível; última leitura';}
    else if(status.mac?.job===j.id){code='mac';short='Para o Mac';detail='Reservado para o MacBook';}
    else if(status.cpu_guard&&!status.paused){code='cpu';short='CPU';detail='CPU saturada no Deck';}
    else if(status.paused){code='paused';short='Pausado';detail='Admissão pausada';}
    else if(blockedDisk){code='disk';short='Disco';detail='Armazenamento abaixo da reserva de admissão';}
    else if(active.length>=status.slots){code='slots';short='Limite Deck';detail='Todas as vagas globais estão ocupadas';}
    else if((counts.get(p)||0)>=status.project_slots){code='project';short='Limite projeto';detail='Projeto atingiu o limite de concorrência';}
    else if(memory){({code,short,detail}=memory);}
    else if(reason){code='reason';short='Admissão';detail=reason;}
    if(within>1&&!['offline','paused','disk','slots','project'].includes(code)){
      if (code !== 'waiting') detail='Aguarda a tarefa anterior do mesmo projeto. '+detail;
      code='preceding';short='Anterior';
    }
    facts.set(j.id,{rank:index+1,within,code,short,detail});
  }
  return facts;
}

function cargoStamp(name) {
  const ink=esc(projectColor(name)||'#81dfc3');
  const mark=projectGlyphs[projectIcon(name)];
  return `<svg class="cargo-stamp" viewBox="0 0 32 32" aria-hidden="true" shape-rendering="crispEdges" color="${ink}">
    <path fill="#071213" d="M1 28h30v3H1z M3 7h2V5h2V3h18v2h2v2h2v21H3z"/>
    <path fill="#935d39" d="M4 9h24v18H4z"/>
    <path fill="#ca8b49" d="M5 10h22v5H5z M5 16h22v5H5z M5 22h22v3H5z"/>
    <path fill="#ffce81" d="M4 8h24v2H4z M6 6h20v2H6z M8 4h16v2H8z"/>
    <path fill="#503725" d="M6 8h3v19H6z M23 8h3v19h-3z"/>
    <path fill="currentColor" d="M6 8h2v18H6z M24 8h2v18h-2z M8 6h2v2H8z M22 6h2v2h-2z M10 4h2v2h-2z M20 4h2v2h-2z"/>
    <path fill="#152328" d="M9 10h14v15H9z"/>
    <path transform="translate(10 12)" fill="currentColor" fill-rule="evenodd" d="${mark}"/>
    <path fill="#536667" d="M3 27h26v2H3z M1 29h3v2H1z M28 29h3v2h-3z"/>
  </svg>`;
}
function projectDot(name) {
  const ink = projectColor(name) || "none";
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
    box.contains(focus) && (focus.getAttribute("href") || (focus.dataset.mac && "mac-"+focus.dataset.mac) || focus.dataset.cancel || focus.dataset.wait || focus.dataset.projectSelect);
  box.innerHTML = html;
  box.lastMarkup = html;
  if (restore) {
    const next = [...box.querySelectorAll("a,button")].find(
      (el) => (el.getAttribute("href") || (el.dataset.mac && "mac-"+el.dataset.mac) || el.dataset.cancel || el.dataset.wait || el.dataset.projectSelect) === restore,
    );
    (next || document.querySelector('[data-view="' + id + '"]'))?.focus({
      preventScroll: true,
    });
  }
}
const pages = new Map();
let workView = "running",
  archiveView = "projects",
  workChosen = false;
const panelsFit = matchMedia("(min-width: 720px) and (min-aspect-ratio: 6/5)");

const expandTasks = byId("expand-tasks");
let floorKey;
function setFloor(expanded) {
  document.body.classList.toggle("expanded-tasks", expanded);
  expandTasks.setAttribute("aria-pressed", String(expanded));
  expandTasks.title = expanded ? "Restaurar gráfico" : "Ver mais tarefas";
}
function loadFloor(instance) {
  if (!display) return;
  const key = "deck-runner:expanded:" + instance;
  if (floorKey === key) return;
  floorKey = key;
  let saved = false;
  try { saved = localStorage.getItem(key) === "true"; } catch {}
  setFloor(saved);
}
expandTasks.onclick = () => {
  const anchor = byId(workView).querySelector(".task-row")?.dataset.job;
  window.dispatchMotion?.stop();
  const expanded = expandTasks.getAttribute("aria-pressed") !== "true";
  setFloor(expanded);
  if (floorKey) {
    try { localStorage.setItem(floorKey, String(expanded)); } catch {}
  }
  if (data) render(anchor ? {id:anchor} : null);
};

function showChange(view) {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    byId(view).animate([{ opacity: 0.68 }, { opacity: 1 }], { duration: 130 });
  }
}
const jump = byId("page-dialog"), destination = byId("page-range");
const pageTitles = {
  running: "Em execução", waiting: "Na fila", projects: "Projetos",
  history: "Resultados", "activity-totals": "Atividade por projeto"
};
function pageReading() {
  byId("page-reading").value = "Página " + destination.value + " de " + destination.max;
}
destination.oninput = pageReading;
destination.onkeydown = event => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  byId("page-go").click();
};
jump.querySelector(".page-steps").onclick = event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.id === "page-first") destination.value = destination.min;
  else if (button.id === "page-last") destination.value = destination.max;
  else destination.valueAsNumber += Number(button.dataset.step);
  pageReading();
};
byId("page-back").onclick = () => jump.close();

function horizontalSwipe(panel, step, enabled=()=>true) {
  let start;
  panel.addEventListener("touchstart", e => {
    start = enabled() && e.touches.length === 1 && !e.target.closest("select,input,[data-cancel]")
      ? e.touches[0] : null;
  }, {passive:true});
  panel.addEventListener("touchcancel", () => { start = null; });
  panel.addEventListener("touchend", e => {
    const finger = start;
    start = null;
    if (!finger || !enabled() || e.touches.length) return;
    const end = e.changedTouches[0], dx = end.clientX - finger.clientX;
    if (Math.abs(dx) < 48 || Math.abs(dx) < 2 * Math.abs(end.clientY - finger.clientY)) return;
    e.preventDefault();
    step(dx < 0 ? 1 : -1);
  }, {passive:false});
}

function pager(id, redraw) {
  const nav = byId(id);
  const label = nav.getAttribute("aria-label");
  nav.innerHTML =
    '<button type="button" aria-label="Página anterior · ' +
    label +
    '"><i class="chevron prev"></i></button><button class="page-counter" type="button" aria-haspopup="dialog"><span aria-live="polite"></span></button><button type="button" aria-label="Próxima página · ' +
    label +
    '"><i class="chevron"></i></button>';
  const [prev, choose, next] = nav.querySelectorAll("button");
  const counter = nav.querySelector("span");
  let key, last;
  function goTo(n) {
    if (n < 0 || n > last) return;
    pages.set(key, n);
    redraw();
    showChange(key);
  }
  const panel = nav.closest(".board, .activity-key");
  if (panel) horizontalSwipe(panel, delta=>goTo(pages.get(key)+delta), ()=>!nav.hidden);
  choose.onclick = () => {
    jump.dataset.pageKey = key;
    byId("page-title").textContent = pageTitles[key];
    destination.max = last + 1;
    destination.value = (pages.get(key) || 0) + 1;
    pageReading();
    byId("page-go").onclick = () => {
      jump.close();
      goTo(destination.valueAsNumber - 1);
      if (!nav.hidden) choose.focus({ preventScroll:true });
    };
    jump.showModal();
  };
  prev.onclick = () => goTo(pages.get(key) - 1);
  next.onclick = () => goTo(pages.get(key) + 1);
  return (items, size, view) => {
    const picking = jump.open && jump.dataset.pageKey === key;
    key = view;
    last = Math.max(0, Math.ceil(items.length / size) - 1);
    const page = Math.min(pages.get(key) || 0, last);
    pages.set(key, page);
    nav.hidden = !last;
    if (picking) {
      if (!last || jump.dataset.pageKey !== key) jump.close();
      else if (Number(destination.max) !== last + 1) {
        destination.max = last + 1;
        pageReading();
      }
    }
    if (last) {
      const text = page + 1 + "/" + (last + 1);
      if (counter.textContent !== text) counter.textContent = text;
      choose.setAttribute("aria-label", pageTitles[key] + " · Escolher página · " + text);
      prev.setAttribute("aria-disabled", page === 0);
      next.setAttribute("aria-disabled", page === last);
    }
    return items.slice(page * size, (page + 1) * size);
  };
}
const workPage = pager("work-pages", render);
const archivePage = pager("archive-pages", render);
const outcome = byId("outcome");
outcome.value = display ? "latest" : "all";
outcome.onchange = () => {
  pages.delete("history");
  render();
};
function projectColumns(){
  const box=byId('projects');
  const tracks=getComputedStyle(box).gridTemplateColumns;
  return tracks==='none'?1:Math.max(1,tracks.split(' ').length);
}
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
  button.onclick = event => {
    const view = button.dataset.view;
    const changed = button.getAttribute("aria-pressed") !== "true";
    const pack = event.target.closest(".rail-pack[data-package], .rail-more");
    activate(view, true);
    if (data) render(pack && { id: pack.dataset.package || pack.dataset.next });
    if (changed) showChange(view);
  };
});
byId("enroll").onclick = () => byId("enroll-dialog").showModal();
const taskSymbols = {
  test:"M2 0h6v2H7v2l3 4v2H0V8l3-4V2H2zM4 2v3L3 6h4L6 5V2z",
  lint:"M0 0h7v7H0zM2 2v3h3V2zM6 7l1-1 3 3-1 1z",
  build:"M0 1h7v2h3v2H6V4H5v6H3V4H0z",
  format:"M0 0h10v2H0zM3 4h7v2H3zM0 8h8v2H0z",
  docs:"M1 0h5v3h3v7H1zM3 5v1h4V5zM3 7v1h3V7z",
  generic:"M1 0l6 5-6 5V7l3-2-3-2zM6 8h4v2H6z",
};
function taskSymbol(kind) {
  return `<svg class="task-symbol" viewBox="0 0 10 10" aria-hidden="true" fill="currentColor" fill-rule="evenodd"><path d="${taskSymbols[kind.id]}"/></svg>`;
}
function renderTabPacks(id,jobs,slots,stale,facts){
  const target=byId(id),running=id==='running-packs',compact=innerHeight<=680;
  const unit = compact ? 31 : 40;
  const width = target.clientWidth || 240;
  const full = Math.min(8, Math.floor((width - 10) / unit));
  const reserve = jobs.length > full ? (jobs.length > 99 ? 32 : 23) : 10;
  const limit = Math.max(3, Math.min(8, Math.floor((width - reserve) / unit)));
  const remote=running ? jobs.filter(j=>j.meta.executor==="mac").length : 0;
  const total=running?Math.max(jobs.length,(slots||0)+remote):jobs.length,displayed=Math.min(total,limit);
  const scope = byId("filter").value;
  const cells = jobs.slice(0, limit).map(job => ({
    job, project:job.meta.project, kind:packetKind(job), fact:facts.get(job.id), lane:projectLane(job)
  }));
  const signature = JSON.stringify([scope, stale, slots, limit, compact, jobs.length, jobs[limit]?.id,
    cells.map(({job, project, kind, fact, lane}) => [
      job.id, project, projectColor(project), projectIcon(project), kind.id, kind.label,
      job.meta.label, job.meta.executor, lane, fact?.detail, fact?.rank, fact?.within
    ])
  ]);
  if(target.dataset.signature===signature)return;
  // Replacing a receiving cell also invalidates its transfer destination.
  if (target.querySelector('[data-dispatch-touched]')) window.dispatchMotion.stopCargo();
  const previous=new Map([...target.querySelectorAll('[data-package]')].map(p=>[p.dataset.package,p.getBoundingClientRect()]));
  const order=JSON.stringify(jobs.map(j=>j.id));
  const changed = target.dataset.signature && target.dataset.order !== order && target.dataset.scope === scope;
  target.dataset.scope=scope;target.dataset.order=order;target.dataset.moving=String(running&&jobs.length>0&&!stale);target.dataset.signature=signature;target.replaceChildren();
  target.dataset.empty=String(!jobs.length);target.dataset.stale=String(stale);
  for(let i=0;i<displayed;i++){
    const cell = cells[i], pack = document.createElement("span");
    pack.className = cell && !stale ? "rail-pack loaded" : "rail-pack vacant";
    if (cell && !stale) {
      const { job, project, kind, fact, lane } = cell;
      pack.dataset.package = job.id;
      pack.dataset.kind = kind.id;
      pack.dataset.cause = fact?.code || "running";
      pack.style.setProperty("--pack-ink", projectColor(project) || "#81dfc3");
      const status = fact ? `Chegada #${fact.rank} · projeto #${fact.within} · ${fact.detail}`
        : job.meta.executor==="mac" ? "No MacBook" : lane ? "Vaga " + lane : "Em execução";
      pack.title = [project, kind.label, job.meta.label, status].join(" · ");
      const mark = document.createElement("span");
      mark.className = "packet-project";
      mark.dataset.icon = projectIcon(project);
      mark.innerHTML = glyph(projectGlyphs[mark.dataset.icon]);
      const label = document.createElement("span");
      label.className = fact ? "packet-rank" : "packet-code";
      if (fact) label.textContent = String(fact.rank);
      else if (job.meta.executor==="mac") label.textContent="MAC";
      else if (lane) {
        label.classList.add("numbered");
        if (!compact) label.innerHTML = taskSymbol(kind);
        label.append(lane);
      } else if (compact) label.innerHTML = taskSymbol(kind);
      else label.textContent = kind.code;
      pack.append(mark, label);
    }
    target.append(pack);
  }
  if (jobs.length>limit && !stale) {
    const more=document.createElement("span");
    more.className="rail-more";
    more.dataset.next=jobs[limit].id;
    more.textContent="+"+(jobs.length-limit);
    more.title="Mostrar a próxima tarefa · "+jobs[limit].meta.label;
    target.append(more);
  }
  const tab=target.closest('button');tab.title=running?'Estações de processamento · '+jobs.length+' tarefas':'Ordem de chegada · FIFO dentro de cada projeto; admissão pode alternar projetos';
  if (changed && dispatchScene && !stale)
    window.dispatchMotion.indexRail(target, previous, running, dispatchScene);
}

byId('clear-project').addEventListener('click',()=>{const filter=byId('filter');filter.value='';filter.dispatchEvent(new Event('change'));document.querySelector('[data-view="'+workView+'"]').focus();});
byId('projects').addEventListener('click',event=>{const button=event.target.closest('[data-project-select]');if(!button)return;const filter=byId('filter');filter.value=filter.value===button.dataset.projectSelect?'':button.dataset.projectSelect;filter.dispatchEvent(new Event('change'));});
function taskTime(job, running) {
  const start = running ? job.started : job.created;
  if (!Number.isFinite(start)) return running ? '<time class="stopwatch">—</time>' : "—";
  const attrs = running ? 'class="stopwatch" aria-label="Tempo em execução"'
    : `aria-label="Tempo na fila" title="Entrou às ${clock(start)}"`;
  const caption = running || display ? "" : "<small>de espera</small>";
  return `<time role="timer" aria-live="off" data-started="${start}" ${attrs}>—</time>${caption}`;
}

function taskActions(job) {
  const id = esc(job.id);
  const disabled = offline || job.cancel || data.instance === "preview";
  return `<div class="links"><a href="/logs/${id}">Log</a><a href="/result/${id}">Detalhes</a>
    <button class="danger" data-cancel="${id}" ${disabled ? "disabled" : ""}>${job.cancel ? "Cancelando…" : "Cancelar"}</button></div>`;
}

function taskDetail(job) {
  const command = esc(job.meta.command.join(" "));
  const line = activityLine(job);
  return `<div class="task-detail">
    <span class="task-output" title="Última atividade: ${esc(job.activity || line)}"><b aria-hidden="true">›</b> ${esc(line)}</span>
    <code title="${command}">${command}</code></div>`;
}

function deliveryLink(job) {
  const { project, label } = job.meta;
  const outcome = labels[job.state] || job.state;
  const when = resultTime(job.finished);
  const description = esc([project, label, outcome, when].join(" · "));
  const sign = job.state === "passed" ? "✓" : job.state === "failed" ? "×" : "!";
  return `<a class="shelf-log ${esc(job.state)}" href="/logs/${encodeURIComponent(job.id)}"
    aria-label="${description}" title="${description}">
    ${cargoStamp(project)}<span class="shelf-sign" aria-hidden="true">${sign}</span>
    <small class="delivery" aria-hidden="true"><time datetime="${new Date(job.finished * 1000).toISOString()}">${esc(when)}</time>
      <strong>${esc(outcome)}</strong><span>${esc(label)} · ${esc(project)}</span>
    </small>
  </a>`;
}

// Keep chronological order. Only the passive readout follows the alert.
// Focus and hover always win over this default.
function syncDock() {
  const shelf = document.querySelector(".dock-shelf");
  if (!shelf) return;
  const alert = petEvent && Date.now() < petEvent.until && resultRank[petEvent.state] >= resultRank.interrupted;
  const items = [...shelf.children];
  const index = alert ? items.findIndex(a => a.getAttribute("href") === "/logs/"+encodeURIComponent(petEvent.id)) : -1;
  const selected = index < 0 ? items.length-1 : index;
  if (shelf.style.getPropertyValue("--rest") !== String(selected)) {
    shelf.style.setProperty("--rest",selected);
    items.forEach((link,i)=>link.classList.toggle("preferred",i===selected));
  }
}

function receivingBay(recent) {
  const deliveries = display ? recent.filter(j=>Number.isFinite(j.finished)).slice(-5) : [];
  const content = deliveries.length
    ? `<b>Últimas entregas</b><div class="dock-shelf" data-size="${deliveries.length}">${deliveries.map(deliveryLink).join("")}</div>`
    : "<b>Aguardando o próximo pacote</b><small>Envie testes de um projeto cadastrado.</small>";
  return `<div class="idle-dock"><div class="idle-copy">${content}</div>
    <button id="dock-bell" type="button" aria-label="Chamar o robô" title="Chamar o robô">
      <svg viewBox="0 0 24 24" shape-rendering="crispEdges" aria-hidden="true">
        <path fill="#071619" d="M10 0h4v5h3v2h2v8h2v4h-6v3H9v-3H3v-4h2V7h2V5h3z"/>
        <path fill="#dd8834" d="M11 1h2v5h3v2h2v7h2v3H4v-3h2V8h2V6h3z M10 19h4v2h-4z"/>
        <path fill="#ffce68" d="M8 7h7v2h1v6H7V9h1z M5 16h14v1H5z"/>
        <path fill="#ffffcf" d="M9 8h4v2h-3v3H8v-3h1z"/>
      </svg>
    </button></div>`;
}

function taskRow(job, fact, single) {
  const { project, owner, label } = job.meta;
  const running = job.state === "running";
  const kind = packetKind(job);
  const lane = !offline && data.alive ? projectLane(job) : "";
  const numbered = lane ? `<span class="task-lane" title="Vaga ${lane}" role="img" aria-label="Vaga ${lane}">${lane}</span>` : "";
  const accessible = lane ? ` aria-label="${esc(label)} · ${esc(project)} · Vaga ${lane}"` : "";
  const title = display ? `<a class="job-title" href="/logs/${esc(job.id)}"${accessible}>${esc(label)}</a>` : esc(label);
  const stamp = single && display && data.alive && !offline ? cargoStamp(project) : "";
  const mark = display && !single
    ? glyph(projectGlyphs[projectIcon(project)], projectColor(project) || "#81dfc3") : "";
  const badge = `<span class="task-kind-label" title="${esc(kind.label)}">${taskSymbol(kind)}${esc(kind.label)}</span>`;
  const rank = fact ? `<span class="task-rank" title="${esc(fact.detail)}">#${fact.rank}</span> ` : "";
  const cause = fact ? `<small class="queue-cause" data-cause="${esc(fact.code)}" title="${esc(fact.detail)}">${esc(fact.short)}</small>` : "";
  const remote = job.meta.executor==="mac";
  const destination = remote ? job.cancel ? "Cancelando" : data.mac?.online ? "MacBook" : "Mac sem sinal" : "";
  const reserved = data.mac?.phase==="reserved" && data.mac.job===job.id;
  const send = !running && data.mac?.configured && (reserved || (!data.mac.phase && fact?.within===1))
    ? `<button type="button" data-mac="${esc(job.id)}" aria-haspopup="dialog" aria-label="${reserved?"Ver reserva do Mac":"Executar no Mac"} · ${esc(label)}">${reserved?"Reserva":"Mac ↗"}</button>` : "";
  const usage = remote ? `<small class="mac-running">${destination}</small>` : running ? `<small>${Math.round(job.memory / 1048576)} MiB</small>` : cause;
  const state = running ? "job" : "queued";
  const retained = display && continuing.has(job.id) ? " continues" : "";
  return `<div class="task-row ${state}${retained}" data-job="${esc(job.id)}">${stamp}
    <div class="task-main">${mark}<strong title="${esc(label)}">${numbered}${title}</strong>
      <small title="${esc(project)} · ${esc(owner)}">${mark ? "" : projectDot(project)}${badge} ${rank}<b>${esc(project)}</b> · ${esc(owner)}</small>
    </div>
    <div class="task-usage">${taskTime(job, running)}${usage}</div>
    ${send}${display ? "" : taskActions(job)}
    ${running ? taskDetail(job) : ""}
  </div>`;
}

function measuredRun(job) {
  return Number.isFinite(job.started) && Number.isFinite(job.finished) && job.finished>=job.started;
}

function projectRecord(ribbon) {
  const results = ribbon.map(job => labels[job.state] || job.state);
  const marks = ribbon.map((job, i) =>
    `<i class="${esc(job.state)}" title="${esc(results[i] + " · " + resultTime(job.finished))}"></i>`
  ).join("");
  return `<span class="tile-record" role="img" aria-label="Resultados, do mais antigo ao mais recente: ${esc(results.join(", "))}">${marks}</span>`;
}

function projectTile(name, demand, fact, ribbon) {
  const {running, queued, remote} = demand;
  const local = running - remote;
  const stale = offline || !data.alive;
  const last = ribbon.at(-1);
  const busy = running || queued;
  const blocker = fact && !["waiting","reason"].includes(fact.code) ? fact : null;
  const outcome = stale ? "unknown" : busy ? "active" : last?.state || "none";
  const key = [running, remote, queued, outcome, last?.id || ""].join(":");
  const state = queued ? "waiting" : running ? "running" : "idle";
  let status = "Sem sinal", signal = "", meter = "";
  const detail = [name];
  if (stale) {
    detail.push(status);
  } else if (busy) {
    const limit = data.project_slots;
    const caption = blocker?.short || (running ? "Em execução" : "Na fila");
    status = local + "/" + limit + (remote ? " · Mac +1" : "") + (remote && !blocker ? "" : " · " + caption);
    detail.push(local + " em execução de " + limit + " vagas", queued + " na fila");
    if (remote) detail.push("1 no MacBook");
    if (fact) detail.push(fact.detail);
    meter = `<span class="tile-meter" data-used="${local}" data-limit="${limit}" aria-hidden="true"><span class="meter-fill"></span></span>`;
  } else {
    status = last ? ({passed:"Último passou", failed:"Último falhou"}[last.state] || labels[last.state] || "Concluído") : "Sem histórico";
    if (last) signal = projectRecord(ribbon);
  }
  const mac = data.mac;
  const phase = !stale && mac?.project === name && mac.phase;
  if (phase && phase !== "running") {
    const destination = !mac.online ? "Mac sem sinal" : phase === "armed" ? "Mac reservado" : "Preparando no Mac";
    const deadline = phase==="armed" && mac.online && mac.expires ? " até " + clock(mac.expires) : "";
    status = deadline ? "Mac" + deadline : destination;
    if (running) status = local + "/" + data.project_slots + " · " + status;
    detail.push(destination + deadline);
  }
  const backlog = !stale && queued ? `<span class="tile-queue">▣ ${queued}</span>` : "";
  if (last) detail.push((labels[last.state] || last.state) + " · " + resultTime(last.finished));
  return `<button type="button" class="project project-select project-tile"
    data-mac-phase="${phase || ""}" data-project-select="${esc(name)}" data-pinned="${name===pinnedProject}" data-activity-key="${esc(key)}" data-demand="${state}"
    aria-pressed="${byId('filter').value === name}" title="${esc(detail.join(" · "))}"
    ${!stale && (busy || phase) ? 'aria-label="' + esc(detail.join(" · ")) + '"' : ""}>
    ${projectEmblem(name)}
    <span class="tile-copy"><span class="tile-label"><strong>${esc(name)}</strong>${backlog}</span>
      <span class="tile-state" data-outcome="${esc(outcome)}" data-cause="${esc(blocker?.code || "")}">${esc(status)}</span>
    </span><span class="tile-signal">${signal}</span>${meter}</button>`;
}

// Follow the complete filtered order, including jobs beyond the visible packs.
let beltJobs = [];
function stepTask(direction) {
  const task = focusedTask();
  if (!task) return false;
  const index = beltJobs.findIndex(job => job.id === task.id);
  const next = beltJobs[index + direction];
  if (index < 0 || !next) return false;
  const row = [...byId(workView).children].find(item => item.dataset.job === next.id);
  if (row) row.querySelector(".job-title").focus({preventScroll:panelsFit.matches});
  else if (!render({id:next.id})) return false;
  document.activeElement.setAttribute("data-pad-focus","");
  return true;
}

// A manual page change ends tracking. Never move a cancel action.
function focusedTask() {
  const link = document.activeElement;
  const row = link.closest("#work-space .task-row");
  if (row && link.href) return { id: row.dataset.job, href: link.href };
}
function markFocusedPack(id) {
  for (const more of document.querySelectorAll(".rail-more")) {
    const rail = more.parentElement;
    const offRail = id && rail.id === workView+"-packs" &&
      ![...rail.children].some(pack => pack.dataset.package === id);
    more.classList.toggle("tracked",Boolean(offRail));
  }
  for (const pack of document.querySelectorAll(".task-rail [data-package]"))
    pack.classList.toggle("tracked", pack.dataset.package === id);
}
byId("work-space").addEventListener("focusin", () => markFocusedPack(focusedTask()?.id));
byId("work-space").addEventListener("focusout", () => markFocusedPack());

function shiftCapacity(slots, prior, count) {
  const delta = count-prior.length;
  if (!delta || document.documentElement.dataset.effects!=="arcade" ||
      document.querySelector("dialog[open]") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const released = delta<0;
  const start=Math.min(count,prior.length);
  for(let i=start;i<start+Math.abs(delta);i++) {
    const cell=slots.children[i];
    if (!cell) continue;
    const fill = released ? prior[i] : cell.firstElementChild;
    if (!fill) continue;
    if (released) cell.append(fill);
    const frames = released ?
      [{transform:"scaleX(1)"},{transform:"scaleX(0)"}] :
      [{transform:"scaleX(0)"},{transform:"scaleX(1)"}];
    const motion=fill.animate(frames,{
      id:"slot-clutch",duration:released?180:300,
      easing:released?"cubic-bezier(.55,0,.8,.4)":"cubic-bezier(.22,.86,.32,1.18)"
    });
    if (released) motion.finished.then(()=>fill.remove(),()=>fill.remove());
  }
}

function render(follow, liveUpdate = false) {
  loadAppearance();
  loadFloor(data.instance);
  const active = data.jobs
    .filter((j) => j.state === "running")
    .sort((a, b) => a.started - b.started);
  const queued = data.jobs
    .filter((j) => j.state === "queued")
    .sort((a, b) => a.created - b.created || String(a.id).localeCompare(String(b.id)));
  for (const project of data.projects) {
    if (Number.isInteger(project.color))
      projectColors.set(project.name, projectInk(project.color));
  }
  const allNames = data.projects.map((p) => p.name);
  const filter = byId("filter");
  if (JSON.stringify(allNames) !== filter.dataset.names) {
    const old =
      filter.value ||
      new URL(location.href).searchParams.get("project");
    filter.innerHTML =
      '<option value="">Todos os projetos</option>' +
      allNames.map((n) => "<option>" + esc(n) + "</option>").join("");
    filter.value = allNames.includes(old) ? old : "";
    filter.dataset.names = JSON.stringify(allNames);
    syncProjectAddress(filter.value);
    document.dispatchEvent(new Event("station-filter"));
  }
  byId('clear-project').hidden=!filter.value;
  byId('filter-label').textContent=filter.value;
  byId('clear-project').setAttribute('aria-label','Limpar filtro de projeto '+filter.value);
  const select = (j) => !filter.value || j.meta.project === filter.value;
  const current = active.filter(select),
    waiting = queued.filter(select);
  const local=active.filter(j=>j.meta.executor!=="mac");
  const qFacts=queueFacts(data,local,queued,offline||!data.alive);
  currentQueueFacts = qFacts;
  if (byId('wait-dialog').open) renderWaitGroups();
  renderTabPacks('running-packs',current,filter.value?data.project_slots:data.slots,offline||!data.alive,qFacts);
  renderTabPacks('waiting-packs',waiting,0,offline||!data.alive,qFacts);
  const finished = data.jobs
    .filter(j => !["queued", "running"].includes(j.state))
    .sort((a,b) => (b.finished||0) - (a.finished||0) || noticeOrder(a,b));
  const history = finished.filter(select);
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
  const capacity = room("work-space");
  if (follow) {
    for (const [view, jobs] of [["running", current], ["waiting", waiting]]) {
      const index = jobs.findIndex(job => job.id === follow.id);
      if (index < 0) continue;
      if (view !== workView) activate(view);
      pages.set(view, Math.floor(index / capacity));
      break;
    }
  }
  byId("used-count").textContent = String(local.length);
  byId("slot-count").textContent = " / " + data.slots;
  byId("runningCount").textContent = current.length;
  document.body.dataset.state = data.paused
    ? "paused"
    : active.length
      ? "busy"
      : "idle";
  const slots = byId("slots");
  const occupancy = new Map();
  for (const job of local)
    occupancy.set(job.meta.project, (occupancy.get(job.meta.project) || 0) + 1);
  slots.setAttribute(
    "aria-label",
    local.length
      ? "Ocupação por projeto. " +
          [...occupancy].map(([name, n]) => name + ": " + n).join(", ")
      : "Todas as vagas livres",
  );
  const prior = liveUpdate && Number(slots.dataset.limit)===data.slots && local.length<=data.slots
    ? [...slots.querySelectorAll(".used svg")] : null;
  writeRows(
    "slots",
    local
      .map((job) => {
        const title = [job.meta.project, job.meta.label, job.meta.owner].join(
          " · ",
        );
        return (
          '<i class="used" title="' +
          esc(title) +
          '"><svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><rect width="1" height="1" fill="' +
          esc(projectColor(job.meta.project) || "var(--mint)") +
          '"/></svg></i>'
        );
      })
      .join("") + bars(0, Math.max(0, data.slots - local.length)),
  );
  if (Number(slots.dataset.limit)!==data.slots) slots.dataset.limit=data.slots;
  if (prior) shiftCapacity(slots,prior,local.length);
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
  outcome.hidden = archiveView !== "history";
  const results = history.filter(j => {
    switch (outcome.value) {
      case "latest": return projectsToShow.delete(j.meta.project);
      case "longest": return measuredRun(j);
      case "failed": return ["failed","timeout","disk_limit","output_limit"].includes(j.state);
      case "stopped": return ["cancelled","interrupted"].includes(j.state);
      case "passed": return j.state === "passed";
      default: return true;
    }
  });
  if (outcome.value==="longest")
    results.sort((a,b)=>(b.finished-b.started)-(a.finished-a.started));
  beltJobs = workView === "running" ? current : waiting;
  const activeRows = workPage(beltJobs, capacity, workView);
  const onPage = new Set(activeRows.map(job => job.id));
  for (const pack of document.querySelectorAll(".task-rail [data-package]"))
    pack.classList.toggle("on-page", onPage.has(pack.dataset.package));
  const demand = new Map(
    allNames.map((name) => [name, { running: 0, queued: 0, remote: 0 }]),
  );
  for (const job of [...active, ...queued]) {
    const entry = demand.get(job.meta.project);
    if (!entry) continue;
    entry[job.state]++;
    if (job.state==="running" && job.meta.executor==="mac") entry.remote++;
  }
  const roster = [...allNames].sort(
    (a, b) =>
      Number(b===pinnedProject) - Number(a===pinnedProject) ||
      demand.get(b).running - demand.get(a).running ||
      demand.get(b).queued - demand.get(a).queued ||
      a.localeCompare(b, "pt-BR"),
  );
  const sideRows = archivePage(
    archiveView === "history" ? results : roster,
    room("archive-space") * (archiveView === "projects" ? projectColumns() : 1),
    archiveView,
  );
  const empty = (text) => '<p class="empty">' + text + "</p>";
  const issue = byId("recent-issue");
  const failure = display && panelsFit.matches && archiveView==="projects" && recent.findLast(job => ["failed","timeout","disk_limit","output_limit"].includes(job.state));
  const space = byId("archive-space");
  const spare = failure && space.clientHeight - Math.ceil(sideRows.length/projectColumns()) *
    parseFloat(getComputedStyle(space).getPropertyValue("--row-height"));
  issue.hidden = !failure || spare<44;
  if (!issue.hidden && issue.dataset.job!==failure.id) {
    issue.dataset.job=failure.id;
    issue.href="/logs/"+encodeURIComponent(failure.id);
    issue.querySelector("b").textContent=labels[failure.state] || failure.state;
    issue.querySelector("span").textContent=failure.meta.project+" · "+failure.meta.label;
    issue.querySelector("time").textContent=resultTime(failure.finished);
    issue.title="Última falha ou limite nos resultados recentes · "+failure.meta.label;
  }
  if (!issue.hidden) {
    const icon = issue.querySelector("i"), stamp = cargoStamp(failure.meta.project);
    if (icon.lastMarkup !== stamp) {
      icon.innerHTML = stamp;
      icon.lastMarkup = stamp;
    }
  }
  const trulyIdle=document.body.dataset.load==='idle'&&!offline&&data.alive&&!data.paused&&!active.length&&!queued.length&&!data.reason&&!(diskMargin(data) < 0);
  const idleScene = trulyIdle && !filter.value && workView === "running" ? receivingBay(recent) : "";
  writeRows(
    workView,
    activeRows.map(job => taskRow(job, qFacts.get(job.id), activeRows.length === 1)).join("") || idleScene ||
      empty(workView === "running" ? filter.value ? "Nenhum teste em execução neste projeto." : "Nenhum teste em execução." : "Fila vazia."),
  );
  if (archiveView === "projects") {
    const ribbons=new Map();
    for (const job of finished) {
      if (!Number.isFinite(job.finished)) continue;
      const name=job.meta.project;
      if (!ribbons.has(name)) ribbons.set(name,[]);
      const ribbon=ribbons.get(name);
      if (ribbon.length<5) ribbon.unshift(job);
    }
    const firstWait = new Map();
    for (const job of queued) {
      if (!firstWait.has(job.meta.project)) firstWait.set(job.meta.project, qFacts.get(job.id));
    }
    const tiles = () => byId("projects").querySelectorAll(".project-tile");
    const previous = new Map([...tiles()].map(tile => [tile.dataset.projectSelect, tile]));
    // Sample before writeRows detaches the old fills. A burst can interrupt
    // a transition before it has reached its previous numeric target.
    const levels = new Map();
    if (liveUpdate) for (const [name, tile] of previous) {
      const fill = tile.querySelector(".tile-meter .meter-fill");
      if (fill?.getAnimations().length)
        levels.set(name, new DOMMatrix(getComputedStyle(fill).transform).a);
    }
    writeRows("projects", sideRows.map(name =>
      projectTile(name, demand.get(name), firstWait.get(name), ribbons.get(name) || [])
    ).join("") || empty("Nenhum projeto cadastrado."));
    for (const tile of tiles()) {
      const name = tile.dataset.projectSelect;
      const old = previous.get(name);
      if (dispatchScene && old && old.dataset.activityKey !== tile.dataset.activityKey)
        tile.classList.add("project-transition");
      tile.style.setProperty("--project-ink", projectColor(name) || "#81dfc3");
      const meter = tile.querySelector(".tile-meter");
      if (!meter || old === tile) continue;
      const { used, limit } = meter.dataset;
      meter.style.setProperty("--level", used / limit);
      meter.style.setProperty("--slots", limit);
      const prior = old?.querySelector(".tile-meter");
      if (liveUpdate && prior && prior.dataset.limit === limit)
        meter.style.setProperty("--previous", levels.get(name) ?? prior.dataset.used / limit);
    }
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
            '">' +
            (measuredRun(j) ?
              '<strong class="ticket-runtime" title="Tempo de execução">'+stopwatch(Math.floor(j.finished-j.started))+'</strong>' : '') +
            '<span>'+glyph(projectGlyphs[projectIcon(j.meta.project)], projectColor(j.meta.project) || '#81dfc3')+' '+
            esc(j.meta.project) +
            " · " +
            (j.meta.executor==="mac"?"Mac · ":"") + esc(j.meta.owner) +
            "</span>" +
            (!display
              ? '<a href="/result/' + esc(j.id) + '">Detalhes</a>'
              : "") +
            "</small></div><time>" +
            resultTime(j.finished) +
            "</time></div>",
        )
        .join("") || empty(history.length ? "Sem resultados neste filtro." : "Nenhum resultado registrado."),
    );
  }
  window.porter?.check();
  syncDock();
  if (offline) showOffline();
  tickStopwatches();
  byId("updated").textContent =
    (data.instance === "preview"
      ? (data.appearance ? "Prévia ao vivo · somente leitura · " : "Simulação · somente leitura · ")
      : "Última leitura · ") + clock(lastRead);
  if (follow) {
    const row = [...byId(workView).children].find(item => item.dataset.job === follow.id);
    const link = row && [...row.querySelectorAll("a")].find(a => !follow.href || a.href === follow.href);
    if (link) {
      if (link !== document.activeElement) link.focus({preventScroll: panelsFit.matches});
      markFocusedPack(follow.id);
      return true;
    }
  }
}
function showOffline() {
  if (byId("wait-dialog").open) {
    byId("wait-total").textContent = "Sem sinal · motivos indisponíveis";
    writeRows("wait-groups","");
  }
  if(!data)renderAttention({slots:0},[],[],true,null);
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
let statusRequest;
async function refresh() {
  if (pending) return;
  pending = true;
  const request = statusRequest = new AbortController();
  const timer = setTimeout(()=>request.abort(),8000);
  try {
    const r = await fetch("/api/status", {
      cache: "no-store",
      signal: request.signal,
    });
    if (!r.ok) throw Error();
    const incoming = await r.json();
    if (statusRequest !== request) return;
    const previous = offline || resync ? null : data;
    if (!previous?.alive || previous.instance !== incoming.instance) petEvent = null;
    if (display) trackContinuing(incoming, previous);
    syncStopwatches(incoming, previous);
    recordFlow(incoming, !previous || previous.instance !== incoming.instance);
    dispatchScene=window.dispatchMotion?.prepare(previous,incoming,display,noticeOrder)||null;
    data = incoming;
    lastRead = Date.now() / 1000;
    offline = false;
    const liveUpdate = previous?.alive && incoming.alive && previous.instance === incoming.instance && !document.hidden;
    render(liveUpdate ? focusedTask() : null, liveUpdate);
    void refreshHardware();
    void refreshAccelerators();
    highlightOutput(previous);
    if (!previous || previous.instance !== data.instance)
      document.dispatchEvent(new Event("station-resync"));
    signalChanges(liveUpdate ? previous : null);
    window.dispatchMotion?.play(dispatchScene);
    dispatchScene = null;
    resync = document.hidden;
    const diskBlocked = diskMargin(data) < 0;
    byId("connection").textContent = !data.alive
      ? "Executor sem resposta"
      : diskBlocked ? "Envios bloqueados" : data.paused ? "Fila pausada" : "Executor ativo";
    byId("connection").classList.toggle("online", data.alive && !diskBlocked && !data.paused);
  } catch {
    if (statusRequest !== request) return;
    sampleTime = stationTime();
    advancing = false;
    offline = true;
    flowPrevious = null;
    hardware = null;
    hardwareRead = 0;
    acceleratorSnapshot = null;
    acceleratorRead = 0;
    petEvent = null;
    window.dispatchMotion?.stop();
    if (data) render();
    else showOffline();
  } finally {
    clearTimeout(timer);
    pending = false;
    if (statusRequest === request) {
      statusRequest = null;
      document.dispatchEvent(new Event("station-refresh"));
    }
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
  const motors = new URL("/accelerators", location.origin);
  if (display) motors.searchParams.set("screen", "1");
  if (url.searchParams.get("station") === "1") motors.searchParams.set("station", "1");
  if (name) motors.searchParams.set("project", name);
  byId("vcn-readout").href = motors.href;
  if (url.href !== location.href)
    window.history.replaceState(window.history.state, "", url);
}
byId("filter").onchange = () => {
  syncProjectAddress(byId("filter").value);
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
    if (data) render(focusedTask());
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
  const latest = previous ? changed.reduce((a,b)=>noticeOrder(a,b)<=0?a:b) : changed.reduce((a, b) =>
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
  const project = document.createElement("span");
  project.textContent = latest.meta.project;
  const time = document.createElement("time");
  time.textContent = clock(latest.finished || latest.started || latest.created);
  const more = previous && changed.length > 1 ? " +" + (changed.length - 1) : "";
  note.replaceChildren(state + " · ", project, time, more);
  note.title = latest.meta.label;
  note.dataset.state = latest.state;
  if (!previous) { petEvent = null; return; }
  const petJob = latest;
  const now = Date.now();
  // Quiet updates must not renew or displace a failure that is still on screen.
  const hold = petEvent && now < petEvent.until && resultRank[petEvent.state] >= resultRank.interrupted &&
    resultRank[petEvent.state] > (resultRank[petJob.state] || 0);
  if (!hold) {
    const title = {queued:'Recebi um pacote', running:'Iniciei um teste', passed:'Teste concluído!', failed:'O teste falhou',
      timeout:'Tempo esgotado', disk_limit:'Limite de disco', output_limit:'Limite de log',
      interrupted:'Teste interrompido', cancelled:'Teste cancelado'}[petJob.state] || 'Atualização da tarefa';
    const task = petJob.meta.label || packetKind(petJob).label;
    petEvent = {id:petJob.id,title,state:petJob.state,detail:petJob.meta.project+' · '+task,until:now+8500};
  }
  const strip=byId('station-attention');
  renderPet(byId('attention-title').textContent,byId('attention-detail').textContent,strip.dataset.tone);
  syncDock();
  window.porter?.check();
  if (
    !document.querySelector("dialog[open]") &&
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
    const ids = new Map(changed.map(j => [j.id,j.state]));
    for (const row of document.querySelectorAll("[data-job]")) {
      if (ids.has(row.dataset.job) && row.getClientRects().length)
        row.animate(
          [
            { backgroundColor: resultRank[ids.get(row.dataset.job)] >= 4 ? "#ffac9b30" : "#aaf5d228" },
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
function resumeStream() {
  resync = true;
  fromStream();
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
    // Reopening the stream does not guarantee a queue event for missed changes.
    events.addEventListener("error", () => {
      if (events?.readyState === EventSource.CONNECTING) {
        resync = true;
        window.dispatchMotion?.stop();
      }
      events?.addEventListener("open", resumeStream, {once:true});
    });
  }
  fromStream();
}
document.addEventListener("visibilitychange", connect);
window.addEventListener("pagehide", () => {
  window.dispatchMotion?.stop();
  retryRefresh = false;
  statusRequest?.abort();
  statusRequest = null;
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

// Daily receipt counts are global and come from the durable executor ledger.
let weeklyRead = 0, weeklyPending = false;
const weeklyOpen = byId('weekly-open'), weeklyDialog = byId('weekly-dialog');
const weekList = weeklyDialog.querySelector('.weekly-table');
const activeDays = byId("day-active");
function adjacentDay(index, delta) {
  const days = byId("weekly-days").children;
  const skip = Math.abs(delta) === 1 && activeDays.getAttribute("aria-pressed") === "true";
  for (let i=index+delta; days[i]; i+=delta) {
    if (!skip || Number(days[i].dataset.level)>0) return i;
  }
  return null;
}
function readDay(index, reveal) {
  const cell = byId('weekly-days').children[index];
  if (!cell) return;
  const day = byId('weekly-totals').querySelector('[data-day="' + index + '"]');
  weekList.querySelector('[aria-current]')?.removeAttribute('aria-current');
  day.setAttribute('aria-current','true');
  const days = weekList.querySelectorAll('[data-day]');
  for (const item of days) item.classList.toggle('same-weekday',Number(item.dataset.day)%7===index%7);
  const prior = weekList.querySelector('[data-day="' + (index-7) + '"]');
  const delta = Number(day.textContent) - Number(prior?.textContent);
  const trend = index===83 ? 'Hoje · parcial' : Number.isFinite(delta) ?
    (delta>0?'+':'')+delta+' vs. semana anterior' : '';
  byId('weekly-date').textContent = cell.title + ' · UTC';
  byId('day-change').textContent = trend;
  byId('day-before').setAttribute('aria-disabled',String(adjacentDay(index,-1) === null));
  byId('day-after').setAttribute('aria-disabled',String(adjacentDay(index,1) === null));
  if (reveal) day.scrollIntoView({block:'center'});
}
weeklyOpen.parentElement.addEventListener('click', event => {
  if (weeklyOpen.disabled) return;
  weeklyDialog.showModal();
  const cell = event.target.closest('.weekly-cell');
  readDay(cell ? Number(cell.dataset.day) : 83, true);
});
function stepDay(delta) {
  const selected=weekList.querySelector('[aria-current]');
  if (!selected) return;
  const next = adjacentDay(Number(selected.dataset.day),delta);
  if (next !== null) readDay(next,true);
}
activeDays.onclick = () => {
  activeDays.setAttribute("aria-pressed", String(activeDays.getAttribute("aria-pressed") !== "true"));
  readDay(Number(weekList.querySelector("[aria-current]").dataset.day),false);
};
horizontalSwipe(weekList,stepDay);
byId('day-today').onclick=()=>readDay(83,true);
byId('day-before').onclick=()=>stepDay(-1);
byId('day-after').onclick=()=>stepDay(1);
weekList.addEventListener('keydown', event => {
  const step = {ArrowLeft:-1,ArrowRight:1,PageUp:7,PageDown:-7}[event.key];
  if (!step) return;
  event.preventDefault();
  stepDay(step);
});
weekList.addEventListener('click', event => {
  const day = event.target.closest('[data-day]');
  if (day) readDay(Number(day.dataset.day), false);
});
byId('weekly-back').addEventListener('click', () => weeklyDialog.close());
weeklyDialog.addEventListener('close', () => weeklyOpen.focus({preventScroll:true}));
const sumDays = values => values.reduce((sum, count) => sum + (count ?? 0), 0);
function compareDays(counts, dates, length) {
  const periods = [0,1].map(index => {
    const end = counts.length - 1 - index * length; // Today is still open.
    const values = counts.slice(end-length,end);
    return {
      dates:dates[end-length]+' – '+dates[end-1],
      total:values.includes(null) ? null : sumDays(values),
      active:values.filter(n=>n>0).length,
      peak:Math.max(...values)
    };
  });
  const [recent, prior] = periods;
  const delta = periods.some(p=>p.total===null) ? null : recent.total-prior.total;
  const signed = delta === null ? null : (delta>0?'+':'')+delta;
  return {periods, signed};
}
function showComparison({periods, signed}, length) {
  const [recent, prior] = periods;
  const scale = Math.max(1,recent.total,prior.total);
  const chart = byId("weekly-comparison");
  if (!chart.children.length) chart.innerHTML =
    "<div><span></span><i><span></span></i><b></b></div>".repeat(2)+"<p></p>";
  periods.forEach((period,index)=>{
    const [date, track, amount] = chart.children[index].children;
    date.textContent=period.dates;
    const bar=track.firstElementChild;
    bar.hidden=period.total===null;
    bar.style.setProperty("--share",period.total/scale);
    amount.textContent = period.total===null ? 'Sem série completa' :
      period.total+(period.total===1?' envio':' envios');
  });
  const note = chart.lastElementChild;
  note.textContent = signed===null ? 'Histórico insuficiente para comparar dois períodos completos.' :
    signed+' no período mais recente · '+recent.active+' de '+length+' dias ativos · pico de '+recent.peak+' em um dia';
}
function renderWeeklyDetails(counts, dates, total, active) {
  const closed = counts.slice(0,-1);
  let length=0, longest=0, last=-1;
  closed.forEach((count,index)=>{
    length=count>0 ? length+1 : 0;
    if (length>=longest && length>1) {
      longest=length;
      last=index;
    }
  });
  const highest = Math.max(0,...closed);
  const peakDay = closed.lastIndexOf(highest);
  const peakButton = byId("day-peak");
  peakButton.disabled = !highest;
  peakButton.title = highest ? dates[peakDay]+" · "+highest+" envios" : "Sem envios em dias completos";
  peakButton.onclick = () => readDay(peakDay,true);
  const summary = (active===1?'1 dia ativo':active+' dias ativos') + ' · ' + total + (total===1?' envio':' envios');
  const chain=longest ? " · Melhor série de dias completos · "+longest+" dias seguidos" : "";
  byId('weekly-description').textContent = summary + chain + ' · UTC. A comparação exclui hoje.';
  const buttons = byId('weekly-period').querySelectorAll('button');
  const week = compareDays(counts, dates, 7);
  const compare = button => {
    for(const item of buttons) item.setAttribute('aria-pressed',String(item===button));
    const length = Number(button.value);
    showComparison(length===7 ? week : compareDays(counts,dates,length), length);
  };
  for(const button of buttons) button.onclick = () => compare(button);
  const {periods, signed} = week;
  const selected = byId('weekly-period').querySelector('[aria-pressed=true]');
  compare(selected);
  byId('weekly-summary').textContent = signed===null ? summary : '7d: ' + periods[0].total + ' · ' + signed + ' vs. anterior';
  weeklyOpen.title = summary + ' · Consultar períodos';
  const rows = [];
  const peak = Math.max(1, ...counts);
  for (let end=84; end>0; end-=7) {
    const values=counts.slice(end-7,end), known=values.filter(count=>count!==null).length;
    const row=document.createElement('tr'), period=document.createElement('th'), value=document.createElement('td');
    period.scope='row'; period.textContent=dates[end-7]+' – '+dates[end-1];
    value.textContent=known ? sumDays(values)+' envios'+(known<7||end===84?' · parcial':'') : 'Sem histórico';
    const cell=document.createElement('td'), pattern=document.createElement('div');
    pattern.className='daily-counts';
    values.forEach((count,i)=>{
      const day=document.createElement('span');
      const index=end-7+i;
      day.dataset.day = index;
      day.textContent=count ?? '–';
      day.title=dates[index]+' · '+(count===null?'Sem histórico':count+' envios');
      if(index<=last && index>last-longest) {
        day.classList.add("best-run");
        day.title+=" · Melhor série de dias completos";
      }
      day.setAttribute('aria-label',day.title);
      if(count!==null) day.style.setProperty('--height',100*count/peak+'%');
      if(index===83) day.className='today';
      if(highest && index===peakDay) day.classList.add('peak-day');
      pattern.append(day);
    });
    cell.append(pattern);row.append(period,cell,value);rows.push(row);
  }
  byId('weekly-totals').replaceChildren(...rows);
  weeklyOpen.disabled=false;
}
async function refreshWeekly() {
  if (document.hidden || weeklyPending || Date.now() - weeklyRead < 60000) return;
  weeklyPending = true;
  weeklyRead = Date.now();
  try {
    const response = await fetch('/api/weekly', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw Error();
    const {start, first, days} = await response.json();
    const date = new Date(start + 'T12:00:00Z');
    const cells = [], counts = [], dates = [], weekdays=[];
    const weekday=new Intl.DateTimeFormat('pt-BR',{weekday:'short',timeZone:'UTC'});
    const formatter = new Intl.DateTimeFormat('pt-BR', {weekday:'long',day:'numeric',month:'short',timeZone:'UTC'});
    const shortDate = new Intl.DateTimeFormat('pt-BR', {day:'2-digit',month:'2-digit',year:'2-digit',timeZone:'UTC'});
    let total = 0, active = 0;
    for (let i = 0; i < 84; i++) {
      const day = date.toISOString().slice(0,10);
      if (i<7) {
        const label=document.createElement('span');
        label.textContent=weekday.format(date).replace('.','');
        weekdays.push(label);
      }
      const count = first && day >= first ? (days[day] || 0) : null;
      counts.push(count);
      dates.push(shortDate.format(date));
      const cell = document.createElement('i');
      cell.className = 'weekly-cell';
      cell.dataset.day = i;
      cell.dataset.level = count === null ? 'unknown' : String(count === 0 ? 0 : count < 25 ? 1 : count < 75 ? 2 : count < 125 ? 3 : 4);
      cell.title = formatter.format(date) + ' · ' + (count === null ? 'Sem histórico disponível' : count + (count === 1 ? ' envio' : ' envios'));
      if (date.getUTCDate() === 1) cell.classList.add('month-start');
      if (date.getUTCDay() === 1) cell.classList.add('week-start');
      cells.push(cell);
      if (count !== null) { total += count; if (count > 0) active++; }
      date.setUTCDate(date.getUTCDate() + 1);
    }
    const peak = Math.max(1,...counts);
    cells.forEach((cell,i) => {
      if (counts[i] > 0) cell.style.setProperty('--volume', (counts[i]/peak*100)+'%');
    });
    const selected = weekList.querySelector('[aria-current]')?.title;
    byId('weekdays').replaceChildren(...weekdays);
    byId('weekly-days').replaceChildren(...cells);
    renderWeeklyDetails(counts, dates, total, active);
    if (weeklyDialog.open) {
      const index = dates.findIndex(date => selected?.startsWith(date));
      readDay(index < 0 ? 83 : index,false);
    }
    if (!first) byId('weekly-summary').textContent='Sem histórico disponível';
  } catch {
    byId('weekly-summary').textContent = byId('weekly-days').childElementCount ? 'Histórico · sem sinal' : 'Histórico indisponível';
    if (!weeklyOpen.disabled) byId('weekly-description').textContent='Sem conexão · última leitura preservada.';
  } finally {
    weeklyPending = false;
  }
}
refreshWeekly();
setInterval(refreshWeekly, 60000);
