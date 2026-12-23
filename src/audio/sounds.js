// Sound recipes. Each entry builds one finished Clip: (sampleRate, variantIndex) => Clip.
import { Clip, TAU } from './synth.js';

// ---------------------------------------------------------------- gunshots
// blast: muzzle pressure wave length (ms) · crack: supersonic snap · body: chesty mid · boom: sub sweep
// bolt: action cycling after the shot · tail: how long the environment answers
const GUNS = {
  ak:      { blast: 1.5, crack: 0.9, body: 1.15, bodyHz: 1500, bodyDecay: 15, boom: 1.1, f0: 165, f1: 48, bolt: 0.16, boltHz: 1500, tail: 0.55, tailLen: 0.9 },
  rifle:   { blast: 1.1, crack: 1.0, body: 0.95, bodyHz: 2100, bodyDecay: 18, boom: 0.8, f0: 180, f1: 58, bolt: 0.15, boltHz: 1900, tail: 0.5, tailLen: 0.8 },
  m4s:     { blast: 0.8, crack: 0.16, body: 0.75, bodyHz: 850, bodyDecay: 34, boom: 0.65, f0: 130, f1: 62, bolt: 0.34, boltHz: 2100, tail: 0.06, tailLen: 0.35 },
  smg:     { blast: 0.8, crack: 0.8, body: 0.8, bodyHz: 2500, bodyDecay: 26, boom: 0.55, f0: 210, f1: 78, bolt: 0.2, boltHz: 2300, tail: 0.3, tailLen: 0.5 },
  pistol:  { blast: 0.8, crack: 1.0, body: 0.7, bodyHz: 2600, bodyDecay: 24, boom: 0.6, f0: 230, f1: 85, bolt: 0.18, boltHz: 2600, tail: 0.35, tailLen: 0.6 },
  deagle:  { blast: 1.9, crack: 1.0, body: 1.1, bodyHz: 1500, bodyDecay: 12, boom: 1.4, f0: 140, f1: 40, bolt: 0.14, boltHz: 1800, tail: 0.65, tailLen: 1.1 },
  shotgun: { blast: 2.6, crack: 0.6, body: 1.35, bodyHz: 1150, bodyDecay: 10, boom: 1.6, f0: 115, f1: 34, bolt: 0.08, boltHz: 1200, tail: 0.75, tailLen: 1.2 },
  awm:     { blast: 2.2, crack: 1.3, body: 1.2, bodyHz: 1300, bodyDecay: 8, boom: 1.7, f0: 105, f1: 30, bolt: 0, boltHz: 1200, tail: 1.0, tailLen: 2.0 },
  barrett: { blast: 3.2, crack: 1.2, body: 1.4, bodyHz: 1050, bodyDecay: 6.5, boom: 2.1, f0: 92, f1: 26, bolt: 0.1, boltHz: 950, tail: 1.15, tailLen: 2.3 },
  svd:     { blast: 1.8, crack: 1.15, body: 1.1, bodyHz: 1500, bodyDecay: 11, boom: 1.3, f0: 125, f1: 40, bolt: 0.14, boltHz: 1450, tail: 0.85, tailLen: 1.5 },
  mg:      { blast: 1.4, crack: 0.95, body: 1.05, bodyHz: 1700, bodyDecay: 16, boom: 1.0, f0: 155, f1: 46, bolt: 0.24, boltHz: 1300, tail: 0.5, tailLen: 0.8 },
};

