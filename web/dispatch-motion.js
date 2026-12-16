/* State-driven sprite transitions. No effects are synthesized from polling
 * frequency, viewport changes, filtering, or a first/reconnected snapshot. */
(function () {
  const terminal = new Set(["passed", "failed", "cancelled", "interrupted", "timeout", "disk_limit", "output_limit"]);
  function plan(previous, incoming) {
    if (!previous || !incoming || previous.instance !== incoming.instance) return [];
    const before = new Map(previous.jobs.map(j => [j.id, j.state]));
    return incoming.jobs.flatMap(job => {
      const from = before.get(job.id);
      if (from === "queued" && job.state === "running") return [{id:job.id,kind:"admit",state:job.state}];
      if (from === "running" && terminal.has(job.state) && Number.isFinite(job.finished)) return [{id:job.id,kind:"finish",state:job.state}];
      return [];
    });
  }
  const permitted = () => !document.hidden &&
    document.documentElement.dataset.effects === "arcade" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches &&
    !document.querySelector("dialog[open]");
  function prepare(previous, incoming, display, noticeOrder) {
    if (!display || !permitted()) return null;
    if (!previous?.alive || !incoming?.alive || previous.instance !== incoming.instance) {
      stop();
      return null;
    }
    const changes = plan(previous, incoming);
    if (!changes.length) return {moves:[],transfers:new Set()};
    // A short job can finish before its carriage has reached the running rail.
    const underway = new Map([...document.querySelectorAll(".dispatch-ghost")].map(node =>
      [node.dataset.cargo, node.getBoundingClientRect()]));
    if (underway.size) stopCargo();
    const cells = new Map([...document.querySelectorAll("#running-packs [data-package],#waiting-packs [data-package]")].map(e => [e.dataset.package,e]));
    // Give the same result priority as the operator before capping a batch.
    const jobs=new Map(incoming.jobs.map(job=>[job.id,job]));
    changes.sort((a,b)=>noticeOrder(jobs.get(a.id),jobs.get(b.id)));
    const moves = changes.flatMap(move => {
      const node=cells.get(move.id);
      if (!node) return [];
      const rect=underway.get(move.id) || node.getBoundingClientRect();
      return rect?.width && rect.height ? [{...move,rect,ghost:move.kind === "finish" ? node.cloneNode(true) : null}] : [];
    }).slice(0,3);
    return {moves,transfers:new Set(moves.filter(m=>m.kind==="admit").map(m=>m.id))};
  }
  function stop(){
    window.porter?.stop();
    stopCargo();
  }
  function stopCargo(){
    for(const ghost of document.querySelectorAll(".dispatch-ghost")){
      ghost.getAnimations({subtree:true}).forEach(a=>a.cancel());ghost.remove();
    }
    for (const rail of document.querySelectorAll(".task-rail"))
      for (const animation of rail.getAnimations({subtree:true}))
        if (["dispatch-index","dispatch-lamp"].includes(animation.id)) animation.cancel();
    // WebKit can defer cancel events until the next frame. Release the lane now.
    for (const part of document.querySelectorAll(".task-rail .feed-gear, .task-rail .queue-chain")) part.remove();
    for (const node of document.querySelectorAll("#pet-console .pet-speech, #pet-console .pet-portrait"))
      for (const animation of node.getAnimations())
        if (["pet-speech", "pet-gesture"].includes(animation.id)) animation.cancel();
    for(const target of document.querySelectorAll("[data-dispatch-touched]")){
      target.getAnimations().filter(a=>a.id==="dispatch-settle").forEach(a=>a.cancel());
      delete target.dataset.dispatchTouched;
    }
  }
  const stagger = 85, crossing = 850;
  // The jaws and carriage share contact times, including delayed transfers.
  const gripAt = .08, releaseAt = 1-gripAt;

  // The queue may advance once the last clamp has lifted its parcel clear.
  function indexRail(rail, previous, running, scene) {
    if (!permitted()) return;
    const lastLift = scene.moves.findLastIndex(move => move.kind === "admit");
    const delay = running || lastLift < 0 ? 0 : lastLift * stagger + Math.round(crossing * .30);
    const timing = {id:"dispatch-index", duration:480, delay, fill:"backwards"};
    for (const cell of rail.querySelectorAll("[data-package]")) {
      const id = cell.dataset.package;
      const old = previous.get(id);
      if (!old) {
        if (!scene.transfers.has(id)) {
          cell.animate([
            {opacity:0, transform:"translate(14px,-2px)", easing:"ease-out"},
            {opacity:1, transform:"translate(-1px,1px)", offset:.65, easing:"ease-in-out"},
            {opacity:1, transform:"none"}
          ], timing);
        }
        continue;
      }
      const dx = old.left - cell.getBoundingClientRect().left;
      if (Math.abs(dx) <= 1) continue;

      // One path for the parcel, chain and pinion. Limit recoil even when
      // several stations clear together, so adjacent parcels stay separate.
      const recoil = Math.sign(dx) * Math.min(2, Math.abs(dx) * .05);
      const path = transform => [
        {transform:transform(dx), easing:"cubic-bezier(.35,0,.24,1)"},
        {transform:transform(-recoil), offset:.72, easing:"ease-in-out"},
        {transform:transform(0)}
      ];
      const frames = path(x => `translateX(${x}px)`);
      cell.animate(frames, timing);
      if (running || dx < 0 || rail.querySelector(".queue-chain")) continue;
      const chain = document.createElement("span"), gear = document.createElement("i");
      chain.className = "queue-chain";
      gear.className = "feed-gear";
      chain.style.left = gear.style.left = cell.offsetLeft + "px";
      rail.append(chain, gear);
      const radius = gear.offsetWidth / 2;
      if (radius) gear.animate(path(x => `rotate(${(x - dx) / radius}rad)`), {...timing, fill:"both"});
      const step = chain.animate(frames, timing);
      step.onfinish = step.oncancel = () => { chain.remove(); gear.remove(); };
    }
  }
  function play(scene){
    if(!scene?.moves.length||!permitted())return;
    const moving = document.getElementById("dispatch-effects");
    if(!moving)return;
    const remaining = Math.max(0, 3 - moving.childElementCount);
    let stamped = false;
    for(const [index,move] of scene.moves.slice(0, remaining).entries()){
      const selector=move.kind==="admit"?"#running-packs [data-package]":"#trend [data-result-id]";
      const target=[...document.querySelectorAll(selector)].find(e=>(e.dataset.package||e.dataset.resultId)===move.id);
      if(!target)continue;
      const b=target.getBoundingClientRect(),a=move.rect;
      if(!b.width||!b.height)continue;
      // The clamp picks up a numbered running package, not its old queue rank.
      const ghost = move.kind === "admit" ? target.cloneNode(true) : move.ghost;
      const dx=b.left+b.width/2-a.left-a.width/2,dy=b.top+b.height/2-a.top-a.height/2;
      ghost.classList.add("dispatch-ghost");ghost.dataset.cargo=move.id;ghost.dataset.transfer=move.kind;ghost.dataset.result=move.state;
      delete ghost.dataset.package;ghost.removeAttribute("title");ghost.setAttribute("aria-hidden","true");
      Object.assign(ghost.style,{left:a.left+"px",top:a.top+"px",width:a.width+"px",height:a.height+"px"});
      moving.append(ghost);
      const admit = move.kind === "admit";
      if (!index) window.porter?.visit(move);
      // A simultaneous batch has room for only one enlarged seal.
      const stamp = !admit && !stamped && document.body.dataset.pixelArt === 'ready';
      const delay = index * stagger, duration = admit ? crossing : stamp ? 1420 : 950;
      if (admit) {
        const clamp = document.createElement('i');
        clamp.className = 'receiving-clamp';
        ghost.append(clamp);
        clamp.animate([{transform:'scaleX(1.45)'},{transform:'none',offset:gripAt},
          {transform:'none',offset:releaseAt},{transform:'scaleX(1.45)'}],{duration,delay,fill:'both',id:'dispatch-grip'});
      } else if (stamp) {
        stamped = true;
        const plate = document.createElement('i'), seal = document.createElement('b');
        plate.className = 'result-plate';
        const ram=document.createElement("span");
        ram.className="stamp-ram";
        const symbol=ghost.querySelector(".packet-project svg");
        if (symbol) plate.append(symbol.cloneNode(true));
        const strike=document.createElement("span");
        strike.className="stamp-strike";
        plate.append(ram,seal,strike);
        ghost.append(plate);
        plate.animate([{transform:'scale(.2)',opacity:0},{transform:'none',opacity:1,offset:.24},
          {transform:'none',opacity:1,offset:.7},{transform:'scale(.2)',opacity:0}],
          {duration,delay,fill:'both',id:'dispatch-plate'});
        // Contact and imprint share the same instant, even for staggered arrivals.
        ram.animate([
          {transform:"translateY(-16px)",opacity:0},
          {transform:"translateY(-12px)",opacity:1,offset:.2},
          {transform:"none",opacity:1,offset:.4},
          {transform:"none",opacity:1,offset:.53},
          {transform:"translateY(-16px)",opacity:0}
        ],{duration:400,delay:delay+350,fill:"both",id:"dispatch-press"});
        const contact = delay+510;
        strike.animate([
          {transform:"scaleX(.55)",opacity:0},
          {transform:"scaleX(1)",opacity:1,offset:.26},
          {transform:"scaleX(1.4) translateY(5px)",opacity:0}
        ],{duration:210,delay:contact,fill:"both",id:"dispatch-impact"});
        seal.animate([{transform:"scale(.65)",opacity:0},{transform:"scale(1.14)",opacity:1,offset:.55},{transform:"none",opacity:1}],
          {duration:150,delay:contact,fill:"both",id:"dispatch-seal"});
      }
      // Lift clear of the rollers, traverse, then lower onto the receiving bed.
      const lift = Math.round(a.height * .13);
      // Keep the press and all traveling boxes inside the rail. The paired
      // receipt lights up at contact, without flying across live row text.
      const rail = document.getElementById("running-packs");
      const bed = rail.getBoundingClientRect();
      const exit = bed.right - a.left - a.width/2 - 34;
      const level = bed.top + bed.height/2 - a.top - a.height/2;
      if (!index) {
        const ink = ghost.style.getPropertyValue("--pack-ink");
        const lamp = rail.animate([
          {boxShadow:"inset 0 -3px transparent"},
          {boxShadow:"inset 0 -3px "+ink,offset:.34},
          {boxShadow:"inset 0 -3px transparent"}
        ],{duration:580,delay:admit ? 560 : 330,id:"dispatch-lamp"});
        lamp.onfinish = () => lamp.cancel();
      }
      const at = (x,y) => 'translate('+x+'px,'+y+'px)';
      const press = at(exit,level);
      const curve = admit ? [
        {transform:"none"},
        {transform:"none",offset:gripAt,easing:"cubic-bezier(.35,0,.25,1)"},
        {transform:at(0,-lift),offset:.22,easing:"cubic-bezier(.4,0,.25,1)"},
        {transform:at(dx,dy-lift),offset:.78,easing:"cubic-bezier(.5,0,.75,.6)"},
        {transform:at(dx,dy),offset:releaseAt},
        {transform:at(dx,dy)}
      ] : stamp ? [
        {transform:"none",opacity:1,easing:"ease-out"},
        {transform:press,opacity:1,offset:.28},
        {transform:press,opacity:1,offset:.66,easing:"ease-in"},
        {transform:press+" scale(.18)",opacity:0}
      ] : [
        {transform:"none",opacity:1},
        {transform:at(exit*.48,level)+" scale(.8)",opacity:1,offset:.42},
        {transform:at(exit,level)+" scale(.18)",opacity:0}
      ];
      const animation=ghost.animate(curve,{id:"dispatch-flight",duration,delay,easing:admit||stamp?"linear":"cubic-bezier(.25,.7,.22,1)",fill:"both"});
      animation.finished.then(()=>ghost.remove(),()=>ghost.remove());
      target.dataset.dispatchTouched="true";
      const settle=target.animate(admit?
        [{opacity:0,transform:"none"},
         {opacity:1,transform:"translateY(1px) scaleY(.94)",offset:.14},
         {opacity:1,transform:"translateY(-1px)",offset:.52},
         {opacity:1,transform:"none"}]:
        [{transform:"scaleY(1)"},{transform:"scaleY(1.8)",offset:.5},{transform:"scaleY(1)"}],
        {id:"dispatch-settle",duration:admit?240:380,delay:delay+duration-(admit?12:160),easing:"ease-out",fill:admit?"backwards":"none"});
      settle.finished.then(()=>delete target.dataset.dispatchTouched,()=>delete target.dataset.dispatchTouched);
    }
  }
  if(typeof module==="object"&&module.exports){module.exports={plan};return;}
  window.dispatchMotion={plan,prepare,indexRail,play,stop,stopCargo,permitted};
  document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();});
  document.addEventListener("station-resync",stop);
  const guard = new MutationObserver(()=>{if(!permitted())stop();});
  guard.observe(document.documentElement,{attributes:true,attributeFilter:["data-effects"]});
  for (const dialog of document.querySelectorAll("dialog"))
    guard.observe(dialog,{attributes:true,attributeFilter:["open"]});
  document.getElementById("filter").addEventListener("change", stop);
  window.addEventListener("resize", stop);
  window.addEventListener("scroll", stop, {passive:true});
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change",()=>{if(!permitted())stop();});
})();
