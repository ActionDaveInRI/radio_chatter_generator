import { delay, fetchAsset, VoiceOutput } from './audio.js';

const ownerMoves = new Set(['ask', 'commit', 'own', 'shared']);
const moves = ['ask', 'report', 'answer', 'commit', 'own', 'ack', 'shared'];
const own = (object, key) => Object.hasOwn(object, key);
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const now = () => performance.now();

export function validatePack(pack) {
  if (pack?.format !== 'radio-chatter-pack/1' || !record(pack.speakers) || !record(pack.events))
    throw new Error('Expected a radio-chatter-pack/1 with speakers and events');
  for (const [id, beat] of Object.entries(pack.events)) {
    const fail = reason => { throw new Error(id + ': ' + reason); };
    if (!Array.isArray(beat.crew) || beat.crew.length !== 2 || new Set(beat.crew).size !== 2 ||
        !beat.crew.every(who => own(pack.speakers, who) && typeof pack.speakers[who].name === 'string')) fail('invalid crew');
    if (!Array.isArray(beat.fields) || !beat.fields.every(key => typeof key === 'string')) fail('invalid fields');
    if (![0,1,2].includes(beat.priority) || !['quiet','coordinate'].includes(beat.shared)) fail('invalid traffic policy');
    for (const move of moves) if (!own(beat.moves || {}, move)) fail('missing ' + move);
    for (const group of [beat.moves, ...Object.values(beat.after || {})]) {
      for (const [move, words] of Object.entries(group)) {
        if (!moves.includes(move) || !Array.isArray(words) || !words.length || !words.every(text =>
          typeof text === 'string' && text.trim() && Array.from(text.matchAll(/\{(\w+)\}/g), m => m[1]).every(key => beat.fields.includes(key))
        )) fail('invalid wording for ' + move);
      }
    }
  }
  return pack;
}

// The planner reads what each crew member knows about this fact. It never reads a transcript.
export function planTurns(beat, fact) {
  const [operator, observer] = beat.crew;
  const a = fact.known.has(operator), b = fact.known.has(observer);
  if (fact.done) return [];
  if (fact.asked && b && !fact.reported) return ['answer','commit'];
  if (fact.asked && !a && !b) return [];
  if (fact.reported) return ['commit'];
  if (a && b) return beat.shared === 'quiet' ? [] : ['shared'];
  if (!a && !b) return fact.cue && !fact.asked && !fact.busy ? ['ask'] : [];
  if (a) return fact.busy && beat.priority < 2 ? ['own'] : ['own','ack'];
  if (fact.cue && !fact.busy) return ['ask','answer','commit'];
  return fact.busy && beat.priority === 0 ? ['report'] : ['report','commit'];
}

