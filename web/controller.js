(() => {
  const dialog = byId("station-dialog");
  const back = byId("dialog-back"),
    confirm = byId("confirm-leave");
  const note = byId("dialog-message"),
    log = byId("dialog-log");
  const context = byId("dialog-context"),
    start = byId("log-start"),
    end = byId("log-end");
  const station = new URLSearchParams(location.search).get("station") === "1";
  let reading = null;

  const search=byId("log-search"), query=byId("log-query"), hit=byId("log-hit");
  const issues = byId("log-issues");
  // Recognize diagnostic lines, never infer a job outcome from log text.
  const diagnostic = /^[ \t]*(?:ERROR|FAIL(?:ED)?|FATAL|Traceback \(most recent call last\)|AssertionError|\*\* \([^)\n]+Error\))(?=[: \t]|$).*$/imu;
  const scanning = () => issues.ariaPressed === "true";
  let offsets = [], current = -1;
  issues.onclick = () => {
    const enabled = !scanning();
    query.value = "";
    resetFind();
    if (enabled) {
      issues.ariaPressed = "true";
      find(1);
    }
    updateEndButton();
  };
  function resetFind(){
    issues.ariaPressed = "false";
    offsets = [];
    current = -1;
    hit.textContent="";
    if (log.querySelector("mark")) log.textContent=log.textContent;
  }
  query.addEventListener("input",()=>{
    resetFind();
    updateEndButton();
  });
  function find(step) {
    if (!query.value && !scanning()) return query.focus();
    const text = log.textContent;
    const address = /^:(\d+)$/.exec(query.value);
    const literal = /^::\d+$/.test(query.value) ? query.value.slice(1) : query.value;
    if (address && !offsets.length) {
      offsets=[0];
      for (let i=0;i<text.length-1;i++) if (text[i]==="\n") offsets.push(i+1);
      current = Number(address[1])-1;
      if (current<0 || current>=offsets.length) {
        hit.textContent="Linhas\n1–"+offsets.length;
        offsets=[];
        return;
      }
    } else if (!offsets.length) {
      const pattern=scanning() ? new RegExp(diagnostic, "gimu") : new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"giu");
      // The reader buffers new output for the lifetime of a query.
      for (const match of text.matchAll(pattern)) offsets.push(match.index);
      if (!offsets.length) { hit.textContent = "Sem resultado"; return; }
      current = step > 0 ? 0 : offsets.length - 1;
    } else {
      current = (current + step + offsets.length) % offsets.length;
    }
    const index = offsets[current];
    const mark = document.createElement("mark");
    const newline = scanning() || address ? text.indexOf("\n", index) : -1;
    const end = scanning() || address ? (newline < 0 ? text.length : newline) : index + literal.length;
    mark.textContent = text.slice(index, end);
    const before = text.slice(0, index);
    log.replaceChildren(before, mark, text.slice(index + mark.textContent.length));
    mark.scrollIntoView({block:"center"});
    if (address) query.value = ":"+(current+1);
    hit.textContent = (current + 1) + "/" + offsets.length + "\nLinha " + before.split("\n").length;
  }
  search.onsubmit = event => {
    event.preventDefault();
    find(1);
  };
  byId("log-prev").onclick = () => find(-1);
  query.onkeydown = event => {
    if (event.shiftKey && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      find(-1);
    }
  };

  const size = byId("log-size");
  const sizeKey = "deck-runner-large-log";
  try { size.ariaPressed = String(localStorage.getItem(sizeKey) === "true"); } catch {}
  size.onclick = () => {
    const tail = atEnd();
    const position = log.scrollTop / log.scrollHeight;
    size.ariaPressed = String(size.ariaPressed !== "true");
    try { localStorage.setItem(sizeKey, size.ariaPressed); } catch {}
    const mark = log.querySelector("mark");
    if (mark) mark.scrollIntoView({block:"center"});
    else log.scrollTop = tail ? log.scrollHeight : position * log.scrollHeight;
    updateEndButton();
  };

  const hold = byId("hold-log");
  function freeze(enabled) {
    hold.ariaPressed = String(enabled);
    hold.textContent = enabled ? "Retomar" : "Fixar saída";
  }
  hold.onclick = () => {
    if (hold.ariaPressed === "true") end.click();
    else freeze(true);
  };
  function atEnd() {
    return log.scrollHeight - log.scrollTop - log.clientHeight <= 3;
  }
  function followOutput() {
    if (!reading || reading.output === undefined || query.value || scanning() || hold.ariaPressed === "true") return;
    if (log.hidden || log.textContent !== reading.output) {
      log.textContent = reading.output;
      issues.hidden = !diagnostic.test(reading.output);
      log.hidden = false;
      log.scrollTop = log.scrollHeight;
    }
  }
  function updateEndButton() {
    if (atEnd()) followOutput();
    const buffered = reading?.output !== log.textContent;
    const hide = !dialog.open || log.hidden || (atEnd() && !buffered);
    if (hide && document.activeElement === end)
      log.focus({ preventScroll: true });
    start.hidden = !dialog.open || log.hidden || log.scrollHeight <= log.clientHeight + 3;
    end.hidden = hide;
    end.textContent = !hide && buffered ? "Ver nova saída" : "Ir ao fim";
  }
  log.addEventListener("scroll", updateEndButton);
  start.onclick = () => {
    log.scrollTop = 0;
    log.focus({ preventScroll: true });
    updateEndButton();
  };
  end.onclick = () => {
    freeze(false);
    if (reading?.complete) hold.hidden = true;
    query.value="";
    resetFind();
    log.scrollTop = log.scrollHeight;
    log.focus({ preventScroll: true });
    updateEndButton();
  };
  back.onclick = () => dialog.close();

  function suiteSummary(command, content) {
    const [program, action, module] = command;
    const output = content.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r\n?/g, "\n");
    if (program === "python3" && action === "-m" && module === "unittest") {
      const footer = output.match(/^Ran \d+ tests? in [0-9.]+s\n\n(?:OK|FAILED)(?: \([a-z ]+=\d+(?:, [a-z ]+=\d+)*\))?$/gm)?.at(-1);
      if (footer) return "unittest · " + footer.replace(/^Ran /,"").replace(/tests? in /, n => n === "test in " ? "teste em " : "testes em ").replace("\n\n"," · ");
    }
    if ((program === "npm" && action === "test") || (program === "node" && action === "--test")) {
      const footer = output.match(/^(?:#|ℹ) tests \d+\n(?:#|ℹ) suites \d+\n(?:#|ℹ) pass \d+\n(?:#|ℹ) fail \d+(?:\n(?:#|ℹ) (?:cancelled|skipped|todo) \d+)*$/gm)?.at(-1);
      if (footer) {
        const labels = {tests:"testes", suites:"suítes", pass:"aprovações", fail:"falhas",
          cancelled:"cancelados", skipped:"ignorados", todo:"pendentes"};
        return "Node · " + footer.replace(/^(?:#|ℹ) (\w+) (\d+)/gm,
          (_, key, count) => labels[key] + " " + count).replaceAll("\n"," · ");
      }
    }
    if (program === "mix" && command.includes("test")) {
      const footer = output.split("\n").findLast(line => /^(?:\d+ (?:doctests?|properties|property), )*\d+ tests?, \d+ failures?(?:, \d+ (?:excluded|skipped|invalid|pending))*$/.test(line.trim()))?.trim();
      if (footer) return "ExUnit · " + footer
        .replace(/\btests?\b/g, n => n === "test" ? "teste" : "testes")
        .replace(/\bfailures?\b/g, n => n === "failure" ? "falha" : "falhas");
    }
    return "";
  }

  async function readOutput() {
    const view = reading;
    if (document.hidden || !dialog.open || !view) return;
    const job = data?.jobs.find((j) => j.id === view.id);
    const live = job?.state === "running" || job?.state === "queued";
    const resources = byId("reader-resources");
    const facts = [];
    if (Number.isFinite(job?.peak) && job.peak > 0)
      facts.push("Pico de RAM " + Math.ceil(job.peak / 1048576) + " MiB");
    if (!live && Number.isInteger(job?.exit_code))
      facts.push("Código de saída " + job.exit_code);
    resources.textContent = facts.join(" · ");
    resources.hidden = !facts.length;
    const timer = byId("reader-clock");
    const timed =
      Number.isFinite(job?.started) &&
      (job.state === "running" || Number.isFinite(job.finished));
    byId("reader-duration").hidden = !timed;
    if (timed && job.state === "running") {
      timer.dataset.started = job.started;
    } else {
      delete timer.dataset.started;
      if (timed) {
        const seconds = Math.max(0, Math.floor(job.finished - job.started));
        timer.textContent = stopwatch(seconds);
        timer.dateTime = "PT" + seconds + "S";
      }
    }
    tickStopwatches();
    const state =
      { running: "Em execução", queued: "Na fila" }[job?.state] ||
      labels[job?.state] ||
      job?.state;
    if (live || !job) delete dialog.dataset.readOutcome;
    else {
      const ink =
        job.state === "passed"
          ? "good"
          : ["cancelled", "interrupted"].includes(job.state)
            ? "stopped"
            : "problem";
      dialog.dataset.readOutcome = ink;
      if (
        view.wasLive &&
        document.documentElement.dataset.effects !== "off" &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        const color = {
          good: "#aaf5d2",
          stopped: "#ffbd78",
          problem: "#ffac9b",
        }[ink];
        context.animate([{ color }, { color: "var(--muted)" }], {
          duration: 980,
        });
      }
    }
    view.wasLive = live;
    const title =
      job?.meta.label || (view.isLog ? "Log da tarefa" : "Detalhes da tarefa");
    if (byId("dialog-title").textContent !== title)
      byId("dialog-title").textContent = title;
    const lane = !offline && data?.alive ? projectLane(job) : "";
    const details = [
      view.isLog ? "Log" : "Detalhes",
      job?.meta.project,
      lane && "Vaga " + lane,
      job?.meta.owner,
      state,
      job?.meta.command?.join(" "),
    ]
      .filter(Boolean)
      .join(" · ");
    if (context.textContent !== details) context.textContent = details;
    context.hidden = false;
    const wait = currentQueueFacts.get(view.id);
    if (view.isLog && wait) {
      const previous = view.output;
      view.output = "Chegada #" + wait.rank + " · projeto #" + wait.within +
        "\n\n" + wait.detail +
        "\n\nA ordem de chegada é global. O executor pode alternar entre projetos." +
        "\nO log aparece aqui quando a tarefa começar.";
      note.textContent = "";
      if (view.output !== previous) {
        followOutput();
        log.scrollTop = 0;
      }
      view.queued = true;
      return;
    }
    if (view.loading || view.complete) return;
    view.loading = true;
    try {
      const res = await fetch(view.href, {
        cache: "no-store",
        signal: AbortSignal.any([
          view.cancel.signal,
          AbortSignal.timeout(8000),
        ]),
      });
      if (!res.ok) throw Error();
      const content = await res.text();
      if (!dialog.open || reading !== view) return;
      if (view.isLog) {
        const recap = byId("suite-summary");
        recap.textContent = suiteSummary(job?.meta.command || [], content);
        recap.hidden = !recap.textContent;
      }
      if (view.queued) {
        view.queued = false;
        log.hidden = true;
      }
      hold.hidden = !view.isLog || (!live && hold.ariaPressed !== 'true');
      search.hidden=!view.isLog;
      view.output = content;
      if (log.hidden || atEnd()) followOutput();
      updateEndButton();
      note.textContent = "";
      view.complete = !view.isLog || !live;
    } catch {
      if (dialog.open && reading === view)
        note.textContent = "Leitura interrompida. Tentando novamente…";
    } finally {
      view.loading = false;
    }
  }
  document.addEventListener("station-refresh", readOutput);
  document.addEventListener("visibilitychange", readOutput);
  dialog.addEventListener("close", () => {
    if (dialog.open || !reading) return;
    const view = reading;
    reading = null;
    hold.hidden = true;
    freeze(false);
    byId("reader-duration").hidden = true;
    delete byId("reader-clock").dataset.started;
    tickStopwatches();
    view.cancel.abort();
    if (view.taskInstance && view.taskInstance === data?.instance &&
        render({ id: view.id, href: view.href })) return;
    const links = [...document.querySelectorAll("a[href]")];
    const target =
      (view.source?.getClientRects().length && view.source) ||
      (view.fromTrend &&
        links.find(
          (el) =>
            el.closest("#trend") &&
            el.href === view.href &&
            el.getClientRects().length,
        )) ||
      links.find((el) => el.href === view.href && el.getClientRects().length) ||
      byId("switch");
    target.focus();
  });
  document.addEventListener("click", (event) => {
    const item = event.target.closest('a[href^="/logs/"], a[href^="/result/"], button[data-log-id]');
    if (
      !item ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const url = item.dataset.logId ? new URL("/logs/" + encodeURIComponent(item.dataset.logId), location.href) : new URL(item.href);
    const isLog = url.pathname.startsWith("/logs/");
    if (!isLog && !station) return;
    event.preventDefault();
    const waitDialog=item.closest("#wait-dialog");
    if (waitDialog) waitDialog.close();
    reading?.cancel.abort();
    reading = {
      id: decodeURIComponent(url.pathname.split("/").pop()),
      href: url.href,
      source: waitDialog ? document.querySelector('[data-view=waiting]') : item,
      fromTrend: !!item.closest("#trend"),
      taskInstance: item.closest("#work-space .task-row") && data.instance,
      isLog,
      cancel: new AbortController(),
    };
    dialog.classList.add("reader");
    const heading = byId("reader-heading");
    heading.tabIndex = 0;
    heading.setAttribute("data-scroll", "");
    heading.scrollTop = 0;
    byId("suite-summary").hidden = true;
    issues.hidden=true;
    search.hidden=true;
    query.value="";
    resetFind();
    log.textContent = "";
    log.hidden = confirm.hidden = start.hidden = end.hidden = true;
    note.textContent = "Carregando…";
    dialog.showModal();
    back.focus();
    readOutput();
  });

  // Only the dedicated Plasma window gets controls for the physical display.
  if (!station) return;
  document.body.classList.add("station");
  const link = byId("switch");
  const next = new URL(link.href);
  next.searchParams.set("station", "1");
  link.href = next;
  const leave = byId("leave");
  leave.hidden = false;
  byId("pad-help").hidden = false;
  for (const [index, section] of [
    ...document.querySelectorAll("main section, .overview"),
  ].entries()) {
    const heading = section.querySelector("h1,h2");
    if (!heading) continue;
    heading.id ||= "station-heading-" + index;
    section.tabIndex = 0;
    section.setAttribute("aria-labelledby", heading.id);
  }
  function askLeave() {
    reading?.cancel.abort();
    reading = null;
    dialog.classList.remove("reader");
    const heading = byId("reader-heading");
    heading.removeAttribute("tabindex");
    heading.removeAttribute("data-scroll");
    byId("dialog-title").textContent = "Voltar à área de trabalho?";
    note.textContent = "Os testes continuam rodando no Deck.";
    byId("reader-resources").hidden = true;
    context.hidden = log.hidden = start.hidden = end.hidden = true;
    byId("suite-summary").hidden = true;
    confirm.hidden = false;
    dialog.showModal();
    confirm.focus();
  }
  async function closePanel() {
    if (confirm.disabled) return;
    if (!dialog.open) askLeave();
    confirm.disabled = true;
    note.textContent = "Fechando o painel…";
    const token = document.querySelector("meta[name=action-token]");
    const sendClose = () => fetch("/display/close", {
      method: "POST",
      body: new URLSearchParams({ token: token.content }),
    });
    try {
      let res = await sendClose();
      if (res.status === 403) {
        // An open panel can outlive the executor's per-process action token.
        const page = await fetch("/", { cache: "no-store" });
        if (!page.ok) throw Error();
        const fresh = new DOMParser().parseFromString(await page.text(), "text/html")
          .querySelector("meta[name=action-token]")?.content;
        if (!fresh || fresh === token.content) throw Error();
        token.content = fresh;
        res = await sendClose();
      }
      if (!res.ok) throw Error();
      dialog.close();
    } catch {
      note.textContent =
        "O painel continua aberto. Tente de novo ou use Alt+F4.";
    } finally {
      confirm.disabled = false;
      if (dialog.open) confirm.focus();
    }
  }
  leave.onclick = confirm.onclick = closePanel;
  const backAction = () => {
    const open = document.querySelector("dialog[open]");
    if (open) {
      if (open.getAttribute("aria-busy") !== "true") open.close();
    } else askLeave();
  };
  connectPad(backAction, stepTask);
})();
