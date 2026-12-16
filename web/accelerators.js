'use strict';
const $=id=>document.getElementById(id);
const states={uploading:'Enviando',waiting:'Aguardando',running:'Executando',returning:'Retornando',passed:'Concluído no Deck',failed:'Falhou',cancelled:'Cancelado',timeout:'Tempo excedido',interrupted:'Interrompido'};
const names={vulkan:'Vulkan · GPU',vaapi:'VA-API · VCN'};
const pct=v=>Number.isFinite(v)?`${v}%`:'—';
const sec=v=>!Number.isFinite(v)?'—':v<10?`${v.toFixed(2)} s`:v<60?`${Math.round(v)} s`:`${(v/60).toFixed(1)} min`;
const bytes=v=>!Number.isFinite(v)?'—':v<1024?`${v} B`:v<1048576?`${(v/1024).toFixed(1)} KiB`:`${(v/1048576).toFixed(2)} MiB`;
const effectsKey = "deck-runner:effects:v1";
function syncEffects() {
  try {
    document.documentElement.dataset.effects = localStorage.getItem(effectsKey) || "arcade";
  } catch {
    document.documentElement.dataset.effects = "arcade";
  }
}
syncEffects();
window.addEventListener("storage", event => {
  if (!event.key || event.key === effectsKey) syncEffects();
});
function meter(id, value) {
  $(id).textContent = pct(value);
  const bar = $(id + "-bar");
  const known = Number.isFinite(value);
  bar.dataset.known = String(known);
  bar.style.setProperty("--level", known ? value / 100 : 0);
}
function elt(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
const workloadNames={whisper:'Transcrição',whisper_alignment:'Alinhamento de letras',video_h264:'Codificação H.264'};
let currentTab='active', tabChosen=false, selectedReceipt=null, latest=null;
const workload=r=>workloadNames[r.workload]||r.workload;
const activeState=r=>(states[r.state]||r.state)+(r.state==='waiting'&&r.waiting_reason==='shared_memory'?' · memória':'');
function chooseTab(which,manual=false){
  currentTab=which;if(manual)tabChosen=true;
  for(const key of ['active','recent']){const tab=$('tab-'+key),on=key===which;tab.setAttribute('aria-selected',String(on));tab.tabIndex=on?0:-1;$(key+'-panel').hidden=!on;}
  if(selectedReceipt){const selected=(latest?.[which]||[]).some(r=>(r.id||`${which}-${r.workload}`)===selectedReceipt);if(!selected){selectedReceipt=null;renderDetail();}}
}
function rows(id,items,now,recent){
  const body=$(id), focused=document.activeElement;
  const old=new Map([...body.rows].map(row=>[row.dataset.key,row]));
  if (!items.length) {
    if (body.querySelector(".empty-row")) return;
    const tr=elt("tr",undefined,"empty-row");
    const td=elt("td",recent?"Nenhum recibo neste período.":"Nenhuma tarefa acelerada registrada.","muted");
    td.colSpan=5;
    tr.append(td);
    body.replaceChildren(tr);
    return;
  }
  const set=(node,text)=>{if(node.textContent!==text) node.textContent=text;};
  items.forEach((r,index)=>{
    const key=r.id || id+"-"+index;
    let row=old.get(key);
    if (!row) {
      row=elt("tr");
      row.dataset.key=key;
      for (const label of ["Motor","","Estado","Tempo","Dados"]) {
        const cell=elt("td");
        if (label) cell.dataset.label=label;
        row.append(cell);
      }
      const button=elt("button",undefined,"receipt-link");
      button.type="button";
      button.setAttribute("aria-haspopup","dialog");
      row.cells[1].append(button);
    }
    old.delete(key);
    const [engine,task,state,elapsed,size]=row.cells;
    const button=task.firstElementChild;
    button.dataset.receipt=r.id||id+"-"+r.workload;
    button.title=r.workload;
    button.setAttribute("aria-label","Ver etapas de "+workload(r));
    set(button,workload(r));
    set(engine,names[r.engine]||r.engine);
    state.className=r.state;
    set(state,activeState(r));
    set(elapsed,sec((r.finished||now)-r.created));
    set(size,recent?bytes(r.input_bytes)+" / "+bytes(r.output_bytes):bytes(r.input_bytes));
    if (row!==body.rows[index]) body.insertBefore(row,body.rows[index]||null);
  });
  for(const row of old.values()) row.remove();
  if (body.contains(focused) && focused!==document.activeElement) focused.focus({preventScroll:true});
}
function phaseDuration(start,end,now,ongoing){return Number.isFinite(start)&&Number.isFinite(end??(ongoing?now:null))?Math.max(0,(end??now)-start):null;}
function renderDetail(){
  const box=$('receipt-detail');const r=(latest?.[currentTab]||[]).find(x=>(x.id||`${currentTab}-${x.workload}`)===selectedReceipt);
  for(const button of document.querySelectorAll('.receipt-link'))button.setAttribute('aria-expanded',String(button.dataset.receipt===selectedReceipt));
  if(!r) { box.close(); return; }
  const items = latest[currentTab], index = items.indexOf(r);
  $('receipt-number').textContent = (index+1)+' / '+items.length;
  for (const step of [-1,1]) {
    const button = $(step === -1 ? 'prior-receipt' : 'next-receipt');
    const next = items[index + step];
    button.setAttribute('aria-disabled',String(!next));
    button.onclick = () => {
      if (!next) return;
      selectedReceipt = next.id || currentTab+'-'+next.workload;
      renderDetail();
    };
  }
  $('detail-title').textContent=workload(r)+' · '+(names[r.engine]||r.engine);
  const now=latest.observed_at,phases=[['Envio',phaseDuration(r.created,r.waiting_at,now,r.state==='uploading')],['Espera',phaseDuration(r.waiting_at,r.started??r.finished,now,r.state==='waiting')],['Execução',phaseDuration(r.started,r.returning_at??r.finished,now,r.state==='running')],['Retorno',phaseDuration(r.returning_at,r.finished,now,r.state==='returning')]];
  const target=$('detail-phases');target.replaceChildren();
  const longest = Math.max(...phases.map(([,value]) => value ?? 0));
  for (const [title,value] of phases) {
    const item = elt('div');
    item.append(elt('small',title),elt('b',sec(value)));
    if (value !== null && longest > 0) {
      const bar = elt('progress');
      bar.setAttribute('aria-hidden','true');
      bar.max = longest;
      bar.value = value;
      item.append(bar);
    }
    target.append(item);
  }
  $('detail-info').dataset.state = r.state;
  const info = `${activeState(r)} · ${bytes(r.input_bytes)} enviados${Number.isFinite(r.output_bytes)?' · '+bytes(r.output_bytes)+' retornados':''}`;
  if ($("detail-info").textContent !== info) $("detail-info").textContent = info;
}
for(const key of ['active','recent']){$('tab-'+key).addEventListener('click',()=>chooseTab(key,true));$('tab-'+key).addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const next=e.key==='Home'?'active':e.key==='End'?'recent':key==='active'?'recent':'active';chooseTab(next,true);$('tab-'+next).focus();}});}
$('active').addEventListener('click',selectReceipt);$('recent').addEventListener('click',selectReceipt);
const detail = $('receipt-detail');
function selectReceipt(event) {
  const button = event.target.closest('tr')?.querySelector('.receipt-link');
  if (!button) return;
  selectedReceipt = button.dataset.receipt;
  tabChosen = true;
  renderDetail();
  detail.showModal();
}
$('close-detail').onclick=()=>detail.close();
detail.onclose=()=>{
  const id=selectedReceipt;
  selectedReceipt=null;
  renderDetail();
  const source=[...$(currentTab).querySelectorAll('.receipt-link')].find(b=>b.dataset.receipt===id);
  (source || $('tab-'+currentTab)).focus();
};
function renderSensors(hardware){meter('cpu',hardware.cpu_percent);meter('gpu',hardware.gpu_percent);meter('vcn',hardware.vcn_percent);const runner=hardware.runner; $('queue').textContent=runner?`${runner.running} executando · ${runner.queued} aguardando`:'Fila indisponível';$('gpu-extra').textContent=[Number.isFinite(hardware.gpu_temperature_c)?`${hardware.gpu_temperature_c} °C`:null,Number.isFinite(hardware.gpu_clock_mhz)?`${hardware.gpu_clock_mhz} MHz`:null,Number.isFinite(hardware.amd_slow_ppt_w)?`${hardware.amd_slow_ppt_w} W PPT`:null].filter(Boolean).join(' · ')||'Sensores indisponíveis';}
let engineScope="", unfiltered=null;
function render(data){
  unfiltered=data;
  if (!data.engines.some(e=>e.engine===engineScope)) engineScope="";
  renderEngines(data);
  renderReceipts();
}
function renderReceipts(){
  for(const card of $("engines").children)
    card.querySelector("button").setAttribute("aria-pressed",String(card.dataset.engine===engineScope));
  const match=r=>r.engine===engineScope;
  const data=engineScope ? {...unfiltered,active:unfiltered.active.filter(match),
    recent:unfiltered.recent.filter(match)} : unfiltered;
  latest=data;
  if (detail.open && currentTab==='active' && selectedReceipt &&
      !data.active.some(r=>r.id===selectedReceipt) && data.recent.some(r=>r.id===selectedReceipt))
    chooseTab('recent');
  $('active-count').textContent=data.active.length;
  $('recent-count').textContent=data.recent.length;
  if(!tabChosen) chooseTab(data.active.length?'active':'recent');
  rows('active',data.active,data.observed_at,false);
  rows('recent',data.recent,data.observed_at,true);
  renderDetail();
}

