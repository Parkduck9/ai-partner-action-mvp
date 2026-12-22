'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function main(){
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'partner-mvp-'));
  const chrome=spawn(path.join(process.env.ProgramFiles,'Google','Chrome','Application','chrome.exe'),[
    '--headless=new','--enable-unsafe-swiftshader','--no-first-run','--remote-debugging-port=0',
    '--user-data-dir='+profile,'--window-size=1440,900','about:blank'
  ],{windowsHide:true,stdio:'ignore'});
  let ws;
  try{
    let port;
    for(let i=0;i<100&&!port;i++){
      const file=await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8').catch(()=>null);
      if(file)port=Number(file.split('\n')[0]);else await delay(100);
    }
    assert.ok(port,'Chrome debug endpoint');
    const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
    let seq=0;const pending=new Map(),errors=[];
    ws.onmessage=event=>{
      const m=JSON.parse(event.data);
      if(m.id&&pending.has(m.id)){const {resolve,reject}=pending.get(m.id);pending.delete(m.id);if(m.error)reject(m.error);else resolve(m.result);}
      if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);
    };
    function send(method,params={}){
      const id=++seq;return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
    }
    async function evaluate(expression){
      const response=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
      if(response.exceptionDetails)throw new Error(response.exceptionDetails.exception.description);
      return response.result.value;
    }
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate',{url:pathToFileURL(path.join(__dirname,'index.html')).href});
    await delay(650);
    assert.ok(await evaluate('!!render && !document.getElementById("start").disabled'));
    await evaluate('canvas.requestPointerLock=undefined;$("start").click()');
    assert.equal(await evaluate('screen'), 'play');
    const z=await evaluate('player.z');
    await send('Input.dispatchKeyEvent',{type:'keyDown',code:'KeyW',key:'w',windowsVirtualKeyCode:87});
    await delay(380);
    await send('Input.dispatchKeyEvent',{type:'keyUp',code:'KeyW',key:'w',windowsVirtualKeyCode:87});
    assert.ok(await evaluate('player.z')>z+.4);
    await evaluate('player.yaw=0;player.pitch=-.03;player.x=0;player.z=4;enemies[2].x=0;enemies[2].z=20');
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x:650,y:365,button:'left',clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:650,y:365,button:'left',clickCount:1});
    assert.equal(await evaluate('enemies[2].hp'),35);
    await evaluate('enemies[2].z=player.z+1.8;player.pitch=-.18');
    await send('Input.dispatchKeyEvent',{type:'keyDown',code:'KeyF',key:'f',windowsVirtualKeyCode:70});
    await send('Input.dispatchKeyEvent',{type:'keyUp',code:'KeyF',key:'f',windowsVirtualKeyCode:70});
    assert.equal(await evaluate('enemies[2].hp'),0);
    const transitions=await evaluate(`(()=>{
      reset();stats.near=8;enemies.forEach(e=>e.hp=0);update(.01);
      const first=memory.kind;
      player.z=30;update(.01);
      const secondRoom=room;
      Object.assign(enemies[0],{x:0,z:35});
      partner.next=0;updatePartner(.02,enemies);
      draw();hud();
      const baitPreview=partner.pending?.kind==='taunt'&&partner.bait<=time&&$('support').dataset.stage==='ready'&&$('supportTitle').textContent.includes('교란 준비');
      const baitEnergy=partner.energy;
      time=partner.pending.at;updatePartner(0,enemies);
      const taunted=partner.bait>time&&partner.energy===baitEnergy-24;
      enemies[0].x=0;enemies[0].z=player.z+5;partner.x=1;partner.z=player.z+1;
      updateEnemy(enemies[0],.01);
      draw();hud();
      const targeted=enemies[0].target===partner&&$('support').dataset.stage==='active'&&
        [...$('markers').children].some(marker=>marker.textContent==='교란됨');
      reset();stats.hits=8;adapt();const defense=memory.kind;
      partner.x=0;partner.z=player.z+1;enemies[0].x=0;enemies[0].z=player.z+4;
      enemies[0].target=player;enemies[0].aimAt=time+.57;
      partner.next=0;updatePartner(.02,enemies);
      draw();hud();
      const shieldPreview=partner.pending?.kind==='shield'&&partner.shield<=time&&$('support').dataset.stage==='ready'&&$('supportTitle').textContent.includes('방패 준비');
      time=partner.pending.at;updatePartner(0,enemies);
      draw();hud();
      const shieldActive=$('support').dataset.stage==='active'&&$('supportInfo').textContent==='보호 범위 안';
      enemies[0].target=player;enemies[0].aimAt=time+.01;time+=.02;updateEnemy(enemies[0],.01);
      const blocked=player.hp===100&&partner.shield>time;
      partner.hp=0;hud();const offline=$('visor').classList.contains('offline')&&$('radar').hidden&&$('support').hidden;
      keys.add('KeyE');service(1.11);keys.delete('KeyE');hud();
      const restored=partner.hp>0&&!$('visor').classList.contains('offline');
      return {first,secondRoom,baitPreview,taunted,targeted,defense,shieldPreview,shieldActive,blocked,offline,restored};
    })()`);
    assert.deepEqual(transitions,{first:'교란 우선',secondRoom:2,baitPreview:true,taunted:true,targeted:true,defense:'방패 우선',shieldPreview:true,shieldActive:true,blocked:true,offline:true,restored:true});
    const navigation=await evaluate(`(()=>{
      reset();
      partner.scout=null;
      partner.next=Infinity;partner.fireAt=Infinity;
      const origin={x:partner.x,z:partner.z};
      for(let i=0;i<45;i++){time+=.025;updatePartner(.025,enemies);}
      const independentlyFlanked=partner.positionPlan.kind==='flank'&&distance(origin,partner)>1.2&&distance(player,partner)>3;
      const goal=partner.positionPlan.goal;
      player.yaw=Math.PI;time+=.01;updatePartner(.01,enemies);
      const heldAngle=distance(goal,partner.positionPlan.goal)<.01;

      reset();partner.x=-4;partner.z=6.8;
      const behind={x:-4,z:11.5};
      const firstStep=routeAroundCover(behind);
      const routesAround=occluded(partner,behind,.4)&&firstStep&&Math.abs(firstStep.x+4)>1.7;
      for(let i=0;i<110;i++){time+=.025;steerPartner(behind,4.9,.025);}
      const arrived=distance(partner,behind)<.45;

      reset();partner.next=Infinity;partner.fireAt=Infinity;partner.hp=27;
      const lowPlan=pickPosition(enemies[0]);
      const looksForCover=lowPlan.kind==='cover'&&occluded(lowPlan.goal,enemies[0]);
      partner.x=1;partner.z=player.z+1;keys.add('KeyE');
      const repairAt={x:partner.x,z:partner.z};
      updatePartner(.20,enemies);
      const waitsForRepair=partner.behavior==='수리 대기'&&distance(repairAt,partner)===0;
      keys.delete('KeyE');
      phase='transit';enemies=[];player.z=24;partner.z=7;
      const returns=pickPosition(null).kind==='regroup';
      player.z=26;partner.z=25;partner.positionPlan=null;
      const scoutsAhead=pickPosition(null).goal.z>player.z+3;
      return {independentlyFlanked,heldAngle,routesAround:!!routesAround,arrived,looksForCover,waitsForRepair,returns,scoutsAhead};
    })()`);
    assert.deepEqual(navigation,{
      independentlyFlanked:true,heldAngle:true,routesAround:true,arrived:true,
      looksForCover:true,waitsForRepair:true,returns:true,scoutsAhead:true
    });
    const weakChecks=await evaluate(`(()=>{
      const aim=point=>{
        const dx=point.x-player.x,dz=point.z-player.z;
        player.yaw=Math.atan2(dx,dz);
        player.pitch=Math.atan2(point.y-player.y,Math.hypot(dx,dz));
      };
      const arrange=distanceToEnemy=>{
        reset();time=1;
        const enemy=enemies[2];
        enemies[0].hp=0;enemies[1].hp=0;
        enemy.x=0;enemy.z=10;enemy.fireAt=100;enemy.aimAt=2;enemy.target=player;
        player.x=0;player.z=10-distanceToEnemy;
        partner.x=4;partner.z=10;
        partner.pending={kind:'taunt',start:.16,at:1,target:enemy};
        const before=weakPoint(enemy)===null;
        updateSupport(enemy,false);updateEnemy(enemy,0);
        return {enemy,before};
      };
      let {enemy,before}=arrange(6);
      const retargeted=before&&enemy.target===partner&&Math.abs(enemy.yaw-Math.PI/2)<.001&&enemy.weakUntil===3;
      const weak=visibleWeakPoint(enemy);
      aim(weak);draw();hud();
      const shown=!!$('markers').querySelector('.weak-marker');
      attack(false);
      const rifleBonus=enemy.hp===24;
      hud();
      const feedback=$('reticle').classList.contains('weak-hit')&&$('notice').textContent.includes('약점 적중');
      player.fireAt=0;aim({x:enemy.x,y:1.44,z:enemy.z});attack(false);
      const bodyNormal=enemy.hp===9;
      time=2.98;updateEnemy(enemy,0);
      const notRenewed=enemy.weakUntil===3;
      time=3;hud();
      const closes=weakPoint(enemy)===null&&!$('markers').querySelector('.weak-marker');
      enemy.hp=50;player.fireAt=0;aim(weak);attack(false);
      const expiredNormal=enemy.hp===35;

      ({enemy}=arrange(2));
      aim(visibleWeakPoint(enemy));attack(true);
      const meleeBonus=enemy.hp===0;

      ({enemy}=arrange(6));
      player.x=6;player.z=10;aim({x:enemy.x,y:1.08,z:enemy.z});attack(false);
      const armorConceals=visibleWeakPoint(enemy)===null&&enemy.hp===35;
      return {retargeted,shown,rifleBonus,feedback,bodyNormal,notRenewed,closes,expiredNormal,meleeBonus,armorConceals};
    })()`);
    assert.deepEqual(weakChecks,{
      retargeted:true,shown:true,rifleBonus:true,feedback:true,bodyNormal:true,
      notRenewed:true,closes:true,expiredNormal:true,meleeBonus:true,armorConceals:true
    });
    const marchChecks=await evaluate(`(()=>{
      reset();time=1;partner.next=0;partner.fireAt=Infinity;
      const threat=enemies[2];
      Object.assign(threat,{x:0,z:18.5,target:player,aimAt:time+1});
      player.x=0;player.z=3;player.yaw=0;
      partner.x=.7;partner.z=4.4;
      updatePartner(0,[threat]);
      const goal=partner.shieldMarch.goal;
      const selectedCover=!!goal&&goal.z>player.z&&occluded(goal,threat);
      time=partner.pending.at;
      updatePartner(0,[threat]);
      draw();hud();
      const indicated=$('supportDirection').textContent.includes('다음 엄폐물')&&$('support').dataset.stage==='active';
      const original={x:partner.x,z:partner.z};
      const firstHP=player.hp;
      let movingProtected=false;
      for(let i=0;i<40;i++){
        time+=.025;
        updatePartner(.025,[threat]);
        if(!movingProtected&&distance(partner,original)>.35&&distance(player,partner)<SHIELD_RADIUS){
          const flanker={x:.25,z:player.z+5,hp:50,target:player,aimAt:time-.001};
          updateEnemy(flanker,0);
          movingProtected=player.hp===firstHP&&partner.shield>time;
        }
      }
      const waited=partner.shieldMarch.stage==='waiting'&&distance(partner,original)>.35;
      const waitAt={x:partner.x,z:partner.z};
      for(let i=0;i<8;i++){time+=.025;updatePartner(.025,[threat]);}
      const stayed=distance(partner,waitAt)<.001;
      draw();hud();
      const waitingHint=$('supportDirection').textContent.includes('대기 중');
      for(let i=0;i<95;i++){
        time+=.025;updatePartner(.025,[threat]);
        if(distance(player,partner)>1.4)toward(player,partner,4.1,.025);
      }
      draw();hud();
      const arrived=distance(partner,goal)<.45&&partner.shieldMarch.stage==='arrived'&&partner.shield>time;
      const arrivalHint=$('supportDirection').textContent.includes('엄폐물 도착');
      time=partner.shield;draw();hud();
      const expired=$('support').hidden;
      return {selectedCover,indicated,movingProtected,waited,stayed,waitingHint,arrived,arrivalHint,expired};
    })()`);
    assert.deepEqual(marchChecks,{
      selectedCover:true,indicated:true,movingProtected:true,waited:true,stayed:true,
      waitingHint:true,arrived:true,arrivalHint:true,expired:true
    });
    const rescueChecks=await evaluate(`(()=>{
      reset();time=2;partner.hp=60;partner.next=Infinity;partner.fireAt=Infinity;
      player.x=0;player.z=3;partner.x=0;partner.z=6;
      const [first,second,other]=enemies;
      Object.assign(first,{x:0,z:10,target:partner,aimAt:time+.45,fireAt:999});
      Object.assign(second,{x:2,z:10,target:player,aimAt:time+.45,fireAt:999});
      other.hp=0;
      updatePartner(0,enemies);
      const oneThreatIsFine=partner.rescue===null;
      second.target=partner;
      updatePartner(0,enemies);draw();hud();
      const goal=partner.rescue.goal;
      const requested=$('support').dataset.kind==='rescue'&&$('supportTitle').textContent.includes('엄호 요청')&&
        $('supportDirection').textContent.includes('이탈 경로')&&$('markers').textContent.includes('엄호 대상');
      const usesCover=[first,second].some(enemy=>occluded(goal,enemy));
      player.z=4;
      keys.add('KeyE');service(1.11);keys.delete('KeyE');
      const noRepairWhileRunning=partner.hp===60&&partner.kits===3;
      const moveFrom={x:partner.x,z:partner.z};
      time+=.15;updatePartner(.15,enemies);
      const movesWithoutHelp=distance(moveFrom,partner)>.35;
      const aim=enemy=>{
        player.yaw=Math.atan2(enemy.x-player.x,enemy.z-player.z);
        player.pitch=Math.atan2(1.08-player.y,distance(player,enemy));
      };
      aim(first);attack(false);
      const rangedPeel=first.target===player&&first.aimAt===0&&first.staggerUntil>time&&first.hp===35;
      player.x=2;player.z=8;
      aim(second);attack(true);
      const meleePeel=second.target===player&&second.aimAt===0&&second.hp===12;
      time+=.26;updateEnemy(second,0);
      const stickyTarget=second.target===player&&second.redirectUntil>time;
      for(let i=0;i<112&&partner.rescue?.stage!=='ready';i++){
        time+=.025;updatePartner(.025,enemies);
      }
      player.x=partner.x;player.z=partner.z+.5;
      draw();hud();
      const repairPrompt=partner.rescue?.stage==='ready'&&distance(partner,goal)<.46&&
        $('supportTitle').textContent.includes('수리 대기')&&$('interaction').textContent.includes('E 길게');
      keys.add('KeyE');service(1.11);keys.delete('KeyE');
      const repaired=partner.hp===100&&partner.kits===2&&partner.rescue===null;
      reset();time=2;partner.hp=40;partner.next=Infinity;
      Object.assign(enemies[0],{x:2,z:10,target:partner});
      updatePartner(0,enemies);
      const criticalTrigger=partner.rescue?.stage==='retreat';
      return {oneThreatIsFine,requested,usesCover,noRepairWhileRunning,movesWithoutHelp,rangedPeel,meleePeel,stickyTarget,repairPrompt,repaired,criticalTrigger};
    })()`);
    assert.deepEqual(rescueChecks,{
      oneThreatIsFine:true,requested:true,usesCover:true,noRepairWhileRunning:true,movesWithoutHelp:true,
      rangedPeel:true,meleePeel:true,stickyTarget:true,repairPrompt:true,repaired:true,criticalTrigger:true
    });
    const crossChecks=await evaluate(`(()=>{
      reset();
      for(const enemy of enemies)enemy.fireAt=Infinity;
      const from={x:partner.x,z:partner.z};
      keys.add('KeyW');keys.add('KeyA');
      update(.025);draw();hud();
      const coverGoal=partner.cross?.goal;
      const autoStarted=partner.cross?.stage==='cover'&&$('support').dataset.kind==='cross'&&
        $('supportDirection').textContent.includes('이동할 엄폐물');
      if(!coverGoal){keys.delete('KeyW');keys.delete('KeyA');return {autoStarted};}
      for(let i=0;i<17;i++)update(.025);
      const staysToCover=distance(partner,from)<.01&&partner.cross?.stage==='cover';
      const fireSuppressed=enemies.some(e=>e.hp===45&&e.staggerUntil>0);
      for(let i=0;i<45&&partner.cross?.stage==='cover';i++)update(.025);
      keys.delete('KeyW');keys.delete('KeyA');
      draw();hud();
      const angleGoal=partner.cross?.goal;
      const autoChangedAngle=partner.cross?.stage==='move'&&distance(player,coverGoal)<1.14&&
        distance(from,angleGoal)>2.2&&$('supportDirection').textContent.includes('파트너 이동 방향');
      for(let i=0;i<126&&partner.cross;i++)update(.025);
      const arrived=!!angleGoal&&!partner.cross&&distance(partner,angleGoal)<.54;
      return {autoStarted,staysToCover,fireSuppressed,autoChangedAngle,arrived};
    })()`);
    assert.deepEqual(crossChecks,{autoStarted:true,staysToCover:true,fireSuppressed:true,autoChangedAngle:true,arrived:true});
    const chargeChecks=await evaluate(`(()=>{
      const prepare=()=>{
        reset();time=3;player.x=0;player.z=8;partner.x=-7;partner.z=5;
        const enemy=enemies.find(e=>e.melee);
        enemy.x=0;enemy.z=11;
        updateEnemy(enemy,0);
        return enemy;
      };
      let chaser=prepare();
      draw();hud();
      const telegraphed=chaser.aimAt>time&&player.hp===100&&!$('danger').hidden&&
        $('danger').textContent.includes('돌진 예고');
      const facing=chaser.yaw;
      player.x=2;
      time=chaser.aimAt;updateEnemy(chaser,0);
      const committed=chaser.chargeUntil>time&&chaser.yaw===facing;
      for(let i=0;i<21;i++){time+=.025;updateEnemy(chaser,.025);}
      const sidestepWorked=player.hp===100&&chaser.chargeUntil===0&&chaser.fireAt>time;
      chaser=prepare();
      time=chaser.aimAt;updateEnemy(chaser,0);
      for(let i=0;i<21;i++){time+=.025;updateEnemy(chaser,.025);}
      const contactDamagesOnce=player.hp===82&&stats.hits===1;
      chaser=prepare();
      chaser.x=-4;chaser.z=7.35;chaser.yaw=0;chaser.aimAt=0;chaser.chargeUntil=time+.4;
      player.x=-4;player.z=10.8;
      for(let i=0;i<21;i++){time+=.025;updateEnemy(chaser,.025);}
      const coverStopsCharge=chaser.z<7.61&&player.hp===100&&chaser.chargeUntil===0;
      chaser=prepare();
      player.z=9;player.yaw=0;player.pitch=Math.atan2(1.08-player.y,2);
      attack(true);
      const meleeInterrupts=chaser.hp===12&&chaser.aimAt===0&&chaser.staggerUntil>time&&chaser.fireAt>time;
      return {telegraphed,committed,sidestepWorked,contactDamagesOnce,coverStopsCharge,meleeInterrupts};
    })()`);
    assert.deepEqual(chargeChecks,{
      telegraphed:true,committed:true,sidestepWorked:true,contactDamagesOnce:true,
      coverStopsCharge:true,meleeInterrupts:true
    });
    const openingChecks=await evaluate(`(()=>{
      reset();
      const origin={x:player.x,z:player.z};
      const stages=new Set();
      let usedShield=false;
      for(let i=0;i<170;i++){
        update(.025);stages.add(partner.scout.stage);
        usedShield||=partner.pending?.kind==='shield'||partner.shield>time;
      }
      draw();hud();
      const scoutedUnaided=distance(player,origin)===0&&stages.has('check')&&partner.scout.stage==='watch'&&
        distance(partner,SIDE_POST)<.46&&!usedShield&&$('support').dataset.stage==='watch';
      const guardPost={x:partner.x,z:partner.z};
      for(let i=0;i<60;i++)update(.025);
      const holdsPosition=distance(guardPost,partner)<.01;
      reset();time=2;partner.x=0;partner.z=4;
      const enemy=enemies[0];
      player.hp=20;
      updatePartner(0,[enemy]);
      const lowHealthAloneDoesNotTrigger=partner.pending===null&&partner.shield===0;
      Object.assign(enemy,{x:0,z:9,target:partner,aimAt:time+.57});
      updatePartner(0,[enemy]);
      const onlyProtectsPlayer=partner.pending===null&&partner.shield===0;
      enemy.target=player;
      partner.cross={stage:'move',goal:{x:5,z:7},until:time+2};
      updatePartner(0,[enemy]);
      const actualThreatTriggers=partner.pending?.kind==='shield'&&partner.cross===null;
      player.x=-4;player.z=7;enemy.x=-4;enemy.z=11;
      time+=.19;updatePartner(0,[enemy]);
      const cancelsWhenSafe=partner.pending===null&&partner.shield===0&&partner.energy===100;
      player.x=0;player.z=3;partner.x=0;partner.z=4;
      const charger=enemies[1];
      Object.assign(charger,{x:0,z:6,yaw:Math.PI,target:player,aimAt:time+.7});
      updatePartner(0,[charger]);
      const coversIncomingCharge=partner.pending?.kind==='shield';
      player.x=1.5;time+=.19;updatePartner(0,[charger]);
      const cancelsOnSidestep=partner.pending===null&&partner.shield===0;
      return {scoutedUnaided,holdsPosition,lowHealthAloneDoesNotTrigger,onlyProtectsPlayer,actualThreatTriggers,
        cancelsWhenSafe,coversIncomingCharge,cancelsOnSidestep};
    })()`);
    assert.deepEqual(openingChecks,{
      scoutedUnaided:true,holdsPosition:true,lowHealthAloneDoesNotTrigger:true,onlyProtectsPlayer:true,
      actualThreatTriggers:true,cancelsWhenSafe:true,coversIncomingCharge:true,cancelsOnSidestep:true
    });
    if(process.env.MVP_PREVIEW){
      const shot=await send('Page.captureScreenshot',{format:'png'});await fs.writeFile(process.env.MVP_PREVIEW,Buffer.from(shot.data,'base64'));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS file:// WebGL, browser input, rifle, melee, both adaptions, second arena, aggro, threat-gated shield and cancellation, HUD loss, repair, side passage scouting and watch post, independent flanking, cover routing, regroup, weak-point opening, aimed hits and expiry, moving shield, route guidance, regroup wait, partner rescue request, aggro transfer, retreat and repair, cross-cover suppression and repositioning, melee charge telegraph, dodge, collision and interruption');
  }finally{ws?.close();chrome.kill();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
