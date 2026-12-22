'use strict';
const $=id=>document.getElementById(id);
const canvas=$('scene'), radar=$('radar').getContext('2d');
const keys=new Set();
const SHIELD_RADIUS=3.2, SHIELD_MARCH_TIME=5.6, TAUNT_RADIUS=18, WEAK_DURATION=2;
const RESCUE_COOLDOWN=16, RESCUE_RANGE=15;
const CHARGE_SPEED=10, CHARGE_DURATION=.43, CHARGE_WINDUP=.70;
const SIDE_ENTRY={x:5.8,z:7.1}, SIDE_PEEK={x:6.4,z:9.7}, SIDE_POST={x:6.45,z:11.25};
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const cover=[
  {x:-4,z:9,w:3,d:2,h:2.4},{x:4,z:14,w:3,d:2,h:2.4},
  {x:-4,z:37,w:3,d:2,h:2.4},{x:4,z:42,w:3,d:2,h:2.4},
  {x:-5.9,z:25,w:5,d:2,h:3.1},{x:5.9,z:25,w:5,d:2,h:3.1}
];
let render, player, partner, enemies, room, phase, memory, paused=true, started=false;
let time=0,lastFrame=0,noticeUntil=0,pointer=false,clockAudio,loadingPointer=false;
let shotAt=-1,weakHitUntil=0,toast='', mouseDown=false, stats, screen='intro';
const observed=()=>({near:0,ranged:0,hits:0,range:0,samples:0,cover:0,retreat:0,low:0,repairs:0,saves:0});
const buildWave=offset=>[-3.4,3.4,0].map((x,i)=>({
  x,z:offset+[16,17,21][i],hp:50,fireAt:time+1+i*.45,aimAt:0,target:null,marked:0,flash:0,yaw:0,weakUntil:0,weakTaunt:0,weakSide:1,redirectUntil:0,staggerUntil:0,
  melee:i===1,chargeUntil:0,pursuit:null
}));
function reset(){
  time=0;room=1;phase='fight';memory=null;stats=observed();shotAt=-1;weakHitUntil=0;mouseDown=false;
  player={x:0,z:3,y:1.65,yaw:0,pitch:0,hp:100,fireAt:0,swingAt:0};
  partner={x:2,z:5,hp:100,energy:100,trust:35,shield:0,bait:0,tauntId:0,next:0,fireAt:2,repair:0,kits:3,yaw:0,pending:null,activated:0,behavior:'정찰',lastAlert:0,positionPlan:null,route:null,shieldMarch:null,rescue:null,rescueNext:0};
  partner.cross=null;partner.crossNext=0;partner.coverShot=null;
  partner.scout={stage:'entry',goal:SIDE_ENTRY,until:0,contact:false};
  enemies=buildWave(0);announce('파트너가 첫 전투의 행동을 관찰 중이야.',3);
}
function announce(text,seconds=2){
  toast=text;noticeUntil=time+seconds;
}
function sfx(kind){
  if(!clockAudio||clockAudio.state!=='running')return;
  const at=clockAudio.currentTime, o=clockAudio.createOscillator(), g=clockAudio.createGain();
  const [from,to,vol]=({shot:[195,58,.045],melee:[330,91,.06],shield:[890,460,.045],shieldCue:[380,730,.042],tauntCue:[520,215,.055],taunt:[270,690,.06],weak:[1080,540,.055],rescue:[540,870,.06],hurt:[105,51,.065],repair:[560,840,.035],enemy:[240,150,.020],cover:[270,135,.028],charge:[143,455,.055]})[kind];
  o.type=kind==='shot'?'triangle':'sine';o.frequency.setValueAtTime(from,at);o.frequency.exponentialRampToValueAtTime(to,at+.11);
  g.gain.setValueAtTime(vol,at);g.gain.exponentialRampToValueAtTime(.001,at+.13);
  o.connect(g).connect(clockAudio.destination);o.start(at);o.stop(at+.14);o.onended=()=>{o.disconnect();g.disconnect();};
}
function flash(type){
  const el=$('flash');el.className='';void el.offsetWidth;el.className=type;
}
function solid(x,z,r){
  return x-r<-8||x+r>8||z-r<.5||z+r>(room===1&&phase==='fight'?23.4:55)||
    cover.some(c=>Math.abs(x-c.x)<c.w/2+r&&Math.abs(z-c.z)<c.d/2+r);
}
function move(unit,x,z,r=.35){
  if(!solid(unit.x+x,unit.z,r))unit.x+=x;
  if(!solid(unit.x,unit.z+z,r))unit.z+=z;
}
function toward(unit,target,speed,dt){
  const dx=target.x-unit.x,dz=target.z-unit.z,d=Math.hypot(dx,dz);
  if(d<.15)return;
  unit.yaw=Math.atan2(dx,dz);
  move(unit,dx/d*Math.min(d,speed*dt),dz/d*Math.min(d,speed*dt));
}
function occluded(a,b,padding=0){
  for(const c of cover){
    let lo=0,hi=1;
    for(const [axis,size] of [['x','w'],['z','d']]){
      const delta=b[axis]-a[axis],min=c[axis]-c[size]/2-padding,max=c[axis]+c[size]/2+padding;
      if(Math.abs(delta)<.00001){if(a[axis]<min||a[axis]>max){lo=2;break;}continue;}
      const enter=(min-a[axis])/delta,exit=(max-a[axis])/delta;
      lo=Math.max(lo,Math.min(enter,exit));hi=Math.min(hi,Math.max(enter,exit));
    }
    if(lo<hi&&lo<.995&&hi>.005)return true;
  }
  return false;
}
function damageEnemy(e,amount,byPlayer){
  const alive=e.hp>0;
  e.hp=Math.max(0,e.hp-amount);e.flash=time+.13;
  if(alive&&!e.hp&&byPlayer&&e.target===partner){stats.saves++;partner.trust=clamp(partner.trust+6,0,100);}
}
function interruptEnemy(enemy,delay){
  enemy.aimAt=0;enemy.chargeUntil=0;enemy.staggerUntil=time+.25;
  enemy.fireAt=Math.max(enemy.fireAt,time+delay);
}
function weakPoint(enemy){
  if(!enemy.hp||enemy.weakUntil<=time)return null;
  const nx=Math.cos(enemy.yaw)*enemy.weakSide,nz=-Math.sin(enemy.yaw)*enemy.weakSide;
  return {x:enemy.x+nx*.53,y:.88,z:enemy.z+nz*.53,nx,nz};
}
function visibleWeakPoint(enemy){
  const point=weakPoint(enemy);
  if(!point||occluded(player,point))return null;
  const facing=(player.x-point.x)*point.nx+(player.z-point.z)*point.nz;
  return facing>.08?point:null;
}
function aimDistance(point,dir,reach,radius){
  const x=point.x-player.x,y=point.y-player.y,z=point.z-player.z;
  const depth=x*dir.x+y*dir.y+z*dir.z;
  const length=Math.hypot(x,y,z);
  if(depth<=0||length>reach)return Infinity;
  return length**2-depth**2<=radius**2?depth:Infinity;
}
function attack(melee){
  if(paused||phase!=='fight'||player.hp<=0)return;
  const cooldown=melee?'swingAt':'fireAt';
  if(time<player[cooldown])return;
  player[cooldown]=time+(melee?.55:.20);
  stats[melee?'near':'ranged']++;
  shotAt=time;sfx(melee?'melee':'shot');
  const dir={x:Math.sin(player.yaw)*Math.cos(player.pitch),z:Math.cos(player.yaw)*Math.cos(player.pitch),y:Math.sin(player.pitch)};
  let target=null,nearest=Infinity,weakHit=false;
  for(const enemy of enemies){
    if(!enemy.hp)continue;
    const reach=melee?2.5:47;
    const center={x:enemy.x,y:1.08,z:enemy.z};
    const body=occluded(player,enemy)?Infinity:aimDistance(center,dir,reach,melee?1.30:.67);
    const weak=visibleWeakPoint(enemy);
    const port=weak?aimDistance(weak,dir,reach,melee?.36:.24):Infinity;
    const depth=Math.min(body,port);
    if(depth>=nearest)continue;
    nearest=depth;target=enemy;weakHit=Number.isFinite(port);
  }
  if(!target)return;
  const damage=weakHit?(melee?55:26):(melee?38:15);
  const covering=partner.rescue&&pressuringPartner(target);
  damageEnemy(target,damage,true);
  if(covering&&target.hp){
    target.redirectUntil=time+2.8;
    interruptEnemy(target,.55);
    target.target=player;
    announce('엄호 성공 · 적이 너를 보고 있어.',1.4);
  }else if(target.hp&&target.melee&&target.aimAt&&(melee||weakHit)){
    interruptEnemy(target,.9);
    announce('돌진 저지',.8);
  }
  if(weakHit){
    weakHitUntil=time+.65;
    sfx('weak');
    announce('약점 적중 · '+damage+' 피해',.8);
  }
}
function chooseAdaptation(data){
  const close=data.near*2+data.samples*(data.range/Math.max(.001,data.samples)<5 ? .12 : 0);
  const defend=data.hits*1.6+data.cover*.8+data.retreat*.13;
  if(close>=Math.max(3,defend))return {kind:'교란 우선',taunt:2.4,shield:0};
  if(defend>=3)return {kind:'방패 우선',taunt:0,shield:2.5};
  if(data.ranged>=3)return {kind:'엄호 우선',taunt:0,shield:.5,fire:1};
  return {kind:'균형 지원',taunt:.3,shield:.3};
}
function adapt(){
  memory=chooseAdaptation(stats);
  partner.trust=clamp(partner.trust+5,0,100);
}
function finish(won){
  phase=won?'won':'lost';
  showOverlay(won?'작전 완료':'연결 종료',won?
    '두 구역을 돌파했어. 두 번째 전투 지원은 '+memory.kind+'이었어. 다시 시작해 다른 전투 습관을 시험할 수 있어.':
    '생존자가 쓰러졌어. 적의 조준 표시가 켜지면 엄폐하거나 파트너의 방패 범위에 들어가 봐.',won?'다시 시작':'다시 시도');
  screen='end';
}
function service(dt){
  if((partner.rescue&&partner.rescue.stage!=='ready')||!keys.has('KeyE')||distance(player,partner)>2.9||partner.kits===0||partner.hp>=100){partner.repair=0;return;}
  partner.repair+=dt;
  if(partner.repair<1.10)return;
  const down=partner.hp===0;
  partner.hp=Math.min(100,partner.hp+(down?48:42));
  partner.energy=Math.max(partner.energy,down?42:partner.energy);
  partner.trust=clamp(partner.trust+12,0,100);
  partner.kits--;stats.repairs++;partner.repair=0;partner.rescue=null;sfx('repair');
  announce(down?'파트너 재가동 · 바이저 복구':'수리 완료 · 파트너 신뢰 상승');
}
function threatensPlayer(enemy){
  if(!enemy.hp||enemy.target!==player||enemy.staggerUntil>time||occluded(enemy,player))return false;
  if(!enemy.melee)return enemy.aimAt>time&&distance(enemy,player)<16;
  if(enemy.aimAt<=time&&enemy.chargeUntil<=time)return false;
  const dx=player.x-enemy.x,dz=player.z-enemy.z,sin=Math.sin(enemy.yaw),cos=Math.cos(enemy.yaw);
  const ahead=dx*sin+dz*cos;
  const reach=enemy.chargeUntil>time?CHARGE_SPEED*(enemy.chargeUntil-time):CHARGE_SPEED*CHARGE_DURATION;
  return ahead>=0&&ahead<=reach+1&&Math.abs(dx*cos-dz*sin)<1;
}
function updateSupport(near,danger){
  if(partner.pending?.kind==='taunt'&&danger)partner.pending=null;
  const signal=partner.pending;
  if(signal){
    if(signal.kind==='shield'){
      if(!danger){partner.pending=null;partner.shieldMarch=null;return;}
      signal.target=danger;
      if(distance(player,partner)>=SHIELD_RADIUS)return;
    }
    if(time<signal.at)return;
    partner.pending=null;
    partner.activated=time;
    partner.next=time+4.7;
    if(signal.kind==='shield'){
      partner.bait=0;
      const march=partner.shieldMarch;
      partner.shield=time+(march?.goal?SHIELD_MARCH_TIME:2.7);
      if(march)march.stage=march.goal?'moving':'holding';
      partner.energy-=29;
      if(memory?.shield>=2)partner.next-=.75;
      partner.behavior='방패 전개';
      sfx('shield');
    }else{
      partner.bait=time+3.2;partner.tauntId++;
      partner.energy-=24;
      partner.behavior='교란 중';
      sfx('taunt');
    }
    return;
  }
  if(time<partner.next||partner.energy<30||partner.shield>time||!near?.hp)return;
  const reachable=danger&&distance(player,partner)<SHIELD_RADIUS+2.15;
  const tauntRange=memory?.taunt>=2?8:5;
  const canTaunt=!danger&&partner.bait<=time&&partner.hp>=28&&distance(player,near)<tauntRange&&
    !occluded(player,near)&&!occluded(partner,near)&&(!partner.scout||partner.scout.contact);
  if(!reachable&&!canTaunt)return;
  const kind=reachable?'shield':'taunt';
  const lead=reachable ? .17 : .84;
  const target=danger||near;
  partner.pending={kind,start:time,at:time+lead,target};
  partner.shieldMarch=reachable?planShieldMarch(target):null;
  partner.behavior=kind==='shield'?'방패 준비':'교란 준비';
  sfx(kind==='shield'?'shieldCue':'tauntCue');
}
function taunted(e){return partner.hp>0&&partner.bait>time&&distance(e,partner)<TAUNT_RADIUS;}
function navigable(point){
  const limit=room===1&&phase==='fight'?22.85:54.35;
  return {x:clamp(point.x,-7.42,7.42),z:clamp(point.z,1.1,limit)};
}
function openPositions(points){
  return points.map(navigable).filter(point=>!solid(point.x,point.z,.49));
}
function routeAroundCover(goal,from=partner){
  if(!occluded(from,goal,.40))return goal;
  const corners=cover.flatMap(c=>[-1,1].flatMap(x=>[-1,1].map(z=>({
    x:c.x+x*(c.w/2+.61),z:c.z+z*(c.d/2+.61)
  }))));
  const nodes=[from,goal,...openPositions(corners)];
  const costs=nodes.map((_,i)=>i===0?0:Infinity);
  const first=nodes.map(()=>null);
  const visited=new Set();
  while(visited.size<nodes.length){
    let current=-1;
    for(let i=0;i<nodes.length;i++){
      if(!visited.has(i)&&(current<0||costs[i]<costs[current]))current=i;
    }
    if(current<0||!Number.isFinite(costs[current]))break;
    if(current===1)return first[current];
    visited.add(current);
    for(let i=1;i<nodes.length;i++){
      if(visited.has(i)||occluded(nodes[current],nodes[i],.40))continue;
      const cost=costs[current]+distance(nodes[current],nodes[i]);
      if(cost<costs[i]){costs[i]=cost;first[i]=first[current]||nodes[i];}
    }
  }
  return null;
}
function steerPartner(goal,speed,dt){
  const [destination]=openPositions([goal]);
  if(!destination){partner.route=null;return;}
  if(distance(partner,destination)<.38)return;
  if(!partner.route||time>=partner.route.until||distance(destination,partner.route.goal)>1||
      (partner.route.step&&distance(partner,partner.route.step)<.35)){
    partner.route={goal:destination,step:routeAroundCover(destination),until:time+.32};
  }
  if(partner.route.step)toward(partner,partner.route.step,speed,dt);
}
function safePosition(threat){
  const candidates=cover.flatMap(coverEdges).filter(p=>distance(p,player)<9&&occluded(p,threat));
  candidates.sort((a,b)=>distance(a,partner)-distance(b,partner));
  return candidates[0]||navigable({x:player.x,z:player.z-2});
}
function coverEdges(crate){
  return openPositions([
    {x:crate.x-crate.w/2-.8,z:crate.z},{x:crate.x+crate.w/2+.8,z:crate.z},
    {x:crate.x,z:crate.z-crate.d/2-.8},{x:crate.x,z:crate.z+crate.d/2+.8}
  ]);
}
function pressuringPartner(enemy){
  return enemy.hp>0&&enemy.target===partner&&enemy.redirectUntil<=time&&
    distance(enemy,partner)<RESCUE_RANGE&&!occluded(enemy,partner);
}
function rescueCover(enemies){
  const candidates=cover.flatMap(coverEdges).filter(p=>distance(p,partner)<12&&distance(p,player)<14);
  const exposure=point=>enemies.filter(enemy=>enemy.hp&&distance(enemy,point)<RESCUE_RANGE&&!occluded(enemy,point)).length;
  const score=p=>exposure(p)*11+distance(p,partner)+Math.max(0,distance(p,player)-7)*.65;
  candidates.sort((a,b)=>score(a)-score(b));
  return candidates.find(point=>routeAroundCover(point))||null;
}
function updateRescue(alive,dt){
  let rescue=partner.rescue;
  const pressure=alive.filter(pressuringPartner);
  if(!rescue){
    const openingWeakPoint=partner.bait>time&&time-partner.activated<WEAK_DURATION&&partner.hp>40;
    if(phase!=='fight'||time<partner.rescueNext||partner.shield>time||
        openingWeakPoint||(pressure.length<2&&!(pressure.length===1&&partner.hp<=40)))return false;
    const goal=rescueCover(alive);
    if(!goal)return false;
    rescue=partner.rescue={stage:'retreat',goal,start:time,replanAt:time+.85};
    partner.rescueNext=time+RESCUE_COOLDOWN;
    partner.pending=null;partner.bait=0;partner.shield=0;
    partner.shieldMarch=null;partner.positionPlan=null;partner.route=null;
    announce('파트너: 엄호 부탁해! 엄폐물로 빠질게.',2.5);
    sfx('rescue');
  }
  if((time-rescue.start>12&&partner.repair===0)||distance(player,partner)>15){
    partner.rescue=null;
    return false;
  }
  const reached=distance(partner,rescue.goal)<.46;
  const exposed=alive.some(e=>e.hp&&distance(e,rescue.goal)<RESCUE_RANGE&&!occluded(rescue.goal,e));
  if(time>=rescue.replanAt&&exposed&&(!reached||pressure.length)){
    const alternative=rescueCover(alive);
    rescue.replanAt=time+1.05;
    if(alternative&&distance(alternative,rescue.goal)>.75){
      rescue.goal=alternative;rescue.stage='retreat';partner.route=null;
    }
  }
  if(distance(partner,rescue.goal)>=.46){
    rescue.stage='retreat';
    partner.behavior='엄폐로 이탈';
    steerPartner(rescue.goal,pressure.length?4.8:6.25,dt);
  }else if(pressure.length){
    rescue.stage='retreat';
    partner.behavior='엄호 대기';
  }else{
    if(rescue.stage!=='ready'){
      rescue.stage='ready';
      announce(partner.hp<100&&partner.kits?'파트너: 엄폐했어. 가까이에서 수리해줘.':'파트너: 엄폐했어.',2.2);
    }
    partner.behavior=partner.repair?'수리 중':'엄폐 · 수리 대기';
    if(partner.hp===100||!partner.kits)rescue.releaseAt??=time+1.5;
    if(rescue.releaseAt&&time>=rescue.releaseAt){partner.rescue=null;return false;}
  }
  return true;
}
function shieldLead(threat){
  const d=Math.max(1,distance(player,threat));
  const x=(threat.x-player.x)/d,z=(threat.z-player.z)/d;
  return openPositions([
    {x:player.x+x*1.3+z*.68,z:player.z+z*1.3-x*.68},
    {x:player.x+x*1.3-z*.68,z:player.z+z*1.3+x*.68},player
  ])[0]||player;
}
function planShieldMarch(threat){
  const d=Math.max(1,distance(player,threat));
  const fx=(threat.x-player.x)/d,fz=(threat.z-player.z)/d;
  const options=[];
  for(const crate of cover){
    if(room===1&&crate.z>=24||room===2&&crate.z<27)continue;
    for(const point of coverEdges(crate)){
      const dx=point.x-player.x,dz=point.z-player.z,travel=distance(player,point);
      const forward=dx*fx+dz*fz;
      if(forward<1.35||travel<2.5||travel>8.6||!occluded(point,threat))continue;
      options.push({point,score:travel-forward*.28+(occluded(player,point,.4)?2:0)});
    }
  }
  options.sort((a,b)=>a.score-b.score);
  return {goal:options[0]?.point||null,stage:'preparing'};
}
function pickShieldPosition(threat){
  const march=partner.shieldMarch;
  if(partner.pending?.kind==='shield')return {kind:'shield',goal:shieldLead(threat),speed:7.4};
  if(!march?.goal)return {kind:'shield',goal:shieldLead(threat),speed:5.4};
  if(distance(partner,march.goal)<.45){
    march.stage='arrived';
    return {kind:'shield',goal:partner,speed:0};
  }
  const gap=distance(player,partner);
  if(gap>SHIELD_RADIUS-.3||(march.stage==='waiting'&&gap>2.28)){
    march.stage='waiting';
    return {kind:'shield',goal:partner,speed:0};
  }
  march.stage='moving';
  return {kind:'shield',goal:march.goal,speed:3.45};
}
function pickPosition(threat){
  const old=partner.positionPlan;
  const gap=distance(player,partner);
  const shield=partner.shield>time||partner.pending?.kind==='shield';
  const bait=partner.bait>time||partner.pending?.kind==='taunt';
  if(shield&&threat)return pickShieldPosition(threat);
  if(gap>11||(old?.kind==='regroup'&&gap>4.8)){
    return {kind:'regroup',goal:player,speed:8.2};
  }
  // Remember the chosen position for a short beat. Camera movement does not
  // reset it, so the partner can hold an angle while the player looks around.
  const kind=threat?
    (bait?'bait':(partner.hp<=38||partner.energy<17)?'cover':'flank'):
    (phase==='transit'?'scout':'hold');
  if(old?.kind===kind&&time<old.until&&distance(player,old.goal)<9&&
      (!old.target||old.target.hp))return old;
  let goal=partner;
  if(kind==='cover'){
    goal=safePosition(threat);
  }else if(kind==='scout'){
    const ahead=Math.min(31,player.z+4.5);
    goal=openPositions([{x:partner.x<0?-2.2:2.2,z:ahead},{x:0,z:ahead}])[0]||player;
  }else if(kind==='flank'||kind==='bait'){
    const d=Math.max(1,distance(player,threat)),dx=(threat.x-player.x)/d,dz=(threat.z-player.z)/d;
    const forward=kind==='bait'?4.3:clamp(d*.38,1.9,4.2);
    const options=openPositions([-1,1].flatMap(side=>[3.1,4.8].map(offset=>({
      x:player.x+dx*forward+side*dz*offset,z:player.z+dz*forward-side*dx*offset
    }))));
    const score=p=>{
      const line=occluded(p,threat)?-3.2:2;
      const width=Math.abs((p.x-player.x)*dz-(p.z-player.z)*dx);
      const safety=clamp((distance(p,threat)-3)/2,-2,2);
      return line+width*.4+safety-distance(p,partner)*.26;
    };
    options.sort((a,b)=>score(b)-score(a));
    goal=options[0]||player;
  }
  return {kind,goal:{x:goal.x,z:goal.z},target:threat,until:time+1.65,speed:kind==='bait'?6:4.9};
}
function crossingCover(threat,heading){
  const options=[];
  for(const crate of cover){
    if(room===1&&crate.z>=24||room===2&&crate.z<27)continue;
    for(const point of coverEdges(crate)){
      const travel=distance(player,point);
      const alignment=((point.x-player.x)*heading.x+(point.z-player.z)*heading.z)/travel;
      if(travel<1.8||travel>9||alignment<.80||!occluded(point,threat)||occluded(player,point,.36))continue;
      options.push({point,score:alignment*4-travel*.23});
    }
  }
  options.sort((a,b)=>b.score-a.score);
  return options[0]?.point;
}
function crossfireAngle(threat){
  const offset=distance(player,threat);
  if(offset<2)return null;
  const x=(threat.x-player.x)/offset,z=(threat.z-player.z)/offset;
  const previous=Math.atan2(partner.x-threat.x,partner.z-threat.z);
  const points=openPositions([-1,1].flatMap(side=>[.5,2.5].map(forward=>({
    x:player.x+x*forward+side*z*4.3,z:player.z+z*forward-side*x*4.3
  }))));
  const options=points.map(point=>{
    const angle=Math.atan2(point.x-threat.x,point.z-threat.z)-previous;
    return {point,width:1-Math.cos(angle),travel:distance(partner,point)};
  }).filter(({point,width,travel})=>width>.055&&travel>2.2&&distance(point,threat)>3&&
    !occluded(point,threat)&&routeAroundCover(point));
  options.sort((a,b)=>(b.width-a.width)*10+(a.travel-b.travel)*.24);
  return options[0]?.point;
}
function fireSupport(alive,covering=false){
  if(time<partner.fireAt||partner.energy<8)return;
  const target=alive.filter(e=>e.hp&&distance(partner,e)<19&&!occluded(partner,e))
    .sort((a,b)=>supportThreat(b)-supportThreat(a))[0];
  if(!target)return;
  partner.yaw=Math.atan2(target.x-partner.x,target.z-partner.z);
  damageEnemy(target,covering?5:6+(memory?.fire||0)*2,false);
  target.marked=Math.max(target.marked,time+.8);
  partner.energy-=6;partner.fireAt=time+(covering ? .76 : memory?.fire ? .95 : 1.6);
  if(covering){
    if(partner.scout)partner.scout.contact=true;
    if(target.hp&&!target.chargeUntil){
      if(!target.melee||target.aimAt)interruptEnemy(target,.68);
    }
    partner.coverShot={x:target.x,z:target.z,until:time+.13};
    sfx('cover');
  }
}
function updateCrossCover(alive,near,dt,heading){
  if(phase!=='fight'||!near||partner.pending||partner.shield>time||partner.bait>time||
      partner.repair||partner.hp<=38||player.hp<32||distance(player,partner)>11){
    partner.cross=null;
    return false;
  }
  let cross=partner.cross;
  if(!cross){
    if(!heading||time<partner.crossNext||partner.energy<28)return false;
    const guns=alive.filter(e=>e.hp&&!e.melee&&distance(player,e)<19);
    const threat=guns.find(e=>e.target===player&&!occluded(player,e))||guns[0];
    if(!threat||!alive.some(e=>e.hp&&distance(partner,e)<19&&!occluded(partner,e)))return false;
    const goal=crossingCover(threat,heading);
    if(!goal)return false;
    cross=partner.cross={stage:'cover',goal,until:time+4,initialDistance:distance(player,goal)};
    if(partner.scout)partner.scout.stage='done';
    partner.crossNext=time+7;
    partner.fireAt=Math.min(partner.fireAt,time+.18);
    partner.route=null;
  }
  if(time>=cross.until||(cross.stage==='cover'&&distance(player,cross.goal)>cross.initialDistance+1.6)){
    partner.cross=null;
    return false;
  }
  if(cross.stage==='cover'&&distance(player,cross.goal)<1.14){
    const threat=alive.filter(e=>e.hp&&!e.melee).sort((a,b)=>distance(player,a)-distance(player,b))[0]||near;
    const angle=crossfireAngle(threat);
    if(!angle){partner.cross=null;return false;}
    cross.stage='move';cross.goal=angle;cross.until=time+3.2;
    partner.route=null;
  }
  if(cross.stage==='move'){
    if(distance(partner,cross.goal)<.48){
      partner.positionPlan={kind:'flank',goal:cross.goal,target:near,until:time+1.7,speed:0};
      partner.cross=null;
      return false;
    }
    partner.behavior='새 사격 각도로 이동';
    steerPartner(cross.goal,5.4,dt);
  }else{
    partner.behavior='교차 엄호 중';
  }
  fireSupport(alive,cross.stage==='cover');
  return true;
}
function sideScout(dt,alive){
  const scout=partner.scout;
  if(!scout||scout.stage==='done'||partner.hp<=38||partner.energy<16||distance(player,partner)>11)return false;
  if(scout.stage==='entry'&&distance(partner,SIDE_ENTRY)<.46){
    scout.stage='peek';scout.goal=SIDE_PEEK;partner.route=null;
  }
  if(scout.stage==='peek'&&distance(partner,SIDE_PEEK)<.46){
    scout.stage='check';scout.until=time+.45;
  }
  if(scout.stage==='check'&&time>=scout.until){
    scout.stage='post';scout.goal=SIDE_POST;partner.route=null;
  }
  if(scout.stage==='post'&&distance(partner,SIDE_POST)<.46){
    scout.stage='watch';
  }
  partner.behavior=scout.stage==='watch'?'옆 통로 경계 중':'옆 통로 정찰 중';
  if(scout.stage==='watch'||scout.stage==='check'){
    const threat=alive.find(e=>e.hp&&!occluded(partner,e))||{x:6.4,z:18};
    partner.yaw=Math.atan2(threat.x-partner.x,threat.z-partner.z);
    if(scout.contact)fireSupport(alive);
  }else{
    steerPartner(scout.goal,4.4,dt);
  }
  return true;
}
function updatePartner(dt,alive,heading){
  if(!partner.hp){partner.pending=null;partner.rescue=null;partner.cross=null;partner.behavior='무력화';return;}
  partner.energy=clamp(partner.energy+dt*(alive.length?8:18),0,100);
  const near=alive.slice().sort((a,b)=>distance(player,a)-distance(player,b))[0];
  const danger=alive.find(threatensPlayer);
  const handleDefense=danger||partner.pending?.kind==='shield';
  if(near&&phase==='fight'&&handleDefense)updateSupport(near,danger);
  const shielding=partner.pending?.kind==='shield'||partner.shield>time;
  if(updateRescue(alive,dt)){partner.cross=null;return;}
  if(!shielding&&updateCrossCover(alive,near,dt,heading))return;
  if(shielding)partner.cross=null;
  if(near&&phase==='fight'&&!shielding&&!handleDefense)updateSupport(near,danger);
  if(!near||phase!=='fight')partner.pending=null;
  const isServicing=keys.has('KeyE')&&partner.kits>0&&partner.hp<100&&distance(player,partner)<2.9;
  if(!isServicing&&!partner.pending&&partner.shield<=time&&partner.bait<=time&&sideScout(dt,alive))return;
  const plan=pickPosition(near);
  partner.positionPlan=plan;
  const labels={shield:'방패 전개',bait:'교란 중',cover:'엄폐로 후퇴',flank:'측면 확보',scout:'앞쪽 정찰',regroup:'플레이어에게 복귀',hold:'위치 사수'};
  partner.behavior=isServicing?'수리 대기':partner.pending?
    (partner.pending.kind==='shield'?'방패 준비':'교란 준비'):labels[plan.kind];
  if(!isServicing&&plan.speed>0)steerPartner(plan.goal,plan.speed,dt);
  if(!near||phase!=='fight')return;
  if(distance(partner,plan.goal)<.65)partner.yaw=Math.atan2(near.x-partner.x,near.z-partner.z);
  if(!partner.pending&&!isServicing)fireSupport(alive);
}
function supportThreat(enemy){
  return (enemy.target===player&&enemy.aimAt?8:0)+(taunted(enemy)?2:0)-distance(player,enemy)*.33;
}
function chargeStep(enemy,dt){
  const advance=CHARGE_SPEED*Math.min(dt,Math.max(0,enemy.chargeUntil-(time-dt)));
  const next={x:enemy.x+Math.sin(enemy.yaw)*advance,z:enemy.z+Math.cos(enemy.yaw)*advance};
  const blocked=solid(next.x,next.z,.4);
  if(!blocked){enemy.x=next.x;enemy.z=next.z;}
  const target=enemy.target;
  const hit=!blocked&&target?.hp&&distance(enemy,target)<1&&!occluded(enemy,target);
  if(hit)enemyHit(target,18,21);
  if(blocked||hit||time>=enemy.chargeUntil){
    enemy.chargeUntil=0;enemy.fireAt=time+1.10;
  }
}
function updateCharger(enemy,focus,dt){
  if(enemy.aimAt){
    if(time<enemy.aimAt)return;
    enemy.aimAt=0;enemy.chargeUntil=time+CHARGE_DURATION;
    return;
  }
  enemy.target=focus;
  const range=distance(enemy,focus),visible=!occluded(enemy,focus,.25);
  if(visible&&range<=3.9&&time>=enemy.fireAt){
    enemy.yaw=Math.atan2(focus.x-enemy.x,focus.z-enemy.z);
    enemy.aimAt=time+CHARGE_WINDUP;sfx('charge');
    return;
  }
  if(visible){
    if(range>1.55)toward(enemy,focus,3.55,dt);
    return;
  }
  if(!enemy.pursuit||time>=enemy.pursuit.until){
    const [goal]=openPositions([focus]);
    enemy.pursuit={step:goal&&routeAroundCover(goal,enemy),until:time+.28};
  }
  if(enemy.pursuit.step)toward(enemy,enemy.pursuit.step,3.55,dt);
}
function updateEnemy(e,dt){
  if(!e.hp||e.staggerUntil>time)return;
  if(e.chargeUntil){chargeStep(e,dt);return;}
  const humanDistance=distance(e,player),robotDistance=distance(e,partner);
  const redirected=e.redirectUntil>time;
  const bait=!redirected&&taunted(e);
  const focus=!redirected&&partner.hp>0&&(bait||robotDistance+2.0<humanDistance)?partner:player;
  if(bait&&e.weakTaunt!==partner.tauntId){
    e.target=partner;
    e.yaw=Math.atan2(partner.x-e.x,partner.z-e.z);
    const side=(player.x-e.x)*Math.cos(e.yaw)-(player.z-e.z)*Math.sin(e.yaw);
    e.weakSide=side>=0?1:-1;
    e.weakUntil=time+WEAK_DURATION;
    e.weakTaunt=partner.tauntId;
    e.aimAt=0;
    e.fireAt=Math.max(e.fireAt,time+.3);
  }
  if(e.melee){updateCharger(e,focus,dt);return;}
  if(!e.aimAt){
    e.target=focus;
    if(distance(e,focus)>5.4||occluded(e,focus))toward(e,focus,2.65,dt);
    e.yaw=Math.atan2(focus.x-e.x,focus.z-e.z);
    if(time>=e.fireAt&&distance(e,focus)<14&&!occluded(e,focus)){e.aimAt=time+.57;sfx('enemy');}
    return;
  }
  if(time<e.aimAt)return;
  const target=e.target;e.aimAt=0;e.fireAt=time+1.45;
  if(!target||!target.hp||distance(e,target)>16||occluded(e,target))return;
  enemyHit(target,10,16);
}
function enemyHit(target,humanDamage,robotDamage){
  if(target===player&&partner.shield>time&&partner.hp&&distance(player,partner)<SHIELD_RADIUS){
    flash('safe');sfx('shield');announce('파트너의 방패가 공격을 막았어.',1);return;
  }
  if(target===player){
    player.hp=Math.max(0,player.hp-humanDamage);stats.hits++;flash('hit');sfx('hurt');
  }else{
    partner.hp=Math.max(0,partner.hp-robotDamage);partner.lastAlert=time;
    if(!partner.hp){partner.rescue=null;partner.pending=null;partner.shield=0;partner.bait=0;partner.shieldMarch=null;partner.cross=null;announce('파트너 무력화 · 가까이에서 E를 길게 눌러 재가동',4);}
  }
}
function update(dt){
  time+=dt;
  const alive=enemies.filter(e=>e.hp>0);
  let forward=Number(keys.has('KeyW'))-Number(keys.has('KeyS')),strafe=Number(keys.has('KeyD'))-Number(keys.has('KeyA'));
  const len=Math.hypot(forward,strafe)||1,speed=keys.has('ShiftLeft')||keys.has('ShiftRight')?7.4:4.65;
  const sy=Math.sin(player.yaw),cy=Math.cos(player.yaw);
  const beforeX=player.x,beforeZ=player.z;
  move(player,(sy*forward+cy*strafe)*speed*dt/len,(cy*forward-sy*strafe)*speed*dt/len);
  const dx=player.x-beforeX,dz=player.z-beforeZ,step=Math.hypot(dx,dz);
  const heading=step>0?{x:dx/step,z:dz/step}:null;
  if(alive.length){
    const closest=Math.min(...alive.map(e=>distance(player,e)));
    stats.range+=closest*dt;stats.samples+=dt;
    if(forward<0)stats.retreat+=dt;
    if(alive.every(e=>occluded(e,player)))stats.cover+=dt;
    if(player.hp<35)stats.low+=dt;
  }
  if(mouseDown)attack(false);
  const scout=partner.scout;
  if(scout&&!scout.contact){
    scout.contact=shotAt>=0||alive.some(enemy=>
      (distance(enemy,player)<9&&!occluded(enemy,player))||
      (distance(enemy,partner)<5&&!occluded(enemy,partner)));
  }
  service(dt);updatePartner(dt,alive,heading);
  if(!scout||scout.contact)for(const enemy of alive)updateEnemy(enemy,dt);
  if(!player.hp){finish(false);return;}
  if(phase==='fight'&&enemies.every(e=>!e.hp)){
    if(room===2){finish(true);return;}
    adapt();partner.pending=null;partner.shield=0;partner.bait=0;partner.shieldMarch=null;partner.cross=null;partner.crossNext=0;partner.scout=null;partner.positionPlan=null;partner.route=null;phase='transit';player.hp=Math.min(100,player.hp+25);partner.kits++;
    announce('첫 구역 정리 · 학습 결과: '+memory.kind+' · 통로를 지나 두 번째 구역으로',6);
  }
  if(phase==='transit'&&player.z>29.5){room=2;phase='fight';partner.rescue=null;enemies=buildWave(28);announce('두 번째 구역 · '+memory.kind+'으로 지원할게.',4);}
}
const ink={wall:[.22,.31,.31],steel:[.30,.40,.39],floor:[.15,.211,.224],light:[.42,.94,.75],dark:[.10,.14,.16],warm:[1,.38,.24]};
function architecture(r){
  r.box(0,-.19,27,17,.36,56,ink.floor);
  r.box(-8.35,1.55,27,.7,3.1,56,ink.wall);r.box(8.35,1.55,27,.7,3.1,56,ink.wall);
  r.box(0,1.6,.05,17,3.2,.5,ink.wall);r.box(0,1.6,55.3,17,3.2,.6,ink.wall);
  for(let z=3;z<55;z+=4){
    r.box(0,.005,z,14,.018,.035,[.27,.38,.38]);r.box(.0,.01,z,.08,.026,1.4,[.54,.48,.27]);
    for(const side of [-1,1]){
      r.box(side*7.85,1.75,z,.35,3.5,.48,ink.steel);r.box(side*7.7,1.94,z,.05,.08,.18,ink.light);
      r.box(side*7.3,.015,z,.09,.018,3.9,[.24,.43,.40]);
    }
  }
  for(const z of [5,25,30,53])r.box(0,3.6,z,16,.58,.58,ink.steel);
  for(const c of cover){
    r.box(c.x,c.h/2,c.z,c.w,c.h,c.d,ink.steel);
    r.box(c.x,c.h*.8,c.z,c.w*1.01,.12,c.d*1.015,[.61,.40,.22]);
  }
  if(room===1&&phase==='fight'){
    r.box(0,1.48,24.4,5.3,2.96,.24,[.26,.30,.30]);
    r.box(0,1.65,24.24,4.5,.13,.09,ink.warm);
  }
}
function robot(r,a,friendly){
  const down=!a.hp;
  const body=friendly?[.19,.34,.34]:a.melee?[.35,.21,.37]:[.39,.26,.23];
  const light=down?[.22,.24,.24]:friendly?(a.hp<35?ink.warm:ink.light):a.melee?[1,.56,.86]:ink.warm;
  const height=down?.20:friendly?.72:.82,yaw=a.yaw||0;
  const facing=(x,z)=>[a.x+x*Math.cos(yaw)+z*Math.sin(yaw),a.z+z*Math.cos(yaw)-x*Math.sin(yaw)];
  const part=(x,y,z,w,h,d,color)=>{
    const [px,pz]=facing(x,z);r.box(px,y,pz,w,h,d,color,yaw);
  };
  part(0,height,0,friendly?.92:1,.46,.82,!friendly&&a.flash>time?[.89,.80,.58]:body);
  for(const x of [-.32,.32]){
    part(x,down?.11:.28,.23,.22,down?.16:.46,.42,ink.dark);
    part(x,down?.11:.28,-.23,.22,down?.16:.46,.42,ink.dark);
  }
  part(0,height+.33,.24,.57,.32,.48,body);
  part(0,height+.33,.50,.42,.11,.035,light);
  if(!friendly&&a.melee){
    for(const x of [-.52,.52])part(x,.67,.34,.20,.23,.69,light);
    if(!down&&(a.aimAt||a.chargeUntil)){
      for(let i=.72;i<CHARGE_SPEED*CHARGE_DURATION;i+=.51){
        const [x,z]=facing(0,i);
        if(solid(x,z,.4))break;
        r.box(x,.065,z,.48,.032,.29,[1,.38,.71],yaw);
      }
      part(0,height+.64,.15,.38,.12,.26,[1,.61,.94]);
    }
  }else if(!friendly&&a.aimAt){
    part(0,height+.61,.08,.25,.12,.23,[1,.71,.25]);
    part(.38,height,.69,.17,.14,.53,ink.warm);
  }
  if(friendly&&a.hp)drawSupport(r,a,yaw);
  if(!friendly){
    const weak=weakPoint(a);
    if(weak){
      r.box(weak.x,weak.y,weak.z,.105,.32,.28,[1,.90,.40],yaw);
      r.box(weak.x+weak.nx*.048,weak.y,weak.z+weak.nz*.048,.045,.16,.14,[1,1,.83],yaw);
    }
  }
}
function drawSupport(r,a,yaw){
  if(a.coverShot?.until>time){
    const shot=a.coverShot,length=distance(a,shot);
    r.box((a.x+shot.x)/2,1.03,(a.z+shot.z)/2,.036,.036,length,[.45,.77,1],
      Math.atan2(shot.x-a.x,shot.z-a.z));
  }
  if(a.rescue){
    const color=a.rescue.stage==='ready'?[.54,1,.65]:[1,.44,.34];
    r.box(a.x,1.46,a.z,.24,.14,.24,color);
    if(a.rescue.stage!=='ready')drawSupportRoute(r,a,routeWaypoint(a.rescue.goal),color);
    return;
  }
  const activeShield=a.shield>time, activeBait=a.bait>time;
  const pending=a.pending;
  if(visibleScout()){
    const color=[.53,.92,.66];
    r.box(a.x,1.46,a.z,.22,.14,.22,color);
    if(a.scout.stage!=='watch')drawSupportRoute(r,a,routeWaypoint(a.scout.goal),color);
    return;
  }
  if(a.cross){
    const color=[.44,.73,1];
    r.box(a.x,1.46,a.z,.24,.14,.24,color);
    if(a.cross.stage==='move')drawSupportRoute(r,a,routeWaypoint(a.cross.goal),color);
    return;
  }
  if(!pending&&!activeShield&&!activeBait)return;
  const isShield=activeShield||pending?.kind==='shield';
  const color=isShield?[.28,1,.86]:[1,.56,.17];
  r.box(a.x,1.46,a.z,.20,.14,.20,color);
  if(isShield){
    const count=32;
    for(let i=0;i<count;i++){
      if(!activeShield&&i%2===1)continue;
      const angle=i*Math.PI*2/count;
      r.box(a.x+Math.sin(angle)*SHIELD_RADIUS,.054,a.z+Math.cos(angle)*SHIELD_RADIUS,.61,.026,.07,color,angle);
    }
    if(activeShield&&a.shieldMarch?.stage!=='arrived')drawSupportRoute(r,a,shieldWaypoint(),color);
    if(activeShield)for(let i=-3;i<=3;i++){
      const angle=i*.35+yaw,x=a.x+Math.sin(angle)*1.15,z=a.z+Math.cos(angle)*1.15;
      r.box(x,.29,z,.31,.055,.045,color,angle);
      r.box(x,1.55,z,.31,.055,.045,color,angle);
      r.box(x,.92,z,.038,1.25,.045,[.20,.72,.62],angle);
    }
  }else{
    const elapsed=time-(pending?.start??a.activated);
    const radius=1.0+(Math.max(0,elapsed)*7)%4.4;
    for(let i=0;i<16;i++){
      const angle=i*Math.PI/8;
      r.box(a.x+Math.sin(angle)*radius,.07,a.z+Math.cos(angle)*radius,.21,.04,.12,color,angle);
    }
  }
}
function gun(r){
  const c=player, side=.31, front=.49, sy=Math.sin(c.yaw),cy=Math.cos(c.yaw);
  const x=c.x+cy*side+sy*front,z=c.z-sy*side+cy*front;
  const y=c.y-.29+Math.sin(c.pitch)*.4;
  const gl=r.gl;gl.disable(gl.DEPTH_TEST);
  r.box(x,y,z,.12,.15,.37,ink.dark,c.yaw);
  r.box(x,y+.08,z,.11,.025,.26,ink.steel,c.yaw);
  if(time-shotAt<.055)r.box(x+sy*.27,y+.015,z+cy*.27,.10,.095,.1,[1,.72,.25],c.yaw);
  gl.enable(gl.DEPTH_TEST);
}
function draw(){
  render.begin(player);architecture(render);
  for(const e of enemies)robot(render,e,false);
  robot(render,partner,true);if(started)gun(render);
}
function addSupportMarker(container,subject,height,text,kind){
  if(occluded(player,subject))return;
  const point=render.project(subject.x,height,subject.z);
  if(!point||point.x<5||point.x>95||point.y<8||point.y>92)return;
  const marker=document.createElement('span');
  marker.className='support-marker '+kind;
  marker.textContent=text;marker.style.left=point.x+'%';marker.style.top=point.y+'%';
  container.append(marker);
}
function movementArrow(point,origin=player){
  const angle=Math.atan2(point.x-origin.x,point.z-origin.z)-player.yaw;
  const arrows=['↑','↗','→','↘','↓','↙','←','↖'];
  return arrows[(Math.round(angle/(Math.PI/4))%8+8)%8];
}
function shieldWaypoint(){
  const march=partner.shieldMarch;
  if(!march?.goal)return null;
  return march.stage==='moving'?routeWaypoint(march.goal):march.goal;
}
function routeWaypoint(goal){
  return partner.route?.step&&distance(partner.route.goal,goal)<.8?partner.route.step:goal;
}
function drawSupportRoute(r,a,waypoint,color){
  if(!waypoint)return;
  const dx=waypoint.x-a.x,dz=waypoint.z-a.z,length=Math.hypot(dx,dz);
  if(length<.4)return;
  const x=dx/length,z=dz/length,yaw=Math.atan2(dx,dz);
  for(let at=.55;at<Math.min(length,5);at+=.68){
    r.box(a.x+x*at,.06,a.z+z*at,.12,.035,.36,color,yaw);
  }
}
function rescueHud(panel,markers,rescue){
  const ready=rescue.stage==='ready';
  const canRepair=partner.hp<100&&partner.kits>0;
  const threats=enemies.filter(pressuringPartner);
  const title=ready?(canRepair?'엄폐 완료 · 수리 대기':'엄폐 완료'):'엄호 요청';
  panel.hidden=false;panel.dataset.kind='rescue';panel.dataset.stage=rescue.stage;
  const headline=(ready?'＋ ':'! ')+title;
  if($('supportTitle').textContent!==headline)$('supportTitle').textContent=headline;
  $('supportInfo').textContent=ready?(canRepair?'파트너 가까이에서 E 길게':'안전한 위치로 이동했어'):
    threats.length?'표시된 적을 사격 또는 근접 공격':'파트너가 엄폐로 이동 중';
  const direction=$('supportDirection');
  direction.hidden=false;
  direction.textContent=ready?'파트너 위치 '+movementArrow(partner):'이탈 경로 '+movementArrow(routeWaypoint(rescue.goal));
  $('supportTimer').hidden=true;
  addSupportMarker(markers,partner,1.83,ready?(canRepair?'수리 대기':'엄폐 완료'):'이탈 중',ready?'rescue-safe':'rescue');
  if(!ready)addSupportMarker(markers,rescue.goal,.44,'목표 엄폐','rescue-route');
  for(const enemy of threats)addSupportMarker(markers,enemy,1.97,'엄호 대상','rescue');
}
function crossHud(panel,markers,cross){
  const covering=cross.stage==='cover';
  const title=covering?'교차 엄호 중':'파트너 측면 이동';
  panel.hidden=false;panel.dataset.kind='cross';panel.dataset.stage=cross.stage;
  if($('supportTitle').textContent!==title)$('supportTitle').textContent=title;
  $('supportInfo').textContent=covering?'파트너가 이 자리에서 적을 견제 중':'엄폐 도착 · 파트너가 새로운 사격 각도를 잡는 중';
  const direction=$('supportDirection');
  direction.hidden=false;
  direction.textContent=covering?'이동할 엄폐물 '+movementArrow(cross.goal):
    '파트너 이동 방향 '+movementArrow(routeWaypoint(cross.goal),partner);
  $('supportTimer').hidden=true;
  addSupportMarker(markers,partner,1.83,covering?'엄호 중':'이동 중','cross');
  addSupportMarker(markers,cross.goal,.44,covering?'이동할 엄폐물':'새 사격 위치','cross');
}
function visibleScout(){
  return partner.scout&&(partner.behavior==='옆 통로 정찰 중'||partner.behavior==='옆 통로 경계 중');
}
function scoutHud(panel,markers){
  const scout=partner.scout;
  const watching=scout.stage==='watch';
  panel.hidden=false;panel.dataset.kind='scout';panel.dataset.stage=scout.stage;
  if($('supportTitle').textContent!==partner.behavior)$('supportTitle').textContent=partner.behavior;
  $('supportInfo').textContent=watching?'경계 위치 확보 · 파트너가 통로를 감시 중':'파트너가 오른쪽 통로를 확인 중';
  const direction=$('supportDirection');
  direction.hidden=false;
  direction.textContent=watching?'파트너 위치 '+movementArrow(partner):'파트너 이동 방향 '+movementArrow(routeWaypoint(scout.goal),partner);
  $('supportTimer').hidden=true;
  addSupportMarker(markers,partner,1.83,watching?'경계 중':'정찰 중','scout');
  if(!watching)addSupportMarker(markers,scout.goal,.44,'정찰 위치','scout');
}
function supportHud(markers){
  const panel=$('support');
  if(partner.hp&&partner.rescue){rescueHud(panel,markers,partner.rescue);return;}
  if(partner.hp&&partner.cross){crossHud(panel,markers,partner.cross);return;}
  if(partner.hp&&visibleScout()){scoutHud(panel,markers);return;}
  $('supportTimer').hidden=false;
  const pending=partner.pending;
  const shield=partner.shield>time,bait=partner.bait>time;
  const kind=shield||pending?.kind==='shield'?'shield':'taunt';
  panel.hidden=!partner.hp||(!pending&&!shield&&!bait)||phase!=='fight';
  if(panel.hidden){
    if($('supportTitle').textContent)$('supportTitle').textContent='';
    return;
  }
  panel.dataset.kind=kind;
  panel.dataset.stage=pending?'ready':'active';
  const angle=Math.atan2(partner.x-player.x,partner.z-player.z)-player.yaw;
  const direction=Math.cos(angle)<-.55?'↓':Math.sin(angle)>.35?'→':Math.sin(angle)<-.35?'←':'↑';
  const member=distance(player,partner)<SHIELD_RADIUS;
  const title=pending?(kind==='shield'?'방패 준비':'교란 준비'):(shield?'방패 전개':'교란 중');
  const headline=(kind==='shield'?'◇ ':'◎ ')+title;
  if($('supportTitle').textContent!==headline)$('supportTitle').textContent=headline;
  $('supportInfo').textContent=pending?
    (kind==='shield'?'파트너에게 접근 '+direction:'적의 시선이 돌아가면 공격') :
    shield?(member?'보호 범위 안':'보호 범위 밖 · 파트너 '+direction):'노란 측면 약점을 공격';
  const march=partner.shieldMarch;
  const follow=$('supportDirection');
  follow.hidden=kind!=='shield';
  if(kind==='shield'){
    const waypoint=shieldWaypoint();
    follow.textContent=march?.stage==='arrived'?'엄폐물 도착 · 방패 유지':
      march?.stage==='waiting'?'대기 중 · 파트너에게 접근 '+movementArrow(partner):
      waypoint?'다음 엄폐물 '+movementArrow(waypoint)+' · 보호 범위 안에서 따라가기':
      '이 자리에서 엄호';
    if(march?.goal&&shield)addSupportMarker(markers,march.goal,.44,'다음 엄폐','shield-route');
  }
  const timer=$('supportTimer');
  const remaining=pending?pending.at-time:(shield?partner.shield:partner.bait)-time;
  const duration=pending?pending.at-pending.start:shield?(march?.goal?SHIELD_MARCH_TIME:2.7):3.2;
  timer.value=clamp(pending?1-remaining/duration:remaining/duration,0,1);
  addSupportMarker(markers,partner,1.83,title,kind);
  if(pending?.kind==='taunt'&&pending.target.hp)addSupportMarker(markers,pending.target,1.97,'교란 예고','taunt ready');
  if(bait)for(const enemy of enemies){
    if(enemy.hp&&taunted(enemy)&&enemy.target===partner)addSupportMarker(markers,enemy,1.97,'교란됨','taunt');
  }
}
function hud(){
  const healthWarn=partner.hp<34||partner.energy<18,offline=!partner.hp;
  $('visor').classList.toggle('degraded',healthWarn);$('visor').classList.toggle('offline',offline);
  $('objective').textContent=phase==='transit'?'동료 상태 확인 · 통로 건너기':'구역 '+room+' / 2 · 남은 적 '+enemies.filter(e=>e.hp>0).length;
  $('signal').textContent=offline?'링크 단절':healthWarn?'링크 불안정':'로컬 링크 연결';
  $('hp').value=player.hp;$('hpText').textContent=player.hp+' HP';
  $('partnerHp').value=partner.hp;$('partnerText').textContent=offline?'무력화':Math.ceil(partner.hp)+'%';
  $('energy').value=partner.energy;$('energyText').textContent=Math.floor(partner.energy)+'%';
  $('weapon').textContent='사격 · 근접 | 수리 키트 '+partner.kits+'개';
  $('behavior').textContent=offline?'수리 시 연결 복구':partner.behavior+' · '+(memory?.kind||'학습 중')+' · 신뢰 '+partner.trust;
  $('notice').textContent=time<noticeUntil?toast:'';
  $('interaction').textContent=distance(player,partner)<2.9&&partner.hp<100?
    partner.rescue?.stage==='retreat'?'파트너 엄폐 이동 중':
    partner.kits?(partner.repair?'수리 중 '+Math.min(100,Math.floor(partner.repair/1.1*100))+'%':'E 길게 · '+(offline?'재가동':'파트너 수리')):'수리 키트 없음':'';
  const markers=$('markers');markers.replaceChildren();supportHud(markers);
  const danger=$('danger');
  const threat=enemies.find(e=>e.hp&&e.melee&&(e.aimAt||e.chargeUntil));
  danger.hidden=!threat;
  if(threat){
    const warning=threat.chargeUntil?'돌진 중':'돌진 예고';
    const message=warning+' '+movementArrow(threat)+(threat.target===player?' · 옆으로 피하기':' · 파트너를 향함');
    if(danger.textContent!==message)danger.textContent=message;
    addSupportMarker(markers,threat,1.88,warning,'melee-danger');
  }
  $('reticle').classList.toggle('weak-hit',time<weakHitUntil);
  if(!offline)for(const enemy of enemies){
    const weak=visibleWeakPoint(enemy);
    if(!weak)continue;
    const p=render.project(weak.x,weak.y,weak.z);
    if(!p||p.x<3||p.x>97||p.y<5||p.y>95)continue;
    const marker=document.createElement('span');
    marker.className='weak-marker';
    marker.style.left=p.x+'%';marker.style.top=p.y+'%';
    marker.textContent='측면 약점 '+Math.max(0,enemy.weakUntil-time).toFixed(1)+'초';
    markers.append(marker);
  }
  if(!healthWarn)for(const enemy of enemies){
    if(!enemy.hp||(enemy.melee&&(enemy.aimAt||enemy.chargeUntil))||(taunted(enemy)&&enemy.target===partner)||(!enemy.aimAt&&enemy.marked<time&&memory?.kind!=='엄호 우선')||occluded(player,enemy))continue;
    const point=render.project(enemy.x,1.82,enemy.z);
    if(!point||point.x<3||point.x>97||point.y<3||point.y>97)continue;
    const marker=document.createElement('i');marker.className=enemy.marked>time?'marker marked':'marker';
    marker.style.left=point.x+'%';marker.style.top=point.y+'%';markers.append(marker);
  }
  if(healthWarn){$('radar').hidden=true;return;}
  $('radar').hidden=false;
  radar.clearRect(0,0,128,128);radar.strokeStyle='#47766d';radar.strokeRect(10,7,108,114);
  const plot=(a,color)=>{
    const z0=room===1?0:28,x=64+a.x*6,z=120-(a.z-z0)*4.2;
    if(z<7||z>121)return;
    radar.fillStyle=color;radar.fillRect(x-2,z-2,4,4);
  };
  plot(player,'#e2fff1');plot(partner,'#77e5cc');
  for(const e of enemies)if(e.hp&&!occluded(player,e))plot(e,'#ef865d');
}
function showOverlay(title,description,button){
  paused=true;mouseDown=false;keys.clear();if(document.pointerLockElement)document.exitPointerLock();
  $('title').textContent=title;$('description').textContent=description;$('start').textContent=button;
  $('restart').hidden=screen==='intro'||phase==='won'||phase==='lost';$('overlay').hidden=false;
}
function run(newRun){
  if(!render)return;
  if(newRun)reset();
  screen='play';started=true;paused=false;keys.clear();$('visor').hidden=false;$('overlay').hidden=true;
  if(!clockAudio)try{clockAudio=new AudioContext();}catch{}
  clockAudio?.resume().catch(()=>{});
  if(canvas.requestPointerLock){
    loadingPointer=true;
    try{const request=canvas.requestPointerLock();request?.catch(()=>{loadingPointer=false;});}catch{loadingPointer=false;}
  }
}
$('start').onclick=()=>run(!started||screen==='end');
$('restart').onclick=()=>run(true);
document.addEventListener('pointerlockchange',()=>{
  const previous=pointer;pointer=document.pointerLockElement===canvas;loadingPointer=false;
  if(previous&&!pointer&&started&&!paused&&screen==='play')showOverlay('잠시 정지','계속하면 같은 전투로 돌아가.','계속');
});
document.addEventListener('keydown',e=>{
  if(!started||paused)return;
  if(e.code==='Escape'){showOverlay('잠시 정지','계속하면 같은 전투로 돌아가.','계속');return;}
  if(['KeyW','KeyA','KeyS','KeyD','ShiftLeft','ShiftRight','KeyE','KeyF','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.code))e.preventDefault();
  keys.add(e.code);if(e.code==='KeyF'&&!e.repeat)attack(true);
});
document.addEventListener('keyup',e=>keys.delete(e.code));
document.addEventListener('mousemove',e=>{
  if(paused||(!pointer&&e.target!==canvas))return;
  player.yaw+=e.movementX*.00245;player.pitch=clamp(player.pitch-e.movementY*.00245,-1.03,1.03);
});
canvas.addEventListener('mousedown',e=>{if(!paused&&e.button===0){mouseDown=true;attack(false);}});
addEventListener('mouseup',()=>{mouseDown=false;});
addEventListener('blur',()=>{if(started&&!paused)showOverlay('잠시 정지','창으로 돌아와 계속할 수 있어.','계속');});
function frame(now){
  const dt=Math.min(.04,(now-lastFrame)/1000||0);lastFrame=now;
  if(started&&!paused){
    player.yaw+=(Number(keys.has('ArrowRight'))-Number(keys.has('ArrowLeft')))*dt*1.5;
    player.pitch=clamp(player.pitch+(Number(keys.has('ArrowUp'))-Number(keys.has('ArrowDown')))*dt*1.2,-1.03,1.03);
    update(dt);
  }
  draw();if(started)hud();requestAnimationFrame(frame);
}
try{render=new RuinRenderer(canvas);reset();requestAnimationFrame(frame);}
catch(error){$('description').textContent=error.message;$('start').disabled=true;}
