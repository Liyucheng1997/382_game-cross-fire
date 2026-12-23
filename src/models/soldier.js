// Soldier geometry: one sculpted, clothed human body plus modelled equipment, merged into a single skinned mesh.
// Two original outfits: red = irregular mountain militia (earth tones, scarves, chest rigs),
// blue = coastal rapid-response unit (slate tones, ballistic helmets, armoured carriers). Four variants each.
import * as THREE from 'three';
import { Sculpt, noise3, ridge, fbm, smoothstep, clamp } from './sdf.js';
import { MeshKit, P, cbox, softbox, turned, tube, hex, bakeVoxelAO } from './kit.js';

const PI = Math.PI;
const LOOK = {
  red: {
    cloth: 0x6b5a40, cloth2: 0x4d4436, vest: 0x54472f, web: 0x3b3224, pouch: 0x665636, pad: 0x2b2620, glove: 0x5a4630, boot: 0x3d2c1d, sole: 0x15110d,
    helmet: 0x5b5138, strap: 0x2e2820, accent: 0x7a1a14, scarf: 0x8c7650, mask: 0x2a2521, plastic: 0x1d1b18, pants: 0x4b4334,
  },
  blue: {
    cloth: 0x3a4a5c, cloth2: 0x2b3643, vest: 0x1d252e, web: 0x141a21, pouch: 0x263039, pad: 0x101316, glove: 0x15181b, boot: 0x16171a, sole: 0x0b0b0c,
    helmet: 0x26313c, strap: 0x0f1317, accent: 0x1b4a8a, scarf: 0x2c3a47, mask: 0x12161b, plastic: 0x101114, pants: 0x303c4a,
  },
};
const SKIN = [0xc68a66, 0x8a5637, 0xb87a56, 0xd39c78];

// ------------------------------------------------------------------ clothed body
const jointsOf = (bones) => {
  const at = (n) => new THREE.Vector3().setFromMatrixPosition(bones.find((b) => b.name === n).matrix);
  const J = [];
  for (const s of ['L', 'R']) {
    J.push([at(`forearm_${s}`), 0.085, 1], [at(`shin_${s}`), 0.1, 1], [at(`foot_${s}`).add(new THREE.Vector3(0, 0.1, 0)), 0.075, 1.2], [at(`upperArm_${s}`).add(new THREE.Vector3(0, -0.06, 0)), 0.09, 0.8],
      [at(`thigh_${s}`).add(new THREE.Vector3(0, -0.05, 0)), 0.11, 0.9], [at(`hand_${s}`).add(new THREE.Vector3(0, 0.07, 0)), 0.06, 0.7]);
  }
  J.push([at('spine'), 0.13, 0.8]);
  return J;
};

function sculptBody(bones, cell, look) {
  const S = new Sculpt(bones);
  S.weightFalloff = 0.034;
  S.ell('hips', [0, -0.015, 0.004], [0.163, 0.115, 0.118], null, { k: 0.05, tag: 'pants' });
  for (const m of [-1, 1]) S.ball('hips', [m * 0.074, -0.06, 0.048], 0.083, { k: 0.05, tag: 'pants' });
  S.ball('hips', [0, -0.1, 0.0], 0.062, { k: 0.05, tag: 'pants' });
  S.ell('spine', [0, 0.06, 0.004], [0.152, 0.15, 0.112], null, { k: 0.06, tag: 'shirt' });
  S.ell('chest', [0, 0.07, 0.0], [0.176, 0.17, 0.123], null, { k: 0.07, tag: 'shirt' });
  S.cone('chest', [-0.12, 0.185, 0.008], [0.12, 0.185, 0.008], 0.066, 0.066, { k: 0.06, tag: 'shirt' });
  for (const m of [-1, 1]) {
    const s = m < 0 ? 'L' : 'R';
    S.cone('chest', [m * 0.03, 0.262, 0.018], [m * 0.15, 0.205, 0.008], 0.042, 0.04, { k: 0.05, tag: 'shirt' });
    S.ell('chest', [m * 0.085, 0.09, -0.07], [0.085, 0.075, 0.05], null, { k: 0.05, tag: 'shirt' });
    // sleeve
    S.ell(`upperArm_${s}`, [m * 0.004, -0.028, 0], [0.066, 0.085, 0.07], null, { k: 0.045, tag: 'shirt' });
    S.cone(`upperArm_${s}`, [0, -0.03, 0], [0, -0.17, 0.004], 0.061, 0.057, { k: 0.03, tag: 'shirt' });
    S.cone(`upperArm_${s}`, [0, -0.17, 0.004], [0, -0.3, 0], 0.057, 0.05, { k: 0.03, tag: 'shirt' });
    S.cone(`forearm_${s}`, [0, 0.0, 0.002], [0, -0.1, -0.002], 0.052, 0.052, { k: 0.03, tag: 'shirt' });
    S.cone(`forearm_${s}`, [0, -0.1, -0.002], [0, -0.225, 0], 0.052, 0.041, { k: 0.03, tag: 'shirt' });
    // trousers
    S.cone(`thigh_${s}`, [m * -0.004, 0.0, 0], [0, -0.2, -0.008], 0.099, 0.088, { k: 0.05, tag: 'pants' });
    S.cone(`thigh_${s}`, [0, -0.2, -0.008], [0, -0.44, 0], 0.088, 0.07, { k: 0.04, tag: 'pants' });
    S.cone(`shin_${s}`, [0, 0, -0.004], [0, -0.14, 0.014], 0.07, 0.071, { k: 0.04, tag: 'pants' });
    S.cone(`shin_${s}`, [0, -0.14, 0.014], [0, -0.285, 0.006], 0.071, 0.062, { k: 0.04, tag: 'pants' });
    S.box(`thigh_${s}`, [m * 0.083, -0.22, 0.004], [0.022, 0.075, 0.058], [0, 0, m * 0.03], { k: 0.016, r: 0.012, tag: 'pocket' });
    // boots
    S.cone(`foot_${s}`, [0, 0.115, 0.012], [0, 0.02, 0.012], 0.055, 0.05, { k: 0.02, tag: 'boot', w: 1 });
    S.cone(`foot_${s}`, [0, -0.03, 0.032], [0, -0.038, -0.1], 0.043, 0.039, { k: 0.03, tag: 'boot' });
    S.ell(`foot_${s}`, [m * 0.004, -0.044, -0.13], [0.049, 0.034, 0.066], null, { k: 0.03, tag: 'boot' });
    S.cone(`foot_${s}`, [0, 0.03, -0.02], [0, -0.01, -0.08], 0.036, 0.034, { k: 0.03, tag: 'boot' });
    S.box(`foot_${s}`, [0, -0.13, -0.05], [0.12, 0.052, 0.25], null, { k: 0.006, r: 0.002, cut: true });
  }
  S.cone('neck', [0, -0.05, 0.012], [0, 0.03, 0.006], 0.062, 0.058, { k: 0.02, tag: 'neck' });

  const J = jointsOf(bones);
  S.displace = (x, y, z, i) => {
    const p = S.prims[i];
    if (p.tag === 'neck') return 0;
    if (p.tag === 'boot') return -0.0016 * ridge(x * 34, y * 60, z * 34) * smoothstep(0.03, 0.12, y);
    let near = 0;
    for (const [q, r, a] of J) { const d2 = (x - q.x) ** 2 + (y - q.y) ** 2 + (z - q.z) ** 2; near += a * Math.exp(-d2 / (r * r)); }
    // coordinates along the limb axis and around it: folds run across the limb
    let along = y, ox = x, oz = z;
    if (p.t === 0 && p.l2 > 1e-4) { const l = Math.sqrt(p.l2); along = (x * p.dx + y * p.dy + z * p.dz) / l; ox = x - along * p.dx / l * 0.8; oz = z - along * p.dz / l * 0.8; }
    const w = noise3(x * 7 + 3, y * 7, z * 7) * 1.6;
    const r1 = ridge(ox * 6 + w, along * 21 + w * 1.5, oz * 6), r2 = ridge(ox * 13 + 9, along * 36 + w * 2, oz * 13 + 4);
    const amp = 0.003 + 0.0075 * Math.min(1.1, near);
    return -(r1 * r1 * amp + r2 * r2 * amp * 0.42) + amp * 0.42;
  };
  const cs = hex(look.cloth), cp = hex(look.pants), cb = hex(look.boot), c2 = hex(look.cloth2);
  return S.mesh(cell, (c) => {
    if (c.tag === 'boot') { c.color = cb; c.rough = 0.62; c.pattern = P.leather; c.edge = smoothstep(-0.02, -0.06, c.y - 0.08) * 0.4; return; }
    if (c.tag === 'neck') { c.color = c2; c.rough = 0.9; c.pattern = P.cloth; return; }
    c.color = c.tag === 'shirt' ? cs : cp;
    c.rough = 0.92; c.pattern = P.camo;
    // knees and elbows are rubbed lighter and dirtier
    if (c.tag === 'pants' && c.bone.startsWith('shin') && c.nz < -0.4) c.edge = 0.35 * smoothstep(0.3, 0.6, noise3(c.x * 20, c.y * 20, c.z * 20));
  });
}