export function seededRandom(seed) {
  let state = Number(seed) >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export class Radio extends EventTarget {
  static async load(path, options = {}) {
    const url = new URL(path, globalThis.location?.href || import.meta.url);
    const pack = await fetchAsset(url, 'json', options.signal);
    return new Radio(pack, { ...options, baseURL: url });
  }

  constructor(pack, options = {}) {
    super();
    this.pack = validatePack(pack);
    this.random = options.seed == null ? Math.random : seededRandom(options.seed);
    this.audio = new VoiceOutput(pack, options.baseURL || import.meta.url, options);
    this.running = false;
    this.disposed = false;
    this.threads = new Map();
    this.queue = [];
    this.bindings = new Set();
    this.active = null;
    this.serial = 0;
  }
  get analyser() { return this.audio.analyser; }
  setVolume(n) { this.audio.setVolume(n); }
  notify(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  start() {
    if (this.disposed) throw new Error('Receiver has been disposed');
    this.running = true;
    return this.audio.enable();
  }
  connect(target) {
    if (this.disposed) throw new Error('Receiver has been disposed');
    const listener = e => this.send(e.detail);
    target.addEventListener('radio:event', listener);
    const disconnect = () => {
      target.removeEventListener('radio:event', listener);
      this.bindings.delete(disconnect);
    };
    this.bindings.add(disconnect);
    return disconnect;
  }

  send(packet) {
    if (!this.running) return { accepted: false, reason: 'off' };
    if (!record(packet) || packet.v !== 1 || typeof packet.event !== 'string' || !own(this.pack.events, packet.event))
      return { accepted: false, reason: 'unknown-event-or-version' };
    const { event, thread } = packet;
    if (typeof thread !== 'string' || !thread.length || thread.length > 100)
      return { accepted: false, reason: 'invalid-thread' };
    const beat = this.pack.events[event];
    const witnesses = packet.witnesses ?? [beat.crew[1]];
    if (!Array.isArray(witnesses) || !witnesses.every(who => beat.crew.includes(who)) ||
        [packet.cue,packet.busy].some(value => value !== undefined && typeof value !== 'boolean'))
      return { accepted: false, reason: 'invalid-perspective' };
    if (packet.data !== undefined && !record(packet.data)) return { accepted: false, reason: 'invalid-data' };
    const old = this.threads.get(thread);
    const data = { ...old?.data };
    for (const [key, value] of Object.entries(packet.data || {})) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key) || key === 'constructor' || key === 'prototype' ||
          !(typeof value === 'string' && value.trim() && value.length <= 100 || typeof value === 'number' && Number.isFinite(value)))
        return { accepted: false, reason: 'invalid-data' };
      data[key] = String(value);
    }
    if (Object.keys(data).length > 32) return { accepted: false, reason: 'invalid-data' };
    if (beat.fields.some(key => !own(data, key))) return { accepted: false, reason: 'missing-field' };
    const signature = JSON.stringify([event, ...beat.fields.map(key => data[key])]);
    const same = old?.signature === signature;
    const fact = same ? old : { event, thread, signature, previous: old?.event, known: new Set(),
      asked: false, reported: false, done: false, cue: false, busy: false };
    fact.data = data;
    witnesses.forEach(who => fact.known.add(who));
    fact.cue = packet.cue ?? fact.cue;
    fact.busy = packet.busy ?? fact.busy;
    this.threads.delete(thread);
    this.threads.set(thread, fact);
    if (this.threads.size > 96) this.forget(this.threads.keys().next().value);
    if (!same) {
      this.removeQueued(job => job.thread === thread, 'superseded');
      if (this.active?.thread === thread && !this.active.speaking) this.active.controller.abort();
    }
    if (same && (this.active?.fact === fact || this.queue.some(job => job.fact === fact))) {
      if (this.active?.fact === fact) this.active.recheck = true;
      return { accepted: false, reason: 'pending' };
    }
    const job = { id: ++this.serial, event, thread, fact, beat, created: now() };
    const planned = planTurns(beat, fact);
    if (!planned.length) {
      if (fact.known.size === 2 && beat.shared === 'quiet') fact.done = true;
      this.notify('settled', { id: job.id, thread, event, reason: 'quiet' });
      return { accepted: true, reason: 'quiet', id: job.id };
    }
    if (this.active && !this.active.speaking && this.active.beat.priority < beat.priority)
      this.active.controller.abort();
    this.queue.push(job);
    this.queue.sort((a,b) => b.beat.priority - a.beat.priority || a.id - b.id);
    if (this.queue.length > 12) this.settle(this.queue.pop(), 'full');
    this.pump();
    return { accepted: true, reason: 'queued', id: job.id };
  }

  removeQueued(test, reason) {
    const removed = this.queue.filter(test);
    this.queue = this.queue.filter(job => !test(job));
    removed.forEach(job => this.settle(job, reason));
  }
  settle(job, reason) { this.notify('settled', { id: job.id, thread: job.thread, event: job.event, reason }); }

  async pump() {
    if (this.active || !this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    this.active = job;
    job.controller = new AbortController();
    const signal = job.controller.signal;
    let reason = 'complete';
    try {
      if (now() - job.created > (job.beat.priority === 2 ? 40000 : 20000)) { reason = 'expired'; return; }
      const { beat, fact } = job;
      const turns = planTurns(beat, fact);
      if (!turns.length) { reason = 'quiet'; return; }
      for (let i = 0; i < turns.length; i++) {
        if (signal.aborted || this.threads.get(job.thread) !== fact) { reason = 'superseded'; break; }
        if (i && this.queue[0]?.beat.priority > beat.priority) { reason = 'yielded'; break; }
        const move = turns[i];
        const who = beat.crew[ownerMoves.has(move) ? 0 : 1];
        const options = beat.after?.[fact.previous]?.[move] || beat.moves[move];
        const line = options[Math.floor(this.random()*options.length)].replace(/\{(\w+)\}/g, (_,key) => fact.data[key]);
        const detail = { id: job.id, thread: job.thread, event: job.event, who, speaker: this.pack.speakers[who].name,
          text: line, move, priority: beat.priority, channel: this.pack.channel };
        let announced = false;
        await this.audio.play(detail, signal, mode => {
          if (signal.aborted || this.active !== job) return;
          job.speaking = true;
          if (!announced) { announced = true; this.notify('transmission', { ...detail, mode }); }
          else this.notify('output', { ...detail, mode });
        });
        job.speaking = false;
        if (announced && this.active === job) this.notify('lineend', detail);
        if (signal.aborted) { reason = 'stopped'; break; }
        if (move === 'ask') fact.asked = true;
        else {
          beat.crew.forEach(member => fact.known.add(member));
          if (['answer','report'].includes(move)) fact.reported = true;
          if (['commit','own','shared','ack'].includes(move) || i === turns.length-1) fact.done = true;
        }
        if (i < turns.length - 1) await delay(beat.priority === 2 ? 235 : 340 + this.random()*200, signal);
      }
      if (reason === 'complete' && fact.asked && !fact.reported && !fact.done) reason = 'awaiting-witness';
    } catch {
      reason = 'output-error';
    } finally {
      if (this.active === job) {
        this.active = null;
        this.settle(job, reason);
        // A fresh eyewitness may have appeared while the unanswered query was on air.
        if (job.recheck && this.running && this.threads.get(job.thread) === job.fact && planTurns(job.beat, job.fact).length)
          this.send({ v:1, event:job.event, thread:job.thread, witnesses:[] });
        queueMicrotask(() => this.pump());
      }
    }
  }

  forget(thread) {
    this.threads.delete(thread);
    this.removeQueued(job => job.thread === thread, 'forgotten');
    if (this.active?.thread === thread) this.active.controller.abort();
  }
  stop() {
    this.running = false;
    const active = this.active;
    this.active = null;
    active?.controller.abort();
    if (active) this.settle(active, 'stopped');
    this.removeQueued(() => true, 'stopped');
    this.threads.clear();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    for (const unbind of this.bindings) unbind();
    this.audio.dispose();
  }
}
