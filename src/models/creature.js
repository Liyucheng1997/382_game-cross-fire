// Infected creatures: sculpted anatomy (muscle groups, open rib cages, bone growths, torn clothing) as single skinned meshes.
// Dimensions come from the character rig, so each kind keeps its own proportions.
import * as THREE from 'three';
import { Sculpt, noise3, ridge, fbm, smoothstep, clamp } from './sdf.js';
import { MeshKit, P, cbox, turned, tube, hex } from './kit.js';

const PI = Math.PI;
const TYPES = {
  normal:   { flesh: 0x6f7a5c, deep: 0x47180f, cloth: 0x2c333c, shirt: 0x6b5c49, thick: 1.0, ribs: 0.6, eye: 0xffb020, pantsTo: 0.62, claws: 0.03 },
  fast:     { flesh: 0x77706c, deep: 0x4a1512, cloth: 0x3b352b, thick: 0.84, ribs: 1, eye: 0xffd040, pantsTo: 0.25, claws: 0.085, spine: 1 },
  host:     { flesh: 0x7d5248, deep: 0x3c0906, cloth: 0x20242a, thick: 1.12, ribs: 0.9, eye: 0xff2810, pantsTo: 0.7, claws: 0.075, spine: 1.6, crest: 1, plates: 0.8 },
  heavy:    { flesh: 0x6a6660, deep: 0x431812, cloth: 0x382e24, thick: 1.24, ribs: 0, eye: 0xff5a18, pantsTo: 0.9, claws: 0.022, armour: 1 },
  exploder: { flesh: 0x7c8250, deep: 0x4c2a10, cloth: 0x2e322c, thick: 1.0, ribs: 0, eye: 0xc8ff40, pantsTo: 0.72, claws: 0.025, sacs: 1 },
  boss:     { flesh: 0x6e4238, deep: 0x330604, cloth: 0x1c1a18, thick: 1.16, ribs: 1, eye: 0xff2008, pantsTo: 0.3, claws: 0.1, spine: 2, crest: 1.6, plates: 1.4, core: 1 },
};
const BONE = 0xb8aa86, TOOTH = 0xa89a70;