let engineWindow;
function renderEngines({engines, start, bucket_seconds:width}) {
  const panel = $('engines');
  const focused = document.activeElement.closest('#engines article')?.dataset.engine;
  // Each column represents a position in a rolling window. Never animate
  // between unrelated windows or resume a transition across a missing read.
  const continuous = engineWindow && engineWindow.width === width &&
    start >= engineWindow.start && start - engineWindow.start < width;
  engineWindow = {start, width};
  if (!continuous) panel.replaceChildren();
  engines.forEach((engine,index)=>{
    const {execution_seconds:values} = engine;
    let card = panel.children[index];
    if (!card || card.dataset.engine !== engine.engine ||
        card.querySelector('.history').childElementCount !== values.length) {
      const fresh = elt('article');
      fresh.dataset.engine = engine.engine;
      const stats = elt('div',undefined,'stats');
      for (const label of ['Ativos','Concluídos','Outros']) {
        const item = elt('div');
        item.append(elt('b'),elt('span',label));
        stats.append(item);
      }
      const chart = elt('div',undefined,'history');
      chart.setAttribute('role','img');
      for (const value of values) chart.append(elt('div',undefined,'bar'));
      const heading=elt("h2");
      const select=elt("button",names[engine.engine]||engine.engine);
      select.title="Filtrar recibos deste motor";
      select.onclick=()=>{
        engineScope=engineScope===engine.engine ? "" : engine.engine;
        renderReceipts();
      };
      heading.append(select);
      fresh.append(heading,stats,chart,
        elt('p',undefined,'muted'),elt('p',undefined,'muted'));
      if (card) card.replaceWith(fresh);
      else panel.append(fresh);
      card = fresh;
    }
    const sum = counts => Object.values(counts).reduce((a,b)=>a+b,0);
    const passed = engine.completed.passed || 0;
    const totals = [sum(engine.active),passed,sum(engine.completed)-passed];
    card.querySelectorAll('.stats b').forEach((node,i)=>{
      if (node.textContent !== String(totals[i])) node.textContent = totals[i];
    });
    const chart = card.querySelector('.history');
    const peak = Math.max(0,...values);
    chart.toggleAttribute('data-empty',peak === 0);
    chart.setAttribute('aria-label','Tempo por intervalo · pico de '+sec(peak));
    values.forEach((value,i)=>{
      const bar = chart.children[i];
      bar.style.setProperty('--level',value / Math.max(1,peak));
      bar.title = sec(value);
    });
    const [timing,volume] = card.querySelectorAll('p');
    timing.textContent = `Execução média ${sec(engine.mean_execution_seconds)} · espera média ${sec(engine.mean_queue_seconds)}`;
    volume.textContent = `Entrada ${bytes(engine.input_bytes)} · saída ${bytes(engine.output_bytes)}`;
  });
  while (panel.childElementCount > engines.length) panel.lastChild.remove();
  if (focused && !panel.contains(document.activeElement)) {
    const card = [...panel.children].find(el=>el.dataset.engine===focused);
    card?.querySelector("button").focus({preventScroll:true});
  }
}
// Peak and mean share an absolute scale. Unknown intervals stay invisible.
const scan=$('scan');
let selectedTime=null, timeline;
function inspectBucket(i){
  const {start,bucket_seconds}=timeline;
  selectedTime=i<0?null:start+i*bucket_seconds;
  scan.value=i;
  $('instant').textContent=i<0?'Janela inteira':new Date(selectedTime*1000).toLocaleString('pt-BR',{
    day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'
  });
  $('instant').setAttribute('aria-label', i<0 ? 'Janela inteira' : $('instant').textContent+' · Voltar à janela inteira');
  for (const step of [-1,1]) {
    const button = $(step < 0 ? 'sample-prev' : 'sample-next');
    const counts = timeline.sample_counts;
    let n = i<0 && step<0 ? counts.length-1 : i+step;
    while (counts[n] === 0) n += step;
    button.setAttribute('aria-disabled', String(!counts[n]));
    button.onclick = () => { if (counts[n]) inspectBucket(n); };
  }
  const readings=[];
  for(const card of $('hardware-history').children){
    card.querySelector('.selected')?.classList.remove('selected');
    const slot=card.querySelector('.history').children[i];
    slot?.classList.add('selected');
    const readout=card.querySelector('p');
    readout.textContent=slot?.dataset.reading||readout.dataset.summary;
    readings.push(card.firstChild.textContent+' '+readout.textContent);
  }
  scan.setAttribute('aria-valuetext',[$('instant').textContent,...readings].join(', '));
}
$('instant').onclick=()=>inspectBucket(-1);
scan.addEventListener('input',()=>inspectBucket(scan.valueAsNumber));
$('hardware-history').addEventListener('click',e=>{
  const slot=e.target.closest('.history-slot');
  if(slot){inspectBucket(+slot.dataset.index);scan.focus({preventScroll:true});}
});
function renderHistory(data){
  const index=selectedTime===null||timeline?.bucket_seconds!==data.bucket_seconds?
    -1:(selectedTime-data.start)/data.bucket_seconds;
  timeline=data;
  scan.max=data.sample_counts.length-1;
  scan.parentElement.hidden=!data.sample_counts.some(Boolean);
  const target=$('hardware-history');target.replaceChildren();
  $('sample-total').textContent=`${data.sample_counts.reduce((a,b)=>a+b,0)} amostras`;
  for(const [key,label,unit,color] of [['cpu_percent','CPU','%','cpu'],['gpu_percent','GPU Vulkan','%','gpu'],['vcn_percent','Motor VCN','%','vcn'],['queued','Fila aguardando','','queue']]){
    const series=data.series[key];const known=series.peak.filter(Number.isFinite);const ceiling=unit==='%'?100:Math.max(1,...known);
    if (unit === '%') {
      const marker = $(color+'-bar').nextElementSibling;
      const jump = $('peak-'+color);
      jump.hidden = marker.hidden = !known.length;
      if (known.length) {
        const peak = Math.max(...known);
        marker.style.left = peak+'%';
        jump.title='Ver pico de '+label+' · '+peak+'%';
        jump.setAttribute('aria-label',jump.title);
        jump.onclick=()=>{
          inspectBucket(series.peak.lastIndexOf(peak));
          scan.focus({preventScroll:true});
          scan.scrollIntoView({block:'nearest'});
        };
        marker.title = 'Pico observado na janela · '+peak+'%';
      }
    }
    const card=elt('article'),title=elt('h2',label),chart=elt('div',undefined,`history hardware-chart ${color}`);
    chart.setAttribute('role','img');chart.setAttribute('aria-label',`${label}, média e pico por intervalo`);
    for(let i=0;i<series.mean.length;i++){
      const slot=elt('div',undefined,'history-slot');
      slot.dataset.index=i;
      slot.dataset.reading='Sem amostra';
      if(Number.isFinite(series.peak[i])){
        slot.dataset.reading=`Média ${series.mean[i]}${unit} · Pico ${series.peak[i]}${unit}`;
        const peak=elt('div',undefined,'history-peak'),mean=elt('div',undefined,'history-mean');
        peak.style.height=`${100*series.peak[i]/ceiling}%`;mean.style.height=`${100*series.mean[i]/ceiling}%`;
        slot.title=`${new Date((data.start+i*data.bucket_seconds)*1000).toLocaleString('pt-BR')} · média ${series.mean[i]}${unit} · pico ${series.peak[i]}${unit} · ${series.count[i]} amostras`;
        slot.append(peak,mean);
      }else{slot.classList.add('unknown');slot.title='Sem amostra';}
      chart.append(slot);
    }
    const reading=elt('p',known.length?`Pico observado: ${Math.max(...known)}${unit}`:'Nenhuma leitura disponível','muted');
    reading.dataset.summary=reading.textContent;
    card.append(title,reading,chart);target.append(card);
  }
  inspectBucket(Number.isInteger(index)&&index>=0&&index<=+scan.max?index:-1);
}
async function read(path) {
  const res = await fetch('/api/' + path, {cache:'no-store', signal:AbortSignal.timeout(6000)});
  if (!res.ok) throw Error();
  return res.json();
}

