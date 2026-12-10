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
  function prepare(previous, incoming, display) {
    if (!display || !previous?.alive || !incoming?.alive || previous.instance !== incoming.instance || !permitted()) return null;
    const cells = new Map([...document.querySelectorAll("#running-packs [data-package],#waiting-packs [data-package]")].map(e => [e.dataset.package,e]));
    const moves = plan(previous,incoming).flatMap(move => {
      const node=cells.get(move.id),rect=node?.getBoundingClientRect();
      return rect?.width && rect.height ? [{...move,rect,ghost:node.cloneNode(true)}] : [];
    }).slice(0,3);
    return {moves,transfers:new Set(moves.filter(m=>m.kind==="admit").map(m=>m.id))};
  }
  function stop(){
    for(const ghost of document.querySelectorAll(".dispatch-ghost")){
      ghost.getAnimations().forEach(a=>a.cancel());ghost.remove();
    }
    for (const node of document.querySelectorAll("#pet-console .pet-speech, #pet-console .pet-portrait"))
      for (const animation of node.getAnimations())
        if (["pet-speech", "pet-gesture"].includes(animation.id)) animation.cancel();
    for(const target of document.querySelectorAll("[data-dispatch-touched]")){
      target.getAnimations().filter(a=>a.id==="dispatch-settle").forEach(a=>a.cancel());
      delete target.dataset.dispatchTouched;
    }
  }
  function play(scene){
    if(!scene?.moves.length||!permitted())return;
    const moving = document.getElementById("dispatch-effects");
    if(!moving)return;
    const remaining = Math.max(0, 3 - moving.childElementCount);
    for(const [index,move] of scene.moves.slice(0, remaining).entries()){
      const selector=move.kind==="admit"?"#running-packs [data-package]":"#trend [data-result-id]";
      const target=[...document.querySelectorAll(selector)].find(e=>(e.dataset.package||e.dataset.resultId)===move.id);
      if(!target)continue;
      const b=target.getBoundingClientRect(),a=move.rect;
      if(!b.width||!b.height)continue;
      const ghost=move.ghost,dx=b.left+b.width/2-a.left-a.width/2,dy=b.top+b.height/2-a.top-a.height/2;
      ghost.classList.add("dispatch-ghost");ghost.dataset.transfer=move.kind;ghost.dataset.result=move.state;
      delete ghost.dataset.package;ghost.removeAttribute("title");ghost.setAttribute("aria-hidden","true");
      for(const rank of ghost.querySelectorAll(".packet-rank"))rank.remove();
      Object.assign(ghost.style,{left:a.left+"px",top:a.top+"px",width:a.width+"px",height:a.height+"px"});
      moving.append(ghost);
      const delay=index*85,duration=move.kind==="admit"?720:950;
      const curve=move.kind==="admit"?
        [{transform:"none",opacity:1},{transform:"translate("+dx*.5+"px,"+(dy*.5-16)+"px) scale(1.1)",opacity:1,offset:.48},{transform:"translate("+dx+"px,"+dy+"px) scale(1)",opacity:.15}]:
        [{transform:"none",opacity:1},{transform:"translate("+dx*.48+"px,"+(dy*.32-12)+"px) scale(.9)",opacity:1,offset:.42},{transform:"translate("+dx+"px,"+dy+"px) scale(.18)",opacity:.05}];
      const animation=ghost.animate(curve,{id:"dispatch-flight",duration,delay,easing:"cubic-bezier(.25,.7,.22,1)",fill:"both"});
      animation.finished.then(()=>ghost.remove(),()=>ghost.remove());
      target.dataset.dispatchTouched="true";
      const settle=target.animate(move.kind==="admit"?
        [{opacity:.15,transform:"scale(.92)"},{opacity:1,transform:"scale(1.07)",offset:.55},{opacity:1,transform:"none"}]:
        [{transform:"scaleY(1)"},{transform:"scaleY(1.8)",offset:.5},{transform:"scaleY(1)"}],
        {id:"dispatch-settle",duration:380,delay:delay+duration-160,easing:"ease-out",fill:move.kind==="admit"?"backwards":"none"});
      settle.finished.then(()=>delete target.dataset.dispatchTouched,()=>delete target.dataset.dispatchTouched);
    }
  }
  if(typeof module==="object"&&module.exports){module.exports={plan};return;}
  window.dispatchMotion={plan,prepare,play,stop};
  document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();});
  document.addEventListener("station-resync",stop);
  const guard = new MutationObserver(()=>{if(!permitted())stop();});
  guard.observe(document.documentElement,{attributes:true,attributeFilter:["data-effects"]});
  for (const dialog of document.querySelectorAll("dialog"))
    guard.observe(dialog,{attributes:true,attributeFilter:["open"]});
  window.addEventListener("resize", stop);
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change",()=>{if(!permitted())stop();});
})();
