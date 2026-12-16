// Coordinates are in viewport pixels at the soles. Joint offsets are in the
// original 24-unit SVG. Compile once per outing, without a layout loop.
window.porterMotion = function(actor, origin, cabin, route, scene) {
  const tracks = new Map(), width=actor.offsetWidth;
  let time = 0, position = origin, ringAt;
  const shift = (x,y,angle=0) => `translate(${x}px,${y}px) rotate(${angle}deg)`;
  const turn = angle => `rotate(${angle}deg)`;

  function key(part, transform, ms=time) {
    if (!tracks.has(part)) tracks.set(part, []);
    const frames = tracks.get(part);
    if (frames.at(-1)?.ms === ms) frames.pop();
    frames.push({ms,transform});
  }

  function frame(dt, p, pose={}) {
    time += dt;
    position = p;
    const {x,y,size} = p;
    const {squash=1, lean=0, left=[0,0], right=[0,0], arms=[0,0],
      gaze=0, nod=0, tilt=0, blink=1, air=false} = pose;
    const scale = size/width;
    key("trip", `translate(${x-width/2}px,${y-width}px) scale(${scale},${scale*squash})`);
    key(".foot-shadow", `scaleX(${air ? 0 : 1})`);
    key(".boot.left",shift(...left));
    key(".boot.right",shift(...right));
    key(".arm.left",turn(arms[0]));
    key(".arm.right",turn(arms[1]));
    key(".pet-portrait",shift(lean,nod,tilt));
    key(".visor",`translateX(${gaze}px) scaleY(${blink})`);
  }

  function hop(target, duration, rise) {
    const from = position, direction = Math.sign(target.x-from.x);
    frame(105,from,{squash:.83,arms:[-18,18],nod:1,gaze:direction});
    // Constant vertical acceleration, with the apex above the higher ledge.
    const dy = target.y-from.y;
    const arc = (Math.sqrt(rise)+Math.sqrt(rise+Math.abs(dy)))**2;
    for (let i=1;i<16;i++) {
      const u=i/16, lift=Math.sin(u*Math.PI);
      frame(duration/16,{
        x:from.x+(target.x-from.x)*u, y:from.y+dy*u-arc*u*(1-u),
        size:from.size+(target.size-from.size)*u
      },{air:true,lean:direction*lift,tilt:direction*(8-14*u),gaze:direction,
        arms:[65*lift,-65*lift],left:[-1,-2*lift],right:[1,-lift]});
    }
    frame(duration/16,target,{squash:.85,nod:1,arms:[32,-32]});
    frame(105,target);
  }

  function walk(x, run) {
    const from=position, dx=x-from.x, dir=Math.sign(dx);
    if (Math.abs(dx)<2) return;
    const count=Math.ceil(Math.abs(dx)/from.size/(run ? .46 : .32));
    const stride=dx/count, reach=stride*12/from.size;
    const beat=run ? 105 : 172;
    // A boot moves back by one stride in local space during its planted step.
    for (let i=0;i<count;i++) {
      const side=i%2 ? -1 : 1;
      for (const u of [0,.5]) {
        const contact=u===0;
        const plant=[reach*(1-2*u),0], swing=[-reach*(1-2*u),contact?0:run?-3.6:-2.5];
        const arm=side*dir*(run?39:24)*(1-2*u);
        frame(i===0 && contact ? 85 : beat/2,
          {...from,x:from.x+stride*(i+u),y:from.y-(run&&!contact?from.size*.065:0)},
          {left:side>0?plant:swing,right:side>0?swing:plant,arms:[arm,-arm],
            gaze:dir,lean:dir*(run?1.45:.65),tilt:dir*(run?10:4),
            squash:contact ? .96 : 1,air:run&&!contact});
      }
    }
    frame(beat/2,{...from,x},{squash:.94});
    frame(110,position);
  }

  function sit(wave) {
    const edge=position;
    const seat={...edge,y:edge.y+edge.size*3/24};
    frame(150,edge,{squash:.82,arms:[30,-30],nod:1});
    // Torso ends at y=21. Seat it on the rim and swing both boots below it.
    const beat=245;
    const turns=[-1,-1,-1,0,0,0,0,0,1,1,1,0];
    for (let i=0;i<turns.length;i++) {
      const swing=Math.sin(i*Math.PI/2), gaze=turns[i];
      const hand=wave ? [0,0,0,0,-96,-148,-108,-149,-92,0,0,0][i] : 0;
      frame(i ? beat : 185,seat,{squash:.96,arms:[18,-18+hand],
        left:[0,2.5,22*swing],right:[0,2.5,-22*swing],
        gaze,tilt:gaze*11,nod:gaze ? 1.6 : 0,lean:gaze*.8});
      if (i===3 || i===9) {
        key(".visor",`translateX(${gaze}px) scaleY(.08)`,time+60);
        key(".visor",`translateX(${gaze}px) scaleY(1)`,time+125);
      }
    }
    frame(190,edge,{squash:.88,arms:[30,-30]});
    frame(130,edge);
  }

  function gesture() {
    const p=position, start=time;
    const prop=(part,frames)=>frames.forEach(([ms,transform])=>key(part,transform,start+ms));
    switch (scene) {
      case "gate":
        prop(".spanner",[[0,turn(-35)],[200,turn(42)],[375,turn(-32)],[555,turn(42)],[780,turn(0)]]);
        for (let i=0;i<2;i++) {
          frame(190,p,{squash:.86,tilt:9,nod:1});
          frame(185,p);
        }
        frame(100,p);
        break;
      case "flag":
        prop(".flag",[[0,turn(12)],[230,turn(-24)],[480,turn(12)],[690,turn(-15)],[920,turn(0)]]);
        hop(p,300,p.size*.2);
        frame(460,p);
        break;
      case "coffee":
        prop(".cup",[[0,shift(0,0)],[470,shift(-4,-5,-25)],[1460,shift(-4,-5,-25)],[1830,shift(0,0)]]);
        prop(".steam",[[0,shift(0,0)],[600,shift(1,-3)],[1250,shift(-1,-5)],[1800,shift(0,0)]]);
        frame(470,p,{tilt:-11,squash:.9,blink:.15});
        frame(980,p,{tilt:-11,squash:.9,blink:.15});
        frame(400,p);
        break;
      case "bell":
        ringAt=time;
        prop(".pet-cheer",[[0,turn(0)],[200,turn(-13)],[425,turn(11)],[680,turn(-10)],[920,turn(0)]]);
        hop(p,360,p.size*.3);
        frame(420,p,{tilt:-9});
        break;
      default: {
        const dir = scene==="admit" ? -1 : 1;
        frame(165,p,{gaze:dir,nod:1,tilt:dir*10,squash:.9});
        frame(scene==="issue"?1280:680,p,{gaze:dir,nod:1.5,tilt:dir*10,squash:.9});
        frame(165,p);
      }
    }
  }

  frame(0,origin);
  if (scene!=="home") {
    const {size,floor:y,start,end}=route;
    const point=x=>({x,y,size});
    if (scene==="stroll") {
      hop(route.step,380,size*.36);
      hop(point(start),445,size*.44);
      walk(end,route.sprint);
      sit(route.wave);
      walk(start,!route.sprint);
      hop(route.step,470,size*.4);
    } else {
      hop(point(start),scene==="admit"?350:525,size*.42);
      if (scene==="admit") hop(point(end),235,size*.32);
      else if (scene!=="issue") walk(end,false);
      gesture();
    }
  }
  hop(cabin,scene==="stroll"?405:560,cabin.size*.23);
  const parts=[];
  for (const [selector,frames] of tracks) {
    const target=selector==="trip" ? actor : actor.querySelector(selector);
    const keyframes=frames.map(({ms,transform})=>({offset:ms/time,transform}));
    parts.push(target.animate(keyframes,{duration:time,fill:"both",id:"porter-"+selector.replace(/^\./,"")}));
  }
  if (scene==="bell") parts.push(route.bell.querySelector("svg").animate(
    [0,30,-28,12,0].map(deg=>({transform:turn(deg)})),{duration:620,delay:ringAt,id:"porter-ring"}));
  return parts;
};
