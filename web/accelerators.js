'use strict';
const $=id=>document.getElementById(id);
const states={uploading:'Enviando',waiting:'Aguardando',running:'Executando',returning:'Retornando',passed:'Concluído no Deck',failed:'Falhou',cancelled:'Cancelado',timeout:'Tempo excedido',interrupted:'Interrompido'};
const names={vulkan:'Vulkan · GPU',vaapi:'VA-API · VCN'};
const pct=v=>Number.isFinite(v)?`${v}%`:'—';
const sec=v=>!Number.isFinite(v)?'—':v<10?`${v.toFixed(2)} s`:v<60?`${Math.round(v)} s`:`${(v/60).toFixed(1)} min`;
const bytes=v=>!Number.isFinite(v)?'—':v<1024?`${v} B`:v<1048576?`${(v/1024).toFixed(1)} KiB`:`${(v/1048576).toFixed(2)} MiB`;
function meter(id,v){$(id).textContent=pct(v);const bar=$(id+'-bar');if(Number.isFinite(v)){bar.value=v;bar.dataset.known='true';}else{bar.value=0;bar.dataset.known='false';}}
function elt(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function rows(id,items,now,recent){const body=$(id);body.replaceChildren();if(!items.length){const tr=elt('tr'),td=elt('td',recent?'Nenhum recibo neste período.':'Nenhuma tarefa acelerada registrada.','muted');td.colSpan=5;tr.append(td);body.append(tr);return;}for(const r of items){const tr=elt('tr');tr.append(elt('td',names[r.engine]||r.engine),elt('td',r.workload),elt('td',(states[r.state]||r.state)+(r.state==='waiting'&&r.waiting_reason==='shared_memory'?' · memória':'') ,r.state),elt('td',sec((r.finished||now)-r.created)),elt('td',recent?`${bytes(r.input_bytes)} / ${bytes(r.output_bytes)}`:bytes(r.input_bytes)));body.append(tr);}}
function render(data,hardware){meter('cpu',hardware.cpu_percent);meter('gpu',hardware.gpu_percent);meter('vcn',hardware.vcn_percent);const runner=hardware.runner; $('queue').textContent=runner?`${runner.running} executando · ${runner.queued} aguardando`:'Fila indisponível';$('gpu-extra').textContent=[Number.isFinite(hardware.gpu_temperature_c)?`${hardware.gpu_temperature_c} °C`:null,Number.isFinite(hardware.gpu_clock_mhz)?`${hardware.gpu_clock_mhz} MHz`:null,Number.isFinite(hardware.amd_slow_ppt_w)?`${hardware.amd_slow_ppt_w} W PPT`:null].filter(Boolean).join(' · ')||'Sensores indisponíveis';$('active-count').textContent=data.active.length;rows('active',data.active,data.observed_at,false);rows('recent',data.recent,data.observed_at,true);const engines=$('engines');engines.replaceChildren();for(const e of data.engines){const card=elt('article'),h=elt('h2',names[e.engine]||e.engine),stats=elt('div',undefined,'stats');const completed=e.completed.passed||0;const failures=Object.entries(e.completed).filter(([s])=>s!=='passed').reduce((a,[,n])=>a+n,0);const active=Object.values(e.active).reduce((a,n)=>a+n,0);for(const [v,label] of [[active,'Ativos'],[completed,'Concluídos'],[failures,'Não concluídos']]){const s=elt('div',undefined);s.append(elt('b',v),elt('span',label));stats.append(s);}const chart=elt('div',undefined,'history');chart.setAttribute('role','img');chart.setAttribute('aria-label','Histórico de segundos de execução por intervalo');const max=Math.max(1,...e.execution_seconds);for(const v of e.execution_seconds){const bar=elt('div',undefined,'bar');bar.style.height=`${v===0?0:Math.max(2,100*v/max)}%`;bar.title=sec(v);chart.append(bar);}card.append(h,stats,chart,elt('p',`Execução média ${sec(e.mean_execution_seconds)} · espera média ${sec(e.mean_queue_seconds)}`,'muted'),elt('p',`Entrada ${bytes(e.input_bytes)} · saída ${bytes(e.output_bytes)}`,'muted'));engines.append(card);}}
// Peak and mean share an absolute scale. Unknown intervals stay invisible.
function renderHistory(data){
  const target=$('hardware-history');target.replaceChildren();
  $('sample-total').textContent=`${data.sample_counts.reduce((a,b)=>a+b,0)} amostras`;
  for(const [key,label,unit,color] of [['cpu_percent','CPU','%','cpu'],['gpu_percent','GPU Vulkan','%','gpu'],['vcn_percent','Motor VCN','%','vcn'],['queued','Fila aguardando',' jobs','queue']]){
    const series=data.series[key];const known=series.peak.filter(Number.isFinite);const ceiling=unit==='%'?100:Math.max(1,...known);
    const card=elt('article'),title=elt('h2',label),chart=elt('div',undefined,`history hardware-chart ${color}`);
    chart.setAttribute('role','img');chart.setAttribute('aria-label',`${label}, média e pico por intervalo`);
    for(let i=0;i<series.mean.length;i++){
      const slot=elt('div',undefined,'history-slot');
      if(Number.isFinite(series.peak[i])){
        const peak=elt('div',undefined,'history-peak'),mean=elt('div',undefined,'history-mean');
        peak.style.height=`${100*series.peak[i]/ceiling}%`;mean.style.height=`${100*series.mean[i]/ceiling}%`;
        slot.title=`${new Date((data.start+i*data.bucket_seconds)*1000).toLocaleString('pt-BR')} · média ${series.mean[i]}${unit} · pico ${series.peak[i]}${unit} · ${series.count[i]} amostras`;
        slot.append(peak,mean);
      }else{slot.classList.add('unknown');slot.title='Sem amostra';}
      chart.append(slot);
    }
    card.append(title,elt('p',known.length?`Pico observado: ${Math.max(...known)}${unit}`:'Nenhuma leitura disponível','muted'),chart,elt('p','Média (forte) · Pico (suave)','hint'));target.append(card);
  }
}
let updating=false,pending=false;async function update(){if(updating){pending=true;return;}updating=true;try{const [a,t]=await Promise.all([fetch('/api/accelerators?hours='+$('hours').value,{cache:'no-store'}),fetch('/api/telemetry',{cache:'no-store'})]);if(!a.ok||!t.ok)throw Error('telemetria indisponível');const data=await a.json(),hardware=await t.json();render(data,{...data.hardware,...hardware});try{const h=await fetch('/api/hardware-history?hours='+$('hardware-hours').value,{cache:'no-store'});if(h.ok)renderHistory(await h.json());else $('sample-total').textContent='Indisponível';}catch(e){$('sample-total').textContent='Indisponível';}$('connection').textContent='Ao vivo · '+new Date(data.observed_at*1000).toLocaleTimeString('pt-BR');$('connection').dataset.ok='true';}catch(e){$('connection').textContent='Sem conexão · última leitura pode estar desatualizada';$('connection').dataset.ok='false';}finally{updating=false;if(pending){pending=false;update();}}}
$('hours').addEventListener('change',update);$('hardware-hours').addEventListener('change',update);update();setInterval(update,4000);
