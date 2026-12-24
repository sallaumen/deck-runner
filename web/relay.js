// A choice is bound to the displayed job and slot revision, never to a row index.
(() => {
  const dialog = byId("mac-dialog"), open = byId("mac-open");
  const grid = byId("mac-selection"), confirm = byId("mac-confirm"), log = byId("mac-log");
  let choice, pending = false;

  function firstQueued(name) {
    return data.jobs.filter(j => j.state==="queued" && j.meta.project===name)
      .sort((a,b)=>a.created-b.created || a.id.localeCompare(b.id))[0];
  }

  function choose(name) {
    const job = firstQueued(name);
    choice = {...choice, error:"", project:name, job:job?.id, action:job ? "send" : "next"};
    renderChoice();
  }

  // Keep the tiles in place while jobs arrive. A new head needs a fresh choice.
  function buildGrid(names) {
    grid.replaceChildren(...names.map(name=>{
      const tile = document.createElement("button");
      tile.type = "button";
      tile.dataset.macProject = name;
      tile.style.setProperty("--project-ink", projectColor(name) || "#81dfc3");
      tile.innerHTML = projectEmblem(name) +
        '<span class="mac-copy"><strong>'+esc(name)+'</strong><small></small></span>'+
        '<svg aria-hidden="true" viewBox="0 0 16 16"><path fill="currentColor" d="M1 7h3v2h2v2h1V9h2V7h2V5h2V3h3v4h-2v2h-2v2h-2v2H8v2H5v-2H3v-2H1z"/></svg>';
      tile.onclick = ()=>{ if (!pending) choose(name); };
      return tile;
    }));
  }

  function unavailable(mac) {
    if (offline || !data.alive) return "Sem conexão com o Deck.";
    if (!mac.online) return "Mac sem sinal. Confira se está acordado.";
    if (mac.reason) return mac.reason;
    if (data.paused) return "A fila está pausada.";
    if (diskMargin(data)<0) return "Pouco espaço no Deck.";
    if (mac.free_mib<1280) return "Memória insuficiente no Mac.";
    if (!mac.projects.length) return "Nenhum projeto disponível no Mac.";
    return "";
  }

  function updateGrid(mac, blocked) {
    for (const tile of grid.children) {
      const name = tile.dataset.macProject;
      const job = firstQueued(name);
      const active = data.jobs.filter(j=>j.state==="running" && j.meta.project===name).length;
      const enabled = data.projects.some(p=>p.name===name && p.enabled!==false) && mac.projects.includes(name);
      const budget = job?.meta.budget_mib || 1280;
      const hint = blocked || !enabled ? "Indisponível" :
        budget>mac.free_mib ? "Sem memória" : job ? "Primeira da fila" : active ? active+" em execução" : "Sem fila";
      tile.setAttribute("aria-pressed", String(choice.project===name));
      tile.dataset.available = String(enabled && !blocked && budget<=mac.free_mib);
      tile.querySelector("small").textContent = hint;
      tile.title = name + " · " + hint;
    }
  }

  function renderChoice() {
    const mac = data.mac;
    const {project:name, action, picker} = choice;
    const job = choice.job && data.jobs.find(j=>j.id===choice.job);
    // Only follow the same package into read-only mode. Never retarget an action.
    const active = (action==="inspect" || action==="undo") && mac.phase==="running" &&
      job?.state==="running" && job.id===mac.job && job.meta.executor==="mac";
    const locked = !active && (action==="inspect" || choice.revision !== (mac.revision || ""));
    const next = action==="next", undo = action==="undo";
    const budget = job?.meta.budget_mib || 1280;
    const blocked = unavailable(mac);
    const first = firstQueued(name);
    const reason = offline || !data.alive ? "Sem conexão com o Deck."
      : locked ? "O destino mudou. Volte e confira a fila."
      : active ? (mac.online ? (mac.assist ? "Enviada automaticamente. Abra o log para acompanhar a saída." : "Abra o log para acompanhar a saída ao vivo.") : "Mac sem sinal. A execução não será duplicada.")
      : undo ? ""
      : blocked || (!name ? "Nenhum projeto cadastrado."
      : !mac.projects.includes(name) || !data.projects.some(p=>p.name===name && p.enabled!==false) ? "Projeto indisponível no Mac."
      : mac.free_mib<budget ? "Memória insuficiente no Mac."
      : next && first ? "Chegou uma tarefa. Toque de novo no projeto para conferir."
      : !next && job?.state!=="queued" ? "Este pacote já saiu da fila."
      : !next && first?.id!==job.id ? "Escolha o primeiro pacote deste projeto."
      : "");
    const timer = byId("mac-clock");
    const noSignal = !mac.online || offline || !data.alive;
    const timed = !noSignal && !locked && (active ? Number.isFinite(job.started) : undo && Number.isFinite(mac.expires));
    timer.hidden = !timed;
    delete timer.dataset.started;
    delete timer.dataset.expires;
    if (timed) {
      if (active) timer.dataset.started = job.started;
      else timer.dataset.expires = mac.expires;
    }
    if (dialog.open) tickStopwatches();
    byId("mac-status").textContent = noSignal ? "Sem sinal" : locked ? "Atualizado" :
      timed ? (active ? "Duração" : "Restam") : active ? "Em execução" : blocked ? "Bloqueado" :
      (mac.free_mib/1024).toFixed(1).replace(".",",")+" GiB livres";
    byId("mac-title").textContent = locked ? "Destino alterado" : picker ? "Escolha o projeto" :
      active ? "Em execução no Mac" : undo ? (job ? "Preparando no Mac" : "Reserva do Mac") : "Executar no MacBook?";
    grid.hidden = !picker;
    if (picker) updateGrid(mac, blocked);
    for (const tile of byId("projects").querySelectorAll("[data-project-select]")) {
      tile.toggleAttribute("data-mac-preview", picker && !locked && tile.dataset.projectSelect===name);
    }
    byId("mac-package").style.setProperty("--project-ink",projectColor(name) || "#81dfc3");
    const stamp = byId("mac-stamp");
    if (stamp.dataset.project !== name) {
      stamp.innerHTML = name ? projectEmblem(name) : "";
      stamp.dataset.project = name || "";
    }
    byId("mac-label").textContent = next && name ? "Próximo envio de "+name : job?.meta.label || name;
    byId("mac-meta").textContent = job ?
      [name,job.id,(budget/1024).toFixed(2).replace(".",",")+" GiB",job.meta.tree?.slice(0,8)].filter(Boolean).join(" · ") :
      locked ? name : undo ? "Próximo envio até "+clock(mac.expires) : "Uma tarefa · Reserva por 5 minutos";
    byId("mac-command").hidden = !job;
    byId("mac-command").textContent = job?.meta.command?.join(" ") || "";
    const note = byId("mac-note");
    const previous = mac.message==="Reserva expirada" ? "A reserva anterior expirou. Escolha o próximo envio." : mac.message;
    const hint = next && previous ? previous : undo && !job ? "Desfazer libera o Mac para outro projeto." :
      undo ? "Desfazer mantém a tarefa na fila do Deck." : "O Deck mantém o ID e o log. Você pode desfazer até o Mac iniciar.";
    const message = reason || choice.error || hint;
    if (note.textContent !== message) note.textContent = message;
    const focused = document.activeElement;
    log.hidden = !active;
    if (active) log.dataset.logId = job.id;
    else delete log.dataset.logId;
    confirm.textContent = next ? "Reservar no Mac" : undo ? "Desfazer reserva" : "Enviar ao Mac";
    confirm.hidden = active || locked;
    confirm.disabled = pending || !!reason || confirm.hidden;
    if ((focused===confirm || focused===log) && focused.hidden) byId("mac-close").focus();
  }

  function select(source, job) {
    const mac = data.mac;
    if (!mac?.configured || pending) return;
    const action = mac.phase==="running" ? "inspect" : mac.phase ? "undo" : job ? "send" : "next";
    const picker = action==="next";
    choice = {action, picker, source, instance:data.instance, job:mac.job||job, project:mac.project||data.jobs.find(j=>j.id===job)?.meta.project,
              revision:mac.revision||""};
    if (picker) {
      const names = data.projects.map(p=>p.name);
      const visible = [...byId("projects").querySelectorAll("[data-project-select]")].map(t=>t.dataset.projectSelect);
      const order = [...new Set([...visible.filter(n=>names.includes(n)),...names])];
      buildGrid(order);
      choose(byId("filter").value || order.find(n=>mac.projects.includes(n)) || order[0]);
    } else renderChoice();
    dialog.showModal();
    tickStopwatches();
    if (picker) grid.querySelector('[aria-pressed=true]')?.focus();
  }
  function update() {
    const mac = data?.mac;
    if (dialog.open && choice.instance!==data?.instance) dialog.close();
    open.hidden = !mac?.configured;
    if (open.hidden) {
      if (dialog.open) dialog.close();
      return;
    }
    const blocked = unavailable(mac);
    open.dataset.state = offline || !data.alive || !mac.online ? "offline" : mac.phase || (blocked ? "blocked" : "free");
    const state = {offline:"Sem sinal",blocked:"Bloqueado",free:mac.assist_enabled ? "Auto" : "Reservar",armed:"Reservado",
      reserved:"Preparando",running:"Rodando"}[open.dataset.state];
    const detail = mac.project || blocked || (mac.assist_enabled ? "Busca automática na fila" : mac.message);
    open.title = "MacBook · "+state+(detail ? " · "+detail : "");
    open.setAttribute("aria-label",open.title);
    byId("mac-head").textContent = mac.phase==="running" ? "Mac +1" : "Mac";
    byId("mac-state").textContent = state;
    if (dialog.open && !pending) renderChoice();
  }
  open.onclick = ()=>select(open);
  document.addEventListener("click",e=>{
    const button = e.target.closest("[data-mac]");
    if (button) select(button,button.dataset.mac);
  });
  byId("mac-close").onclick = ()=>dialog.close();
  dialog.onclose = ()=>{
    for (const tile of document.querySelectorAll("[data-mac-preview]")) tile.removeAttribute("data-mac-preview");
    if (!choice?.source.isConnected) open.focus({preventScroll:true});
  };
  confirm.onclick = async ()=>{
    if (pending || confirm.disabled) return;
    pending = true;
    confirm.disabled = true;
    const sent = choice;
    try {
      const r = await fetch("/mac",{method:"POST",signal:AbortSignal.timeout(8000),
        body:new URLSearchParams({token:document.querySelector("meta[name=action-token]").content,
          action:sent.action,target:sent.job||sent.project,revision:sent.revision})});
      if (!r.ok) throw Error(r.status===409 ? await r.text() : "Recarregue o painel e confira a fila.");
      if (choice===sent) dialog.close();
    } catch (e) {
      sent.error = e.name==="Error" ? e.message : "Sem confirmação. Confira o destino na fila.";
      if (dialog.open) byId("mac-note").textContent = sent.error;
    } finally {
      await refresh();
      pending = false;
      update();
    }
  };
  document.addEventListener("station-refresh",update);
  update();
})();