function gunshot(p, sr, variant, far) {
  const jitter = 1 + (variant - 1) * 0.035;
  const c = new Clip(0.28 + p.tailLen, sr, 31 + variant * 17 + Math.round(p.bodyHz));
  const T = p.blast / 1000;
  // Friedlander blast wave: a sharp positive spike that swings negative
  c.add((t) => (t < T * 7 ? (1 - t / T) * Math.exp(-t / T) * 1.7 : 0));
  c.mix(c.blank().noise(1.5 * p.crack, 95).highpass(1900));
  c.mix(c.blank().noise(2.6 * p.body, p.bodyDecay).lowpass(p.bodyHz * jitter).lowpass(p.bodyHz * 1.6).highpass(110));
  c.tone(1.15 * p.boom, p.f0 * jitter, p.f1, 17, 0, 24);
  c.drive(1.9);
  if (p.bolt) {
    c.mix(c.blank().metal(p.bolt, p.boltHz * jitter, 60, 0.018).metal(p.bolt * 0.8, p.boltHz * 1.27, 75, 0.048).noise(p.bolt * 0.7, 160, 0.046));
  }
  // environment: diffuse wash plus two or three discrete slap echoes
  const wash = c.blank().noise(p.tail * 1.5, 3.4 / p.tailLen, 0.012, 0.02).closing(2600, 260, 5).highpass(70);
  for (const [at, g] of [[0.083, 0.5], [0.147, 0.34], [0.236, 0.22]]) {
    wash.mix(c.blank().noise(p.tail * g * 2.2, 38, at * jitter, 0.003).lowpass(1100));
  }
  c.mix(wash);
  if (far) c.lowpass(850).lowpass(1300).gain(1.4);
  return c.finish(far ? 0.9 : 1);
}

export const GUN_SOUNDS = Object.keys(GUNS);
export const RECIPES = {};
const define = (name, fn, variants = 1) => {
  for (let v = 0; v < variants; v++) RECIPES[variants > 1 ? `${name}_${v}` : name] = (sr) => fn(sr, v);
};

for (const [name, params] of Object.entries(GUNS)) {
  define(`shot_${name}`, (sr, v) => gunshot(params, sr, v, false), 3);
  define(`far_${name}`, (sr, v) => gunshot(params, sr, v, true), 1);
}

// ---------------------------------------------------------------- weapon handling
define('dry', (sr) => new Clip(0.1, sr, 3).noise(0.6, 180).metal(0.5, 2400, 90).finish(0.8));
define('mag_out', (sr) => new Clip(0.34, sr, 4)
  .noise(0.9, 130).metal(0.5, 1700, 70)
  .mix(new Clip(0.3, sr, 5).noise(0.6, 16, 0, 0.03).highpass(1400).lowpass(5200), 1, 0.05)
  .noise(0.35, 90, 0.2).finish(0.8));
define('mag_in', (sr) => new Clip(0.36, sr, 6)
  .mix(new Clip(0.16, sr, 7).noise(0.5, 22, 0, 0.02).highpass(1200).lowpass(4500))
  .noise(1.1, 85, 0.13).metal(0.6, 1250, 55, 0.13).tone(0.8, 190, 110, 45, 0.13).finish(0.9));
define('mag_tap', (sr) => new Clip(0.16, sr, 8).noise(0.8, 90).tone(1, 210, 120, 50).metal(0.25, 1500, 80).finish(0.7));
define('mag_drop', (sr) => new Clip(0.5, sr, 9)
  .noise(0.8, 80).metal(0.5, 900, 40).noise(0.5, 100, 0.13).metal(0.3, 1100, 50, 0.13).noise(0.25, 120, 0.22).finish(0.6));
define('charge', (sr) => new Clip(0.4, sr, 10)
  .noise(0.9, 70).metal(0.5, 1900, 50)
  .mix(new Clip(0.14, sr, 11).noise(0.5, 14, 0, 0.02).highpass(1800), 1, 0.02)
  .noise(1.3, 75, 0.17).metal(0.7, 1350, 42, 0.17).tone(0.6, 240, 130, 50, 0.17).finish(0.95));
define('bolt', (sr) => new Clip(0.72, sr, 12)
  .noise(0.7, 110).metal(0.5, 1600, 55)
  .mix(new Clip(0.2, sr, 13).noise(0.5, 14, 0, 0.03).highpass(1500), 1, 0.06)
  .noise(0.9, 90, 0.22).metal(0.5, 1200, 45, 0.22)
  .noise(1.1, 80, 0.44).metal(0.7, 1450, 40, 0.44).noise(0.8, 120, 0.54).finish(0.95));
