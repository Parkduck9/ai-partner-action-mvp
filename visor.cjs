// node visor.cjs ? local companion drawing service. No dependency install.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process'),key=require('node:crypto').randomUUID();
const dir=path.join(__dirname,'.local-visor'),origin='http://127.0.0.1:18766';
const portable=path.join(dir,'cpu-b13645','llama-server.exe');
const engine=spawn(fs.existsSync(portable)?portable:path.join(dir,'bin','llama-server.exe'),
 ['-m','small.gguf','-c','512','-ngl','0','--device','none','-t','2','-tb','2','-np','1','--host','127.0.0.1','--port','18765','--no-webui'],
 {cwd:dir,windowsHide:true,stdio:['ignore','inherit','inherit'],env:{...process.env,LLAMA_API_KEY:key}});
engine.on('exit',code=>process.exit(code??1));
process.on('SIGINT',()=>process.exit(0));
process.on('exit',()=>engine.kill());

function describe(s){
 const {mode,hp,player,combat,range,attack,stage,repair,moving}=s;
 if(!['follow','escape','hide','carry','disabled'].includes(mode)||
 !['near','far'].includes(range)||!['none','player','bot'].includes(attack)||
 ![hp,player,stage].every(x=>Number.isInteger(x)&&x>=0&&x<=100)||stage>3||
 ![combat,moving,repair].every(x=>typeof x==='boolean'))return null;
 const action={follow:'beside your friend',escape:'running away',hide:'hiding alone',carry:'held in your friend’s arms',disabled:'out of power'}[mode];
 return [
  combat?'A giant metal spider is '+range+'.':'You are safe. No combat.',
  'You are '+action+'. Your health: '+hp+'%. Your friend is '+(moving?'moving':'standing still')+', health: '+player+'%.',
  combat?'Combat power '+stage+'/3. Keep decorating even at full power.':'',
  attack==='none'?'':attack==='bot'?'The spider is attacking YOU!':'The spider is attacking your friend!',
  repair?'Your friend is repairing you right now.':'',
 ].join(' ');
}
let busy=false;
// Compact pen language: pigment, tool, then xy pairs on a square grid.
async function complete(prompt,rule,n){
 const res=await fetch('http://127.0.0.1:18765/completion',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({
 prompt,grammar:rule||undefined,stop:["<|im_end|>"],n_predict:n,temperature:.78,repeat_penalty:1.12,cache_prompt:true,stream:false}),signal:AbortSignal.timeout(6500)});
 if(!res.ok)throw Error('model '+res.status);
 return (await res.json()).content.trim();
}
// One model call. The decoder restricts the drawing language, not the mapping.
const anchors=['eyes','crown','shoulders','knees','shins','feet','core'];
const outlines=['cloud','star','petals','heart','oval','bow','bell','diamond','paw','spiral'];
const details=['smile','lashes','dots','holes','zigzag','sparkle','pupil','freckles','sleep'];
const trims=['wings','tuft','strings','leaves','whiskers','rays','frill'];
const pigments=['gold','pink','mint','lilac','sky','peach'];
const alternatives=xs=>xs.map(x=>JSON.stringify(x)).join(' | ');
const counts={eyes:5,crown:1,shoulders:8,knees:8,shins:8,feet:8,core:1};
async function draw(scene,last,done){
 const start=performance.now();
 const prior=Array.isArray(last)?last.filter(x=>anchors.includes(x?.target)).slice(-3):[];
 const used=done.map(x=>x.target+x.slot);
 let free=anchors.filter(a=>a!==done.at(-1)?.target&&(done.length||!prior.some(x=>x.target===a))&&done.filter(x=>x.target===a).length<counts[a]);
 if(!free.length)free=anchors.filter(a=>done.filter(x=>x.target===a).length<counts[a]);
 const options=free.flatMap(a=>Array.from({length:counts[a]},(_,i)=>a+(i+1))).filter(id=>!used.includes(id));
 const grammar=['root ::= part " " form " " detail " " trim " " color " " [3-8] [2-8] [1-8] " " [0-9]{6}',
 'part ::= '+alternatives(options),
 'form ::= '+alternatives(outlines.filter(o=>!done.slice(-3).some(l=>l.outline===o))),
 'detail ::= '+alternatives(details),'trim ::= '+alternatives(trims),'color ::= '+alternatives(pigments)].join('\n');
 const prompt='<|im_start|>system\nYou are a little companion drawing on a rusty spider. Choose ONE physical part that feels threatening now and make it cute. Leg indices 1-4 left, 5-8 right, front to back. Eyes 1-5 left to right. Reply with partID outline detail trim color three shape digits six sketch digits.<|im_end|>\n<|im_start|>user\n'+scene+' Recently drawn: '+(used.slice(-4).join(',')||'none')+'. Pick one from '+options.join(' ')+'.<|im_end|>\n<|im_start|>assistant\n';
 const [id,outline,detail,trim,color,d,xy]=(await complete(prompt,grammar,48)).split(' ');
 if(!options.includes(id)||!/^\d{3}$/.test(d)||!/^\d{6}$/.test(xy))throw Error('bad part');
 const layer={target:id.slice(0,-1),slot:Number(id.at(-1)),outline,detail,trim,color,shape:[...d].map(Number),pts:xy.match(/../g).map(pair=>[+pair[0],+pair[1]])};
 return {layers:[layer],ms:Math.round(performance.now()-start),source:'qwen-cpu'};
}

const server=http.createServer(async(req,res)=>{
 const reply=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body))};
 if(req.headers.host!=='127.0.0.1:18766'||(req.headers.origin&&req.headers.origin!==origin))return reply(403,{});
 if(req.url==='/ready'&&req.method==='GET'){
  try{
   const health=await fetch('http://127.0.0.1:18765/health',{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(1200)});
   if(health.ok&&(await health.json()).status==='ok')return reply(200,{doodleVisor:'ready'});
  }catch{}
  return reply(503,{doodleVisor:'loading'});
 }
 if(req.url==='/'&&req.method==='GET'){
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY'});
  return fs.createReadStream(path.join(__dirname,'code.html')).pipe(res);
 }
 if(req.method!=='POST'||req.headers['x-visor']!=='1')return reply(404,{});
 if(req.url==='/stop'){reply(200,{stopped:true});return engine.kill()}
 if(req.url!=='/draw')return reply(404,{});
 let scene,last,done;
 try{
   let raw='';
   for await(const chunk of req){raw+=chunk;if(raw.length>8192)return reply(413,{})}
   const body=JSON.parse(raw);scene=describe(body);last=body.last;done=body.done||[];
   if(!Array.isArray(done)||done.length>=Object.values(counts).reduce((n,k)=>n+k,0)||!done.every(x=>anchors.includes(x?.target)&&Number.isInteger(x.slot)&&x.slot>=1&&x.slot<=counts[x.target]))return reply(400,{});
 }catch{}
 if(!scene)return reply(400,{});
 if(busy)return reply(429,{});
 busy=true;
 try{reply(200,await draw(scene,last,done))}catch(e){console.error(e.message);reply(503,{})}finally{busy=false}
});
server.listen(18766,'127.0.0.1');
