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
      partner.next=0;updatePartner(.02,enemies);
      const taunted=partner.bait>time;
      enemies[0].x=0;enemies[0].z=player.z+5;partner.x=1;partner.z=player.z+1;
      updateEnemy(enemies[0],.01);
      const targeted=enemies[0].target===partner;
      reset();stats.hits=8;adapt();const defense=memory.kind;
      partner.x=0;partner.z=player.z+1;enemies[0].x=0;enemies[0].z=player.z+4;
      partner.next=0;updatePartner(.02,enemies);
      enemies[0].target=player;enemies[0].aimAt=time+.01;time+=.02;updateEnemy(enemies[0],.01);
      const blocked=player.hp===100&&partner.shield>time;
      partner.hp=0;hud();const offline=$('visor').classList.contains('offline')&&$('radar').hidden;
      keys.add('KeyE');service(1.11);keys.delete('KeyE');hud();
      const restored=partner.hp>0&&!$('visor').classList.contains('offline');
      return {first,secondRoom,taunted,targeted,defense,blocked,offline,restored};
    })()`);
    assert.deepEqual(transitions,{first:'교란 우선',secondRoom:2,taunted:true,targeted:true,defense:'방패 우선',blocked:true,offline:true,restored:true});
    if(process.env.MVP_PREVIEW){
      const shot=await send('Page.captureScreenshot',{format:'png'});await fs.writeFile(process.env.MVP_PREVIEW,Buffer.from(shot.data,'base64'));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS file:// WebGL, browser input, rifle, melee, both adaptions, second arena, aggro, shield, HUD loss and repair');
  }finally{ws?.close();chrome.kill();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