define('pump', (sr) => new Clip(0.5, sr, 14)
  .mix(new Clip(0.15, sr, 15).noise(0.9, 24, 0, 0.02).lowpass(2600))
  .noise(1.1, 60, 0.1).metal(0.5, 780, 38, 0.1)
  .mix(new Clip(0.15, sr, 16).noise(0.8, 24, 0, 0.02).lowpass(3000), 1, 0.2)
  .noise(1.3, 55, 0.29).metal(0.6, 930, 36, 0.29).highpass(160).finish(1));
define('shell_in', (sr) => new Clip(0.24, sr, 17)
  .mix(new Clip(0.1, sr, 18).noise(0.6, 30, 0, 0.02).lowpass(3600)).noise(1, 110, 0.07).metal(0.5, 1500, 70, 0.07).finish(0.8));
define('draw', (sr) => new Clip(0.4, sr, 19)
  .noise(0.5, 9, 0, 0.09).lowpass(3400).highpass(600).noise(0.7, 90, 0.2).metal(0.35, 1700, 60, 0.2).finish(0.7));
define('ads', (sr) => new Clip(0.18, sr, 20).noise(0.6, 20, 0, 0.04).lowpass(2400).highpass(500).noise(0.25, 160, 0.06).finish(0.5));
define('rattle', (sr, v) => new Clip(0.16, sr, 21 + v).noise(0.4, 60).metal(0.35, 1500 + v * 260, 60).noise(0.25, 90, 0.05).highpass(700).finish(0.5), 3);
define('casing', (sr, v) => {
  const c = new Clip(0.5, sr, 25 + v);
  let at = 0;
  for (let i = 0; i < 4; i++) {
    c.metal(0.8 / (i + 1), 3900 + v * 370 + i * 130, 34 + i * 12, at);
    at += 0.13 / (i * 0.7 + 1);
  }
  return c.finish(0.8);
}, 3);
define('shell_drop', (sr) => new Clip(0.3, sr, 29).tone(1, 720, 540, 40).noise(0.4, 120).tone(0.5, 690, 500, 50, 0.12).finish(0.7));

// ---------------------------------------------------------------- melee and impacts
define('swing', (sr) => new Clip(0.3, sr, 31).noise(1, 0).shape((t) => Math.sin(Math.PI * t / 0.3) ** 2.4).closing(700, 3600, 9).highpass(320).finish(0.9));
define('whiz', (sr, v) => new Clip(0.2, sr, 33 + v).noise(1, 26, 0, 0.004).highpass(1700).tone(0.6, 5200 - v * 500, 1500, 30, 0, 18).finish(0.9), 3);
define('stab', (sr) => new Clip(0.34, sr, 37).noise(1.2, 32).lowpass(1700).tone(0.9, 150, 60, 22).mix(new Clip(0.2, sr, 38).noise(0.7, 24, 0, 0.02).lowpass(900), 1, 0.08).finish(1));
define('hit_flesh', (sr, v) => new Clip(0.22, sr, 40 + v).noise(1.3, 48).lowpass(1300 + v * 200).tone(0.9, 170, 70, 32).noise(0.35, 60, 0.05).finish(1), 3);
define('hitmarker', (sr) => new Clip(0.09, sr, 44).tone(0.9, 2500, 1500, 70, 0, 60).noise(0.5, 260).finish(0.9));
define('headshot', (sr) => new Clip(0.42, sr, 45).noise(0.9, 110).metal(0.9, 1750, 13).tone(0.7, 260, 90, 30).finish(1));
define('kill_confirm', (sr) => new Clip(0.4, sr, 46).tone(0.8, 300, 95, 16).metal(0.4, 900, 16).noise(0.4, 80).finish(0.95));
define('armor_hit', (sr) => new Clip(0.2, sr, 47).noise(1, 80).lowpass(2600).tone(0.8, 320, 180, 40).metal(0.2, 1100, 60).finish(0.9));
define('impact_metal', (sr, v) => new Clip(0.42, sr, 48 + v).noise(1.1, 120).metal(0.75, 980 + v * 330, 17 + v * 4).tone(0.4, 260, 140, 40).finish(0.95), 3);
define('impact_concrete', (sr, v) => new Clip(0.26, sr, 52 + v).noise(1.3, 62).lowpass(3600).tone(0.7, 210, 90, 45).noise(0.22, 24, 0.04, 0.01).highpass(110).finish(0.95), 3);
define('impact_wood', (sr, v) => new Clip(0.24, sr, 56 + v).noise(1, 75).lowpass(2600).tone(1, 390 + v * 60, 230, 34).tone(0.5, 720, 480, 50).finish(0.95), 3);
define('impact_sand', (sr, v) => new Clip(0.24, sr, 60 + v).noise(1.2, 30, 0, 0.002).lowpass(1500).tone(0.4, 130, 60, 40).finish(0.85), 3);
define('ricochet', (sr, v) => {
  const c = new Clip(0.6, sr, 64 + v);
  let phase = 0;
  c.add((t) => {
    phase += (2900 - v * 420 - 1700 * t + 90 * Math.sin(t * 85)) / sr;
    return Math.sin(phase * TAU) * Math.exp(-t * 7) * Math.min(1, t * 90);
  });
  return c.noise(0.4, 90).finish(0.7);
}, 3);

