// A radio owns its sources and gain. The game can supply its existing mixer.
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

export function delay(ms, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

function whileActive(promise, signal) {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const aborted = () => resolve(null);
    signal.addEventListener('abort', aborted, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

function limited(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(null), ms); })])
    .finally(() => clearTimeout(timer));
}

export async function fetchAsset(url, type, signal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(cancel, 6500);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error('Could not load ' + url.pathname + ' (' + response.status + ')');
    return await response[type]();
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

export class VoiceOutput {
  constructor(pack, base, { context, destination, nativeSpeech = true, volume = 0.8 }) {
    this.context = context || destination?.context || null;
    if (destination && destination.context !== this.context) throw new Error('Audio destination belongs to another context');
    this.owned = !this.context;
    this.destination = destination;
    this.nativeSpeech = nativeSpeech;
    this.setVolume(volume);
    this.assets = new AbortController();
    this.base = base;
    this.buffers = new Map();
    this.index = pack.audio ? fetchAsset(new URL(pack.audio.index, base), 'json', this.assets.signal)
      .then(banks => {
        const clips = new Map();
        for (const [path, lines] of Object.entries(banks)) {
          for (const [key, range] of Object.entries(lines)) clips.set(key, { path, range });
        }
        return clips;
      }).catch(() => null) : Promise.resolve(null);
    this.ready = Promise.resolve(null);
  }

  enable() {
    try {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!this.context && Context) this.context = new Context();
      if (!this.context) return this.ready;
      if (!this.gain) {
        this.gain = this.context.createGain();
        this.gain.gain.value = this.volume;
        this.analyser = this.context.createAnalyser();
        this.analyser.fftSize = 1024;
        this.analyser.smoothingTimeConstant = 0.62;
        this.gain.connect(this.analyser);
        this.analyser.connect(this.destination || this.context.destination);
      }
      // resume is deliberately called in the player gesture, before any fetch or await.
      const resume = this.context.state === 'running' ? Promise.resolve() : this.context.resume();
      this.ready = limited(resume, 1400).catch(() => null);
    } catch {
      this.ready = Promise.resolve(null);
    }
    return this.ready;
  }

  setVolume(value) {
    if (!Number.isFinite(value)) throw new TypeError('Volume must be a number from 0 to 1');
    this.volume = clamp(value, 0, 1);
    if (this.gain) this.gain.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.015);
  }

  async lookup(key) {
    const entry = (await this.index)?.get(key);
    if (!entry || this.assets.signal.aborted) return null;
    if (!this.buffers.has(entry.path)) {
      const audio = fetchAsset(new URL(entry.path, this.base), 'arrayBuffer', this.assets.signal)
        .then(bytes => this.context.decodeAudioData(bytes)).catch(() => null);
      this.buffers.set(entry.path, audio);
      if (this.buffers.size > 2) this.buffers.delete(this.buffers.keys().next().value);
    }
    const pending = this.buffers.get(entry.path);
    this.buffers.delete(entry.path);
    this.buffers.set(entry.path, pending);
    const buffer = await pending;
    if (!buffer && this.buffers.get(entry.path) === pending) this.buffers.delete(entry.path);
    return buffer ? { buffer, clip: entry.range } : null;
  }

  async play(line, signal, announce) {
    await whileActive(this.ready, signal);
    if (signal.aborted) return;
    const bank = this.context?.state === 'running' ? await whileActive(this.lookup(line.who + '|' + line.text), signal) : null;
    if (signal.aborted) return;
    const clip = bank?.clip;
    if (bank && Array.isArray(clip) && clip.length === 2 && clip.every(Number.isFinite) &&
        clip[0] >= 0 && clip[1] > 0 && clip[0] + clip[1] <= bank.buffer.duration + 0.04) {
      const source = this.context.createBufferSource();
      source.buffer = bank.buffer;
      source.connect(this.gain);
      const played = await new Promise(resolve => {
        let timer;
        const finish = (success) => {
          source.onended = null;
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          try { source.stop(); } catch {}
          source.disconnect();
          resolve(success);
        };
        const abort = () => finish(false);
        source.onended = () => finish(true);
        signal.addEventListener('abort', abort, { once: true });
        try {
          source.start(0, clip[0], clip[1]);
          timer = setTimeout(() => finish(false), clip[1] * 1000 + 1400);
          announce('Voice pack');
        } catch { finish(false); }
      });
      if (played || signal.aborted) return;
    }
    const synth = globalThis.speechSynthesis;
    if (this.nativeSpeech && synth && typeof globalThis.SpeechSynthesisUtterance === 'function' &&
        !synth.speaking && !synth.pending) {
      try {
        const voices = synth.getVoices().filter(v => v.localService && v.lang.toLowerCase().startsWith('en'));
        if (voices.length && await this.speak(synth, voices, line, signal, announce)) return;
      } catch { /* Captions keep the channel running if the device voice fails. */ }
    }
    if (!signal.aborted) {
      announce('Captions');
      await delay(clamp(line.text.length * 47, 1050, 6000), signal);
    }
  }

  speak(synth, voices, line, signal, announce) {
    return new Promise(resolve => {
      const phrase = new SpeechSynthesisUtterance(line.text);
      const voiceIndex = Array.from(line.who).reduce((n, c) => n + c.charCodeAt(0), 0) % voices.length;
      phrase.voice = voices[voiceIndex];
      phrase.volume = this.volume;
      const finish = (success, cancel = false) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        phrase.onstart = phrase.onend = phrase.onerror = null;
        if (cancel) synth.cancel();
        resolve(success);
      };
      const abort = () => finish(false, true);
      let timer = setTimeout(abort, 1400);
      phrase.onstart = () => {
        clearTimeout(timer);
        timer = setTimeout(abort, clamp(line.text.length * 130, 4500, 20000));
        announce('Device voice');
      };
      phrase.onend = () => finish(true);
      phrase.onerror = () => finish(false);
      signal.addEventListener('abort', abort, { once: true });
      try { synth.speak(phrase); } catch { finish(false); }
    });
  }

  dispose() {
    this.assets.abort();
    this.buffers.clear();
    this.gain?.disconnect();
    this.analyser?.disconnect();
    if (this.owned && this.context && this.context.state !== 'closed') this.context.close().catch(() => {});
  }
}
