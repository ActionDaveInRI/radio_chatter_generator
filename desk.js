import { Radio } from './radio/radio.js';
import { Traffic } from './traffic.js';

const $ = id => document.getElementById(id);
const presets = [...document.querySelectorAll('[data-pack]')];
const clock = performance.now();
const reel = $('cast-recording');
let radio, traffic, context, selected = '', revision = 0, live = false, activeLine = null;
try { const Context = window.AudioContext || window.webkitAudioContext; if (Context) context = new Context(); } catch {}
try {
  const saved = JSON.parse(localStorage.getItem('radio-chatter.desk.v1') || '{}');
  for (const id of ['volume','pace','view']) {
    const el = $(id);
    if (el.tagName === 'SELECT' && [...el.options].some(o => o.value === saved[id])) el.value = saved[id];
    if (id === 'volume' && Number.isFinite(saved.volume)) el.value = String(saved.volume);
  }
  if (typeof saved.auto === 'boolean') $('auto').checked = saved.auto;
} catch {}

function save() {
  try {
    localStorage.setItem('radio-chatter.desk.v1', JSON.stringify({
      volume: Number($('volume').value), auto: $('auto').checked, pace: $('pace').value, view: $('view').value
    }));
  } catch {}
}
function setLamp(label, state = '') {
  $('air-state').textContent = label;
  $('lamp').className = 'lamp ' + state;
}
function standby() {
  activeLine = null;
  setLamp('Standby');
  $('speaker').textContent = '';
  $('line').textContent = selected === 'strait' ? 'Open the receiver to hear the flight crew.' : 'Open the receiver to hear the yard crew.';
  $('audio-mode').textContent = '';
  $('traffic-state').textContent = 'Off air';
  $('situation').textContent = 'Choose an incident to put it on the channel.';
  $('perspective').textContent = '';
  $('power').classList.remove('live');
  $('power').lastElementChild.textContent = 'Open receiver';
  paintScope();
}
function logLine(detail) {
  const row = document.createElement('li');
  const t = document.createElement('span');
  t.className = 'log-time';
  const elapsed = Math.floor((performance.now()-clock)/1000);
  t.textContent = String(Math.floor(elapsed/60)).padStart(2,'0') + ':' + String(elapsed%60).padStart(2,'0');
  const body = document.createElement('div');
  const who = document.createElement('b');
  who.textContent = detail.speaker + ' · CH ' + detail.channel;
  const words = document.createElement('p');
  words.textContent = detail.text;
  body.append(who,words);
  row.append(t,body);
  const log = $('log');
  const follow = log.scrollHeight-log.scrollTop-log.clientHeight < 20;
  log.append(row);
  while (log.children.length > 70) log.firstElementChild.remove();
  if (follow) log.scrollTop = log.scrollHeight;
  $('clear').disabled = false;
  $('empty').hidden = true;
}
function situation(info) {
  if (info.complete) {
    $('traffic-state').textContent = 'Resolved';
    $('situation').textContent = info.title + ' complete.';
    $('perspective').textContent = '';
    return;
  }
  $('traffic-state').textContent = 'In progress';
  $('situation').textContent = info.label + ' · ' + Object.entries(info.data).map(([key,value]) => key === 'berth' ? 'berth '+value : value).join(', ');
  const names = info.witnesses.map(id => radio.pack.speakers[id].name);
  $('perspective').textContent = names.length ? 'In sight of ' + names.join(' and ') + '.' : 'The crew has lost visual contact.';
}
function openReceiver(autoStart = true) {
  reel.pause();
  live = true;
  context?.resume().catch(() => {});
  if (!radio) return;
  radio.start();
  $('power').classList.add('live');
  $('power').lastElementChild.textContent = 'Close receiver';
  setLamp('Listening','on');
  $('speaker').textContent = '';
  $('line').textContent = 'Channel open.';
  $('traffic-state').textContent = 'Listening';
  if (autoStart && traffic.automatic) traffic.start(radio.pack.scenarios[0].id);
  paintScope();
}
function closeReceiver() {
  live = false;
  traffic?.cancel();
  radio?.stop();
  standby();
}
function attach(current) {
  const displayMode = mode => mode === 'Voice pack' && current.pack.audio?.engine ? 'Studio voice' : mode;
  current.addEventListener('transmission', ({detail}) => {
    if (current !== radio || !live) return;
    activeLine = detail;
    setLamp('Receiving','rx');
    $('audio-mode').textContent = displayMode(detail.mode);
    $('speaker').textContent = detail.speaker + ' / ' + current.pack.speakers[detail.who].role;
    $('line').textContent = detail.text;
    logLine(detail);
    paintScope();
  });
  current.addEventListener('output', ({detail}) => {
    if (current === radio && live) $('audio-mode').textContent = displayMode(detail.mode);
  });
  current.addEventListener('lineend', () => {
    if (current !== radio || !live) return;
    activeLine = null;
    setLamp('Listening','on');
    paintScope();
  });
  current.addEventListener('settled', ({detail}) => {
    if (current !== radio || !live || detail.reason !== 'quiet' || activeLine) return;
    $('speaker').textContent = '';
    $('line').textContent = 'Channel quiet.';
    $('audio-mode').textContent = '';
    setLamp('Listening','on');
  });
}
async function tune(id) {
  const ticket = ++revision;
  selected = id;
  traffic?.dispose();
  radio?.dispose();
  radio = traffic = activeLine = null;
  const button = presets.find(b => b.dataset.pack === id);
  for (const preset of presets) preset.setAttribute('aria-pressed', String(preset === button));
  $('station').textContent = button.querySelector('strong').textContent;
  $('region').textContent = button.querySelector('small').textContent;
  $('channel').textContent = button.firstElementChild.textContent;
  $('needle').style.left = Number($('channel').textContent)/16*100 + '%';
  $('power').disabled = true;
  $('scenarios').replaceChildren();
  standby();
  setLamp('Tuning');
  try {
    const current = await Radio.load('./radio/packs/' + id + '.radio.json?cast=studio1', { context, volume:Number($('volume').value)/100 });
    if (ticket !== revision) { current.dispose(); return; }
    radio = current;
    attach(radio);
    traffic = new Traffic(radio, situation);
    traffic.view = $('view').value;
    traffic.pace = Number($('pace').value);
    traffic.automatic = $('auto').checked;
    for (const scene of radio.pack.scenarios) {
      const trigger = document.createElement('button');
      trigger.textContent = scene.title;
      trigger.addEventListener('click', () => {
        if (!live) openReceiver(false);
        traffic.start(scene.id,true);
      });
      $('scenarios').append(trigger);
    }
    $('power').disabled = false;
    if (live) openReceiver(); else standby();
  } catch (error) {
    if (ticket !== revision) return;
    live = false;
    $('power').disabled = false;
    $('power').lastElementChild.textContent = 'Retry channel';
    setLamp('Channel unavailable');
    $('line').textContent = error.message;
  }
}
function showReelState() {
  const playing = !reel.paused && !reel.ended;
  $('cast').setAttribute('aria-pressed', String(playing));
  $('cast').textContent = playing ? 'Pause cast audition' :
    reel.currentTime > 0 && !reel.ended ? 'Resume cast audition' : 'Hear the cast · 0:28';
}
for (const event of ['play','pause','ended']) reel.addEventListener(event, showReelState);
$('cast').addEventListener('click', async () => {
  if (!reel.paused) { reel.pause(); return; }
  if (live) closeReceiver();
  if (reel.error) reel.load();
  reel.volume = Number($('volume').value) / 100;
  try { await reel.play(); }
  catch { $('cast').textContent = 'Retry cast audition'; }
});
$('power').addEventListener('click', () => {
  if (!radio) { live = true; context?.resume().catch(() => {}); tune(selected); }
  else if (live) closeReceiver();
  else openReceiver();
});
for (const preset of presets) preset.addEventListener('click', () => {
  if (selected !== preset.dataset.pack || !radio) {
    if (live) context?.resume().catch(() => {});
    tune(preset.dataset.pack);
  }
});
$('volume').addEventListener('input', () => {
  $('volume-readout').textContent = $('volume').value+'%';
  radio?.setVolume(Number($('volume').value)/100);
  reel.volume = Number($('volume').value)/100;
  save();
});
$('auto').addEventListener('change', () => { traffic?.setAuto($('auto').checked); save(); });
$('pace').addEventListener('change', () => { if (traffic) traffic.pace = Number($('pace').value); save(); });
$('view').addEventListener('change', () => { if (traffic) traffic.view = $('view').value; save(); });
$('clear').addEventListener('click', () => { $('log').replaceChildren(); $('empty').hidden = false; $('clear').disabled = true; });

