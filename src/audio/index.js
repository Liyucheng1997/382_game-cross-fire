// Audio engine: synthesised buffers, HRTF positioning, distance and occlusion filtering, reverb, ducking and lobby music.
import * as THREE from 'three';
import { RECIPES, GUN_SOUNDS } from './sounds.js';
import { LobbyMusic } from './music.js';

const SPEED_OF_SOUND = 343;
const listener = new THREE.Vector3();
const buffers = new Map();
let ctx = null;
let volume = 0.8;
let nodes = null;

function impulse(seconds, decay) {
  const n = Math.floor(ctx.sampleRate * seconds);
  const ir = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const a = 0.25 + 0.6 * t;                       // the tail gets darker as it decays
      y = y * a + (Math.random() * 2 - 1) * (1 - a);
      d[i] = y * (1 - t) ** decay;
    }
  }
  return ir;
}

// Sounds are rendered by workers as soon as the page loads, before an AudioContext may exist, and wait here as raw samples.
const RATE = 48000;
const clips = new Map();
let rendering = false, workersOk = true;

function render() {
  if (rendering) return;
  rendering = true;
  const keys = Object.keys(RECIPES), n = 3;
  // interface and near gunshots first, long ambience beds last
  const rank = (k) => (k.startsWith('ui_') ? 0 : k.startsWith('shot_') ? 1 : k.startsWith('far_') ? 3 : k.startsWith('amb_') ? 4 : 2);
  keys.sort((a, b) => rank(a) - rank(b));
  try {
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./synth.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => clips.set(data.key, data.data);
      w.onerror = () => { workersOk = false; };
      w.postMessage({ keys: keys.filter((_, k) => k % n === i), sampleRate: RATE });
    }
  } catch (e) { workersOk = false; }
}

function bufferFor(key) {
  if (buffers.has(key)) return buffers.get(key);
  let data = clips.get(key);
  if (!data) {
    if (workersOk || !RECIPES[key]) return null;       // still rendering: skip this one rather than stall the frame
    data = RECIPES[key](RATE).data;
  }
  const buf = ctx.createBuffer(1, data.length, RATE);
  buf.copyToChannel(data, 0);
  buffers.set(key, buf);
  clips.delete(key);
  return buf;
}

function variantCount(name) {
  let n = 0;
  while (RECIPES[`${name}_${n}`]) n++;
  return n;
}
const variants = new Map();

