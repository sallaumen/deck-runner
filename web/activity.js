// The station's task list is paginated. Charts use complete, time-bucketed history.
(() => {
  const period = byId("activity-period");
  const totals = byId("activity-totals");
  const status = byId("activity-status");
  const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
  const compact = new Intl.NumberFormat("pt-BR", {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const tick = (value) =>
    value >= 10000 ? compact.format(value) : number.format(value);
  const time = new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const hour = (seconds) => time.format(seconds * 1000);
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const color = (row) => localInks.get(row.name) || projectInk(row.color);
  let sample, pending = false, rerun = false, suspended = false, timer;
  function marker(row, x, y) {
    const shapes = [
      '<circle r="3.5"/>',
      '<path d="M0 -4L4 0 0 4 -4 0Z"/>',
      '<rect x="-3" y="-3" width="6" height="6"/>',
      '<path d="M-3 -3L3 3M-3 3L3 -3" stroke="currentColor" stroke-width="2.5"/>',
      '<path d="M0 -4L4 3H-4Z"/>',
    ];
    return `<g transform="translate(${x} ${y})" color="${color(row)}" fill="currentColor">${shapes[row.color % shapes.length]}</g>`;
  }

  function elapsed(seconds) {
    if (!seconds) return "0 min";
    if (seconds < 1) return "< 1 s";
    if (seconds < 60) return Math.round(seconds) + " s";
    if (seconds < 3600)
      return number.format(Math.round(seconds / 6) / 10) + " min";
    const minutes = Math.round(seconds / 60);
    return (
      Math.floor(minutes / 60) +
      " h" +
      (minutes % 60 ? " " + (minutes % 60) + " min" : "")
    );
  }
  function scaleTop(peak, whole) {
    if (peak <= 0) return 1;
    const factor = 10 ** Math.floor(Math.log10(peak));
    const round = [1, 2, 3, 4, 5, 6, 8, 10].find((n) => n * factor >= peak);
    return whole
      ? Math.max(2, 2 * Math.ceil((round * factor) / 2))
      : round * factor;
  }
  const inspect = byId("inspect-activity");
  const dialog = byId("interval-dialog");
  const previous = byId("interval-prev"), next = byId("interval-next");
  horizontalSwipe(byId("interval-rows"),delta=>(delta<0 ? previous : next).click());
  function traceButton(row) {
    return `<button data-project="${esc(row.name)}" aria-pressed="${row.name === highlight}" aria-label="Destacar ${esc(row.name)} no gráfico" ${!row.count&&!row.runtime?'disabled':''}><svg viewBox="0 0 16 8" width="16" height="8" aria-hidden="true"><path d="M0 4H16" stroke="${color(row)}" stroke-width="2"/>${marker(row, 8, 4)}</svg>${esc(row.name)}</button>`;
  }
  function inspectBucket(index, {start, bucket_seconds, queue}, rows, left, right) {
    const flowOnly = !rows;
    byId("interval-title").textContent = flowOnly ? "Fluxo da estação" : "Ritmo por projeto";
    const headings = flowOnly ? ["Pico do período", "No fim", "Pico local"] : ["Projeto", "Envios", "Tempo em execução"];
    dialog.querySelectorAll("thead th").forEach((th,i) => th.textContent = headings[i]);
    // Match the two chart scales even when stepping across quiet intervals.
    function reading(row, value, ratio, dashed = false) {
      return `<td>${esc(value)}<svg width="100%" height="3" aria-hidden="true"><line x2="${100 * ratio}%" stroke="${color(row)}" stroke-width="5" ${dashed ? 'stroke-dasharray="4 3"' : ""}/></svg></td>`;
    }
    // Keep the selected window stable when the live graph advances.
    const last = (flowOnly ? queue.finished : rows[0].requests).length - 1;
    function show(i) {
      if (i < 0 || i > last) return;
      index = i;
      const a = start + index * bucket_seconds;
      const date = new Date(a * 1000).toLocaleDateString("pt-BR", {day:"2-digit", month:"2-digit"});
      byId("interval-range").textContent = date + " · " + hour(a) + " – " + hour(a + bucket_seconds);
      previous.setAttribute("aria-disabled", String(!index));
      next.setAttribute("aria-disabled", String(index === last));
      const body = byId("interval-rows");
      const focused = document.activeElement.closest("#interval-rows tr")?.sectionRowIndex;
      if (flowOnly) {
        const series = [
          ["Fila", queue.queued_peak, queue.queued],
          ["Executando", queue.running_peak, queue.running],
          ["Encerradas", queue.finished]
        ];
        body.innerHTML = series.map(([label, values, end]) => {
          const peak = Math.max(...values);
          const at = values.lastIndexOf(peak);
          const jump = `<button data-flow-peak="${at}" ${peak ? "" : "disabled"}
            aria-label="${label} · ${peak ? "Ir ao pico de " + peak : "Sem atividade"}">
            ${label}<small>${peak ? peak + " ↗" : "—"}</small></button>`;
          const reading = end
            ? `<td>${number.format(end[i])}</td><td>${number.format(values[i])}</td>`
            : `<td colspan="2">${number.format(values[i])}</td>`;
          return `<tr><th scope="row">${jump}</th>${reading}</tr>`;
        }).join("");
        for (const row of body.rows) {
          const button = row.querySelector("button");
          if (button.disabled) continue;
          row.onclick = () => {
            button.focus({preventScroll:true});
            show(Number(button.dataset.flowPeak));
          };
        }
        if (focused !== undefined) body.rows[focused].querySelector("button").focus();
        return;
      }
      body.innerHTML = rows.map(row =>
        `<tr><th scope="row">${traceButton(row)}</th>
          ${reading(row, number.format(row.requests[index]), row.requests[index] / left)}
          ${reading(row, elapsed(row.seconds[index]), row.seconds[index] / 60 / right, true)}</tr>`
      ).join("");
      if (focused !== undefined) body.rows[focused].querySelector("button").focus();
    }
    previous.onclick = () => show(index - 1);
    next.onclick = () => show(index + 1);
    show(index);
    dialog.showModal();
    byId("interval-list").scrollTop = 0;
  }
  byId("interval-back").onclick = () => dialog.close();
  dialog.addEventListener("close", () => inspect.focus({preventScroll:true}));

  let openBucket;
  function plotCombined(target, rows) {
    openBucket=null;
    target.onclick = null;
    inspect.disabled = target.hidden ? !durableFlow : true;
    if (!rows.length || !rows.some(row => row.requests.some(Boolean) || row.seconds.some(Boolean))) {
      inspect.onclick = inspectFlow;
      target.innerHTML = '<p class="activity-empty">Nenhuma atividade neste período.</p>';
      return;
    }
    const count=rows[0].requests.length, left=scaleTop(Math.max(0,...sample.projects.flatMap(r=>r.requests)),true), right=scaleTop(Math.max(0,...sample.projects.flatMap(r=>r.seconds.map(v=>v/60))),false);
    if (!target.hidden) inspect.disabled = false;
    openBucket = index=>inspectBucket(index,sample,rows,left,right);
    inspect.onclick = () => target.hidden ? inspectFlow() : openBucket(count-1);
    target.onclick = event => {
      const index = event.target.dataset.bucket;
      if (index !== undefined) openBucket(Number(index));
    };
    const x=i=>((i+.5)*480)/count, y=(v,max)=>67-v/max*62;
    const traces=[],hits=[];
    for(const r of rows)for(const [key,divisor,scale,dashed] of [['requests',1,left,false],['seconds',60,right,true]]){
      if(!r[key].some(v=>v>0))continue;
      const points=r[key].map((v,i)=>x(i).toFixed(1)+','+y(v/divisor,scale).toFixed(2)).join(' ');
      traces.push(`<polyline data-project="${esc(r.name)}" points="${points}" fill="none" stroke="${color(r)}" stroke-width="${dashed?1.6:2.1}" ${dashed?'stroke-dasharray="4 3" opacity=".8"':''} vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`);
      const peak = Math.max(...r[key]);
      traces.push(`<circle cx="${x(r[key].lastIndexOf(peak))}" cy="${y(peak/divisor,scale)}" r="4" fill="${dashed?'#0f2224':'#ffda98'}" stroke="#ffda98" stroke-width="1.8" vector-effect="non-scaling-stroke"/>`);
    }
    for(let i=0;i<count;i++){const a=sample.start+i*sample.bucket_seconds;const label=[hour(a)+'–'+hour(a+sample.bucket_seconds),...rows.map(r=>r.name+' · '+r.requests[i]+' envios · '+elapsed(r.seconds[i]))].join('\n');hits.push(`<rect data-bucket="${i}" x="${i*480/count}" y="0" width="${480/count}" height="72" fill="transparent"><title>${esc(label)}</title></rect>`);}
    target.innerHTML=`<div class="activity-y"><span title="${number.format(left)}">${tick(left)}</span><span title="${number.format(left/2)}">${tick(left/2)}</span><span>0</span></div><svg role="img" aria-label="Envios por projeto (linha sólida) e minutos em execução (pontilhada), escalas independentes" viewBox="0 0 480 72" preserveAspectRatio="none"><path class="activity-grid" d="M0 5H480 M0 36H480 M0 67H480" vector-effect="non-scaling-stroke"/>${traces.join('')}${hits.join('')}</svg><div class="activity-y right-axis"><span title="${number.format(right)} min">${tick(right)}m</span><span title="${number.format(right/2)} min">${tick(right/2)}m</span><span>0</span></div><div class="activity-x"><span>${hour(sample.start)}</span><span>${hour((sample.start+sample.end)/2)}</span><span>${hour(sample.end)}</span></div>`;
  }
  const shortDisplay = matchMedia(
    "(min-width: 720px) and (max-height: 760px) and (min-aspect-ratio: 6/5)",
  );
  shortDisplay.addEventListener("change", render);
  const mediumDisplay=matchMedia("(min-width: 720px) and (min-height: 761px) and (max-height: 900px) and (min-aspect-ratio: 6/5)");
  mediumDisplay.addEventListener("change",render);
  // On the Deck the flow instruments otherwise have no independent space.
  const compactFlow = matchMedia("(min-width:720px) and (max-height:900px) and (min-aspect-ratio:6/5)");
  const flowToggle = byId("flow-toggle"), flow = byId("flow-console"), plot = byId("request-plot"), flowPeriod = byId("flow-period");
  function inspectFlow() {
    if (durableFlow) inspectBucket(durableFlow.queue.finished.length - 1, durableFlow);
  }
  flow.addEventListener("click", event => {
    const svg = event.target.closest(".flow-card svg");
    if (!svg || !durableFlow || !plot.hidden) return;
    const box = svg.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width * 120 - 2) / 116;
    inspectBucket(Math.round(Math.max(0, Math.min(1, x)) * (durableFlow.queue.finished.length - 1)), durableFlow);
  });
  function showFlow(enabled) {
    flowToggle.setAttribute("aria-pressed", String(enabled));
    flowToggle.textContent = enabled ? "Ritmo" : "Fluxo";
    flowToggle.setAttribute("aria-label", enabled ? "Mostrar ritmo por projeto" : "Mostrar fluxo global da estação");
    byId("requests-title").textContent = enabled ? "Fluxo da estação" : "Ritmo por projeto";
    inspect.disabled = enabled ? !durableFlow : !plot.querySelector("svg");
    if (enabled) inspect.setAttribute("aria-label", "Consultar fluxo por intervalo");
    else inspect.setAttribute("aria-label", "Consultar intervalos por projeto");
    plot.hidden = enabled;
    for (const el of document.querySelectorAll(".combined-figure .chart-key, .combined-figure .activity-unit")) el.hidden = enabled;
    (enabled ? plot.parentElement : document.querySelector(".command-deck")).append(flow);
    if (enabled) flowToggle.before(flowPeriod);
    else flow.querySelector(".flow-heading").append(flowPeriod);
  }
  flowToggle.addEventListener("click", () => showFlow(flowToggle.getAttribute("aria-pressed") !== "true"));
  compactFlow.addEventListener("change", () => { if (!compactFlow.matches) showFlow(false); });
  showFlow(false);
  let order = "count";
  const choices = document.querySelectorAll("[data-order]");
  for (const button of choices)
    button.onclick = () => {
      order = button.dataset.order;
      for (const item of choices) {
        if (item === button)
          item.parentElement.setAttribute("aria-sort", "descending");
        else item.parentElement.removeAttribute("aria-sort");
      }
      pages.delete("activity-totals");
      render();
    };
  let highlight;
  function trace(name) {
    highlight=name;
    for (const button of totals.querySelectorAll("button"))
      button.setAttribute("aria-pressed", String(button.dataset.project===name));
    for (const button of document.querySelectorAll(".chart-key button")) {
      const metric = button.dataset.peak;
      const values = sample?.projects.find(p=>p.name===name)?.[metric];
      const peak = values && Math.max(...values);
      button.disabled = !peak || !openBucket;
      button.title = button.disabled ? "Destaque um projeto para consultar o pico" :
        "Pico de "+name+" · "+(metric==="seconds"?elapsed(peak):peak+" envios");
      button.onclick = button.disabled ? null : () => openBucket(values.lastIndexOf(peak));
    }
    for (const line of plot.querySelectorAll("polyline")) {
      line.classList.toggle("dim", !!name && line.dataset.project!==name);
      line.classList.toggle("lit", line.dataset.project===name);
    }
  }
  function pickTrace(event) {
    const button = event.target.closest("tr")?.querySelector("button[data-project]:enabled");
    if (!button) return;
    const name = button.dataset.project;
    if (plot.hidden) showFlow(false);
    if (dialog.open) {
      dialog.close();
      highlight = name === highlight ? null : name;
      render(name);
    } else trace(name === highlight ? null : name);
  }
  totals.addEventListener("click", pickTrace);
  byId("interval-rows").addEventListener("click", pickTrace);
  const legendPage = pager("legend-pages", render);
  function render(reveal) {
    if (!sample) return;
    const selected = byId("filter").value;
    const rows = sample.projects
      .filter((row) => !selected || row.name === selected)
      .map((row) => ({
        ...row,
        count: sum(row.requests),
        runtime: sum(row.seconds),
      }))
      .sort(
        (a, b) =>
          b[order] - a[order] ||
          b.count - a.count ||
          b.runtime - a.runtime ||
          a.name.localeCompare(b.name),
      );
    const size = shortDisplay.matches ? 2 : mediumDisplay.matches ? 3 : 4;
    const index = rows.findIndex(row => row.name === reveal);
    if (index >= 0) pages.set(totals.id, Math.floor(index / size));
    const focused=totals.contains(document.activeElement) && document.activeElement.dataset.project;
    totals.innerHTML =
      legendPage(rows, size, totals.id)
        .map(
          (row) => `<tr>
      <th scope="row" title="${esc(row.name)}">${traceButton(row)}</th>
      <td title="${number.format(row.count)}">${tick(row.count)}</td><td title="${esc(elapsed(row.runtime))}">${esc(elapsed(row.runtime))}</td></tr>`,
        )
        .join("") || '<tr><td colspan="3">Nenhum projeto cadastrado.</td></tr>';
    const interval = sample.bucket_seconds / 60;
    document.querySelector('.activity-unit').textContent='por '+interval+' min';
    plotCombined(plot,rows);
    const buttons=[...totals.querySelectorAll("button:enabled")];
    trace(buttons.some(b=>b.dataset.project===highlight) ? highlight : null);
    if (focused) buttons.find(b=>b.dataset.project===focused)?.focus({preventScroll:true});
  }
  async function refresh() {
    if (document.hidden) return;
    clearTimeout(chartUpdate);
    chartUpdate = null;
    clearTimeout(timer);
    suspended = false;
    if (pending) { rerun = true; return; }
    pending = true;
    const requestedPeriod = period.value;
    // Keep one request in flight rather than repeatedly aborting a routed WebKit fetch.
    try {
      const response = await fetch("/api/activity?hours=" + requestedPeriod, {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (suspended || document.hidden || requestedPeriod !== period.value) return;
      sample = result;
      updateDurableFlow(result);
      let inksChanged = false;
      for (const row of result.projects) {
        const ink = projectInk(row.color);
        if (projectColors.get(row.name) !== ink) inksChanged = true;
        projectColors.set(row.name, ink);
      }
      if (inksChanged) document.dispatchEvent(new Event("station-colors"));
      render();
      status.hidden = true;
    } catch {
      if (suspended || document.hidden || requestedPeriod !== period.value) return;
      updateDurableFlow(null, true);
      status.textContent = sample
        ? "Sem conexão · dados de " + hour(sample.end)
        : "Atividade indisponível. Tentando novamente…";
      status.hidden = false;
    } finally {
      pending = false;
      const again = rerun;
      rerun = false;
      if (!suspended && !document.hidden) {
        if (again) queueMicrotask(refresh);
        else timer = setTimeout(refresh, 60000);
      }
    }
  }
  period.onchange = () => {
    sample = null;
    trace(null);
    inspect.disabled = true;
    updateDurableFlow(null);
    byId("legend-pages").hidden = true;
    pages.delete("activity-totals");
    for (const id of ["activity-totals", "request-plot"])
      byId(id).replaceChildren();
    document
      .querySelectorAll(".activity-unit")
      .forEach((el) => (el.textContent = ""));
    status.textContent = "Carregando atividade…";
    status.hidden = false;
    refresh();
  };
  let chartUpdate;
  document.addEventListener("station-change", () => {
    if (!chartUpdate && !document.hidden)
      chartUpdate = setTimeout(() => {
        chartUpdate = null;
        refresh();
      }, 1200);
  });
  byId("filter").addEventListener("change", render);
  document.addEventListener("station-filter", render);
  document.addEventListener("station-ink",render);
  function suspend() {
    clearTimeout(timer);
    clearTimeout(chartUpdate);
    chartUpdate = null;
    suspended = true;
    rerun = false;
  }
  window.addEventListener("pagehide", suspend);
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) suspend();
    else refresh();
  });
  refresh();
})();