let updating=false, pending=false;
async function update() {
  if (document.hidden) return;
  if (updating) { pending=true; return; }
  updating=true;
  const hours=$('hours').value, windowHours=$('hardware-hours').value;
  try {
    const [jobs, sensors, history] = await Promise.allSettled([
      read('accelerators?hours='+hours), read('telemetry'), read('hardware-history?hours='+windowHours)
    ]);
    if (document.hidden || hours!==$('hours').value || windowHours!==$('hardware-hours').value) return;
    if (history.value) renderHistory(history.value);
    else {
      clearScope();
      $('sample-total').textContent='Indisponível';
      $('hardware-history').replaceChildren(elt('p',
        'Sem histórico de sensores. A estação vai tentar novamente.', 'history-unavailable'));
    }
    const data=jobs.value;
    renderSensors({...data?.hardware,...sensors.value});
    if (data) render(data);
    else engineWindow = null;
    const warning=$('receipt-warning');
    warning.hidden=!!data;
    warning.textContent=data?'':latest?'Sem atualização desde · '+new Date(latest.observed_at*1000).toLocaleTimeString('pt-BR'):'Recibos indisponíveis';
    $('active-panel').classList.toggle('stale',!data);
    $('connection').textContent=!data ? warning.textContent :
      !sensors.value ? 'Sem telemetria · recibos atualizados' :
      'Ao vivo · '+new Date(data.observed_at*1000).toLocaleTimeString('pt-BR');
    $('connection').dataset.ok=String(!!data && !!sensors.value);
  } finally {
    updating=false;
    if (pending) { pending=false; update(); }
  }
}
$('hours').addEventListener('change',()=>{
  $('engines').replaceChildren();
  $('recent').replaceChildren();
  $('recent-count').textContent='—';
  if (latest) latest.recent=[];
  if (unfiltered) unfiltered.recent=[];
  selectedReceipt=null;
  renderDetail();
  $('connection').textContent='Consultando recibos…';
  update();
});
function clearScope() {
  for (const mark of document.querySelectorAll('.scale i, .peak-link')) mark.hidden = true;
  scan.parentElement.hidden=true;
  selectedTime=null;
}
$('hardware-hours').addEventListener('change',()=>{
  clearScope();
  $('hardware-history').replaceChildren();
  $('sample-total').textContent='Consultando…';
  update();
});
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) engineWindow = null;
  else update();
});
update();
setInterval(update,4000);

const stationLink = document.querySelector('.nav-link');
const params = new URLSearchParams(location.search);
const home = new URL('/', location.origin);
for (const key of ['screen', 'station', 'project'])
  if (params.has(key)) home.searchParams.set(key, params.get(key));
stationLink.setAttribute('href', home.pathname + home.search);
if (params.get('station') === '1') {
  connectPad(() => {
    if (detail.open) detail.close();
    else stationLink.click();
  });
}