export const Audio = {
  // optional hook: (position) => true when a wall stands between the listener and the sound
  occluded: null,
  get ready() { return !!ctx; },
  // start rendering the sound library early (no user gesture needed)
  prepare() { render(); },

  init() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume();
      return;
    }
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const master = ctx.createGain();
    master.gain.value = volume;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.16;
    const muffle = ctx.createBiquadFilter();          // concussion / near-death low-pass
    muffle.type = 'lowpass';
    muffle.frequency.value = 20000;
    const sfx = ctx.createGain();
    const music = ctx.createGain();
    music.gain.value = 0.32;
    const ambience = ctx.createGain();
    ambience.gain.value = 0.5;
    const reverb = ctx.createConvolver();
    reverb.buffer = impulse(2.1, 3.2);
    const send = ctx.createGain();
    send.gain.value = 0.25;
    sfx.connect(muffle);
    ambience.connect(muffle);
    send.connect(reverb);
    reverb.connect(muffle);
    muffle.connect(master);
    music.connect(master);
    master.connect(limiter);
    limiter.connect(ctx.destination);
    nodes = { master, muffle, sfx, music, ambience, send };
    this._music = new LobbyMusic(ctx, music);
    render();
  },

  setVolume(v) {
    volume = v;
    if (nodes) nodes.master.gain.value = v;
  },
  setReverb(v) { if (nodes) nodes.send.gain.value = v; },

  setListener(pos, forward, up) {
    if (!ctx) return;
    listener.copy(pos);
    const L = ctx.listener;
    if (L.positionX) {
      const t = ctx.currentTime;
      L.positionX.setValueAtTime(pos.x, t);
      L.positionY.setValueAtTime(pos.y, t);
      L.positionZ.setValueAtTime(pos.z, t);
      L.forwardX.setValueAtTime(forward.x, t);
      L.forwardY.setValueAtTime(forward.y, t);
      L.forwardZ.setValueAtTime(forward.z, t);
      L.upX.setValueAtTime(up.x, t);
      L.upY.setValueAtTime(up.y, t);
      L.upZ.setValueAtTime(up.z, t);
    } else {
      L.setPosition(pos.x, pos.y, pos.z);
      L.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    }
  },

  // play(name, {pos, volume, rate, delay, ...}); without `pos` the sound is the player's own (2D)
  play(name, opts = {}) {
    if (!ctx) return null;
    if (!variants.has(name)) variants.set(name, variantCount(name));
    const count = variants.get(name);
    const buffer = bufferFor(count ? `${name}_${Math.floor(Math.random() * count)}` : name);
    if (!buffer) return null;
    const pos = opts.pos;
    const dist = pos ? listener.distanceTo(pos) : 0;
    if (dist > (opts.maxDist || 120)) return null;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = (opts.rate || 1) * (opts.jitter === false ? 1 : 0.95 + Math.random() * 0.1);
    const gain = ctx.createGain();
    gain.gain.value = opts.volume ?? 1;
    src.connect(gain);
    let out = gain;
    if (pos) {
      const blocked = this.occluded ? this.occluded(pos) : false;
      const air = ctx.createBiquadFilter();
      air.type = 'lowpass';
      air.frequency.value = (blocked ? 1500 : 19000) / (1 + dist / (blocked ? 40 : 55));
      if (blocked) gain.gain.value *= 0.62;
      const pan = ctx.createPanner();
      pan.panningModel = 'HRTF';
      pan.distanceModel = 'inverse';
      pan.refDistance = opts.ref || 3;
      pan.rolloffFactor = opts.rolloff || 1.1;
      pan.maxDistance = 220;
      if (pan.positionX) {
        pan.positionX.value = pos.x;
        pan.positionY.value = pos.y;
        pan.positionZ.value = pos.z;
      } else pan.setPosition(pos.x, pos.y, pos.z);
      gain.connect(air);
      air.connect(pan);
      out = pan;
    }
    out.connect(nodes.sfx);
    if (opts.reverb !== false) {
      const wet = ctx.createGain();
      wet.gain.value = opts.reverbAmt ?? 0.6;
      out.connect(wet);
      wet.connect(nodes.send);
    }
    src.start(ctx.currentTime + (opts.delay || 0));
    return src;
  },

  // gunshots: near layer, a darker far layer that takes over with distance, and real propagation delay
  shot(sound, pos, isLocal) {
    const name = GUN_SOUNDS.includes(sound) ? sound : 'rifle';
    if (isLocal) {
      this.play(`shot_${name}`, { volume: name === 'm4s' ? 0.5 : 0.62, reverbAmt: 0.8 });
      return;
    }
    const d = listener.distanceTo(pos);
    const delay = Math.min(0.35, d / SPEED_OF_SOUND);
    const near = Math.max(0, 1 - d / 60);
    if (near > 0.02) this.play(`shot_${name}`, { pos, delay, volume: 0.95 * near + 0.1, ref: 6, maxDist: 220, rolloff: 0.85 });
    if (d > 18 && name !== 'm4s') this.play(`far_${name}`, { pos, delay, volume: 0.9 * Math.min(1, d / 50), ref: 12, maxDist: 260, rolloff: 0.7, reverbAmt: 1 });
  },

  step(mat, pos, isLocal, vol = 0.35) {
    const m = ['metal', 'concrete', 'wood', 'sand'].includes(mat) ? mat : 'concrete';
    this.play(`step_${m}`, { pos: isLocal ? null : pos, volume: isLocal ? vol * 0.55 : vol * 1.25, ref: 2.4, maxDist: 40, reverbAmt: 0.25 });
  },

  // dull everything for a moment (0..1): grenades nearby, flashbangs
  concuss(amount, seconds = 1.6) {
    if (!ctx) return;
    const f = nodes.muffle.frequency, t = ctx.currentTime;
    f.cancelScheduledValues(t);
    f.setValueAtTime(Math.max(320, 20000 * (1 - amount) ** 3), t);
    f.exponentialRampToValueAtTime(20000, t + seconds);
    if (amount > 0.55) this.play('tinnitus', { volume: 0.22 * amount, reverb: false, jitter: false });
  },

  // looped background bed for a map: 'wind' | 'sea' | 'night' | null
  startAmbience(kind, level = 0.5) {
    this.stopAmbience();
    if (!ctx || !kind) return;
    const buffer = bufferFor(`amb_${kind}`);
    if (!buffer) { this._ambTimer = setTimeout(() => this.startAmbience(kind, level), 500); return; }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    nodes.ambience.gain.value = level;
    src.connect(nodes.ambience);
    src.start();
    this._ambience = src;
  },
  stopAmbience() {
    clearTimeout(this._ambTimer);
    if (this._ambience) {
      this._ambience.stop();
      this._ambience = null;
    }
  },

  // announcer lines through the browser's speech synthesis; silently skipped when unavailable
  say(text, { lang = 'en-US', rate = 1.05, pitch = 0.8, volume: v = 1 } = {}) {
    if (typeof speechSynthesis === 'undefined') return;
    try {
      speechSynthesis.cancel();
      const line = new SpeechSynthesisUtterance(text);
      line.lang = lang;
      line.rate = rate;
      line.pitch = pitch;
      line.volume = v * volume;
      const voices = speechSynthesis.getVoices();
      const pick = voices.find((x) => x.lang === lang && /male|David|Guy|Mark/i.test(x.name)) || voices.find((x) => x.lang.startsWith(lang.slice(0, 2)));
      if (pick) line.voice = pick;
      speechSynthesis.speak(line);
    } catch (e) { /* speech is optional */ }
  },

  startLobbyMusic() { this._music?.start(); },
  stopLobbyMusic() { this._music?.stop(); },
};