// ------------------------------------------------------------------ hands (closed around a grip)
function sculptHands(bones, cell, look) {
  const S = new Sculpt(bones);
  S.weightFalloff = 0.012;
  for (const m of [-1, 1]) {
    const b = `hand_${m < 0 ? 'L' : 'R'}`;
    S.box(b, [0, -0.002, -0.046], [0.0155, 0.042, 0.044], null, { k: 0.012, r: 0.013, tag: 'palm' });
    S.ell(b, [-m * 0.012, 0.022, -0.03], [0.016, 0.02, 0.03], null, { k: 0.014, tag: 'palm' });
    S.cone(b, [0, -0.002, -0.015], [0, -0.002, 0.045], 0.03, 0.036, { k: 0.016, tag: 'cuff' });
    [0.031, 0.0105, -0.0105, -0.03].forEach((y, i) => {
      const r = i === 3 ? 0.0088 : 0.0101;
      S.cone(b, [m * 0.004, y, -0.082], [-m * 0.014, y * 0.97, -0.111], r * 1.08, r, { k: 0.006, tag: 'knuckle' });
      S.cone(b, [-m * 0.014, y * 0.97, -0.111], [-m * 0.041, y * 0.93, -0.098], r, r * 0.95, { k: 0.004, tag: 'finger' });
      S.cone(b, [-m * 0.041, y * 0.93, -0.098], [-m * 0.043, y * 0.9, -0.073], r * 0.95, r * 0.86, { k: 0.004, tag: 'finger' });
    });
    S.cone(b, [-m * 0.008, 0.036, -0.018], [-m * 0.028, 0.052, -0.05], 0.0135, 0.0115, { k: 0.012, tag: 'finger' });
    S.cone(b, [-m * 0.028, 0.052, -0.05], [-m * 0.041, 0.047, -0.082], 0.0115, 0.0095, { k: 0.005, tag: 'finger' });
  }
  S.displace = (x, y, z) => -0.0011 * ridge(x * 60, y * 60, z * 60);
  const g = hex(look.glove), d = hex(look.pad);
  return S.mesh(cell, (c) => {
    c.color = c.tag === 'knuckle' ? d : g; c.rough = c.tag === 'knuckle' ? 0.55 : 0.85; c.pattern = c.tag === 'cuff' ? P.cloth : P.leather;
    if (c.tag === 'knuckle') c.edge = 0.5;
  });
}