const cache = new Map();
const keyOf = (kind, seed, lod) => `${kind}${kind === 'normal' ? ((seed % 3) + 3) % 3 : 0}_${lod}`;
export function primeCreature({ kind, seed }, lod, geometry) { const key = keyOf(kind, seed, lod); if (!cache.has(key)) cache.set(key, geometry); }
export function creatureGeometry(char, bones, kind, seed, lod) {
  const variant = kind === 'normal' ? ((seed % 3) + 3) % 3 : 0, key = keyOf(kind, seed, lod);
  if (cache.has(key)) return cache.get(key);
  const T = TYPES[kind], d = char.d, s = d.s, k = d.k, h = d.hs, w = Math.pow(d.w, 0.85), bel = d.belly, lo = lod > 0;
  const S = new Sculpt(bones);
  S.weightFalloff = 0.036 * s;
  const inv = new Map(bones.map((b) => [b.name, new THREE.Matrix4().copy(b.matrix).invert()]));
  const mat = (n) => bones.find((b) => b.name === n).matrix, idx = (n) => bones.findIndex((b) => b.name === n);
  const F = (o = {}) => ({ k: 0.03 * s, tag: 'flesh', ...o });

  // ---- torso
  S.ell('hips', [0, -0.012 * s, 0], [0.148 * s * w, 0.11 * s, 0.108 * s * w], null, F({ tag: 'cloth', k: 0.05 * s }));
  S.ball('hips', [0, -0.09 * s, 0], 0.062 * s * w, F({ tag: 'cloth', k: 0.05 * s }));
  for (const m of [-1, 1]) S.ball('hips', [m * 0.068 * s * w, -0.05 * s, 0.042 * s], 0.074 * s * w, F({ tag: 'cloth', k: 0.05 * s }));
  if (bel > 1) {
    S.ell('spine', [0, 0.055 * k, -0.035 * s * (bel - 1)], [0.145 * s * w * (1 + (bel - 1) * 0.55), 0.17 * k, 0.115 * s * w * bel], null, F({ k: 0.06 * s, tag: 'belly' }));
    for (const m of [-1, 1]) S.ell('spine', [m * 0.13 * s * w, -0.02 * k, 0.0], [0.06 * s, 0.07 * k, 0.09 * s], null, F({ k: 0.05 * s, tag: 'belly' }));
  } else {
    S.ell('spine', [0, 0.06 * k, 0.008 * s], [0.118 * s * w, 0.16 * k, 0.082 * s * w], null, F({ k: 0.06 * s }));
    for (let r = 0; r < 3; r++) for (const m of [-1, 1]) S.ell('spine', [m * 0.032 * s * w, (0.15 - r * 0.062) * k, -0.07 * s * w], [0.03 * s * w, 0.027 * k, 0.018 * s], null, F({ k: 0.012 * s }));
  }
  S.ell('chest', [0, 0.075 * k, 0.008 * s], [0.158 * s * w, 0.165 * k, 0.112 * s * w], null, F({ k: 0.05 * s }));
  S.cone('chest', [-0.13 * s * w, 0.185 * k, 0.008 * s], [0.13 * s * w, 0.185 * k, 0.008 * s], 0.055 * s * w, 0.055 * s * w, F({ k: 0.05 * s }));
  for (const m of [-1, 1]) {
    S.ell('chest', [m * 0.073 * s * w, 0.118 * k, -0.075 * s * w], [0.074 * s * w, 0.056 * k, 0.038 * s * w], [0.15, 0, m * 0.25], F({ k: 0.022 * s }));
    S.ell('chest', [m * 0.125 * s * w, 0.04 * k, 0.03 * s], [0.045 * s * w, 0.12 * k, 0.07 * s * w], [0, 0, m * -0.2], F({ k: 0.03 * s }));
    S.cone('chest', [m * 0.03 * s, 0.262 * k, 0.022 * s], [m * 0.15 * s * w, 0.21 * k, 0.012 * s], 0.042 * s * w, 0.04 * s * w, F({ k: 0.04 * s }));
  }
  S.cone('neck', [0, -0.05 * k, 0.018 * s], [0, 0.085 * k, 0.0], 0.056 * s * Math.sqrt(w), 0.05 * s * Math.sqrt(w), F({ k: 0.03 * s }));
  for (const m of [-1, 1]) S.cone('neck', [m * 0.022 * s, -0.035 * k, -0.045 * s], [m * 0.046 * s, 0.085 * k, 0.012 * s], 0.011 * s, 0.012 * s, F({ k: 0.01 * s }));

  // ---- opened rib cage: carve a cavity, lay ribs across it
  if (T.ribs) {
    const side = kind === 'normal' ? (variant === 1 ? 1 : -1) : 0, cx = side * 0.055 * s * w;
    S.ell('chest', [cx, 0.02 * k, -0.12 * s * w], [(side ? 0.066 : 0.1) * s * w, 0.105 * k * T.ribs, 0.07 * s * w], null, { cut: true, k: 0.02 * s });
    S.ell('chest', [cx, 0.02 * k, -0.055 * s * w], [0.085 * s * w, 0.11 * k, 0.045 * s], null, F({ k: 0.012 * s, tag: 'gore' }));
    for (let i = 0; i < 5; i++) for (const m of side ? [side] : [-1, 1]) {
      const y = (0.105 - i * 0.04) * k, x1 = 0.128 * s * w, z1 = -0.062 * s * w;
      S.cone('chest', [m * 0.014 * s, y - 0.012 * k, -0.119 * s * w], [m * 0.076 * s * w, y - 0.006 * k, -0.113 * s * w], 0.0062 * s, 0.0068 * s, { k: 0.006 * s, tag: 'bone' });
      S.cone('chest', [m * 0.076 * s * w, y - 0.006 * k, -0.113 * s * w], [m * x1, y + 0.02 * k, z1], 0.0068 * s, 0.006 * s, { k: 0.008 * s, tag: 'bone' });
    }
    S.box('chest', [0, 0.05 * k, -0.122 * s * w], [0.012 * s, 0.085 * k, 0.005 * s], null, { k: 0.006 * s, tag: 'bone' });
  }

  // ---- arms
  for (const arm of char.arms) {
    const m = arm.m, sd = m < 0 ? 'L' : 'R', big = char.zc.bigArm && m > 0 ? 1.75 : 1;
    const rU = 0.05 * s * w * T.thick * big, rF = 0.043 * s * w * T.thick * big, a = arm.a, b = arm.b, U = `upperArm_${sd}`, A = `forearm_${sd}`, H = `hand_${sd}`;
    arm.rU = rU * 1.05; arm.rF = rF * 1.05;
    S.ell(U, [m * 0.006 * s, -0.03 * s, 0], [rU * 1.22, 0.072 * s * Math.sqrt(big), rU * 1.28], null, F({ k: 0.03 * s }));
    S.cone(U, [0, -0.02 * s, 0], [0, -a, 0], rU * 0.86, rU * 0.68, F({ k: 0.02 * s }));
    S.ell(U, [0, -a * 0.52, -rU * 0.38], [rU * 0.72, a * 0.27, rU * 0.62], null, F({ k: 0.014 * s }));
    S.ell(U, [0, -a * 0.5, rU * 0.42], [rU * 0.76, a * 0.3, rU * 0.58], null, F({ k: 0.014 * s }));
    S.ball(A, [0, 0, rF * 0.25], rF * 0.82, F({ k: 0.016 * s }));
    S.cone(A, [0, -0.01 * s, 0], [0, -b, 0], rF * 0.86, rF * 0.56, F({ k: 0.02 * s }));
    S.ell(A, [m * rF * 0.3, -b * 0.3, -rF * 0.15], [rF * 0.74, b * 0.27, rF * 0.72], null, F({ k: 0.016 * s }));
    S.ell(A, [-m * rF * 0.32, -b * 0.32, rF * 0.1], [rF * 0.66, b * 0.25, rF * 0.66], null, F({ k: 0.014 * s }));
    // hand: palm and four fingers hanging down -Y, palm facing -Z
    const q = s * Math.pow(big, 0.8) * Math.pow(w, 0.4) * (kind === 'fast' ? 1.12 : 1);
    S.box(H, [0, -0.05 * q, 0], [0.04 * q, 0.045 * q, 0.0155 * q], null, F({ k: 0.014 * q, r: 0.014 * q, tag: 'hand' }));
    [-0.031, -0.0105, 0.0105, 0.031].forEach((x, i) => {
      const L = [0.04, 0.046, 0.044, 0.036][i] * q * (kind === 'fast' ? 1.25 : 1), r = 0.0092 * q;
      const p0 = [x * q, -0.09 * q, 0], p1 = [x * q * 1.14, -0.09 * q - L * 0.86, -L * 0.42], p2 = [x * q * 1.18, -0.09 * q - L * 1.36, -L * 1.08];
      S.cone(H, p0, p1, r * 1.1, r * 0.92, F({ k: 0.007 * q, tag: 'hand' }));
      S.ball(H, p1, r * 1.12, F({ k: 0.005 * q, tag: 'hand' }));
      S.cone(H, p1, p2, r * 0.92, r * 0.72, F({ k: 0.004 * q, tag: 'hand' }));
    });
    S.cone(H, [-m * 0.034 * q, -0.03 * q, -0.006 * q], [-m * 0.05 * q, -0.066 * q, -0.034 * q], 0.0125 * q, 0.0095 * q, F({ k: 0.01 * q, tag: 'hand' }));
  }

  // ---- legs
  for (const leg of char.legs) {
    const m = leg.m, sd = m < 0 ? 'L' : 'R', rT = 0.083 * s * w * T.thick, rS = 0.056 * s * w * T.thick, a = leg.a, b = leg.b, A = `thigh_${sd}`, B = `shin_${sd}`, C = `foot_${sd}`;
    leg.rT = rT * 1.08; leg.rS = rS * 1.1;
    S.cone(A, [0, 0, 0], [0, -a * 0.55, -0.006 * s], rT, rT * 0.86, F({ k: 0.045 * s, tag: 'cloth' }));
    S.cone(A, [0, -a * 0.55, -0.006 * s], [0, -a, 0], rT * 0.86, rT * 0.66, F({ k: 0.03 * s, tag: 'cloth' }));
    S.ell(A, [m * rT * 0.2, -a * 0.48, -rT * 0.45], [rT * 0.62, a * 0.32, rT * 0.5], null, F({ k: 0.03 * s, tag: 'cloth' }));
    S.ball(B, [0, 0, -rS * 0.42], rS * 0.8, F({ k: 0.02 * s, tag: 'cloth' }));
    S.cone(B, [0, 0, 0], [0, -b, 0.004 * s], rS * 0.92, rS * 0.58, F({ k: 0.025 * s, tag: 'cloth' }));
    S.ell(B, [m * rS * 0.18, -b * 0.3, rS * 0.5], [rS * 0.76, b * 0.26, rS * 0.62], null, F({ k: 0.02 * s, tag: 'cloth' }));
    const fw = Math.sqrt(w);
    S.ball(C, [0, 0, 0.004 * s], 0.036 * s * fw, F({ k: 0.02 * s, tag: 'foot' }));
    S.cone(C, [0, -0.04 * s, 0.03 * s], [0, -0.052 * s, -0.1 * s], 0.034 * s * fw, 0.028 * s * fw, F({ k: 0.03 * s, tag: 'foot' }));
    for (let i = 0; i < 4; i++) S.cone(C, [(i - 1.5) * 0.019 * s * fw, -0.056 * s, -0.1 * s], [(i - 1.5) * 0.023 * s * fw, -0.066 * s, -0.15 * s], 0.0135 * s, 0.0105 * s, F({ k: 0.006 * s, tag: 'foot' }));
    S.box(C, [0, -0.13 * s, -0.04 * s], [0.14 * s, 0.05 * s, 0.22 * s], null, { cut: true, k: 0.006 * s, r: 0.002 });
  }

  // ---- head
  const v = (x, y, z) => [x * h, y * h, z * h];
  S.ell('head', v(0, 0.122, 0.016), v(0.078, 0.092, 0.095), null, F({ k: 0.02 * h, tag: 'head' }));
  S.ell('head', v(0, 0.082, -0.04), v(0.056, 0.055, 0.052), null, F({ k: 0.02 * h, tag: 'head' }));
  S.cone('head', v(0, 0.04, 0.03), v(0, -0.05, 0.02), 0.048 * h, 0.05 * h, F({ k: 0.03 * h, tag: 'head' }));
  for (const m of [-1, 1]) {
    S.cone('head', v(m * 0.01, 0.108, -0.094), v(m * 0.05, 0.106, -0.072), 0.013 * h, 0.012 * h, F({ k: 0.014 * h, tag: 'head' }));
    S.cone('head', v(m * 0.026, 0.066, -0.084), v(m * 0.062, 0.076, -0.044), 0.0105 * h, 0.0105 * h, F({ k: 0.013 * h, tag: 'head' }));
    S.ball('head', v(m * 0.031, 0.086, -0.104), 0.0205 * h, { cut: true, k: 0.011 * h });
    S.ell('head', v(m * 0.054, 0.044, -0.06), v(0.018, 0.022, 0.03), null, { cut: true, k: 0.016 * h });
    S.cone('head', v(m * 0.008, 0.06, -0.108), v(m * 0.004, 0.076, -0.108), 0.0052 * h, 0.0045 * h, { cut: true, k: 0.004 * h });
    S.cone('jaw', v(m * 0.056, -0.004, -0.004), v(m * 0.021, -0.052, -0.078), 0.0165 * h, 0.0135 * h, F({ k: 0.02 * h, tag: 'jaw' }));
  }
  S.ball('jaw', v(0, -0.054, -0.086), 0.0155 * h, F({ k: 0.018 * h, tag: 'jaw' }));
  S.ell('head', v(0, 0.036, -0.062), v(0.032, 0.014, 0.036), null, { cut: true, k: 0.008 * h });
  if (T.plates) for (const m of [-1, 1]) {
    S.ell('chest', [m * 0.175 * s * w, 0.232 * k, 0.01 * s], [0.074 * s * w, 0.036 * s * T.plates, 0.082 * s * w], [0, 0, m * -0.42], { k: 0.012 * s, tag: 'plate' });
    S.ell('chest', [m * 0.2 * s * w, 0.196 * k, 0.012 * s], [0.06 * s * w, 0.026 * s * T.plates, 0.066 * s * w], [0, 0, m * -0.72], { k: 0.01 * s, tag: 'plate' });
  }

  // ---- clothing mask: ragged hems, shared by the displacement and the paint
  const q = new THREE.Vector3();
  const clothAt = (x, y, z, p) => {
    if (p.tag === 'cloth') {
      const name = bones[p.bone].name;
      if (name === 'hips') return y < mat('hips').elements[13] + 0.055 * s;
      const shin = name.startsWith('shin');
      q.set(x, y, z).applyMatrix4(inv.get(name));
      const t = (shin ? char.d.thigh - q.y : -q.y) / (char.d.thigh + char.d.shin);
      const hem = T.pantsTo + (kind === 'normal' && name.endsWith('R') ? -0.2 : 0);
      return t < hem + (noise3(Math.atan2(q.x, q.z) * 2.6 + 7, name.length, 3) - 0.5) * 0.24;
    }
    if (T.shirt && (p.tag === 'flesh') && variant !== 2) {
      const name = bones[p.bone].name;
      if (name === 'chest' || name === 'spine') {
        q.set(x, y, z).applyMatrix4(inv.get('chest'));
        const tear = noise3(x * 9 + variant * 5, y * 6, z * 9);
        return q.y > -0.2 + tear * 0.22 && q.y < 0.255 && !(q.z < 0 && (variant === 1 ? q.x > 0.0 : q.x < 0.01) && q.y < 0.17) && tear < 0.72;
      }
      if (name.startsWith('upperArm')) { q.set(x, y, z).applyMatrix4(inv.get(name)); return -q.y < 0.1 + noise3(x * 11, z * 11, 2) * 0.12; }
    }
    return false;
  };
  S.displace = (x, y, z, i) => {
    const p = S.prims[i], u = 1 / s;
    if (p.tag === 'bone' || p.tag === 'plate') return 0.0025 * s * (ridge(x * 30 * u, y * 30 * u, z * 30 * u) - 0.5);
    if (clothAt(x, y, z, p)) return -0.0075 * s - 0.0065 * s * ridge(x * 9 * u, y * 24 * u + noise3(x * 8 * u, y * 8 * u, z * 8 * u) * 2, z * 9 * u);
    const small = p.tag === 'hand' || p.tag === 'head' || p.tag === 'jaw' || p.tag === 'foot';
    const lump = (fbm(x * 15 * u, y * 15 * u, z * 15 * u, 3) - 0.5) * (small ? 0.004 : 0.013) * s;
    const sinew = ridge(x * 46 * u, y * 11 * u, z * 46 * u);
    return lump - sinew * sinew * (small ? 0.001 : 0.0024) * s + (p.tag === 'gore' ? 0.006 * s * noise3(x * 70 * u, y * 70 * u, z * 70 * u) : 0);
  };

  const fl = hex(T.flesh), dp = hex(T.deep), cl = hex(T.cloth), sh = hex(T.shirt || T.cloth), bn = hex(BONE);
  const u = 1 / s;
  const paint = (c) => {
    if (c.tag === 'bone' || c.tag === 'plate') { const n = 0.6 + 0.55 * noise3(c.x * 40 * u, c.y * 40 * u, c.z * 40 * u); c.color = [bn[0] * n, bn[1] * n * 0.94, bn[2] * n * 0.85]; c.rough = 0.55; c.pattern = P.plain; c.edge = 0.4; return; }
    if (clothAt(c.x, c.y, c.z, c.prim)) {
      const t = c.tag === 'cloth' ? cl : sh, st = noise3(c.x * 8 * u + 3, c.y * 8 * u, c.z * 8 * u) > 0.6;
      c.color = st ? [t[0] * 0.55 + 0.035, t[1] * 0.45, t[2] * 0.42] : t; c.rough = 0.95; c.pattern = P.cloth; return;
    }
    if (c.tag === 'gore') { c.color = dp; c.rough = 0.25; c.pattern = P.flesh; return; }
    const wound = smoothstep(0.62, 0.7, fbm(c.x * 7 * u + 11, c.y * 7 * u, c.z * 7 * u, 2)), tip = c.tag === 'hand' || c.tag === 'foot' ? 0.45 : 0;
    const socket = c.tag === 'head' ? smoothstep(0.75, 0.35, c.ao) : 0, m = clamp(wound * 0.85 + tip * 0.6 + socket, 0, 1);
    c.color = fl.map((f, n) => f + (dp[n] - f) * m); c.rough = 0.66 - wound * 0.3; c.pattern = P.flesh;
  };

  const kit = new MeshKit();
  kit.addSculpt(S.mesh((lo ? 0.032 : 0.0118) * Math.pow(s, 0.8), paint));
  if (!lo) {                                                      // finer pass for the face and hands is worth it only up close
    // eyes, teeth, claws, growths as rigid parts
  }
  const add = (bone, geo, o) => kit.add(geo, { ...o, base: mat(bone), bone: idx(bone) });
  const seg = lo ? 5 : 9;
  const horn = (bone, at, dir, len, r, bend = 0.3, o = {}) => {
    const D = new THREE.Vector3(...dir).normalize(), up = new THREE.Vector3(0, 1, 0), A = new THREE.Vector3(...at);
    const mid = A.clone().addScaledVector(D, len * 0.55), tip = A.clone().addScaledVector(D, len * 0.95).addScaledVector(up, len * bend);
    add(bone, tube([A.addScaledVector(D, -r).toArray(), mid.toArray(), tip.toArray()], (t) => r * (1 - t) ** 0.8 + 0.0006, { seg: lo ? 4 : 10, sides: lo ? 5 : 9 }), { color: o.color ?? BONE, rough: 0.5, pattern: P.plain, edge: 0.5 });
  };
  for (const m of [-1, 1]) {
    add('head', new THREE.SphereGeometry(0.0118 * h, 12, 9), { color: T.eye, rough: kind === 'normal' ? 0.32 : 0.55, pattern: P.glow, pos: v(m * 0.031, 0.086, -0.0835) });
    if (kind === 'boss') add('head', new THREE.SphereGeometry(0.0065 * h, 10, 8), { color: T.eye, rough: 0.6, pattern: P.glow, pos: v(m * 0.049, 0.118, -0.078) });
  }
  if (!lo) for (let i = -4; i <= 4; i++) {
    const a = i * 0.2, x = Math.sin(a) * 0.036, z = -0.098 + (1 - Math.cos(a)) * 0.13, L = 0.017 + 0.007 * Math.abs(Math.sin(i * 7.7)) + (Math.abs(i) === 2 ? 0.009 : 0);
    add('head', new THREE.ConeGeometry(0.0046 * h, L * h, 6), { color: TOOTH, rough: 0.35, pos: v(x, 0.036 - L * 0.3, z + 0.004), rot: [PI, 0, 0] });
    add('jaw', new THREE.ConeGeometry(0.0044 * h, L * 0.9 * h, 6), { color: TOOTH, rough: 0.35, pos: v(x * 0.84, -0.034, z + 0.006) });
  }
  for (const arm of char.arms) {
    const m = arm.m, sd = m < 0 ? 'L' : 'R', big = char.zc.bigArm && m > 0 ? 1.75 : 1, z = s * Math.pow(big, 0.8) * Math.pow(w, 0.4) * (kind === 'fast' ? 1.12 : 1);
    [-0.031, -0.0105, 0.0105, 0.031].forEach((x, i) => {
      const L = [0.04, 0.046, 0.044, 0.036][i] * z * (kind === 'fast' ? 1.25 : 1);
      horn(`hand_${sd}`, [x * z * 1.18, -0.09 * z - L * 1.34, -L * 1.05], [0, -0.55, -0.8], T.claws * z * 1.1, 0.0072 * z, -0.35, { color: 0x1d1712 });
    });
    if (T.plates || kind === 'fast') for (let i = 0; i < 3; i++) horn(`forearm_${sd}`, [m * 0.006 * s, -(0.03 + i * 0.075) * s, arm.rF * 0.8], [0, 0.35, 1], (0.12 - i * 0.022) * s * big, 0.012 * s * big, 0.35);
  }
  if (T.spine) {
    for (let i = 0; i < 6; i++) { const L = (0.055 + 0.05 * Math.sin((i + 1) / 7 * PI)) * s * T.spine; horn('chest', [0, (0.24 - i * 0.062) * k, 0.105 * s * w], [0, 0.25, 1], L, 0.013 * s, 0.35); }
    for (let i = 0; i < 3; i++) horn('spine', [0, (0.1 - i * 0.06) * k, 0.082 * s * w], [0, 0.1, 1], 0.05 * s * T.spine, 0.011 * s, 0.25);
    if (T.spine > 1.2) for (const m of [-1, 1]) for (let i = 0; i < 3; i++) horn('chest', [m * (0.085 + i * 0.03) * s * w, (0.23 - i * 0.07) * k, 0.085 * s * w], [m * 0.6, 0.4, 0.8], (0.17 - i * 0.03) * s * T.spine * 0.7, 0.016 * s, 0.4);
  }
  if (T.crest) for (const m of [-1, 1]) {
    horn('head', v(m * 0.052, 0.178, -0.02), [m * 0.75, 0.75, 0.35], 0.13 * h * T.crest, 0.017 * h, 0.4);
    horn('head', v(m * 0.066, 0.14, 0.03), [m * 1, 0.25, 0.6], 0.09 * h * T.crest, 0.013 * h, 0.35);
  }
  if (T.armour) {                                                 // riveted scrap plating and straps on the brute
    const steel = { color: 0x43403a, rough: 0.55, metal: 0.8, pattern: P.paint };
    for (let i = 0; i < 3; i++) add('chest', cbox(0.3 * s * w - i * 0.02, 0.085 * k, 0.014 * s, 0.003), { ...steel, pos: [0, (0.16 - i * 0.082) * k, (-0.135 - i * 0.008) * s * w], rot: [0.12 + i * 0.05, 0, 0.02 * (i - 1)] });
    for (const m of [-1, 1]) for (let i = 0; i < 6; i++) add('chest', turned([[0.009 * s, 0], [0.007 * s, 0.005 * s], [0, 0.007 * s]], 9), { ...steel, color: 0x6a665c, pos: [m * 0.135 * s * w, (0.19 - i * 0.041) * k, (-0.143 - i * 0.004) * s * w], rot: [-PI / 2, 0, 0] });
    for (const m of [-1, 1]) add(`upperArm_${m < 0 ? 'L' : 'R'}`, turned([[0.085 * s * w, -0.09 * s], [0.092 * s * w, -0.05 * s], [0.088 * s * w, 0.02 * s], [0.05 * s * w, 0.062 * s], [0, 0.07 * s]], lo ? 10 : 22), { ...steel, pos: [m * 0.01 * s, 0, 0], rot: [0, 0, m * 0.25] });
    add('jaw', cbox(0.12 * h, 0.05 * h, 0.03 * h, 0.004), { ...steel, pos: v(0, -0.05, -0.088), rot: [0.3, 0, 0] });
    add('spine', turned([[0.0, 0]].concat([[0.158 * s * w * 1.33, -0.03 * s], [0.163 * s * w * 1.33, 0], [0.158 * s * w * 1.33, 0.03 * s]].slice(0)), lo ? 14 : 30), { color: 0x2a1a10, rough: 0.7, pattern: P.leather, pos: [0, -0.06 * k, -0.02 * s], scale: [1, 1, 0.95] });
  }
  if (T.sacs) {                                                   // luminous blisters
    let n = 0;
    for (let i = 0; i < 30; i++) {
      const a = i * 2.4, t = (i + 0.5) / 30, bone = i % 3 === 0 ? 'chest' : 'spine', R = 0.014 + 0.024 * Math.abs(Math.sin(i * 5.3));
      const y = bone === 'chest' ? (0.02 + 0.16 * t) * k : (-0.05 + 0.2 * t) * k, rx = (bone === 'chest' ? 0.15 : 0.165) * s * w, rz = (bone === 'chest' ? 0.112 : 0.16) * s * w;
      add(bone, new THREE.SphereGeometry(R * s, lo ? 6 : 12, lo ? 5 : 9), { color: i % 4 ? 0x6f7a1c : 0x9ab828, rough: i % 4 ? 0.045 : 0.13, pattern: P.glow, pos: [Math.sin(a) * rx, y, Math.cos(a) * rz - (bone === 'spine' ? 0.03 * s : 0)], scale: [1, 1.1, 1] });
      n++;
    }
  }
  if (T.core) add('chest', new THREE.IcosahedronGeometry(0.052 * s, 2), { color: 0xff3a10, rough: 0.75, pattern: P.glow, pos: [0, 0.02 * k, -0.075 * s * w] });
  const g = kit.build({ skinned: true });
  cache.set(key, g);
  return g;
}
export const creatureLook = (kind) => TYPES[kind];