// ---------------------------------------------------------------- movement
const STEPS = { metal: [4200, 42, 0.4], concrete: [2400, 46, 0], wood: [1500, 38, 0.18], sand: [1300, 24, 0] };
for (const [mat, [cut, decay, ring]] of Object.entries(STEPS)) {
  define(`step_${mat}`, (sr, v) => {
    const c = new Clip(0.26, sr, 70 + v * 5 + mat.length);
    c.noise(0.9, decay * 1.4).noise(0.55, decay, 0.045 + v * 0.006, 0.004).lowpass(cut);
    c.tone(0.65, 135 - v * 9, 62, 38);
    if (ring) c.metal(ring * 0.5, mat === 'wood' ? 260 : 520 + v * 85, 26);
    if (mat === 'sand') c.mix(c.blank().noise(0.35, 16, 0.02, 0.02).highpass(2200));
    return c.highpass(60).finish(0.9);
  }, 4);
}
define('jump_land', (sr) => new Clip(0.34, sr, 95).noise(1, 34).lowpass(1500).tone(1.2, 110, 44, 19).noise(0.3, 40, 0.06).finish(1));
define('cloth', (sr, v) => new Clip(0.22, sr, 96 + v).noise(0.8, 14, 0, 0.05).lowpass(3000).highpass(700).finish(0.5), 3);
define('slide', (sr) => new Clip(0.75, sr, 99).noise(1, 3.4, 0, 0.04).lowpass(2100).highpass(240).shape((t) => 0.75 + 0.25 * Math.sin(t * 95)).finish(0.85));
define('mantle', (sr) => new Clip(0.42, sr, 100).noise(0.8, 45).lowpass(1700).tone(0.8, 150, 70, 28).noise(0.6, 14, 0.12, 0.05).lowpass(2600).finish(0.8));

// ---------------------------------------------------------------- explosives and utility
define('explosion', (sr) => {
  const c = new Clip(3.2, sr, 101);
  c.add((t) => (t < 0.05 ? (1 - t / 0.007) * Math.exp(-t / 0.007) * 2 : 0));
  c.mix(c.blank().noise(3.4, 5.5).lowpass(620).lowpass(1100));
  c.mix(c.blank().noise(1.1, 42).highpass(1500));
  c.tone(2.3, 74, 21, 4.2, 0, 7).drive(1.6);
  c.mix(c.blank().noise(1.5, 1.5, 0.05, 0.09).closing(1300, 130, 2.2));
  const debris = c.blank();
  for (let i = 0; i < 26; i++) debris.noise(0.12 + debris.random() * 0.2, 120, 0.35 + debris.random() * 1.5);
  return c.mix(debris.highpass(900)).finish(1);
});
define('flashbang', (sr) => new Clip(1.4, sr, 102).noise(2.4, 26).tone(1.1, 230, 70, 14).drive(2.2).mix(new Clip(1.3, sr, 103).noise(0.7, 3.2, 0, 0.02).closing(3400, 300, 4)).finish(1));
define('tinnitus', (sr) => new Clip(3.4, sr, 104).add((t) => (Math.sin(t * TAU * 5900) + 0.4 * Math.sin(t * TAU * 6170)) * Math.min(1, t * 12) * Math.exp(-t * 1.1)).finish(0.6));
define('smoke', (sr) => new Clip(2.4, sr, 105).noise(1, 1.5, 0, 0.05).lowpass(3000).highpass(650).noise(0.7, 60).finish(0.9));
define('pin', (sr) => new Clip(0.3, sr, 106).metal(0.9, 3300, 26).noise(0.5, 190).metal(0.4, 2500, 40, 0.1).finish(0.8));
define('bounce', (sr, v) => new Clip(0.22, sr, 107 + v).metal(0.9, 760 + v * 150, 30).noise(0.6, 110).tone(0.5, 220, 130, 45).finish(0.9), 3);
define('beep', (sr) => new Clip(0.12, sr, 111).add((t) => Math.sin(t * TAU * 2090) * Math.min(1, t * 400, (0.12 - t) * 80)).finish(0.8));
define('plant', (sr) => new Clip(0.44, sr, 112).tone(0.7, 1180, 1180, 14).tone(0.7, 1570, 1570, 12, 0.2).noise(0.4, 100).finish(0.8));
define('jet', (sr) => new Clip(3.6, sr, 113).noise(1, 0).lowpass(1900).highpass(130)
  .shape((t) => Math.exp(-(((t - 1.7) / 0.75) ** 2))).closing(2600, 420, 0.7).finish(1));
