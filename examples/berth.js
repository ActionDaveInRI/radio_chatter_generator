import { Radio } from '../radio/radio.js';

const $ = id => document.getElementById(id);
const events = new EventTarget();
let radio, flight = 0, thread, range = 72, speed = 0, running = false, matched = false, clear = false;
let lastTime = 0, frame;
const canvas = $('port');
const pen = canvas.getContext('2d');
canvas.width=520; canvas.height=184;
function send(event, witnesses, cue = false) {
  const packet = { v:1, event, thread, data:{ berth:$('berth').value }, witnesses, cue };
  $('packet').textContent = JSON.stringify(packet, null, 2);
  events.dispatchEvent(new CustomEvent('radio:event', { detail:packet }));
}
function paint() {
  const ctx = pen;
  ctx.fillStyle='#151e23'; ctx.fillRect(0,0,520,184);
  for (let i=0;i<125;i++) {
    const x=(i*199+17*i*i)%520, y=(i*79+13*i*i)%182;
    ctx.fillStyle=['#35454b','#62706d','#82908a'][i%3]; ctx.fillRect(x,y,1,1);
  }
  // A gantry with open truss bays, amber running lights and an exposed docking collar.
  ctx.fillStyle='#242e32'; ctx.fillRect(0,157,520,27);
  ctx.fillStyle='#3d484a'; ctx.fillRect(0,156,520,3);
  for (let x=0;x<520;x+=38) {
    ctx.strokeStyle='#414b4b'; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(x,182);ctx.lineTo(x+32,160);ctx.lineTo(x+32,182);ctx.stroke();
    ctx.fillStyle='#967246';ctx.fillRect(x+2,155,3,2);
  }
  ctx.fillStyle='#455454';ctx.fillRect(414,38,106,116);
  ctx.fillStyle='#6b7160';ctx.fillRect(424,38,96,4);
  ctx.fillStyle='#303e40';ctx.fillRect(427,50,93,25);
  ctx.fillStyle='#aea48a';ctx.fillRect(434,54,37,3);
  ctx.fillStyle='#dea15c';for(let i=0;i<6;i++)ctx.fillRect(433+i*11,64,7,4);
  ctx.fillStyle='#253033';ctx.fillRect(422,87,98,48);ctx.fillStyle='#65706a';ctx.fillRect(404,85,18,37);
  for(let i=0;i<5;i++){ctx.fillStyle=i%2?'#b4915e':'#484f4a';ctx.fillRect(399+i*4,88,4,31);}
  ctx.fillStyle='#adb28e';ctx.fillRect(393,91,6,26);
  ctx.fillStyle=clear?'#b0cf92':'#dda863';ctx.fillRect(394,83,4,3);
  // Broad twin pontoons and a raised wheelhouse give the tug its working silhouette.
  const nose=Math.round(393-(Math.max(0,range)/72)*297), x=nose-49, y=103;
  ctx.fillStyle='#a66947';ctx.fillRect(x+1,y-10,35,19);ctx.fillRect(x+27,y-4,16,11);
  ctx.fillStyle='#e2b27c';ctx.fillRect(x+2,y-10,31,3);ctx.fillRect(x+12,y-17,19,8);
  ctx.fillStyle='#7e9893';ctx.fillRect(x+20,y-15,10,4);
  ctx.fillStyle='#444c49';ctx.fillRect(x+4,y-2,24,5);ctx.fillRect(x+27,y-7,5,15);
  ctx.fillStyle='#ba8756';ctx.fillRect(x+2,y+6,36,6);ctx.fillRect(x+39,y-1,10,5);
  ctx.fillStyle='#b2b09b';ctx.fillRect(x+44,y-4,5,3);ctx.fillRect(x+44,y+5,5,3);
  ctx.fillStyle='#61706a';ctx.fillRect(x-3,y-7,6,9);ctx.fillRect(x-3,y+5,5,5);
  if(running && speed>3){ctx.fillStyle='#d99350';ctx.fillRect(x-8,y-5,5,3);ctx.fillRect(x-6,y+7,3,2);}
  $('range').textContent=Math.max(0,range).toFixed(range<10?1:0)+' m';
  $('speed').textContent=speed.toFixed(1)+' m/s';
}
function tick(time) {
  const dt=Math.max(0,Math.min(.15,(time-lastTime)/1000)); lastTime=time;
  if (running) {
    const target = matched && range <= 25 ? 2.25 : 8.5;
    speed += Math.sign(target-speed)*Math.min(Math.abs(target-speed),2.8*dt);
    range -= speed*dt;
    if (range <= 45 && !clear) {
      clear=true;
      send('berth.clear',['control']);
    }
    if (range <= 0) {
      running=false;
      const docked=speed<=3;
      send(docked?'ship.docked':'approach.fast',docked?['deck']:['control'],docked);
      $('flight').textContent=docked?'Collar latched at berth '+$('berth').value+'.':'Waved off at '+speed.toFixed(1)+' m/s. Start another approach to retry.';
      $('launch').textContent='Start another approach'; $('match').disabled=true; $('berth').disabled=false;
      range=docked?0:7; speed=0;
    }
  }
  paint();
  if (running) frame=requestAnimationFrame(tick);
}
function start() {
  if (!radio) return;
  cancelAnimationFrame(frame);
  radio.stop();
  radio.start();
  running=true; matched=false; clear=false; range=72; speed=8.5; thread='knuckle-'+ ++flight;
  $('captions').replaceChildren(); $('berth').disabled=true; $('match').disabled=false;
  $('match').setAttribute('aria-pressed','false'); $('match').textContent='Match speed'; $('launch').textContent='Restart approach';
  $('flight').textContent='Cruising at 8.5 m/s. Arm Match speed to brake for the collar.';
  send('traffic.inbound',['tug']);
  lastTime=performance.now(); frame=requestAnimationFrame(tick);
}
$('launch').addEventListener('click',start);
$('match').addEventListener('click',() => {
  matched=!matched;
  $('match').setAttribute('aria-pressed',String(matched));
  $('match').textContent=matched?'Speed match armed':'Match speed';
  $('flight').textContent=matched?'Speed match armed. Braking inside 25 m.':'Cruise selected. The collar accepts up to 3 m/s.';
});
function caption(detail) {
  const row=document.createElement('p'), who=document.createElement('b');
  who.textContent=detail.speaker+' · ';
  row.append(who,detail.text);
  $('captions').append(row);
  $('captions').scrollTop=$('captions').scrollHeight;
}
try {
  radio=await Radio.load('../radio/packs/quay.radio.json?cast=studio1');
  radio.connect(events);
  radio.addEventListener('transmission',e=>caption(e.detail));
  $('launch').disabled=false;
} catch (error) { $('flight').textContent='Could not load the receiver. Reload to retry. '+error.message; }
window.addEventListener('pagehide',()=>{running=false;cancelAnimationFrame(frame);radio?.stop();});
paint();