const canvas = $('scope');
const pen = canvas.getContext('2d');
const wave = new Uint8Array(1024);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let frame;
function paintScope() {
  cancelAnimationFrame(frame);
  if (!pen) return;
  const w=canvas.clientWidth, h=canvas.clientHeight, ratio=Math.min(devicePixelRatio||1,2);
  if (canvas.width !== Math.round(w*ratio) || canvas.height !== Math.round(h*ratio)) {
    canvas.width=Math.round(w*ratio); canvas.height=Math.round(h*ratio);
  }
  pen.setTransform(ratio,0,0,ratio,0,0);
  pen.clearRect(0,0,w,h);
  pen.lineWidth=1.35;
  pen.strokeStyle=activeLine?'#e7b567':'#706545';
  const analyser=radio?.analyser;
  const measured=activeLine && analyser && !reduced.matches && !document.hidden;
  if (measured) analyser.getByteTimeDomainData(wave);
  pen.beginPath();
  for (let i=0;i<wave.length;i+=2) {
    const x=i/(wave.length-2)*w;
    const y=h*.5+(measured ? (wave[i]-128)/128*h*1.15 : 0);
    if (i) pen.lineTo(x,y); else pen.moveTo(x,y);
  }
  pen.stroke();
  if (measured) frame=requestAnimationFrame(paintScope);
}
new ResizeObserver(paintScope).observe(canvas);
document.addEventListener('visibilitychange',paintScope);
window.addEventListener('pagehide',() => { reel.pause(); closeReceiver(); });
$('volume-readout').textContent=$('volume').value+'%';
tune('quay');
