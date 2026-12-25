// The queue is observational. Only the CLI knows the complete plan.
(() => {
  const dialog = byId("train-dialog"), open = byId("train-open");
  const nav = byId("train-nav"), detail = byId("train-detail");
  const projects = new Map([["o_colmex", "Colmex"], ["forrozin_page", "Forrozin"], ["beatgrid", "BeatGrid"]]);
  const titles = new Map(Object.entries({
    deps:"Dependências", diff:"Credo do diff", compile:"Compilação", lint:"Lint completo",
    assets:"Pacotes JS", js:"Testes JS", types:"Dialyzer", create:"Banco", migrate:"Migrações",
    suite:"Suíte completa", actions:"GitHub Actions", vaga:"Vaga no Mac"
  }));
  const states = new Map(Object.entries({
    running:"Rodando", queued:"Na fila", waiting:"Aguardando", failed:"Falhou", passed:"Passou",
    green:"Gate verde", pending:"Pendente", blocked:"Bloqueado", ready:"Montado",
    delivered:"Entregue", expired:"Expirado", interrupted:"Interrompido", cancelled:"Cancelado",
    timeout:"Tempo esgotado", disk_limit:"Disco cheio", output_limit:"Limite do log",
    review:"Falta revisão", unknown:"Sem confirmação", ended:"Encerrado", registered:"Inscrições"
  }));
  const stateText = s => states.get(s) || "Verificar";
  const live = s => ["running","queued","waiting","pending"].includes(s);
  const bad = s => ["failed","timeout","disk_limit","output_limit","interrupted","blocked"].includes(s);
  const tone = s => bad(s) ? "bad" : ["green","passed","delivered"].includes(s) ? "good" :
    s === "running" ? "live" : ["queued","pending","waiting","review"].includes(s) ? "wait" : "quiet";
  const mark = s => '<span class="tr-mark" data-tone="'+tone(s)+'">'+stateText(s)+'</span>';
  const sha = code => /^[a-f0-9]{7,40}$/.test(code) ? code.slice(0,9) : "desconhecido";
  const project = name => projects.get(name) || name;
  const number = /^\s*(?:\[\s*)?(?:trem|train)\s*[-#:]?\s*(\d+(?:\s*\+\s*\d+)*)(?=\s|\]|$)\]?\s*/i;
  const ago = seconds => stopwatch(Math.max(0, Math.floor(seconds || 0)));
  let receipts = [], synced = 0, fetching = false, fetchAt = 0;
  let selected, instance, lastHTML = "", lastNav = "";
  const stale = () => offline || !data?.alive || Date.now()/1000 - lastRead > 30;
  const oldFeed = () => !synced || Math.abs(Date.now()/1000 - synced) > 90;

  function collect() {
    const map = new Map();
    for (const job of data?.jobs || []) {
      const m = job.meta, match = number.exec(m.label || "");
      if (!match) continue;
      const name = "Trem " + match[1].replace(/\s/g,"");
      const key = JSON.stringify([m.project, name]);
      if (!map.has(key)) map.set(key, {key, name, project:m.project, groups:new Map(), created:0});
      const train = map.get(key);
      // A dirty snapshot may share the same commit. Never merge distinct trees.
      const identity = m.source_commit && m.tree ? JSON.stringify([m.source_commit, m.tree]) : job.id;
      if (!train.groups.has(identity)) train.groups.set(identity, {head:m.source_commit, tree:m.tree, jobs:[], created:0});
      const group = train.groups.get(identity);
      group.jobs.push(job);
      group.created = Math.max(group.created, job.created);
      group.dirty ||= m.source_dirty;
      train.created = Math.max(train.created, job.created);
      train.live ||= live(job.state);
    }
    const trains = [...map.values()];
    for (const t of trains) {
      t.groups = [...t.groups.values()].sort((a,b) => b.created-a.created);
      const all = t.groups.flatMap(g=>g.jobs);
      const current = t.groups[0].jobs;
      t.state = badIn(current) ? "failed" : all.some(j=>j.state==="running") ? "running" :
        t.live ? "queued" : "ended";
      if (stale()) t.state = "unknown";
      t.sub = t.groups.length + (t.groups.length === 1 ? " versão" : " versões");
    }
    for (const r of receipts) {
      const state = oldFeed() ? "unknown" : r.state;
      trains.push({key:"cli-"+r.project+(r.head?"-current":"-next"), project:r.project, receipt:r, created:r.created,
        name:r.head ? "Trem V2" : "Próximo trem", state, live:live(state),
        sub:r.cars.length + (r.cars.length === 1 ? " vagão" : " vagões")});
    }
    return trains.sort((a,b)=>Number(!!b.live)-Number(!!a.live) || b.created-a.created);
  }
  const badIn = jobs => jobs.some(j=>bad(j.state));
  function consist(t) {
    const stages=t.receipt ? t.receipt.steps : t.groups[0].jobs;
    if (!stages.length) return "";
    const cars=stages.slice(0,8).map(stage=>'<i data-tone="'+tone(stage.state)+'"></i>').join("");
    return '<div class="tr-consist" aria-hidden="true">'+cars+
      '<svg viewBox="0 0 46 24" width="46" height="24" fill="currentColor">'+
      '<path fill-rule="evenodd" d="M0 5h16V1h17l8 8v4h4v6H0zm21 0v6h6V5zm9 0v6h7V9l-4-4zM3 9v4h10V9z"/>'+
      '<path d="M4 19h9v4H4zm24 0h10v4H28z" fill="#92b7cb"/></svg></div>';
  }
  function summary(t, label, note, counts) {
    return '<div class="tr-summary"><div class="tr-project">'+esc(project(t.project))+'</div>'+
      '<div class="tr-title"><h3>'+esc(label)+'</h3>'+mark(t.state)+'</div>'+
      '<div class="tr-numbers">'+counts.map(([value,text,style])=>
        '<span data-tone="'+style+'"><b>'+value+'</b> '+text+'</span>').join("")+consist(t)+'</div>'+
      '<p>'+esc(note)+'</p></div>';
  }
  function jobLine(job) {
    const m = job.meta;
    const title = m.label.replace(number,"").replace(/^[a-f0-9]{7,40}\s+/,"").trim() || packetKind(job).label;
    const end = job.finished || data.observed_at || lastRead;
    const time = ago(end-(job.started || job.created));
    return '<button type="button" class="tr-job" data-log-id="'+esc(job.id)+'" title="Abrir log">'+
      '<strong>'+esc(title)+'</strong><small>'+(m.executor==="mac" ? "Mac" : job.state==="queued" ? "Fila" : "Deck")+
      '</small>'+mark(job.state)+'<time>'+time+'</time><span aria-hidden="true">›</span></button>';
  }
  function runner(t) {
    const latest = t.groups[0].jobs;
    const count = test => latest.filter(j=>test(j.state)).length;
    const older = t.groups.slice(1).some(g=>g.jobs.some(j=>live(j.state)));
    const parts=latest.map(j=>/\bparte\s+(\d+)\s*\/\s*(\d+)\b/i.exec(j.meta.label)).filter(Boolean);
    const total=Number(parts[0]?.[2]);
    const missing=total>0 && total<=99 && parts.every(m=>Number(m[2])===total)
      ? Array.from({length:total},(_,i)=>i+1).filter(n=>!parts.some(m=>Number(m[1])===n)) : [];
    const note = stale() ? "Sem sinal do Deck. Última leitura conhecida." :
      missing.length ? "Sem registro nesta versão · "+missing.map(n=>"parte "+n+"/"+total).join(", ") :
      older ? "Há execuções em versões anteriores. Os números acima são do envio mais recente." :
      "Última versão enviada. Abra uma execução para ler o log.";
    return summary(t,t.name,note,[
      [count(s=>s==="running"),"rodando","live"],[count(s=>s==="queued"),"na fila","wait"],
      [count(s=>s==="passed"),"sucesso","good"],[count(bad),"falha","bad"],
      [count(s=>s==="cancelled"),"cancelado","quiet"]
    ]) + t.groups.map((g,i)=>
      '<section class="tr-version"><div class="tr-revision"><b>'+(i ? "Anterior" : "Último envio")+
      '</b><code>'+sha(g.head)+'</code><span>Árvore <code>'+sha(g.tree)+'</code></span>'+
      '<time>'+resultTime(g.created)+'</time></div>'+
      (g.dirty ? '<p class="tr-alert">A árvore enviada difere do commit. Confira antes de entregar.</p>' : "")+
      g.jobs.map(jobLine).join("")+'</section>').join("");
  }
  function receipt(t) {
    const r=t.receipt, reviews=r.cars.filter(c=>c.review).length;
    const failed = r.steps.find(s=>bad(s.state));
    const next = r.steps.find(s=>s.state!=="passed");
    const note = oldFeed() ? "Última leitura do Mac desatualizada. Confira no terminal." :
      r.state==="blocked" ? "Confira o quadro e o recibo com trem "+r.slug+" status." :
      !r.head ? "Inscrições no quadro. A montagem ainda precisa validar branches e dependências." :
      failed ? "Falhou em " + (titles.get(failed.name)||failed.name) + (failed.file ? " · "+failed.file : "") :
      next ? "Etapa pendente · " + (titles.get(next.name)||next.name) :
      reviews ? "Falta registrar a revisão independente." :
      r.state==="delivered" ? "Entrega registrada pelo integrador." : "Confira a base remota antes de entregar.";
    return summary(t, r.head ? sha(r.base)+" → "+sha(r.head) : t.name, note, [
      [r.cars.length,"vagões","live"],[r.steps.filter(s=>s.state==="passed").length+"/"+r.steps.length,"etapas","good"],
      [reviews,"sem revisão","wait"]
    ]) + (r.head ? '<div class="tr-steps">'+r.steps.map(s=>
      '<div data-tone="'+tone(s.state)+'"><b>'+esc(titles.get(s.name)||s.name)+'</b><small>'+stateText(s.state)+
      (s.seconds!=null ? " · "+ago(s.seconds) : "")+'</small></div>').join("")+'</div>' : "")+
      '<div class="tr-revision"><b>Vagões</b>'+(r.head ? '<code>Árvore '+sha(r.tree)+'</code>' : '')+'</div>'+
      r.cars.map(c=>'<div class="tr-car"><b>'+esc(c.branch)+'</b><code>'+sha(c.sha)+'</code>'+
        (c.review ? mark("review") : "")+'</div>').join("");
  }
  function renderTrains() {
    if (instance !== data?.instance) { instance=data?.instance; selected=null; }
    const trains=collect();
    const n=trains.filter(t=>t.live).length;
    byId("train-count").textContent = stale() ? "–" : n;
    open.title = n+" em andamento · Ver trens de integração";
    if (!dialog.open || byId("station-dialog").open) return;
    const active=trains.find(t=>t.key===selected) || trains[0];
    selected=active?.key;
    byId("train-resume").hidden=stale() || !data?.paused || data.instance==="preview";
    byId("train-connection").textContent = stale() ? "Deck sem sinal" : data.paused ? "Fila pausada" :
      "Fila ativa · "+data.jobs.filter(j=>j.state==="queued").length+" aguardando";
    byId("train-foot").textContent = (active?.receipt ?
      "Recibo V2 · "+(oldFeed() ? "Mac sem atualização" : "Mac às "+clock(synced)) :
      "Histórico recente por rótulo · Os testes isolados não autorizam a entrega.")+
      (synced && oldFeed() && !active?.receipt ? " · Mac desatualizado" : "");
    const list=trains.map(t=>'<button type="button" data-train="'+esc(t.key)+'" aria-pressed="'+(t===active)+'">'+
      '<small>'+esc(project(t.project))+'</small><strong>'+esc(t.name)+'</strong>'+mark(t.state)+'<em>'+t.sub+'</em></button>').join("");
    const html=active ? active.receipt ? receipt(active) : runner(active) :
      '<div class="tr-empty"><h3>Nenhum trem identificado</h3><p>Use o rótulo “Trem 1” no início do envio ou monte um trem com o comando trem.</p></div>';
    const focused=document.activeElement;
    const navFocus=focused.dataset?.train, logFocus=focused.dataset?.logId;
    if (list!==lastNav) {
      const y=nav.scrollTop,x=nav.scrollLeft;
      nav.innerHTML=lastNav=list; nav.scrollTop=y; nav.scrollLeft=x;
    }
    if (html!==lastHTML) {
      const y=detail.scrollTop;
      detail.innerHTML=lastHTML=html; detail.scrollTop=y;
    }
    if (!focused.isConnected) {
      const replacement=navFocus ? [...nav.children].find(el=>el.dataset.train===navFocus) :
        [...detail.querySelectorAll("[data-log-id]")].find(el=>el.dataset.logId===logFocus);
      (replacement||byId("train-close")).focus({preventScroll:true});
    }
  }
  async function sync() {
    renderTrains();
    if (fetching || document.hidden || Date.now()<fetchAt) return;
    fetching=true;
    fetchAt=Date.now()+15000;
    try {
      const response=await fetch("/assets/train-receipts.js",{cache:"no-store",signal:AbortSignal.timeout(4000)});
      if (!response.ok) return;
      const [time,items]=await response.json();
      if (Number.isFinite(time) && Array.isArray(items) && items.every(r=>Array.isArray(r.cars)&&Array.isArray(r.steps))) {
        synced=time; receipts=items; renderTrains();
      }
    } catch { /* The Deck remains useful when the Mac is offline. */ }
    finally { fetching=false; }
  }
  open.onclick=()=>{ selected=null; dialog.showModal(); detail.scrollTop=nav.scrollTop=nav.scrollLeft=0; void sync(); };
  nav.onclick=e=>{
    const item=e.target.closest("[data-train]");
    if (!item) return;
    selected=item.dataset.train;
    renderTrains(); detail.scrollTop=0;
  };
  byId("train-resume").onclick=async e=>{
    const button=e.currentTarget;
    if (!data?.paused || stale() || data.instance==="preview" || button.disabled) return;
    button.disabled=true;
    try {
      await action("/resume");
      if (data?.paused) byId("train-connection").textContent="Retomada não confirmada";
    } finally { button.disabled=false; }
  };
  byId("train-close").onclick=()=>dialog.close();
  byId("station-dialog").addEventListener("close",()=>{ if(dialog.open) renderTrains(); });
  document.addEventListener("station-refresh",sync);
  void sync();
})();
