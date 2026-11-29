import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { Radio, validatePack } from '../radio/radio.js';
import { VoiceOutput } from '../radio/audio.js';
import { Traffic } from '../traffic.js';

const base = new URL('../radio/packs/', import.meta.url);
const pack = JSON.parse(await readFile(new URL('quay.radio.json',base)));
const flightPack = JSON.parse(await readFile(new URL('strait.radio.json',base)));
const withoutAudio = p => ({ ...p, audio: undefined });
const original = { v:1, event:'tow.lost', thread:'tow-8', data:{cargo:'pump housing'} };
const until = (radio,event,predicate=()=>true) => new Promise(resolve => {
  const handle = e => {
    if (predicate(e.detail)) {
      radio.removeEventListener(event,handle);
      resolve(e.detail);
    }
  };
  radio.addEventListener(event,handle);
});
function receiver() {
  const r = new Radio(withoutAudio(pack), { seed:4, nativeSpeech:false });
  r.audio.play = async (line,signal,announce) => { if (!signal.aborted) announce('Test'); };
  r.start();
  const lines = [];
  r.addEventListener('transmission',e=>lines.push(e.detail));
  return {r,lines};
}
async function deliver(r,packet) {
  const finished=until(r,'settled',e=>e.thread===packet.thread && e.event===packet.event);
  assert.equal(r.send(packet).accepted,true);
  return finished;
}
test('the same loss produces distinct conversations from facts alone',async () => {
  for (const [extra, expected] of [
    [{witnesses:['deck'],cue:true},['ask','answer','commit']],
    [{witnesses:['deck']},['report','commit']],
    [{witnesses:['tug']},['own','ack']],
    [{witnesses:['tug','deck']},['shared']],
    [{witnesses:[]},[]]
  ]) {
    const {r,lines}=receiver();
    await deliver(r,{...original,...extra});
    assert.deepEqual(lines.map(x=>x.move),expected);
    r.dispose();
  }
});
test('a later witness answers the original unanswered question and a repeated fact stays quiet',async () => {
  const {r,lines}=receiver();
  assert.equal((await deliver(r,{...original,witnesses:[],cue:true})).reason,'awaiting-witness');
  await deliver(r,{...original,witnesses:['deck']});
  assert.deepEqual(lines.map(x=>x.move),['ask','answer','commit']);
  assert.equal((await deliver(r,original)).reason,'quiet');
  assert.equal(lines.length,3);
  r.dispose();
});
test('a sighting during an open question resumes without repeating the question',async () => {
  const {r,lines}=receiver();
  const asked=until(r,'transmission');
  r.send({...original,witnesses:[],cue:true});
  await asked;
  // Deliver in the same task that starts speaking, before the first turn completes.
  const done=until(r,'settled',e=>e.reason==='complete');
  r.send({...original,witnesses:['deck']});
  await done;
  assert.deepEqual(lines.map(x=>x.move),['ask','answer','commit']);
  r.dispose();
});
test('routine shared observations can be silent and prior facts change later speech',async () => {
  const {r,lines}=receiver();
  await deliver(r,{ ...original,event:'tow.missed',witnesses:['deck','tug'] });
  assert.equal(lines.length,0);
  await deliver(r,{ v:1,event:'tow.secured',thread:original.thread,witnesses:['deck'] });
  assert.match(lines[0].text,/second turn.*pump housing/i);
  r.dispose();
});
test('the host bus validates data, unsubscribes, and stops old work on restart',async () => {
  const {r,lines}=receiver();
  const bus=new EventTarget();
  const unbind=r.connect(bus);
  assert.equal(r.send({...original,v:2}).accepted,false);
  assert.equal(r.send({...original,data:{}}).reason,'missing-field');
  assert.equal(r.send({...original,witnesses:['nobody']}).accepted,false);
  const first=until(r,'transmission');
  bus.dispatchEvent(new CustomEvent('radio:event',{detail:original}));
  await first;
  r.stop(); r.start(); unbind();
  bus.dispatchEvent(new CustomEvent('radio:event',{detail:original}));
  await new Promise(resolve=>setTimeout(resolve,650));
  assert.equal(lines.length,1);
  assert.equal(r.threads.size,0);
  r.dispose();
  assert.equal(r.send(original).reason,'off');
});
test('fresh urgent facts take the channel between turns and obsolete replies are discarded',async () => {
  const {r,lines}=receiver();
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  r.audio.play=async (line,signal,announce) => {
    if (signal.aborted) return;
    announce('Test');
    if (line.event==='traffic.inbound') await held;
  };
  const spoken=until(r,'transmission');
  r.send({v:1,event:'traffic.inbound',thread:'A',data:{berth:'four'},witnesses:['tug']});
  await spoken;
  const done=until(r,'settled',e=>e.thread===original.thread);
  r.send({...original,witnesses:['tug','deck']});
  release();
  await done;
  assert.deepEqual(lines.map(x=>x.event),['traffic.inbound','tow.lost']);
  r.dispose();
});
test('caption output starts if the environment has no audio context or device voices',async () => {
  const sound=new VoiceOutput(withoutAudio(pack),base,{nativeSpeech:false});
  const c=new AbortController();
  let mode;
  await sound.enable();
  await sound.play({who:'deck',text:'Both pins.'},c.signal,value=>{ mode=value; c.abort(); });
  assert.equal(mode,'Captions');
  sound.dispose();
});
test('a temporary bank failure can recover on the next radio call',async () => {
  // A data URL isolates the fetch; the decoder rejects just the first attempt.
  const key = 'deck|Both pins.';
  const data = 'data:application/octet-stream;base64,AQ==';
  const buffer = {duration:1};
  let attempts = 0;
  const context = {async decodeAudioData() {
    if (++attempts === 1) throw new Error('decoder busy');
    return buffer;
  }};
  const sound = new VoiceOutput(withoutAudio(pack),base,{context,nativeSpeech:false});
  sound.index = Promise.resolve(new Map([[key,{path:data,range:[0,1]}]]));
  assert.equal(await sound.lookup(key),null);
  assert.equal((await sound.lookup(key)).buffer,buffer);
  assert.equal((await sound.lookup(key)).buffer,buffer);
  assert.equal(attempts,2);
  sound.dispose();
});
test('both packs cover every authored move and rendered slot combination with real audio',async () => {
  for (const p of [pack,flightPack]) {
    validatePack(p);
    const index=JSON.parse(await readFile(new URL(p.audio.index,base)));
    const takes=new Set();
    for (const [filename,lines] of Object.entries(index)) {
      assert.ok((await stat(new URL(filename,base))).size>5000);
      for (const [key,[start,duration]] of Object.entries(lines)) {
        takes.add(key);assert.ok(start>=0 && duration>0.15);
      }
    }
    for (const beat of Object.values(p.events)) {
      for (const group of [beat.moves,...Object.values(beat.after||{})]) {
        for (const [move,phrases] of Object.entries(group)) {
          const who=beat.crew[['ask','own','shared','commit'].includes(move)?0:1];
          let data=[{}];
          for (const field of beat.fields) data=data.flatMap(x=>p.slots[field].map(v=>({...x,[field]:v})));
          for (const phrase of phrases) for (const fields of data) {
            const text=phrase.replace(/\{(\w+)\}/g,(_,key)=>fields[key]);
            assert.ok(takes.has(who+'|'+text),who+' / '+text);
          }
        }
      }
    }
  }
});
test('the recovered object physically carries into the next job',() => {
  const mock = Object.assign(new EventTarget(),{pack,running:true,forget(){},send(){}});
  const world=new Traffic(mock,()=>{});
  world.view='shared';
  world.start('tow');
  const cargo=world.run.data.cargo;
  while(world.run) world.step();
  world.start('arrival');
  assert.equal(world.run.data.cargo,cargo);
  assert.ok(world.run.steps.includes('berth.cargo_hold'));
  while(world.run) world.step();
  assert.equal(world.stagedCargo,null);
  world.dispose();
});