define('radar', (sr) => new Clip(0.9, sr, 114).tone(0.8, 1450, 1390, 5).tone(0.35, 2900, 2780, 7).finish(0.7));

// ---------------------------------------------------------------- game feedback
const melody = (sr, seed, notes, gap, decay, length) => {
  const c = new Clip(length, sr, seed);
  notes.forEach((f, i) => c.tone(0.8, f, f, decay, i * gap).tone(0.25, f * 2, f * 2, decay * 1.5, i * gap));
  return c.finish(0.85);
};
define('pickup', (sr) => new Clip(0.34, sr, 115).noise(0.5, 70).metal(0.4, 1400, 40).tone(0.6, 520, 880, 12, 0.04, 14).finish(0.8));
define('chest', (sr) => melody(sr, 116, [587, 784, 988, 1175], 0.1, 4.2, 1.1));
define('levelup', (sr) => melody(sr, 117, [392, 523, 659, 784, 1047], 0.13, 3.0, 1.6));
define('capture', (sr) => melody(sr, 118, [440, 659, 880], 0.12, 5, 0.9));
define('capture_lost', (sr) => melody(sr, 119, [494, 392, 294], 0.13, 5, 0.9));
define('streak', (sr) => melody(sr, 120, [523, 784, 1047, 1568], 0.075, 5, 0.9).noise(0.1, 60).finish(0.9));
define('round_start', (sr) => new Clip(1.5, sr, 121).tone(1, 98, 58, 3.4).tone(0.6, 294, 294, 3.2).tone(0.45, 440, 440, 3.6, 0.09).noise(0.35, 22).drive(1.2).finish(0.95));
define('heartbeat', (sr) => new Clip(0.8, sr, 122).tone(1, 62, 42, 19).tone(0.75, 58, 38, 21, 0.24).finish(0.95));
define('ui_click', (sr) => new Clip(0.07, sr, 123).noise(0.5, 260).tone(0.7, 1450, 950, 85).finish(0.7));
define('ui_hover', (sr) => new Clip(0.05, sr, 124).tone(0.6, 1900, 1700, 110).finish(0.5));
define('card_flip', (sr) => new Clip(0.28, sr, 125).noise(0.8, 22, 0, 0.03).lowpass(4200).highpass(700).tone(0.4, 500, 980, 16, 0.05, 12).finish(0.8));

