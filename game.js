'use strict';
const $=id=>document.getElementById(id);
const canvas=$('scene'), radar=$('radar').getContext('2d');
const keys=new Set();
const SHIELD_RADIUS=3.2, TAUNT_RADIUS=18;
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const cover=[
  {x:-4,z:9,w:3,d:2,h:2.4},{x:4,z:14,w:3,d:2,h:2.4},
  {x:-4,z:37,w:3,d:2,h:2.4},{x:4,z:42,w:3,d:2,h:2.4},
  {x:-5.9,z:25,w:5,d:2,h:3.1},{x:5.9,z:25,w:5,d:2,h:3.1}
];
let render, player, partner, enemies, room, phase, memory, paused=true, started=false;
let time=0,lastFrame=0,noticeUntil=0,pointer=false,clockAudio,loadingPointer=false;
let shotAt=-1,toast='', mouseDown=false, stats, screen='intro';
const observed=()=>({near:0,ranged:0,hits:0,range:0,samples:0,cover:0,retreat:0,low:0,repairs:0,saves:0});
const buildWave=offset=>[-3.4,3.4,0].map((x,i)=>({
  x,z:offset+[16,17,21][i],hp:50,fireAt:time+1+i*.45,aimAt:0,target:null,marked:0,flash:0,yaw:0
}));
function reset(){
  time=0;room=1;phase='fight';memory=null;stats=observed();shotAt=-1;mouseDown=false;
  player={x:0,z:3,y:1.65,yaw:0,pitch:0,hp:100,fireAt:0,swingAt:0};
  partner={x:2,z:5,hp:100,energy:100,trust:35,shield:0,bait:0,next:1.1,fireAt:2,repair:0,kits:3,yaw:0,pending:null,activated:0,behavior:'탐색',lastAlert:0};
  enemies=buildWave(0);announce('파트너가 첫 전투의 행동을 관찰 중이야.',3);
}
function announce(text,seconds=2){
  toast=text;noticeUntil=time+seconds;
}
function sfx(kind){
  if(!clockAudio||clockAudio.state!=='running')return;
  const at=clockAudio.currentTime, o=clockAudio.createOscillator(), g=clockAudio.createGain();
  const [from,to,vol]=({shot:[195,58,.045],melee:[330,91,.06],shield:[890,460,.045],shieldCue:[380,730,.042],tauntCue:[520,215,.055],taunt:[270,690,.06],hurt:[105,51,.065],repair:[560,840,.035],enemy:[240,150,.020]})[kind];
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
function occluded(a,b){
  for(const c of cover){
    let lo=0,hi=1;
    for(const [axis,size] of [['x','w'],['z','d']]){
      const delta=b[axis]-a[axis],min=c[axis]-c[size]/2,max=c[axis]+c[size]/2;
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
function attack(melee){
  if(paused||phase!=='fight'||player.hp<=0)return;
  const cooldown=melee?'swingAt':'fireAt';
  if(time<player[cooldown])return;
  player[cooldown]=time+(melee?.55:.20);
  stats[melee?'near':'ranged']++;
  shotAt=time;sfx(melee?'melee':'shot');
  const dir={x:Math.sin(player.yaw)*Math.cos(player.pitch),z:Math.cos(player.yaw)*Math.cos(player.pitch),y:Math.sin(player.pitch)};
  let target=null,nearest=Infinity;
  for(const enemy of enemies){
    if(!enemy.hp||occluded(player,enemy))continue;
    const x=enemy.x-player.x,y=1.08-player.y,z=enemy.z-player.z;
    const depth=x*dir.x+y*dir.y+z*dir.z, separation=Math.hypot(x,y,z);
    const miss=Math.sqrt(Math.max(0,separation**2-depth**2));
    if(depth<=0||separation>(melee?2.5:47)||miss>(melee?1.30:.67)||depth>=nearest)continue;
    nearest=depth;target=enemy;
  }
  if(target)damageEnemy(target,melee?38:15,true);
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
  if(!keys.has('KeyE')||distance(player,partner)>2.9||partner.kits===0||partner.hp>=100){partner.repair=0;return;}
  partner.repair+=dt;
  if(partner.repair<1.10)return;
  const down=partner.hp===0;
  partner.hp=Math.min(100,partner.hp+(down?48:42));
  partner.energy=Math.max(partner.energy,down?42:partner.energy);
  partner.trust=clamp(partner.trust+12,0,100);
  partner.kits--;stats.repairs++;partner.repair=0;sfx('repair');
  announce(down?'파트너 재가동 · 바이저 복구':'수리 완료 · 파트너 신뢰 상승');
}
function updateSupport(near,critical){
  const signal=partner.pending;
  if(signal){
    if(time<signal.at)return;
    partner.pending=null;
    partner.activated=time;
    partner.next=time+4.7;
    if(signal.kind==='shield'){
      partner.shield=time+2.7;
      partner.energy-=29;
      partner.behavior='방패 전개';
      sfx('shield');
    }else{
      partner.bait=time+3.2;
      partner.energy-=24;
      partner.behavior='교란 중';
      sfx('taunt');
    }
    return;
  }
  if(time<partner.next||partner.energy<30||distance(player,near)>=23)return;
  const shield=1.25+(memory?.shield||0)+(critical?4:0)+(100-player.hp)*.017+partner.trust*.008;
  const bait=1.15+(memory?.taunt||0)+(distance(player,near)<5?1.3:0)-(partner.hp<28?2:0);
  const kind=shield>=bait?'shield':'taunt';
  const lead=kind==='shield'?(critical?.45:.72):.84;
  partner.pending={kind,start:time,at:time+lead,target:near};
  partner.behavior=kind==='shield'?'방패 준비':'교란 준비';
  sfx(kind==='shield'?'shieldCue':'tauntCue');
}
function taunted(e){return partner.hp>0&&partner.bait>time&&distance(e,partner)<TAUNT_RADIUS;}
function updatePartner(dt,alive){
  if(!partner.hp){partner.pending=null;partner.behavior='무력화';return;}
  partner.energy=clamp(partner.energy+dt*(alive.length?8:18),0,100);
  const near=alive.slice().sort((a,b)=>distance(player,a)-distance(player,b))[0];
  const critical=player.hp<32;
  const intent=partner.pending?(partner.pending.kind==='shield'?'방패 준비':'교란 준비'):partner.shield>time?'방패 전개':partner.bait>time?'교란 중':near?'추종 · 엄호':'추종';
  partner.behavior=intent;
  let destination={x:player.x+Math.cos(player.yaw)*1.75,z:player.z-Math.cos(player.yaw)*.50};
  if(near&&partner.bait>time){
    const gap=distance(partner,near);
    if(gap>3.0)destination=near;else destination=partner;
  }else if(near&&(partner.shield>time||partner.pending?.kind==='shield')){
    const d=Math.max(1,distance(player,near));
    destination={x:player.x+(near.x-player.x)/d,z:player.z+(near.z-player.z)/d};
  }else if(near&&distance(player,partner)<1.06)destination={x:partner.x+1.1,z:partner.z};
  if(distance(partner,destination)>.38)toward(partner,destination,5.4,dt);
  if(!near||phase!=='fight'){partner.pending=null;return;}
  updateSupport(near,critical);
  if(!partner.pending&&time>=partner.fireAt&&partner.energy>=8&&distance(partner,near)<19&&!occluded(partner,near)){
    damageEnemy(near,6+(memory?.fire||0)*2,false);near.marked=Math.max(near.marked,time+.8);
    partner.energy-=6;partner.fireAt=time+(memory?.fire ? .95 : 1.6);
  }
}
function updateEnemy(e,dt){
  if(!e.hp)return;
  const humanDistance=distance(e,player),robotDistance=distance(e,partner);
  const bait=taunted(e);
  const focus=partner.hp>0&&(bait||robotDistance+2.0<humanDistance)?partner:player;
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
  if(target===player&&partner.shield>time&&partner.hp&&distance(player,partner)<SHIELD_RADIUS){
    flash('safe');sfx('shield');announce('파트너의 방패가 공격을 막았어.',1);return;
  }
  if(target===player){
    player.hp=Math.max(0,player.hp-10);stats.hits++;flash('hit');sfx('hurt');
  }else{
    partner.hp=Math.max(0,partner.hp-16);partner.lastAlert=time;
    if(!partner.hp){partner.pending=null;partner.shield=0;partner.bait=0;announce('파트너 무력화 · 가까이에서 E를 길게 눌러 재가동',4);}
  }
}
function update(dt){
  time+=dt;
  const alive=enemies.filter(e=>e.hp>0);
  let forward=Number(keys.has('KeyW'))-Number(keys.has('KeyS')),strafe=Number(keys.has('KeyD'))-Number(keys.has('KeyA'));
  const len=Math.hypot(forward,strafe)||1,speed=keys.has('ShiftLeft')||keys.has('ShiftRight')?7.4:4.65;
  const sy=Math.sin(player.yaw),cy=Math.cos(player.yaw);
  move(player,(sy*forward+cy*strafe)*speed*dt/len,(cy*forward-sy*strafe)*speed*dt/len);
  if(alive.length){
    const closest=Math.min(...alive.map(e=>distance(player,e)));
    stats.range+=closest*dt;stats.samples+=dt;
    if(forward<0)stats.retreat+=dt;
    if(alive.every(e=>occluded(e,player)))stats.cover+=dt;
    if(player.hp<35)stats.low+=dt;
  }
  if(mouseDown)attack(false);
  service(dt);updatePartner(dt,alive);
  for(const enemy of alive)updateEnemy(enemy,dt);
  if(!player.hp){finish(false);return;}
  if(phase==='fight'&&enemies.every(e=>!e.hp)){
    if(room===2){finish(true);return;}
    adapt();partner.pending=null;partner.shield=0;partner.bait=0;phase='transit';player.hp=Math.min(100,player.hp+25);partner.kits++;
    announce('첫 구역 정리 · 학습 결과: '+memory.kind+' · 통로를 지나 두 번째 구역으로',6);
  }
  if(phase==='transit'&&player.z>29.5){room=2;phase='fight';enemies=buildWave(28);announce('두 번째 구역 · '+memory.kind+'으로 지원할게.',4);}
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
  const body=friendly?[.19,.34,.34]:[.39,.26,.23];
  const light=down?[.22,.24,.24]:friendly?(a.hp<35?ink.warm:ink.light):ink.warm;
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
  if(!friendly&&a.aimAt){
    part(0,height+.61,.08,.25,.12,.23,[1,.71,.25]);
    part(.38,height,.69,.17,.14,.53,ink.warm);
  }
  if(friendly&&a.hp)drawSupport(r,a,yaw);
}
function drawSupport(r,a,yaw){
  const activeShield=a.shield>time, activeBait=a.bait>time;
  const pending=a.pending;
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
function supportHud(markers){
  const panel=$('support');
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
    shield?(member?'보호 범위 안':'보호 범위 밖 · 파트너 '+direction):'파트너를 노리는 적을 공격';
  const timer=$('supportTimer');
  const remaining=pending?pending.at-time:(shield?partner.shield:partner.bait)-time;
  const duration=pending?pending.at-pending.start:shield?2.7:3.2;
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
    partner.kits?(partner.repair?'수리 중 '+Math.min(100,Math.floor(partner.repair/1.1*100))+'%':'E 길게 · '+(offline?'재가동':'파트너 수리')):'수리 키트 없음':'';
  const markers=$('markers');markers.replaceChildren();supportHud(markers);
  if(!healthWarn)for(const enemy of enemies){
    if(!enemy.hp||(taunted(enemy)&&enemy.target===partner)||(!enemy.aimAt&&enemy.marked<time&&memory?.kind!=='엄호 우선')||occluded(player,enemy))continue;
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