// ------------------------------------------------------------------ head
// cover: 0 bare face, 1 lower-face mask, 2 full balaclava with an eye opening
export function addHeadShape(S, { bone = 'head', s = 1, gaunt = 0 } = {}) {
  const v = (x, y, z) => [x * s, y * s, z * s], g = gaunt;
  S.ell(bone, v(0, 0.124, 0.018), v(0.0765, 0.092, 0.096), null, { k: 0.02 * s, tag: 'skull' });
  S.ell(bone, v(0, 0.068, -0.034), v(0.063 - g * 0.01, 0.083, 0.062), null, { k: 0.03 * s, tag: 'face' });
  S.ell(bone, v(0, 0.134, -0.046), v(0.061, 0.043, 0.045), null, { k: 0.025 * s, tag: 'face' });
  S.cone(bone, v(0, 0.03, 0.03), v(0, -0.07, 0.02), 0.056 * s, 0.056 * s, { k: 0.03 * s, tag: 'neck' });
  for (const m of [-1, 1]) {
    S.cone(bone, v(m * 0.05, 0.036, -0.004), v(m * 0.018, -0.018, -0.076), 0.0215 * s, 0.0165 * s, { k: 0.026 * s, tag: 'face' });
    S.ball(bone, v(m * 0.045, 0.064, -0.067), (0.0165 + g * 0.003) * s, { k: 0.024 * s, tag: 'face' });
    if (g) S.ball(bone, v(m * 0.05, 0.03, -0.07), 0.02 * s, { k: 0.02 * s, cut: true });
    S.cone(bone, v(m * 0.01, 0.099, -0.0965), v(m * 0.047, 0.1005, -0.0775), 0.0092 * s, 0.0085 * s, { k: 0.012 * s, tag: 'brow' });
    S.ball(bone, v(m * 0.0318, 0.0815, -0.1085), (0.0155 + g * 0.004) * s, { k: 0.015 * s, cut: true });
    S.ell(bone, v(m * 0.0312, 0.0815, -0.083), v(0.0175, 0.0135, 0.0142), null, { k: 0.004 * s, tag: 'lid' });
    S.ell(bone, v(m * 0.0314, 0.0803, -0.1), v(0.0122, 0.0046, 0.016), [0, 0, m * 0.1], { k: 0.002 * s, cut: true });
    S.cone(bone, v(m * 0.02, 0.0905, -0.0965), v(m * 0.046, 0.0885, -0.0845), 0.0042 * s, 0.0048 * s, { k: 0.006 * s, tag: 'lid' });
    S.ell(bone, v(m * 0.0785, 0.074, 0.006), v(0.0085, 0.031, 0.0185), [0.18, m * 0.35, m * -0.1], { k: 0.008 * s, tag: 'ear' });
    S.ell(bone, v(m * 0.0855, 0.078, 0.002), v(0.005, 0.018, 0.0095), [0.18, m * 0.35, 0], { k: 0.004 * s, cut: true });
    S.ball(bone, v(m * 0.0102, 0.0495, -0.1065), 0.0073 * s, { k: 0.006 * s, tag: 'nose' });
    S.cone(bone, v(m * 0.0205, 0.0235, -0.0915), v(0, 0.0275, -0.1025), 0.0034 * s, 0.0045 * s, { k: 0.007 * s, tag: 'lip' });
    S.cone(bone, v(m * 0.0165, 0.0165, -0.0925), v(0, 0.0148, -0.1005), 0.0036 * s, 0.005 * s, { k: 0.007 * s, tag: 'lip' });
  }
  S.ball(bone, v(0, -0.0195, -0.0835), 0.0165 * s, { k: 0.018 * s, tag: 'face' });
  S.cone(bone, v(0, 0.094, -0.0965), v(0, 0.058, -0.1165), 0.0072 * s, 0.0098 * s, { k: 0.01 * s, tag: 'nose' });
  S.ball(bone, v(0, 0.0535, -0.1175), 0.0102 * s, { k: 0.007 * s, tag: 'nose' });
  S.box(bone, v(0, 0.0212, -0.104), v(0.02, 0.0007, 0.01), null, { k: 0.0035 * s, r: 0.0004, cut: true });
}

function sculptHead(bones, cell, { skin, cover, hair, capped, beard, look, paint }) {
  const S = new Sculpt(bones);
  S.weightFalloff = 0.03;
  addHeadShape(S);
  S.cone('neck', [0, 0.05, 0.004], [0, -0.05, 0.012], 0.055, 0.058, { k: 0.02, tag: 'neck' });
  const inv = new THREE.Matrix4().copy(bones.find((b) => b.name === 'head').matrix).invert(), q = new THREE.Vector3();
  const open = (l) => {        // eye opening of the balaclava, in head space
    const a = Math.max(Math.abs(l.y - 0.083) / 0.0215, Math.abs(l.x) / 0.066);
    return l.z < -0.03 && a < 1;
  };
  const covered = (l) => (cover === 2 ? !open(l) : cover === 1 ? l.y < 0.062 + Math.abs(l.x) * 0.12 : false);
  const hairy = (l) => hair && !(capped && l.y > 0.125) && (l.y > 0.128 + clamp(-l.z - 0.03, 0, 0.06) * 0.62 || (l.z > 0.0 && l.y > 0.045)) && Math.abs(l.x) < 0.1;
  const bearded = (l) => beard && l.y < 0.05 - clamp(Math.abs(l.x) - 0.03, 0, 1) * -0.9 && l.z < 0.012 && l.y > -0.045 && !(l.y > 0.008 && l.y < 0.031 && Math.abs(l.x) < 0.022);
  S.displace = (x, y, z) => {
    q.set(x, y, z).applyMatrix4(inv);
    if (covered(q)) return -0.0035 - 0.0022 * ridge(x * 22, y * 38, z * 22);
    if (hairy(q)) return -0.006 - 0.004 * ridge(x * 70, y * 40, z * 70);
    if (bearded(q)) return -0.005 - 0.004 * ridge(x * 90, y * 45, z * 90);
    return 0.0006 * noise3(x * 120, y * 120, z * 120);
  };
  const sk = hex(skin), mask = hex(look.mask), hr = [0.018, 0.012, 0.009];
  return S.mesh(cell, (c) => {
    q.set(c.x, c.y, c.z).applyMatrix4(inv);
    if (covered(q)) { c.color = mask; c.rough = 0.94; c.pattern = P.cloth; return; }
    if (hairy(q) || bearded(q)) { const n = 0.7 + 0.6 * noise3(c.x * 160, c.y * 50, c.z * 160); c.color = hr.map((h) => h * n); c.rough = 0.8; c.pattern = P.plain; return; }
    let k = 1, r = 1, gb = 1;
    const cheek = Math.exp(-(((Math.abs(q.x) - 0.042) / 0.02) ** 2 + ((q.y - 0.055) / 0.022) ** 2));
    r += cheek * 0.1; gb -= cheek * 0.12;
    if (c.tag === 'lip') { r *= 0.9; gb *= 0.78; }
    if (c.tag === 'nose' || c.tag === 'ear') { r *= 1.05; gb *= 0.9; }
    if (!beard && q.y < 0.04 && q.z < 0.0) k *= 0.86;                      // stubble
    const browLine = Math.abs(q.y - 0.1035 + Math.abs(q.x) * 0.02) < 0.0033 && Math.abs(q.x) > 0.013 && Math.abs(q.x) < 0.047 && q.z < -0.06;
    if (browLine) { c.color = hr; c.rough = 0.9; c.pattern = P.plain; return; }
    if (paint && noise3(q.x * 26 + 4, q.y * 46, q.z * 12) > 0.56 && q.z < 0) { c.color = hex(0x20261c); c.rough = 0.8; c.pattern = P.skin; return; }
    c.color = [sk[0] * k * r, sk[1] * k * gb, sk[2] * k * gb]; c.rough = 0.56; c.pattern = P.skin;
  });
}

