// A choice is bound to the displayed job and slot revision, never to a row index.
(() => {
  const dialog = byId("mac-dialog"), open = byId("mac-open");
  const project = byId("mac-project"), confirm = byId("mac-confirm");
  let choice, pending = false;

  function renderChoice() {
    const mac = data.mac;
    const name = choice.project || project.value;
    const job = choice.job && data.jobs.find(j => j.id === choice.job);
    const locked = choice.revision !== (mac.revision || "");
    const active = choice.action === "inspect";
    const next = choice.action === "next";
    const undo = choice.action === "undo";
    const budget = job?.meta.budget_mib || 1280;
    const first = data.jobs.filter(j => j.state === "queued" && j.meta.project === name)
      .sort((a,b)=>a.created-b.created || a.id.localeCompare(b.id))[0];
    const reason = offline || !data.alive ? "Sem conexão com o Deck."
      : locked ? "O destino mudou. Volte e confira a fila."
      : active ? (mac.online ? "Acompanhe o log pelo mesmo pacote." : "Mac sem sinal. A execução não será duplicada.")
      : undo ? ""
      : !mac.online ? "Mac sem sinal. Confira se está acordado."
      : mac.reason || (data.paused ? "A fila está pausada."
      : diskMargin(data)<0 ? "Pouco espaço no Deck."
      : !mac.projects.includes(name) ? "Este projeto não tem imagem aprovada no Mac."
      : mac.free_mib<budget ? "Memória insuficiente no Mac."
      : next && first ? "Já há um pacote na fila. Escolha o primeiro desse projeto."
      : !next && job?.state!=="queued" ? "Este pacote já saiu da fila."
      : !next && first?.id!==job.id ? "Escolha o primeiro pacote deste projeto."
      : "");
    byId("mac-status").textContent = mac.online ? active ? "Em execução" :
      (mac.free_mib/1024).toFixed(1).replace(".",",")+" GiB livres · Mac" : "Mac sem sinal";
    byId("mac-title").textContent = next ? "Próxima tarefa no Mac" :
      active ? "Em execução no Mac" : undo ? "Reserva do Mac" : "Executar no MacBook?";
    byId("mac-selection").hidden = !next;
    byId("mac-stamp").innerHTML = name ? cargoStamp(name) : "";
    byId("mac-label").textContent = job?.meta.label || name;
    byId("mac-meta").textContent = job ?
      [name,job.id,(budget/1024).toFixed(2).replace(".",",")+" GiB",job.meta.tree?.slice(0,8)].filter(Boolean).join(" · ") :
      undo ? "Até "+clock(mac.expires) : "Uma tarefa · Reserva por 5 minutos";
    byId("mac-command").hidden = !job;
    byId("mac-command").textContent = job?.meta.command?.join(" ") || "";
    byId("mac-note").textContent = reason || (next && mac.message ? mac.message+" " : "") + (next ?
      "O próximo envio deste projeto vai para o Mac se houver capacidade. O Deck mantém o ID e o log." :
      undo ? "Desfazer libera a vaga do Mac e mantém a tarefa no Deck." :
      "O Deck mantém o ID e o log. Você pode desfazer até o Mac iniciar.");
    confirm.textContent = next ? "Reservar próxima" : undo ? "Desfazer reserva" : "Enviar ao Mac";
    confirm.hidden = active;
    confirm.disabled = pending || !!reason;
  }
  function select(source, job) {
    const mac = data.mac;
    if (!mac?.configured) return;
    const action = mac.phase==="running" ? "inspect" : mac.phase ? "undo" : job ? "send" : "next";
    const names = data.projects.map(p=>p.name);
    project.replaceChildren(...names.map(n=>new Option(n,n)));
    project.value = byId("filter").value || names.find(n=>mac.projects.includes(n) && !data.jobs.some(j=>j.state==="queued" && j.meta.project===n)) || names.find(n=>mac.projects.includes(n)) || names[0] || "";
    choice = {action,source,job:mac.job||job,project:mac.project||data.jobs.find(j=>j.id===job)?.meta.project,
              revision:mac.revision||""};
    renderChoice();
    dialog.showModal();
  }
  function update() {
    const mac = data?.mac;
    open.hidden = !mac?.configured;
    if (open.hidden) return;
    open.dataset.state = offline || !mac.online ? "offline" : mac.phase || "free";
    const state = {offline:"Sem sinal",free:"Próxima no Mac",armed:"Reserva ativa",
      reserved:"Preparando",running:"Em execução"}[open.dataset.state];
    open.title = "MacBook · "+state+(mac.project ? " · "+mac.project : mac.message ? " · "+mac.message : "");
    open.setAttribute("aria-label",open.title);
    open.querySelector("span").textContent = mac.phase==="running" ? "Mac +1" :
      mac.phase ? "Reserva" : "Mac";
    if (dialog.open && !pending) renderChoice();
  }
  open.onclick = ()=>select(open);
  document.addEventListener("click",e=>{
    const button = e.target.closest("[data-mac]");
    if (button) select(button,button.dataset.mac);
  });
  project.onchange = renderChoice;
  byId("mac-close").onclick = ()=>dialog.close();
  dialog.onclose = ()=>{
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
          action:sent.action,target:sent.job||project.value,revision:sent.revision})});
      if (!r.ok) throw Error(r.status===409 ? await r.text() : "Recarregue o painel e confira a fila.");
      if (choice===sent) dialog.close();
    } catch (e) {
      if (choice===sent) byId("mac-note").textContent = e.name==="Error" ? e.message : "Sem confirmação. Confira o destino na fila.";
    } finally {
      await refresh();
      pending = false;
      if (dialog.open && choice!==sent) renderChoice();
    }
  };
  document.addEventListener("station-refresh",update);
  update();
})();
