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
    for (const control of document.querySelectorAll(".task-heading > :not([hidden])")) {
      const r = rect(control);
      if (r.right > end-size && r.left < start+size) return;
    }
    return {start, end, size, floor:queue.top};
  }

  function issueRoute(id) {
    const link = document.getElementById("recent-issue");
    if (link.hidden || link.dataset.job !== id) return;
    const pocket = rect(link.querySelector("i"));
    if (pocket.width < 30) return;
    const end = pocket.left + pocket.width/2;
    return {start:end-5,end,size:pocket.width,floor:pocket.bottom};
  }

  function check() {
    if (!trip) return;
    const {id,route,failure} = trip;
    const next = failure ? issueRoute(id) : catwalk();
    if (home.dataset.logId !== id || !next || next.floor !== route.floor || next.end !== route.end) stop();
  }

  function visit(move) {
    stop();
    if (!matchMedia("(min-width:720px) and (min-aspect-ratio:6/5)").matches ||
        home.dataset.logId !== move.id) return;
    const failure = move.kind === "finish";
    const route = failure ? issueRoute(move.id) : catwalk();
    if (!route || !rig.getClientRects().length) return;
    const {start, end, size, floor} = route;
    const cabin = rect(rig);
    const actor = document.createElement("div");
    actor.className = failure ? "porter pointing" : "porter";
    actor.dataset.tone = home.parentElement.dataset.tone;
    actor.dataset.expression = home.parentElement.dataset.expression;
    actor.setAttribute("aria-hidden","true");
    actor.inert = true;
    actor.style.width = size+"px";
    home.dataset.away = "true";
    actor.append(rig);
    document.body.append(actor);

    const duration = 1880;
    const pose = (ms,x,y,scale=1,squash=1,hidden=0) => ({
      offset:ms/duration,
      transform:"translate("+Math.round(x-size/2)+"px,"+Math.round(y-size)+"px) scale("+scale+","+scale*squash+")",
      clipPath:"inset(-5% -20% "+hidden+"% -20%)"
    });
    const door = (ms,squash,hidden) => pose(ms,cabin.left+cabin.width/2,cabin.bottom,cabin.height/size,squash,hidden);
    const step = (ms,x,squash=1,dy=0,hidden=0) => pose(ms,x,floor+dy,1,squash,hidden);
    const motion = actor.animate([
      door(0,1,0), door(85,.82,0), door(160,.72,100),
      step(161,start,.8,0,100), step(310,start,1), step(390,start,.74),
      step(505,(start+end)/2,1,-size*(failure ? .06 : .18)), step(625,end),
      step(685,end,.72),step(780,end,1.04),step(880,end),
      step(1000,end,failure ? .88 : 1),step(1360,end,failure ? .88 : 1),step(1450,end,.8),step(1580,end,.8,0,100),
      door(1581,.8,100),door(1740,1,0),door(1790,.91,0),door(duration,1,0)
    ],{duration,id:"porter-trip"});
    const tilt = failure ? "translate(2px,1px) rotate(9deg)" : "translate(-2px,1px) rotate(-9deg)";
    const look = rig.querySelector(".pet-portrait").animate([
      {transform:"none"},{transform:"translate(1px,1px) rotate(6deg)",offset:.16},
      {transform:tilt,offset:.34},
      {transform:tilt,offset:.69},{transform:"none"}
    ],{duration,id:"porter-look"});
    const parts = [motion,look];
    if (!failure) {
      // A gloved hand catches the front edge a beat before the boots settle.
      parts.push(rig.querySelector(".pet-arms").animate([
        {transform:"none"},{transform:"translate(-1px,3px)",offset:.33},
        {transform:"translate(0,3px)",offset:.37},{transform:"none",offset:.49}
      ],{duration,id:"porter-grip"}));
    }
    trip = {actor,parts,id:move.id,route,failure};
    motion.finished.then(()=>{ if (trip?.actor===actor) stop(); },()=>{});
  }
  window.porter = {visit,stop,check};
})();