function eyes(kit, base, bone) {
  for (const m of [-1, 1]) {
    const o = { base, bone };
    kit.add(new THREE.SphereGeometry(0.0118, 16, 12), { ...o, pos: [m * 0.0312, 0.0806, -0.0834], color: 0x9d958b, rough: 0.16, pattern: P.plain, ao: 0.5 });
    kit.add(new THREE.SphereGeometry(0.0062, 14, 8, 0, PI * 2, 0, PI / 2), { ...o, pos: [m * 0.0308, 0.0804, -0.0925], rot: [-PI / 2, 0, 0], scale: [1, 0.5, 1], color: 0x3a2a1c, rough: 0.08, ao: 0.8 });
    kit.add(new THREE.SphereGeometry(0.0028, 10, 6, 0, PI * 2, 0, PI / 2), { ...o, pos: [m * 0.0308, 0.0804, -0.0948], rot: [-PI / 2, 0, 0], scale: [1, 0.4, 1], color: 0x050404, rough: 0.05 });
  }
}

// helmets are sculpted so the ear cuts, brim and shell thickness read properly
function helmet(bones, cell, look, { cut = true, cover = true, brim = false }) {
  const S = new Sculpt(bones);
  S.ell('head', [0, 0.128, 0.012], [0.105, 0.113, 0.128], null, { k: 0.01, tag: 'shell' });
  if (brim) S.ell('head', [0, 0.112, -0.055], [0.098, 0.05, 0.092], [0.16, 0, 0], { k: 0.02, tag: 'shell' });
  S.box('head', [0, 0.0, -0.09], [0.2, 0.122, 0.2], [0.13, 0, 0], { k: 0.007, r: 0.004, cut: true });
  S.box('head', [0, -0.06, 0.1], [0.2, 0.105, 0.17], [-0.12, 0, 0], { k: 0.007, r: 0.004, cut: true });
  if (cut) for (const m of [-1, 1]) S.ell('head', [m * 0.115, 0.055, 0.008], [0.06, 0.062, 0.062], null, { k: 0.01, cut: true });
  const h = hex(look.helmet), s = hex(look.strap);
  return S.mesh(cell, (c) => {
    c.color = h; c.rough = cover ? 0.9 : 0.6; c.pattern = cover ? P.camo : P.polymer;
    const rimmed = c.ny < -0.45; if (rimmed) { c.color = s; c.pattern = P.leather; c.rough = 0.7; }
    else c.edge = smoothstep(0.1, -0.25, c.ny) * 0.6;
  });
}

// cloth wound around the neck and shoulders
function scarf(bones, cell, look, high) {
  const S = new Sculpt(bones), n = 14, rows = high ? 3 : 2;
  for (let r = 0; r < rows; r++) for (let i = 0; i < n; i++) {
    const p = (k) => { const a = (k / n) * PI * 2, R = 0.093 - r * 0.012 + 0.006 * Math.sin(a * 3 + r * 2); return [Math.sin(a) * R * 1.12, 0.255 + r * 0.036 + 0.014 * Math.sin(a * 2 + r) - 0.022 * Math.cos(a) * (1 - r * 0.3), -Math.cos(a) * R * 1.02 - 0.008]; };
    S.cone(r === 0 ? 'chest' : 'neck', r === 0 ? p(i) : p(i).map((v, k) => (k === 1 ? v - 0.24 : v)), r === 0 ? p(i + 1) : p(i + 1).map((v, k) => (k === 1 ? v - 0.24 : v)), 0.028, 0.028, { k: 0.012, tag: 'scarf' });
  }
  S.cone('chest', [-0.02, 0.24, -0.12], [0.02, 0.1, -0.185], 0.036, 0.05, { k: 0.03, tag: 'scarf' });
  S.displace = (x, y, z) => -0.009 * ridge(x * 13, y * 34 + 2 * noise3(x * 9, y * 9, z * 9), z * 13) - 0.003 * ridge(x * 40, y * 50, z * 40);
  const c0 = hex(look.scarf);
  return S.mesh(cell, (c) => {
    const chk = (Math.sin(c.x * 190) * Math.sin(c.y * 190 + c.z * 90) > 0.25) ? 0.45 : 1;
    c.color = c0.map((v) => v * chk); c.rough = 0.95; c.pattern = P.cloth;
  });
}

// ------------------------------------------------------------------ equipment
const curveFront = (k, z0 = 0) => (q) => { q.z += q.x * q.x * k + z0; };