// ---------------------------------------------------------------- voices (source-filter growls)
function voice(sr, seed, { length, pitch, drop = 0, wobble = 0.2, rate = 8, breath = 0.5, f1 = 600, f2 = 1300, decay = 0 }) {
  const c = new Clip(length, sr, seed);
  const r = c.random;
  let a = 0, b = 0;
  c.add((t) => {
    const f = Math.max(28, (pitch - drop * t) * (1 + wobble * Math.sin(t * rate) + 0.09 * (r() - 0.5)));
    a = (a + f / sr) % 1;
    b = (b + f * 1.017 / sr) % 1;
    const glottis = (a < 0.42 ? a / 0.42 : (1 - a) / 0.58) + (b < 0.42 ? b / 0.42 : (1 - b) / 0.58) - 1;
    return (glottis * 1.4 + (r() * 2 - 1) * breath) * Math.exp(-t * decay);
  });
  const throat = c.blank().mix(c).lowpass(f1).highpass(f1 * 0.35);
  const mouth = c.blank().mix(c).lowpass(f2 * 1.25).highpass(f2 * 0.75);
  c.gain(0.08).mix(throat, 1.2).mix(mouth, 0.9).drive(1.8);
  return c.shape((t) => Math.sin(Math.PI * Math.min(1, t / length)) ** 0.55).finish(1);
}
define('growl', (sr, v) => voice(sr, 130 + v, { length: 1.1, pitch: 66 + v * 13, wobble: 0.28, rate: 8 + v * 2, breath: 0.8, f1: 420 + v * 70, f2: 1050 + v * 120 }), 4);
define('scream', (sr) => voice(sr, 135, { length: 1.5, pitch: 250, drop: 60, wobble: 0.16, rate: 23, breath: 1.1, f1: 1150, f2: 2500 }));
define('zdie', (sr) => voice(sr, 136, { length: 1.2, pitch: 118, drop: 62, wobble: 0.2, rate: 12, breath: 0.9, f1: 560, f2: 1200, decay: 0.8 }));
define('hurt', (sr, v) => voice(sr, 137 + v, { length: 0.34, pitch: 158 - v * 14, drop: 150, wobble: 0.04, rate: 20, breath: 0.45, f1: 720, f2: 1500, decay: 3 }), 3);
define('die', (sr, v) => voice(sr, 141 + v, { length: 0.75, pitch: 148 - v * 18, drop: 95, wobble: 0.07, rate: 14, breath: 0.6, f1: 640, f2: 1250, decay: 2 }), 3);
define('claw', (sr) => new Clip(0.38, sr, 145).noise(1, 7, 0, 0.05).highpass(900).shape((t) => 0.55 + 0.45 * Math.sin(t * 240)).finish(0.9));
define('infect', (sr) => new Clip(1.4, sr, 146).tone(1, 320, 48, 2.3, 0, 2).noise(0.5, 3.5).lowpass(1500).mix(voice(sr, 147, { length: 1.2, pitch: 92, drop: 34, breath: 1, f1: 520, f2: 1150 }), 0.7).finish(1));

// ---------------------------------------------------------------- ambience beds (looped)
function bed(sr, seed, build) {
  const c = new Clip(8, sr, seed);
  build(c);
  // cross-fade the tail into the head so the loop has no seam
  const n = Math.floor(sr * 1.5);
  const out = new Clip(6.5, sr, 1);
  for (let i = 0; i < out.length; i++) {
    const k = i < n ? i / n : 1;
    out.data[i] = c.data[i] * k + (i < n ? c.data[out.length + i] * (1 - k) : 0);
  }
  return out.finish(0.8);
}
define('amb_wind', (sr) => bed(sr, 150, (c) => c.noise(1, 0).lowpass(420).lowpass(700).shape((t) => 0.6 + 0.4 * Math.sin(t * TAU / 6.5) * Math.sin(t * TAU / 3.25 + 1))));
define('amb_sea', (sr) => bed(sr, 151, (c) => c.noise(1, 0).lowpass(900).lowpass(1500).shape((t) => 0.35 + 0.65 * Math.sin(t * Math.PI / 3.25) ** 4)));
define('amb_night', (sr) => bed(sr, 152, (c) => {
  c.noise(0.5, 0).lowpass(260);
  c.add((t) => 0.05 * Math.sin(t * TAU * 4300) * Math.max(0, Math.sin(t * TAU * 19)) * (Math.sin(t * TAU / 1.3) > 0.2 ? 1 : 0));
  c.add((t) => 0.12 * Math.sin(t * TAU * 60) + 0.05 * Math.sin(t * TAU * 120));
}));
