// Only the visual rig moves. The log button stays in its original place.
(() => {
  const home = document.getElementById("pet-action");
  const rig = home.querySelector(".pet-rig");
  const rect = node => node.getBoundingClientRect();
  const call = document.getElementById("porter-call");
  const landscape = matchMedia("(min-width:720px) and (min-aspect-ratio:6/5)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let trip, nextWalk, round=0;

  function stop(reschedule=true) {
    clearTimeout(nextWalk);
    nextWalk=null;
    if (!trip) return;
    const {actor, parts} = trip;
    trip = null;
    for (const motion of parts) motion.cancel();
    home.append(rig);
    delete home.dataset.away;
    actor.remove();
    if (reschedule) planWalk();
  }

  function catwalk() {
    const queue = rect(document.querySelector('[data-view="waiting"]'));
    const work = rect(document.querySelector('[data-view="running"]'));
    const clearance = queue.top - rect(document.querySelector(".command-deck")).bottom;
    const size = Math.min(Math.floor(clearance / 1.2), 38);
    const start = queue.left + size, end = work.right - size;
    if (size < 20 || queue.top !== work.top) return;
    if (clearPath(start,end,size)) return {start,end,size,floor:queue.top};
  }

  function clearPath(start,end,size) {
    for (const control of document.querySelectorAll(".task-heading > :not([hidden])")) {
      const r = rect(control);
      if (r.right > Math.min(start,end)-size && r.left < Math.max(start,end)+size) return false;
    }
    return true;
  }

  function issueRoute(id) {
    const link = document.getElementById("recent-issue");
    if (link.hidden || link.dataset.job !== id) return;
    const pocket = rect(link.querySelector("i"));
    if (pocket.width < 30) return;
    const end = pocket.left + pocket.width/2;
    return {start:end-5,end,size:pocket.width,floor:pocket.bottom};
  }

  function dock() {
    const bell = document.getElementById("dock-bell");
    if (!bell?.getClientRects().length) return;
    const bay = rect(bell.parentElement);
    const left = rect(bell.previousElementSibling).right + 3;
    const right = rect(bell).left - 3;
    const size = Math.min(64, Math.floor(bay.height*.65), Math.floor((right-left)/2.3));
    if (size < 24) return;
    const end = right - size*.65;
    return {start:end-size, end, size, floor:bay.bottom-5, bell};
  }

  // Prefer the clear strip above the tabs. The project board and the chart
  // offer alternate ledges without needing a live admission or a free dock.
  function promenade(index) {
    const work = rect(document.querySelector(".work"));
    const archive = rect(document.querySelector(".archive"));
    const deck = rect(document.querySelector(".command-deck"));
    const rail = rect(document.querySelector('[data-view="running"]'));
    const chart = rect(document.getElementById("project-activity"));
    const size = Math.min(60, Math.round(deck.height*.61));
    if (size<28 || work.right>=archive.left) return;
    const step = {x:work.right-size*.5,y:deck.top,size};
    const base = {size,step,wave:index%2===0,sprint:index%3===1};
    if (index%3===2) {
      if (!chart.height || chart.top>=innerHeight) return;
      // Descend through the seam, landing on top of the chart frame.
      const seam = {x:(archive.left+work.right)/2,y:archive.top,size};
      const strip = rect(document.getElementById("station-attention"));
      const action = rect(document.getElementById("attention-action"));
      const detail = rect(document.getElementById("attention-detail"));
      const start = (action.width ? action.left : strip.right)-size*.6;
      const end = Math.max(detail.right+size*.65,work.left+work.width*.63);
      if (strip.width && start-end>size*1.5)
        return {...base,step:seam,start,end,floor:chart.top};
      return;
    }
    if (index%3===0) {
      const width=Math.min(size,Math.floor((rail.top-deck.bottom)*1.15));
      const end=rail.right-rail.width*.25;
      const start=work.right-size*1.65;
      if (width>=28 && start-end>2*width && clearPath(start,end,width*.55))
        return {...base,size:width,start,end,floor:rail.top};
      return;
    }
    const history = rect(document.querySelector('[data-view="history"]'));
    const pager = rect(document.getElementById("archive-pages"));
    const start=archive.left+size*.65;
    const end=Math.min(archive.left+archive.width*.90,(pager.width?pager.left:archive.right)-size*.55);
    if (end>history.right+size*.4 && end>start+size)
      return {...base,start,end,floor:archive.top};
  }

  function routeFor(scene,id,index) {
    if (scene==="stroll") return promenade(index);
    if (scene==="issue") return issueRoute(id);
    if (scene==="bell" || scene==="coffee") return dock();
    if (scene==="flag") {
      const bay = dock();
      if (bay) return bay;
    }
    const rail=catwalk();
    if (!rail || scene==="admit") return rail;
    const direction=scene==="flag" ? -1 : 1;
    const edge=direction>0 ? rail.start : rail.end;
    const target=edge+direction*rail.size;
    if (clearPath(edge,target,rail.size)) return {...rail,start:edge,end:target};
  }

  function recall() {
    if (!trip || trip.scene==="home") return;
    const here = rect(trip.actor);
    if (Math.hypot(here.left+here.width/2-trip.cabin.x,here.bottom-trip.cabin.y)<3) stop();
    else perform("home");
  }

  function check() {
    if (!trip) return;
    // A dock rebuild can start the return before the new result is announced.
    if (trip.scene==="home") {
      trip.actor.dataset.tone=home.parentElement.dataset.tone;
      trip.actor.dataset.expression=home.parentElement.dataset.expression;
      return;
    }
    const {id,route,scene,index} = trip;
    if (scene!=="issue" && urgent()) return recall();
    const next=routeFor(scene,id,index);
    if ((id && home.dataset.logId!==id) || !next || next.floor!==route.floor ||
        next.end!==route.end || next.size!==route.size || next.bell!==route.bell) recall();
  }

  function visit(move) {
    if (home.dataset.logId!==move.id) return;
    const scene=move.kind==="admit" ? "admit" : move.state==="passed" ? "flag" : "issue";
    perform(scene,move.id);
  }

  const feet = r => ({x:r.left+r.width/2,y:r.bottom,size:r.width});
  function perform(scene,id,index) {
    if (!display || !window.dispatchMotion.permitted() || !landscape.matches) return;
    const route=scene==="home" ? null : routeFor(scene,id,index);
    if (scene!=="home" && !route) return;
    if (!rig.getClientRects().length) return;
    // Capture the interpolated pose before cancelling. An urgent job can
    // change the destination, but never snaps the operator back to its button.
    const cabin=trip?.cabin || feet(rect(rig));
    const origin=trip ? feet(rect(trip.actor)) : cabin;
    stop(false);
    const actor=document.createElement("div");
    actor.className=scene==="issue" ? "porter pointing" : "porter";
    actor.dataset.scene=scene;
    actor.dataset.tone=home.parentElement.dataset.tone;
    actor.dataset.expression=({bell:"idle",coffee:"idle",stroll:"idle",gate:"warning"})[scene] || home.parentElement.dataset.expression;
    actor.setAttribute("aria-hidden","true");
    actor.inert=true;
    const shadow=document.createElement("i");
    shadow.className="foot-shadow";
    home.dataset.away="true";
    actor.append(shadow,rig);
    document.body.append(actor);
    const parts=window.porterMotion(actor,origin,cabin,route,scene);
    trip={actor,parts,id,route,scene,cabin,index};
    parts[0].finished.then(()=>{ if (trip?.actor===actor) stop(); },()=>{});
  }

  function planWalk() {
    clearTimeout(nextWalk);
    nextWalk=null;
    call.hidden=!display || !landscape.matches || reduced.matches;
    call.disabled=!data?.alive || offline || urgent();
    if (call.hidden || call.disabled || trip || !window.dispatchMotion.permitted()) return;
    nextWalk=setTimeout(stroll,round ? 9000+Math.random()*6500 : 3800);
  }
  function stroll() {
    nextWalk=null;
    if (!trip && data?.alive && !offline && !urgent()) {
      for (let turn=0;turn<3 && !trip;turn++) perform("stroll",undefined,round++);
    }
    if (!trip) planWalk();
  }
  call.onclick=()=>{
    document.getElementById("fx-dialog").close();
    clearTimeout(nextWalk);
    stroll();
  };
  for (const panel of document.querySelectorAll("dialog")) panel.addEventListener("close",planWalk);
  reduced.addEventListener("change",planWalk);
  landscape.addEventListener("change",planWalk);
  let resting = false, coffeeTimer, blocked, arrival;
  const urgent = () => home.parentElement.dataset.tone === "critical" ||
    home.parentElement.dataset.expression === "interrupted";
  const idle = () => document.body.dataset.scene === "idle" && !!document.querySelector(".idle-dock");
  function endBreak() {
    clearTimeout(coffeeTimer);
    resting = false;
    if (trip?.scene === "coffee" || trip?.scene === "bell") recall();
  }
  document.addEventListener("station-change",event=>{
    arrival = event.detail.jobs.find(j=>j.state==="queued" && (!home.dataset.logId || j.id===home.dataset.logId));
  });
  document.addEventListener("station-resync",()=>{
    blocked = undefined;
    arrival = null;
    endBreak();
  });
  window.addEventListener("pagehide",endBreak);
  document.addEventListener("visibilitychange",()=>{if (document.hidden) endBreak();});
  document.addEventListener("station-refresh",()=>{
    if (!nextWalk || call.disabled!==(!data?.alive || offline || urgent())) planWalk();
    const queued = arrival;
    arrival = null;
    if (!display || !data?.alive || offline || document.hidden) {
      blocked = undefined;
      endBreak();
      return;
    }
    const packs = [...document.querySelectorAll("#waiting-packs [data-package]")];
    const gate = packs.some(pack=>pack.dataset.cause!=="waiting");
    const newlyBlocked = blocked === false && gate;
    blocked = gate;
    if (!idle()) endBreak();
    else if (!resting && window.dispatchMotion.permitted()) {
      resting = true;
      coffeeTimer = setTimeout(()=>{
        if (idle() && !urgent() && !trip) perform("coffee");
      },45000);
    }
    if ((trip?.scene === "gate" && !gate) || (trip?.scene === "arrival" && !packs.length)) recall();
    if (urgent() || trip?.scene === "admit" || trip?.scene === "flag") return;
    if (newlyBlocked) perform("gate");
    else if (queued && !gate && packs.some(pack=>pack.dataset.package===queued.id))
      perform("arrival",home.dataset.logId);
  });
  document.addEventListener("click",event=>{
    if (event.target.closest("#dock-bell") && idle() && !urgent()) perform("bell");
  });
  window.porter = {visit,stop,check};
})();