function equip(kit, bones, look, team, v, lo) {
  const M = (n) => bones.find((b) => b.name === n).matrix, I = (n) => bones.findIndex((b) => b.name === n);
  const on = (bone) => (geo, o) => kit.add(geo, { ...o, base: M(bone), bone: I(bone) });
  const chest = on('chest'), hips = on('hips'), head = on('head'), spine = on('spine');
  const cloth = (c, r = 0.9) => ({ color: c, rough: r, pattern: P.cloth });
  const poly = (c, r = 0.6) => ({ color: c, rough: r, pattern: P.polymer });
  const steel = (c = 0x3a3c40, r = 0.38) => ({ color: c, rough: r, metal: 0.9, pattern: P.metal });
  const seg = lo ? 2 : 5, sb = (w, h, d, r, o = {}) => softbox(w, h, d, r, { seg, ...o });
  const red = team === 'red';

  // ---- plate carrier: curved front and back panels, cummerbund, shoulder pads
  chest(sb(0.285, 0.33, 0.05, 0.02, { puff: 0.006, bend: curveFront(1.25) }), { ...cloth(look.vest), pos: [0, 0.055, -0.142], rot: [0.05, 0, 0] });
  chest(sb(0.31, 0.35, 0.046, 0.02, { puff: 0.006, bend: curveFront(-1.05) }), { ...cloth(look.vest), pos: [0, 0.065, 0.138], rot: [-0.05, 0, 0] });
  for (const m of [-1, 1]) {
    chest(sb(0.052, 0.16, 0.17, 0.018, { puff: 0.004 }), { ...cloth(look.vest), pos: [m * 0.172, -0.015, 0], rot: [0, 0, m * -0.05] });
    chest(tube([[m * 0.098, 0.2, -0.138], [m * 0.103, 0.262, -0.09], [m * 0.106, 0.286, 0.0], [m * 0.103, 0.262, 0.09], [m * 0.1, 0.2, 0.138]], 0.027, { seg: lo ? 8 : 18, sides: lo ? 5 : 8, flat: 0.62 }), { ...cloth(look.vest) });
    chest(cbox(0.046, 0.026, 0.018, 0.004), { ...poly(look.plastic, 0.5), pos: [m * 0.1, 0.2, -0.158], rot: [0.1, 0, 0] });
  }
  if (!lo) {                                              // webbing grid front and back
    for (let r = 0; r < 5; r++) {
      const y = 0.17 - r * 0.052;
      for (let i = 0; i < 6; i++) {
        const x = -0.112 + i * 0.045, zf = -0.171 + x * x * 1.25, zb = 0.165 - x * x * 1.05;
        chest(cbox(0.04, 0.02, 0.0042, 0.0012), { ...cloth(look.web, 0.85), pos: [x, y, zf + (0.17 - y) * -0.012], rot: [0.05, -x * 2.2, 0], edge: 0.6 });
        if (r < 4) chest(cbox(0.041, 0.02, 0.0042, 0.0012), { ...cloth(look.web, 0.85), pos: [x * 1.06, y + 0.012, zb], rot: [-0.05, x * 2.0, 0], edge: 0.6 });
      }
    }
  }
  // ---- magazine pouches with flaps, pull tabs and visible magazines
  const mags = red ? 4 : 3;
  for (let i = 0; i < mags; i++) {
    const x = (i - (mags - 1) / 2) * (red ? 0.067 : 0.082), w = red ? 0.06 : 0.073, z = -0.19 + x * x * 1.25;
    const rot = [0.05, -x * 1.9, 0];
    chest(sb(w, 0.125, 0.042, 0.011, { puff: 0.004 }), { ...cloth(look.pouch), pos: [x, -0.035, z], rot });
    chest(sb(w * 1.05, 0.044, 0.048, 0.01, { puff: 0.002 }), { ...cloth(look.pouch, 0.86), pos: [x, 0.028, z - 0.001], rot: [0.12, rot[1], 0] });
    if (!lo) {
      chest(cbox(0.018, 0.05, 0.005, 0.0015), { ...cloth(look.web), pos: [x, 0.008, z - 0.026], rot });
      chest(cbox(0.02, 0.012, 0.008, 0.002), { ...poly(look.plastic, 0.4), pos: [x, -0.02, z - 0.026], rot });
    }
    if (!red) chest(cbox(w * 0.72, 0.05, 0.024, 0.004), { ...poly(0x1a1b1d), pos: [x, 0.062, z + 0.008], rot: [0.12, rot[1], 0] });
  }
  // ---- radio with coiled lead, admin pouch, tourniquet, chem light
  chest(cbox(0.056, 0.105, 0.036, 0.006), { ...poly(look.plastic), pos: [-0.146, 0.108, -0.148], rot: [0.05, 0.42, 0] });
  chest(turned([[0.0055, 0], [0.0055, 0.02], [0.0032, 0.026], [0.0026, 0.2], [0.0034, 0.205], [0, 0.207]], lo ? 6 : 10), { ...poly(0x0c0c0d, 0.7), pos: [-0.158, 0.158, -0.142], rot: [0.05, 0, 0.12] });
  if (!lo) {
    chest(turned([[0.007, 0], [0.007, 0.012], [0.006, 0.014], [0, 0.014]], 12), { ...poly(0x0c0c0d), pos: [-0.133, 0.16, -0.152] });
    chest(tube([[-0.13, 0.165, -0.15], [-0.1, 0.205, -0.17], [-0.075, 0.24, -0.13], [-0.085, 0.29, -0.05], [-0.075, 0.33, 0.01]], 0.0034, { seg: 26, sides: 6 }), { ...poly(0x0c0c0d) });
    chest(turned([[0.0085, 0], [0.0085, 0.085], [0.006, 0.09], [0, 0.09]], 10), { ...cloth(0x1a1a1a), pos: [0.146, 0.062, -0.152], rot: [0, 0, 0.1] });
    chest(cbox(0.012, 0.06, 0.012, 0.003), { ...poly(red ? 0x8a2a12 : 0x2c7a3a, 0.35), pos: [0.12, 0.13, -0.172], rot: [0.05, 0, 0] });
  }
  chest(sb(0.1, 0.07, 0.024, 0.008, { puff: 0.003 }), { ...cloth(look.pouch), pos: [0.05, 0.135, -0.18], rot: [0.06, -0.14, 0] });
  chest(cbox(0.066, 0.04, 0.005, 0.0015), { color: look.accent, rough: 0.75, pattern: P.cloth, pos: [0.05, 0.142, -0.195], rot: [0.06, -0.14, 0] });
  chest(cbox(0.19, 0.045, 0.006, 0.002), { color: look.accent, rough: 0.75, pattern: P.cloth, pos: [0, 0.195, 0.166], rot: [-0.05, 0, 0] });

  // ---- back: assault pack or hydration carrier, handle
  if (v === 0 || v === 2) {
    chest(sb(0.25, 0.34, 0.12, 0.04, { puff: 0.018 }), { ...cloth(red ? look.cloth2 : look.pouch), pos: [0, 0.04, 0.222] });
    chest(sb(0.2, 0.16, 0.05, 0.02, { puff: 0.01 }), { ...cloth(red ? look.cloth2 : look.pouch), pos: [0, -0.03, 0.295] });
    if (!lo) for (const m of [-1, 1]) {
      chest(cbox(0.024, 0.33, 0.004, 0.0012), { ...cloth(look.web), pos: [m * 0.075, 0.05, 0.302], rot: [0, 0, 0] });
      chest(cbox(0.032, 0.02, 0.01, 0.002), { ...poly(look.plastic, 0.4), pos: [m * 0.075, 0.09, 0.305] });
    }
    if (red) kit.add(new THREE.CylinderGeometry(0.052, 0.052, 0.3, lo ? 10 : 20), { ...cloth(0x5c5540), base: M('chest'), bone: I('chest'), pos: [0, 0.235, 0.215], rot: [0, 0, PI / 2] });
  } else {
    chest(sb(0.17, 0.3, 0.048, 0.02, { puff: 0.008 }), { ...cloth(look.pouch), pos: [0, 0.05, 0.185] });
    if (!lo) chest(tube([[0.03, 0.2, 0.19], [0.075, 0.27, 0.12], [0.09, 0.295, 0.0], [0.098, 0.23, -0.13], [0.09, 0.12, -0.185]], 0.0052, { seg: 26, sides: 7 }), { ...poly(0x14140f, 0.5) });
  }

  // ---- belt, buckle, pouches, holster
  hips(turned([[0.158, -0.024], [0.1655, -0.022], [0.1665, 0.0], [0.1655, 0.022], [0.158, 0.024]], lo ? 14 : 36), { ...cloth(look.web, 0.8), pos: [0, 0.048, 0.003], scale: [1.02, 1, 0.75] });
  hips(cbox(0.052, 0.038, 0.013, 0.004), { ...steel(0x4a4b4d), pos: [0, 0.048, -0.127] });
  hips(sb(0.105, 0.14, 0.066, 0.02, { puff: 0.012 }), { ...cloth(look.pouch), pos: [-0.15, 0.0, 0.075], rot: [0, 0.9, 0.06] });
  hips(sb(0.09, 0.09, 0.055, 0.016, { puff: 0.006 }), { ...cloth(red ? 0x5a3a24 : 0x5a1d1a), pos: [0.05, 0.03, 0.14], rot: [0, -0.2, 0] });
  hips(sb(0.052, 0.085, 0.05, 0.014, { puff: 0.004 }), { ...cloth(look.pouch), pos: [-0.158, 0.022, -0.045], rot: [0, 1.1, 0] });
  const th = on('thigh_R');
  th(cbox(0.034, 0.15, 0.078, 0.008), { ...poly(look.plastic, 0.55), pos: [0.108, -0.13, 0.0], rot: [0.06, 0, 0.03] });
  th(cbox(0.03, 0.09, 0.036, 0.007), { ...poly(0x141415, 0.65), pos: [0.112, -0.04, 0.03], rot: [-0.28, 0, 0.03] });
  th(cbox(0.026, 0.024, 0.13, 0.004), { ...steel(0x202225), pos: [0.111, -0.06, -0.012], rot: [0.06, 0, 0.03] });
  th(turned([[0.098, -0.012], [0.1, 0], [0.098, 0.012]], lo ? 10 : 26), { ...cloth(look.web), pos: [0.002, -0.185, -0.006], scale: [1, 1, 1] });
  if (!lo) th(tube([[0.122, 0.12, 0.0], [0.118, 0.02, 0.004], [0.116, -0.06, 0.005]], 0.011, { seg: 10, sides: 6, flat: 0.5 }), { ...cloth(look.web) });

  // ---- knee and elbow pads, armband, watch
  for (const m of [-1, 1]) {
    const s = m < 0 ? 'L' : 'R', shin = on(`shin_${s}`), fore = on(`forearm_${s}`), up = on(`upperArm_${s}`), foot = on(`foot_${s}`);
    shin(sb(0.112, 0.14, 0.036, 0.014, { puff: 0.014, bend: (q) => { q.z += q.x * q.x * 6; } }), { ...poly(look.pad, 0.62), pos: [0, 0.002, -0.084], rot: [0.04, 0, 0] });
    if (!lo) {
      shin(sb(0.07, 0.07, 0.02, 0.009, { puff: 0.007, bend: (q) => { q.z += q.x * q.x * 6; } }), { ...poly(look.pad, 0.5), pos: [0, 0.008, -0.104] });
      for (const y of [0.05, -0.05]) shin(turned([[0.0725, -0.009], [0.0745, 0], [0.0725, 0.009]], 22), { ...cloth(look.web), pos: [0, y, 0.004] });
      fore(turned([[0.0545, -0.008], [0.056, 0], [0.0545, 0.008]], 18), { ...cloth(look.web), pos: [0, -0.045, 0] });
    }
    fore(sb(0.08, 0.1, 0.03, 0.013, { puff: 0.01, bend: (q) => { q.z -= q.x * q.x * 8; } }), { ...poly(look.pad, 0.62), pos: [0, -0.006, 0.056] });
    up(turned([[0.0615, -0.024], [0.0645, -0.022], [0.0645, 0.022], [0.0615, 0.024]], lo ? 12 : 24), { color: look.accent, rough: 0.8, pattern: P.cloth, pos: [0, -0.115, 0.002] });
    // lug sole, laces
    foot(sb(0.098, 0.028, 0.2, 0.011, { bend: (q) => { q.x *= 1 + (q.z < 0 ? 0.08 : -0.12); } }), { color: look.sole, rough: 0.92, pattern: P.leather, pos: [m * 0.002, -0.068, -0.092] });
    foot(sb(0.082, 0.034, 0.075, 0.01), { color: look.sole, rough: 0.92, pattern: P.leather, pos: [0, -0.064, 0.044] });
    if (!lo) for (let i = 0; i < 6; i++) foot(tube([[-0.024, 0.09 - i * 0.022, -0.042 - i * 0.0085], [0, 0.092 - i * 0.022, -0.05 - i * 0.0095], [0.024, 0.09 - i * 0.022, -0.042 - i * 0.0085]], 0.0026, { seg: 6, sides: 5 }), { ...cloth(0x18140f) });
    if (m < 0) {
      fore(turned([[0.0405, -0.011], [0.0425, 0], [0.0405, 0.011]], 18), { ...poly(0x0d0d0e), pos: [0, -0.236, 0] });
      fore(cbox(0.03, 0.03, 0.012, 0.004), { ...steel(0x26282a), pos: [0, -0.236, 0.044] });
    }
  }
  // ---- collar and sling
  if (!red || v === 1) chest(tube(Array.from({ length: 10 }, (_, i) => { const a = i / 10 * PI * 2; return [Math.sin(a) * 0.074, 0.252 + 0.012 * Math.cos(a), Math.cos(a) * 0.07 + 0.008]; }), 0.017, { seg: lo ? 14 : 34, sides: lo ? 5 : 8, closed: true, flat: 1.5 }), { color: look.cloth, rough: 0.92, pattern: P.camo });
  if (!lo) chest(tube([[0.12, 0.255, 0.06], [0.1, 0.29, -0.01], [0.055, 0.24, -0.14], [-0.03, 0.12, -0.205], [-0.12, -0.02, -0.2]], 0.0125, { seg: 26, sides: 6, flat: 0.45 }), { ...cloth(look.web) });

  // ---- headgear
  const ears = () => {
    for (const m of [-1, 1]) {
      head(turned([[0.0, 0.0], [0.028, 0.0], [0.034, 0.005], [0.036, 0.016], [0.031, 0.026], [0, 0.028]], lo ? 10 : 20), { ...poly(red ? 0x3f4430 : look.plastic, 0.6), pos: [m * 0.074, 0.073, 0.006], rot: [0, 0, -m * PI / 2], scale: [1.18, 1, 0.95] });
      if (!lo) head(cbox(0.01, 0.03, 0.02, 0.003), { ...poly(0x0b0b0c), pos: [m * 0.104, 0.073, 0.006] });
    }
    if (!lo) head(tube([[-0.092, 0.055, -0.012], [-0.088, 0.03, -0.06], [-0.055, 0.016, -0.1], [-0.03, 0.017, -0.112]], 0.0028, { seg: 18, sides: 6 }), { ...poly(0x0b0b0c) });
    if (!lo) head(cbox(0.02, 0.012, 0.012, 0.004), { ...poly(0x0b0b0c), pos: [-0.024, 0.017, -0.115] });
  };
  const goggles = (y, z, tilt = 0) => {
    head(sb(0.158, 0.062, 0.05, 0.02, { bend: (q) => { q.z += q.x * q.x * 5.5; } }), { ...poly(look.plastic, 0.6), pos: [0, y, z], rot: [tilt, 0, 0] });
    head(sb(0.138, 0.046, 0.02, 0.009, { puff: 0.006, bend: (q) => { q.z += q.x * q.x * 5.5; } }), { color: red ? 0x7a3d10 : 0x0a1a24, rough: 0.05, metal: 0.55, pattern: P.plain, pos: [0, y - Math.sin(tilt) * -0.0, z - 0.022], rot: [tilt, 0, 0] });
  };
  const chin = () => { if (lo) return; for (const m of [-1, 1]) head(tube([[m * 0.088, 0.115, -0.03], [m * 0.08, 0.05, -0.022], [m * 0.052, -0.005, -0.045], [m * 0.012, -0.03, -0.07]], 0.006, { seg: 14, sides: 5, flat: 0.5 }), { ...cloth(look.strap) }); };
  const rails = () => {
    for (const m of [-1, 1]) head(cbox(0.012, 0.024, 0.1, 0.003), { ...poly(look.plastic), pos: [m * 0.104, 0.126, 0.012], rot: [0.1, 0, m * 0.18] });
    head(cbox(0.044, 0.04, 0.014, 0.003), { ...poly(look.plastic), pos: [0, 0.182, -0.103], rot: [-0.62, 0, 0] });
    head(sb(0.075, 0.05, 0.03, 0.01, { puff: 0.004 }), { ...cloth(look.pouch), pos: [0, 0.12, 0.146], rot: [0.12, 0, 0] });
  };
  return { ears, goggles, chin, rails, head, cloth, poly, steel, sb };
}

