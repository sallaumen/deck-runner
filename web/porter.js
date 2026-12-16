// The operator leaves its button, never its hit target. The two hatches hide
// the traverse across telemetry. All measurements are local to this event.
(() => {
  const home = document.getElementById("pet-action");
  const rig = home.querySelector(".pet-rig");
  const rect = node => node.getBoundingClientRect();
  let trip;

  function stop() {
    if (!trip) return;
    const {actor, parts} = trip;
    trip = null;
    for (const motion of parts) motion.cancel();
    home.append(rig);
    delete home.dataset.away;
    actor.remove();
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

  function routeFor(scene,id) {
    if (scene === "issue") return issueRoute(id);
    if (scene === "bell" || scene === "coffee") return dock();
    if (scene === "flag") {
      const bay = dock();
      if (bay) return bay;
    }
    const rail = catwalk();
    if (!rail || scene === "admit") return rail;
    const direction = scene === "flag" ? -1 : 1;
    const edge = direction > 0 ? rail.start : rail.end;
    const target = edge + direction*rail.size;
    // The longer walk must also clear the project filter and the pager.
    if (!clearPath(edge,target,rail.size)) return;
    return {...rail,start:edge,end:target};
  }

  function check() {
    if (!trip) return;
    const {id,route,scene} = trip;
    if (scene !== "issue" && urgent()) return stop();
    const next = routeFor(scene,id);
    if ((id && home.dataset.logId !== id) || !next || next.floor !== route.floor ||
        next.end !== route.end || next.size !== route.size || next.bell !== route.bell) stop();
  }

  function visit(move) {
    if (home.dataset.logId !== move.id) return stop();
    const scene = move.kind === "admit" ? "admit" : move.state === "passed" ? "flag" : "issue";
    perform(scene,move.id);
  }

  function perform(scene,id) {
    if (!document.body.classList.contains("display") || !window.dispatchMotion.permitted() ||
        !matchMedia("(min-width:720px) and (min-aspect-ratio:6/5)").matches) return;
    stop();
    const route = routeFor(scene,id);
    if (!route || !rig.getClientRects().length) return;
    const {start,end,size,floor,bell} = route;
    const failure = scene === "issue";
    const walking = !failure && scene !== "admit";
    const cabin = rect(rig);
    const actor = document.createElement("div");
    actor.className = failure ? "porter pointing" : "porter";
    actor.dataset.scene = scene;
    actor.dataset.tone = home.parentElement.dataset.tone;
    actor.dataset.expression = ({bell:"idle",coffee:"idle",gate:"warning"})[scene] || home.parentElement.dataset.expression;
    actor.setAttribute("aria-hidden","true");
    actor.inert = true;
    actor.style.width = size+"px";
    home.dataset.away = "true";
    actor.append(rig);
    document.body.append(actor);

    const duration = walking ? (scene === "coffee" ? 3900 : 2600) : 1880;
    const pose = (ms,x,y,scale=1,squash=1,hidden=0) => ({
      offset:ms/duration,
      transform:"translate("+Math.round(x-size/2)+"px,"+Math.round(y-size)+"px) scale("+scale+","+scale*squash+")",
      clipPath:"inset(-18% -24% "+hidden+"% -24%)"
    });
    const door = (ms,squash,hidden) => pose(ms,cabin.left+cabin.width/2,cabin.bottom,cabin.height/size,squash,hidden);
    const step = (ms,x,squash=1,dy=0,hidden=0) => pose(ms,x,floor+dy,1,squash,hidden);
    const parts = [];
    function animate(target,name,frames) {
      const el = typeof target === "string" ? rig.querySelector(target) : target;
      const animation = el.animate(frames.map(([ms,transform])=>({offset:ms/duration,transform})),
        {duration,id:"porter-"+name});
      parts.push(animation);
    }
    const path = [door(0,1,0),door(85,.82,0),door(160,.72,120),
      step(161,start,.8,0,120),step(310,start)];
    if (walking) {
      // Four footfalls. The planted boot travels backwards relative to the
      // body while the other foot clears the surface, all in SVG units.
      const stride = (end-start)/size*24/4;
      const feet = [[],[]];
      for (let i=0;i<=8;i++) {
        const ms = 310+i*85;
        path.push(step(ms,start+(end-start)*i/8,i%2 ? 1 : .94));
        for (let foot=0;foot<2;foot++) {
          const phase=(i+2*foot)%4;
          const x = i===0 || i===8 ? 0 : [1,0,-1,0][phase]*stride/2;
          feet[foot].push([ms,"translate("+x+"px,"+(phase===3 ? -3 : 0)+"px)"]);
        }
      }
      animate(".boot.left","left",feet[0]);
      animate(".boot.right","right",feet[1]);
      animate(".pet-portrait","look",[
        [310,"none"],[600,"rotate(7deg)"],[990,"none"],
        [1280,scene==="coffee" ? "rotate(-12deg)" : "translate(1px,1px) rotate(12deg)"],
        [duration-740,"rotate(5deg)"],[duration-490,"none"]
      ]);
      if (scene === "arrival") {
        path.push(step(1160,end,.76),step(1470,end,.76),step(1660,end));
        animate(".pet-arms","lean",[[990,"none"],[1160,"translate(0,3px)"],[1500,"translate(0,3px)"],[1650,"none"]]);
      } else if (scene === "gate") {
        for (const ms of [1180,1530]) path.push(step(ms,end,.8),step(ms+145,end));
        animate(".spanner","tap",[[990,"rotate(-35deg)"],[1180,"rotate(42deg)"],
          [1350,"rotate(-32deg)"],[1530,"rotate(42deg)"],[1740,"none"]]);
      } else if (scene === "flag") {
        path.push(step(1090,end,.78),step(1230,end,1,-size*.13),step(1370,end,.84),step(1490,end));
        animate(".flag","wave",[[990,"rotate(12deg)"],[1230,"rotate(-24deg)"],[1470,"rotate(12deg)"],
          [1700,"rotate(-15deg)"],[1920,"none"]]);
      } else if (scene === "coffee") {
        path.push(step(1310,end,.83),step(2900,end,.83),step(3090,end));
        animate(".cup","sip",[[990,"none"],[1470,"translate(-4px,-5px) rotate(-25deg)"],
          [2450,"translate(-4px,-5px) rotate(-25deg)"],[2820,"none"]]);
        animate(".steam","steam",[[1000,"none"],[1600,"translate(1px,-3px)"],
          [2220,"translate(-1px,-5px)"],[2800,"none"]]);
      } else if (scene === "bell") {
        path.push(step(1110,end,.75),step(1280,end,1,-size*.22),step(1470,end,.72),step(1620,end));
        animate(bell.querySelector("svg"),"ring",[[0,"none"],[110,"rotate(30deg)"],
          [270,"rotate(-28deg)"],[440,"rotate(12deg)"],[650,"none"]]);
        animate(".pet-cheer","hello",[[980,"none"],[1170,"rotate(-13deg)"],[1420,"rotate(11deg)"],
          [1670,"rotate(-10deg)"],[1900,"none"]]);
      }
    } else {
      const tilt = failure ? "translate(2px,1px) rotate(9deg)" : "translate(-2px,1px) rotate(-9deg)";
      path.push(step(390,start,.74),step(505,(start+end)/2,1,-size*(failure ? .06 : .18)),step(625,end),
        step(685,end,.72),step(780,end,1.04),step(880,end),step(1000,end,failure ? .88 : 1));
      animate(".pet-portrait","look",[[0,"none"],[300,"translate(1px,1px) rotate(6deg)"],
        [640,tilt],[1300,tilt],[duration,"none"]]);
      if (!failure) animate(".pet-arms","grip",[[0,"none"],[620,"translate(-1px,3px)"],
        [700,"translate(0,3px)"],[920,"none"]]);
    }
    path.push(step(duration-520,end,failure ? .88 : 1),step(duration-430,end,.8),
      step(duration-300,end,.8,0,120),door(duration-299,.8,120),door(duration-140,1,0),
      door(duration-90,.91,0),door(duration,1,0));
    const motion = actor.animate(path,{duration,id:"porter-trip"});
    parts.push(motion);
    trip = {actor,parts,id,route,scene};
    motion.finished.then(()=>{ if (trip?.actor===actor) stop(); },()=>{});
  }

  let resting = false, coffeeTimer, blocked, arrival;
  const urgent = () => home.parentElement.dataset.tone === "critical" ||
    home.parentElement.dataset.expression === "interrupted";
  const idle = () => document.body.dataset.scene === "idle" && !!document.querySelector(".idle-dock");
  function endBreak() {
    clearTimeout(coffeeTimer);
    resting = false;
    if (trip?.scene === "coffee" || trip?.scene === "bell") stop();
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
    if ((trip?.scene === "gate" && !gate) || (trip?.scene === "arrival" && !packs.length)) stop();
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