// ------------------------------------------------------------------ public: one merged skinned geometry
const cache = new Map();
export function primeSoldier({ team, variant }, lod, geometry) { const key = `${team}${variant}${lod}`; if (!cache.has(key)) cache.set(key, geometry); }
export function soldierGeometry(bones, team, variant, lod) {
  const key = `${team}${variant}${lod}`;
  if (cache.has(key)) return cache.get(key);
  const look = LOOK[team], lo = lod > 0, red = team === 'red', v = variant;
  const shared = (k, fn) => { const q = `${k}${lod}`; if (!cache.has(q)) cache.set(q, fn()); return cache.get(q); };
  const kit = new MeshKit();
  kit.addSculpt(shared('body' + team, () => sculptBody(bones, lo ? 0.034 : 0.0135, look)));
  kit.addSculpt(shared('hands' + team, () => sculptHands(bones, lo ? 0.014 : 0.0062, look)));
  const cover = red ? [1, 0, 0, 2][v] : [2, 1, 0, 2][v];
  kit.addSculpt(sculptHead(bones, lo ? 0.016 : 0.0048, { skin: SKIN[(v + (red ? 0 : 2)) % 4], cover, hair: true, capped: (red && v === 2) || (!red && v === 2), beard: red && v !== 3, look, paint: red && v === 2 }));
  const base = bones.find((b) => b.name === 'head').matrix, hb = bones.findIndex((b) => b.name === 'head');
  if (!lo) eyes(kit, base, hb);
  const E = equip(kit, bones, look, team, v, lo), hc = lo ? 0.018 : 0.0072;
  if (red) {
    if (v !== 1) kit.addSculpt(shared('scarf' + (v === 0), () => scarf(bones, lo ? 0.02 : 0.0085, look, v === 0)));
    if (v === 0) {                                          // wrapped head cloth, goggles pushed up
      const S = new Sculpt(bones);
      S.ell('head', [0, 0.135, 0.014], [0.095, 0.098, 0.113], null, { k: 0.02, tag: 'c' });
      for (let i = 0; i < 12; i++) { const p = (k) => { const a = k / 12 * PI * 2; return [Math.sin(a) * 0.09, 0.128 + 0.012 * Math.cos(a * 2), 0.012 - Math.cos(a) * 0.108]; }; S.cone('head', p(i), p(i + 1), 0.02, 0.02, { k: 0.02, tag: 'c' }); }
      S.cone('head', [0.03, 0.1, 0.115], [0.05, 0.01, 0.135], 0.025, 0.03, { k: 0.02, tag: 'c' });
      S.box('head', [0, 0.01, -0.05], [0.2, 0.098, 0.12], null, { k: 0.008, r: 0.004, cut: true });
      S.displace = (x, y, z) => -0.007 * ridge(x * 12 + y * 16, y * 34 + x * 8, z * 14);
      const c0 = hex(look.scarf);
      kit.addSculpt(S.mesh(lo ? 0.018 : 0.0075, (c) => { const k = Math.sin(c.x * 190) * Math.sin(c.y * 190 + c.z * 90) > 0.25 ? 0.45 : 1; c.color = c0.map((q) => q * k); c.rough = 0.95; c.pattern = P.cloth; }));
      E.goggles(0.168, -0.108, -0.42);
    } else if (v === 1) {                                   // knit cap and headset
      const S = new Sculpt(bones);
      S.ell('head', [0, 0.14, 0.014], [0.0875, 0.097, 0.107], null, { k: 0.01, tag: 'c' });
      for (let i = 0; i < 12; i++) { const p = (k) => { const a = k / 12 * PI * 2; return [Math.sin(a) * 0.08, 0.122 - 0.012 * Math.cos(a) * -1, 0.012 - Math.cos(a) * 0.098]; }; S.cone('head', p(i), p(i + 1), 0.0145, 0.0145, { k: 0.008, tag: 'c' }); }
      S.box('head', [0, 0.0, 0], [0.2, 0.108, 0.2], [-0.1, 0, 0], { k: 0.006, r: 0.004, cut: true });
      S.displace = (x, y, z) => -0.0022 * Math.sin(Math.atan2(x, z) * 62) - 0.002 * ridge(x * 18, y * 18, z * 18);
      const c0 = hex(0x2d2a26);
      kit.addSculpt(S.mesh(lo ? 0.016 : 0.0062, (c) => { c.color = c0; c.rough = 0.97; c.pattern = P.cloth; }));
      E.ears();
    } else if (v === 2) {                                   // field hat
      E.head(turned([[0.09, 0], [0.098, 0.012], [0.095, 0.05], [0.086, 0.082], [0.06, 0.094], [0, 0.098]], lo ? 14 : 32), { color: look.cloth, rough: 0.94, pattern: P.camo, pos: [0, 0.135, 0.012], rot: [0.06, 0, 0], scale: [1, 1, 1.12] });
      const brim = turned([[0.085, 0.004], [0.12, -0.001], [0.152, -0.012], [0.155, -0.015], [0.152, -0.016], [0.12, -0.005], [0.085, 0]], lo ? 16 : 40);
      const bp = brim.attributes.position; for (let i = 0; i < bp.count; i++) bp.setY(i, bp.getY(i) + (Math.abs(bp.getX(i)) > 0.09 ? (Math.abs(bp.getX(i)) - 0.09) * 0.35 : 0));
      brim.computeVertexNormals();
      E.head(brim, { color: look.cloth, rough: 0.94, pattern: P.camo, pos: [0, 0.14, 0.01], rot: [0.06, 0, 0], scale: [1, 1, 1.1] });
      E.head(turned([[0.0985, -0.008], [0.1005, 0], [0.0985, 0.008]], lo ? 14 : 30), { ...E.cloth(look.web), pos: [0, 0.153, 0.012], rot: [0.06, 0, 0], scale: [1, 1, 1.12] });
    } else {                                                // full mask, steel helmet, goggles
      kit.addSculpt(helmet(bones, hc, look, { cut: false, cover: true, brim: true }));
      E.goggles(0.085, -0.107); E.chin();
    }
  } else {
    if (v === 0) {                                          // high-cut helmet, tube night vision, headset
      kit.addSculpt(helmet(bones, hc, look, { cut: true, cover: true }));
      E.rails(); E.ears(); E.chin();
      E.head(cbox(0.02, 0.05, 0.02, 0.003), { ...E.poly(look.plastic), pos: [0, 0.214, -0.122], rot: [-0.2, 0, 0] });
      E.head(cbox(0.095, 0.02, 0.03, 0.005), { ...E.poly(look.plastic), pos: [0, 0.234, -0.134], rot: [-0.35, 0, 0] });
      for (const m of [-1, 1]) {
        E.head(turned([[0.0, 0], [0.013, 0], [0.0155, 0.006], [0.0155, 0.03], [0.018, 0.034], [0.018, 0.07], [0.02, 0.074], [0.02, 0.082], [0.016, 0.084], [0, 0.08]], lo ? 8 : 18), { ...E.poly(0x15171a, 0.5), pos: [m * 0.034, 0.212, -0.122], rot: [-0.55, 0, 0] });
        E.head(new THREE.CircleGeometry(0.015, 14), { color: 0x0d2f2a, rough: 0.05, metal: 0.4, pattern: P.plain, pos: [m * 0.034, 0.283, -0.168], rot: [-0.55 - PI / 2, 0, 0] });
      }
    } else if (v === 1) {                                   // enclosed helmet with a raised ballistic visor
      kit.addSculpt(helmet(bones, hc, look, { cut: false, cover: false, brim: true }));
      E.chin();
      const vis = new THREE.SphereGeometry(0.142, lo ? 14 : 30, lo ? 6 : 12, PI + 0.52, PI - 1.04, 0.95, 0.52);
      E.head(vis, { color: 0x24485c, rough: 0.05, metal: 0.65, pattern: P.plain, pos: [0, 0.118, 0.028], rot: [0.5, 0, 0], scale: [0.94, 1.05, 1] });
      E.head(tube(Array.from({ length: 9 }, (_, i) => { const a = -1.15 + i / 8 * 2.3; return [Math.sin(a) * 0.119, 0.172 + 0.02 * Math.cos(a), 0.018 - Math.cos(a) * 0.132]; }), 0.0085, { seg: lo ? 10 : 26, sides: 6 }), { ...E.poly(look.plastic) });
      for (const m of [-1, 1]) E.head(turned([[0, 0], [0.017, 0], [0.017, 0.008], [0.012, 0.012], [0, 0.012]], 16), { ...E.steel(), pos: [m * 0.104, 0.145, -0.002], rot: [0, 0, -m * PI / 2] });
    } else if (v === 2) {                                   // cap, headset, bare face
      E.head(turned([[0.086, 0], [0.0905, 0.01], [0.089, 0.05], [0.075, 0.08], [0.045, 0.094], [0, 0.098]], lo ? 14 : 32), { color: look.cloth2, rough: 0.92, pattern: P.cloth, pos: [0, 0.124, 0.01], rot: [0.05, 0, 0], scale: [1.05, 1.06, 1.24] });
      E.head(E.sb(0.16, 0.009, 0.085, 0.004, { bend: (q) => { q.y -= q.x * q.x * 4.2; q.z += q.x * q.x * 5; } }), { color: look.cloth2, rough: 0.92, pattern: P.cloth, pos: [0, 0.133, -0.126], rot: [0.16, 0, 0] });
      E.head(cbox(0.05, 0.03, 0.004, 0.001), { color: look.accent, rough: 0.8, pattern: P.cloth, pos: [0, 0.168, -0.103], rot: [-0.16, 0, 0] });
      E.ears();
      if (!lo) E.head(tube(Array.from({ length: 9 }, (_, i) => { const a = -1.45 + i / 8 * 2.9; return [Math.sin(a) * 0.1, 0.13 + Math.cos(a) * 0.102, 0.008]; }), 0.007, { seg: 26, sides: 6, flat: 0.8 }), { ...E.poly(look.plastic) });
    } else {                                                // respirator and helmet
      kit.addSculpt(helmet(bones, hc, look, { cut: true, cover: false }));
      E.rails(); E.chin(); E.goggles(0.088, -0.104);
      E.head(E.sb(0.1, 0.078, 0.066, 0.026, { puff: 0.01 }), { ...E.poly(0x17191b, 0.7), pos: [0, 0.016, -0.1], rot: [0.12, 0, 0] });
      for (const m of [-1, 1]) {
        const o = { pos: [m * 0.052, 0.006, -0.108], rot: [PI / 2, 0, -m * 0.95] };
        E.head(turned([[0, -0.014], [0.03, -0.014], [0.033, -0.01], [0.033, 0.012], [0.03, 0.016], [0.02, 0.018], [0, 0.018]], lo ? 10 : 24), { ...E.poly(0x24282b, 0.5), ...o, rot: [0, 0, -m * 1.25] });
      }
      E.head(turned([[0, 0], [0.016, 0], [0.018, 0.006], [0.018, 0.016], [0.013, 0.02], [0, 0.02]], 18), { ...E.poly(0x0c0d0e), pos: [0, 0.006, -0.132], rot: [-PI / 2, 0, 0] });
    }
  }
  const g = kit.build({ skinned: true });
  if (!lo) bakeVoxelAO([g], 0.017, { reach: 5, strength: 0.55 });
  cache.set(key, g);
  return g;
}
