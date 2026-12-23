// First-person viewmodel arms: gloved segmented hands that snap to the gun's hand anchors, forearms solved with 2-bone IK
// from fixed (off-screen) shoulders. Also zombie claw arms for zombie-mode first person.
//
// Canonical hand frame (right hand; the left hand is the same geometry mirrored with scale.x = -1):
//   origin = web of the hand (thumb/index crotch), flat fingers along -Z, thumb along +Y, palm faces -X.
//   Fingers curl about local Y toward -X (the palm side), so a vertical grip of ~3 cm sits at x ≈ 0, z ≈ -0.025.
// Hand orientation comes from anchor.userData.handQ (gun anchors themselves have identity rotation).
// Hands and sleeves are sculpted (sdf.js) and skinned to the finger joints; hard parts are modelled and merged in.
import * as THREE from 'three';
import { Sculpt, ridge, noise3, smoothstep } from './sdf.js';
import { MeshKit, P, cbox, softbox, turned, tube, hex } from './kit.js';
import { surfaceMaterial } from '../gfx/surface.js';

const PI = Math.PI;
const GEO = new Map();
const G = (k, fn) => { if (!GEO.has(k)) GEO.set(k, fn()); return GEO.get(k); };

// sleeve pattern/colours, glove back / palm / plates, watch or armour
const STYLES = {
  red: { id: 'red', sleeve: 0x6b5a40, sleevePat: P.camo, back: 0x584631, palm: 0x32261a, plate: 0x211c17, strap: 0x2a241c, watch: true },
  blue: { id: 'blue', sleeve: 0x3a4a5c, sleevePat: P.camo, back: 0x1f252c, palm: 0x15171a, plate: 0x0f1113, strap: 0x0f1215, watch: true },
  hero: { id: 'hero', sleeve: 0x16161a, sleevePat: P.cloth, back: 0x1a1a1f, palm: 0x101012, plate: 0xc08f35, strap: 0x2b2620, armour: true },
  zombie: { id: 'zombie', zombie: true, flesh: 0x6f7a5c, deep: 0x47180f, claw: 0.035 },
};

const FINGERS = [ // knuckle [x, y, z], segment lengths, base radius
  { p: [0.027, -0.006, -0.036], L: [0.044, 0.027, 0.022], r: 0.0094 },
  { p: [0.028, -0.027, -0.038], L: [0.048, 0.03, 0.023], r: 0.0097 },
  { p: [0.027, -0.048, -0.036], L: [0.045, 0.028, 0.022], r: 0.0091 },
  { p: [0.025, -0.067, -0.031], L: [0.036, 0.022, 0.019], r: 0.0081 },
];

// finger curl presets: [index, middle, ring, pinky] x [mcp, pip, dip], thumb { r: root euler [x,y,z], c: [c1, c2] }
const GRIPS = {
  rifle: { f: [[0.3, 1.25, 0.5], [1.3, 1.55, 0.85], [1.35, 1.6, 0.85], [1.4, 1.6, 0.85]], spread: [0.0, 0.05, 0.08, 0.12], thumb: { r: [-0.15, 0.8, 0.2], c: [0.3, 0.25] } },
  pistol: { f: [[0.3, 1.2, 0.5], [1.3, 1.55, 0.85], [1.35, 1.6, 0.85], [1.4, 1.6, 0.85]], spread: [0.0, 0.05, 0.08, 0.12], thumb: { r: [-0.25, 0.55, 0.1], c: [0.1, 0.1] } },
  knife: { f: [[1.45, 1.6, 0.8], [1.5, 1.6, 0.8], [1.5, 1.6, 0.8], [1.5, 1.6, 0.8]], spread: [0, 0.03, 0.06, 0.1], thumb: { r: [0.0, 1.1, 0.5], c: [0.5, 0.4] } },
  grenade: { f: [[1.15, 1.2, 0.6], [1.2, 1.25, 0.6], [1.25, 1.25, 0.6], [1.3, 1.3, 0.6]], spread: [-0.05, 0.03, 0.1, 0.18], thumb: { r: [0.1, 1.0, 0.4], c: [0.4, 0.3] } },
  none: { f: [[0.25, 0.35, 0.2], [0.3, 0.4, 0.2], [0.35, 0.45, 0.25], [0.4, 0.5, 0.25]], spread: [-0.04, 0.0, 0.05, 0.1], thumb: { r: [-0.1, 0.45, 0.0], c: [0.15, 0.1] } },
  support: { f: [[1.15, 1.05, 0.55], [1.2, 1.1, 0.6], [1.25, 1.15, 0.6], [1.3, 1.2, 0.65]], spread: [0.0, 0.04, 0.08, 0.12], thumb: { r: [-0.05, 0.5, 0.0], c: [0.1, 0.1] } },
  supportPistol: { f: [[1.0, 1.1, 0.6], [1.05, 1.15, 0.6], [1.1, 1.2, 0.6], [1.15, 1.25, 0.65]], spread: [0.0, 0.04, 0.08, 0.12], thumb: { r: [-0.2, 0.35, 0.0], c: [0.05, 0.05] } },
  grab: { f: [[0.85, 0.9, 0.45], [0.9, 0.95, 0.5], [0.95, 1.0, 0.5], [1.0, 1.05, 0.55]], spread: [-0.03, 0.02, 0.07, 0.12], thumb: { r: [-0.1, 0.9, 0.3], c: [0.3, 0.2] } },
  pinch: { f: [[0.75, 1.0, 0.45], [0.95, 1.1, 0.5], [1.1, 1.2, 0.5], [1.2, 1.25, 0.55]], spread: [0, 0.03, 0.07, 0.12], thumb: { r: [-0.1, 0.95, 0.35], c: [0.35, 0.3] } },
  claw: { f: [[0.35, 0.45, 0.35], [0.3, 0.45, 0.35], [0.35, 0.5, 0.35], [0.4, 0.5, 0.4]], spread: [-0.12, -0.03, 0.06, 0.16], thumb: { r: [-0.2, 0.7, 0.1], c: [0.3, 0.3] } },
};
export const GRIP_PRESETS = Object.keys(GRIPS);

// sculpt one hand in its flat bind pose
function handGeometry(S, bones) {
  const K = new Sculpt(bones), z = S.zombie, th = S.thick || 1;
  K.weightFalloff = 0.0075;
  const w = z ? 0.86 : 1;
  K.box('hand', [0.031, -0.037, 0.004], [0.0132 * th, 0.0405, 0.043], null, { k: 0.012, r: 0.0125, tag: 'palm' });
  K.cone('hand', [0.0305, -0.006, -0.03], [0.0285, -0.066, -0.025], 0.0122, 0.0108, { k: 0.012, tag: 'knuckle' });
  K.ell('hand', [0.0205, -0.012, 0.014], [0.0145, 0.0205, 0.031], [0.3, 0.35, 0], { k: 0.012, tag: 'pad' });
  K.ell('hand', [0.0235, -0.064, 0.02], [0.0125, 0.0165, 0.029], null, { k: 0.012, tag: 'pad' });
  for (const y of [-0.031, -0.049]) K.cone('hand', [0.029, y, 0.03], [0.029, y, 0.1], 0.0205 * th, 0.0215 * th, { k: 0.02, tag: 'wrist' });
  FINGERS.forEach((F, i) => {
    let r = F.r * w * (z ? 1 : 1.04);
    F.L.forEach((len, k) => {
      const L = z ? len * 1.12 : len, b = `f${i}${k}`;
      K.cone(b, [0, 0, 0.002], [0, 0, -L], r * (z ? 1.12 : 1.03), r * 0.94, { k: k ? 0.0035 : 0.007, tag: 'finger' });
      if (k === 0) K.cone(b, [0.002, 0, 0.012], [0.0005, 0, -0.006], r * 1.12, r * 1.08, { k: 0.008, tag: 'knuckle' });
      if (k === 2) K.ell(b, [-r * 0.22, 0, -L * 0.72], [r * 0.85, r * 0.94, r * 1.2], null, { k: 0.004, tag: 'tip' });
      r *= 0.93;
    });
  });
  const tr = [0.0128, 0.0112, 0.0104], tl = [0.03, 0.028, 0.022];
  tr.forEach((r, k) => {
    K.cone(`t${k}`, [0, 0, 0.004], [0, 0, -tl[k]], r * w, (tr[k + 1] || 0.0092) * w, { k: k ? 0.004 : 0.012, tag: k === 2 ? 'tip' : 'finger' });
  });
  const joints = bones.filter((b) => b.name !== 'hand').map((b) => new THREE.Vector3().setFromMatrixPosition(b.matrix));
  K.displace = z
    ? (x, y, q) => -0.0016 * ridge(x * 70, y * 70, q * 22) + 0.0009 * noise3(x * 190, y * 190, q * 190)
    : (x, y, q, i) => {
      let near = 0;
      for (const j of joints) near = Math.max(near, Math.exp(-((x - j.x) ** 2 + (y - j.y) ** 2 + (q - j.z) ** 2) / 1.1e-4));
      const t = K.prims[i].tag, soft = t === 'wrist' ? 1.8 : 1;
      return -0.00125 * soft * ridge(x * 46, y * 46, q * 120) * (0.35 + near);
    };
  const back = hex(S.back || 0), palm = hex(S.palm || 0), fl = hex(S.flesh || 0), dp = hex(S.deep || 0);
  const raw = K.mesh(0.00215, (c) => {
    if (z) {
      const tip = c.tag === 'tip' ? 0.8 : 0, m = Math.min(1, tip + smoothstep(0.58, 0.7, noise3(c.x * 45, c.y * 45, c.z * 45)));
      c.color = fl.map((f, n) => f + (dp[n] - f) * m); c.rough = 0.6; c.pattern = P.flesh; return;
    }
    // reinforced leather on the palm side and fingertips, woven fabric on the back
    const leather = c.nx < -0.15 || c.tag === 'pad' || c.tag === 'tip';
    c.color = leather ? palm : back; c.rough = leather ? 0.66 : 0.9; c.pattern = leather ? P.leather : P.cloth;
    if (Math.abs(c.nx + 0.15) < 0.09) { c.color = palm.map((v) => v * 0.55); c.edge = 0; }        // seam
    if (c.tag === 'knuckle' && !leather) c.edge = 0.3;
  });
  const kit = new MeshKit().addSculpt(raw);
  const at = (bone) => ({ base: bones.find((b) => b.name === bone).matrix, bone: bones.findIndex((b) => b.name === bone) });
  if (z) {
    const claw = (bone, L, len, r) => kit.add(tube([[0, 0, -L + 0.004], [-0.001, 0, -L - len * 0.5], [-len * 0.32, 0, -L - len]], (t) => r * (1 - t) ** 0.75 + 0.0004, { seg: 10, sides: 8 }), { ...at(bone), color: 0x1f1913, rough: 0.35, edge: 0.4 });
    FINGERS.forEach((F, i) => claw(`f${i}2`, F.L[2] * 1.12, S.claw * (i === 3 ? 0.8 : 1), 0.0062));
    claw('t2', 0.022, S.claw * 0.7, 0.0058);
  } else {
    const plate = S.armour ? { color: S.plate, rough: 0.28, metal: 1, pattern: P.metal } : { color: S.plate, rough: 0.55, pattern: P.polymer };
    // moulded knuckle guard with four ridges, finger plates, wrist strap
    kit.add(softbox(0.009, 0.072, 0.02, 0.004, { seg: 5, puff: 0.0015 }), { ...at('hand'), ...plate, pos: [0.0425, -0.036, -0.026], rot: [0, 0.12, 0.03] });
    [-0.006, -0.026, -0.0465, -0.066].forEach((y, i) => {
      kit.add(softbox(0.0085, 0.0145, 0.017, 0.0038, { seg: 5, puff: 0.0016 }), { ...at('hand'), ...plate, pos: [0.0452 - i * 0.0006, y, -0.027], rot: [0, 0.12, 0] });
      kit.add(softbox(0.005, 0.0125, 0.021, 0.0022, { seg: 4, puff: 0.001 }), { ...at(`f${i}0`), ...plate, pos: [0.0092, 0, -0.023] });
      if (i < 3) kit.add(softbox(0.004, 0.0105, 0.013, 0.0018, { seg: 4, puff: 0.0008 }), { ...at(`f${i}1`), ...plate, pos: [0.0084, 0, -0.0135] });
    });
    kit.add(turned([[0.0232, -0.011], [0.0248, -0.009], [0.0248, 0.009], [0.0232, 0.011]], 30), { ...at('hand'), color: S.strap, rough: 0.8, pattern: P.cloth, pos: [0.029, -0.04, 0.064], rot: [PI / 2, 0, 0], scale: [1.0, 1, 1.4] });
    kit.add(cbox(0.005, 0.034, 0.017, 0.0015), { ...at('hand'), color: S.strap, rough: 0.7, pattern: P.leather, pos: [0.0535, -0.034, 0.064] });
    if (S.armour) kit.add(softbox(0.008, 0.062, 0.05, 0.004, { seg: 5, puff: 0.003 }), { ...at('hand'), ...plate, pos: [0.047, -0.037, 0.016] });
  }
  return kit.build({ skinned: true });
}

// builds one hand in the canonical frame; returns { root, fingers, thumb, wrist }
function buildHand(S) {
  const root = new THREE.Group(), names = ['hand'], bones = [root], z = S.zombie;
  const joint = (name, parent, x, y, zz) => { const o = new THREE.Object3D(); o.name = name; o.position.set(x, y, zz); parent.add(o); names.push(name); bones.push(o); return o; };
  const fingers = FINGERS.map((F, i) => {
    const a = joint(`f${i}0`, root, ...F.p), b = joint(`f${i}1`, a, 0, 0, -F.L[0] * (z ? 1.12 : 1)), c = joint(`f${i}2`, b, 0, 0, -F.L[1] * (z ? 1.12 : 1));
    return [a, b, c];
  });
  const t0 = joint('t0', root, 0.02, -0.002, 0.012); t0.rotation.order = 'YXZ';
  const t1 = joint('t1', t0, 0, 0, -0.03), t2 = joint('t2', t1, 0, 0, -0.028);
  // bind pose: flat fingers, thumb out to the side
  fingers.forEach((f, i) => { f[0].rotation.set([0.1, 0.03, -0.04, -0.12][i], 0, 0); });
  t0.rotation.set(0.55, 0.5, 0);
  root.updateMatrixWorld(true);
  const bind = names.map((name, i) => ({ name, matrix: bones[i].matrixWorld.clone() }));
  const geo = G(`hand_${S.id}`, () => handGeometry(S, bind));
  const mesh = new THREE.SkinnedMesh(geo, surfaceMaterial('arms', { grime: 0.6 }));
  mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = false;
  root.add(mesh);
  mesh.bind(new THREE.Skeleton(bones, bind.map((b) => b.matrix.clone().invert())), new THREE.Matrix4());
  return { root, fingers, thumb: [t0, t1, t2], wrist: new THREE.Vector3(0.029, -0.04, 0.085) };
}
function poseHand(h, name) {
  const P = GRIPS[name] || GRIPS.none;
  h.fingers.forEach((joints, i) => {
    joints.forEach((j, k) => { j.rotation.set(0, P.f[i][k], 0); });
    joints[0].rotation.x = (P.spread[i] || 0) * 0.5;
  });
  h.thumb[0].rotation.set(P.thumb.r[0], P.thumb.r[1], P.thumb.r[2]);
  h.thumb[1].rotation.set(0, P.thumb.c[0], 0);
  h.thumb[2].rotation.set(0, P.thumb.c[1], 0);
}

const ORIGIN = [{ name: 'arm', matrix: new THREE.Matrix4() }];
const armMesh = (geo) => { const m = new THREE.Mesh(geo, surfaceMaterial('arms', { grime: 0.6 })); m.frustumCulled = false; const g = new THREE.Group(); g.add(m); return g; };

// forearm along local -Z from elbow (z = 0) to wrist (z = -len)
function buildForearm(S, len, side) {
  return armMesh(G(`fore_${S.id}_${len}_${side}`, () => {
    const K = new Sculpt(ORIGIN), kit = new MeshKit(), th = S.thick || 1;
    if (S.zombie) {
      K.cone('arm', [0, 0, 0.03], [0, 0, -len * 0.45], 0.041 * th, 0.038 * th, { k: 0.02 });
      K.cone('arm', [0, 0, -len * 0.45], [0, 0, -len - 0.01], 0.038 * th, 0.0225 * th, { k: 0.02 });
      K.ell('arm', [0.014 * side, 0.01, -len * 0.3], [0.026 * th, 0.03 * th, 0.09], null, { k: 0.016 });
      for (const [a, r] of [[0.5, 0.0065], [1.5, 0.005], [2.6, 0.006]]) K.cone('arm', [Math.cos(a) * 0.03 * th, Math.sin(a) * 0.03 * th, -len * 0.35], [Math.cos(a) * 0.016 * th, Math.sin(a) * 0.018 * th, -len], r, r * 0.7, { k: 0.006 });
      K.displace = (x, y, z) => -0.0028 * ridge(x * 60, y * 60, z * 13) + 0.0016 * noise3(x * 90, y * 90, z * 90);
      const fl = hex(S.flesh), dp = hex(S.deep);
      kit.addSculpt(K.mesh(0.0036, (c) => { const m = smoothstep(0.56, 0.7, noise3(c.x * 26, c.y * 26, c.z * 26)); c.color = fl.map((f, n) => f + (dp[n] - f) * m); c.rough = 0.62; c.pattern = P.flesh; }));
      if (S.spikes) for (let i = 0; i < 4; i++) kit.add(tube([[0, 0.022 * th, 0.0], [0, 0.05 * th, 0.012], [0, 0.085 * th, 0.05]], (t) => 0.009 * (1 - t) ** 0.8 + 0.0004, { seg: 10, sides: 8 }), { color: 0xb8aa86, rough: 0.5, edge: 0.4, pos: [0, 0, -0.06 - i * 0.055], scale: 1 - i * 0.14 });
      if (S.pustules) for (let i = 0; i < 9; i++) kit.add(new THREE.SphereGeometry(0.008 + (i % 3) * 0.004, 12, 9), { color: 0x9ab828, rough: 0.12, pattern: P.glow, pos: [Math.cos(i * 2.1) * 0.028 * th, Math.abs(Math.sin(i * 2.1)) * 0.03 * th, -0.05 - i * 0.022] });
      return kit.build();
    }
    // sleeve: loose cloth that bunches up toward the cuff
    const end = len - 0.055;
    K.cone('arm', [0, 0, 0.02], [0, 0, -end * 0.55], 0.0465, 0.0425, { k: 0.02, tag: 'sleeve' });
    K.cone('arm', [0, 0, -end * 0.55], [0, 0, -end], 0.0425, 0.0365, { k: 0.02, tag: 'sleeve' });
    K.displace = (x, y, z) => {
      const w = noise3(x * 16, y * 16, z * 16) * 1.7, t = smoothstep(-0.02, -end, z);
      const a = ridge(x * 13 + w, y * 13, z * 40 + w * 1.4), b = ridge(x * 26, y * 26 + 3, z * 74 + w * 2);
      return -(a * a * (0.004 + 0.005 * t) + b * b * 0.0022) + 0.0028;
    };
    const sl = hex(S.sleeve);
    kit.addSculpt(K.mesh(0.0034, (c) => { c.color = sl; c.rough = 0.92; c.pattern = S.sleevePat; }));
    kit.add(turned([[0.0335, -0.015], [0.0385, -0.014], [0.0395, 0], [0.0385, 0.014], [0.0335, 0.015]], 34), { color: S.sleeve, rough: 0.92, pattern: S.sleevePat, pos: [0, 0, -end + 0.004], rot: [PI / 2, 0, 0], edge: 0.8 });
    kit.add(turned([[0.026, -0.03], [0.0275, -0.02], [0.0285, 0.03]], 26), { color: S.palm, rough: 0.8, pattern: P.leather, pos: [0, 0, -len + 0.03], rot: [PI / 2, 0, 0], scale: [0.86, 1, 1.05] });
    if (S.armour) {
      const gold = { color: S.plate, rough: 0.27, metal: 1, pattern: P.metal };
      kit.add(turned([[0.047, -0.075], [0.052, -0.072], [0.054, 0.0], [0.05, 0.07], [0.045, 0.074]], 10), { ...gold, pos: [0, 0, -len + 0.14], rot: [PI / 2, 0, 0] });
      for (const z of [-0.075, 0.075]) kit.add(turned([[0.045, -0.006], [0.0555, -0.004], [0.0555, 0.004], [0.045, 0.006]], 10), { color: 0x15151a, rough: 0.2, metal: 0.5, pattern: P.paint, pos: [0, 0, -len + 0.14 + z], rot: [PI / 2, 0, 0] });
      kit.add(new THREE.OctahedronGeometry(0.011, 0), { color: 0xff3010, rough: 0.35, pattern: P.glow, pos: [0.05 * side, 0.012, -len + 0.14] });
    } else if (S.watch && side < 0) {
      const poly = { color: 0x101112, rough: 0.55, pattern: P.polymer };
      kit.add(turned([[0.0405, -0.011], [0.0425, -0.009], [0.0425, 0.009], [0.0405, 0.011]], 30), { ...poly, pos: [0, 0, -end + 0.036], rot: [PI / 2, 0, 0] });
      kit.add(turned([[0, 0], [0.0185, 0], [0.0195, 0.003], [0.0195, 0.0085], [0.0172, 0.0115], [0.0155, 0.0115], [0.015, 0.0098], [0, 0.0098]], 34), { color: 0x2c2f33, rough: 0.34, metal: 0.9, pattern: P.metal, pos: [0.012, 0.0405, -end + 0.036], rot: [0, 0, -0.28] });
      kit.add(new THREE.CircleGeometry(0.0148, 28), { color: 0x0a0f0c, rough: 0.08, pos: [0.0147, 0.0502, -end + 0.036], rot: [-PI / 2, 0.28, 0] });
      for (const [L, a, w] of [[0.0085, 0.5, 0.0011], [0.0118, 2.2, 0.0008]]) kit.add(cbox(w, 0.0004, L, 0.0001), { color: 0x50ff80, rough: 0.12, pattern: P.glow, pos: [0.0149 + Math.sin(a) * L / 2, 0.0507, -end + 0.036 - Math.cos(a) * L / 2], rot: [0, -a, -0.28] });
      kit.add(cbox(0.005, 0.005, 0.006, 0.001), { color: 0x2c2f33, rough: 0.34, metal: 0.9, pattern: P.metal, pos: [0.0335, 0.0385, -end + 0.036] });
    }
    return kit.build();
  }));
}
function buildUpperArm(S, len) {
  return armMesh(G(`upper_${S.id}`, () => {
    const K = new Sculpt(ORIGIN);
    K.cone('arm', [0, 0, 0.02], [0, 0, -len], 0.056, 0.0485, { k: 0.02 });
    K.displace = (x, y, z) => -0.007 * ridge(x * 13, y * 13, z * 34 + noise3(x * 12, y * 12, z * 12) * 2) + 0.003;
    const c0 = hex(S.sleeve || S.flesh);
    return new MeshKit().addSculpt(K.mesh(0.007, (c) => { c.color = c0; c.rough = 0.92; c.pattern = S.zombie ? P.flesh : S.sleevePat; })).build();
  }));
}

// ------------------------------------------------------------------ IK helpers (preallocated)
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _u = new THREE.Vector3(), _p = new THREE.Vector3();
const _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _inv = new THREE.Matrix4();
const _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _pos = new THREE.Vector3();
const DEFAULT_RQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0, 0));
const DEFAULT_LQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.9, 1.4));
const ONE = new THREE.Vector3(1, 1, 1), MIRROR = new THREE.Vector3(-1, 1, 1);

class Arm {
  constructor(S, side) {
    this.side = side;
    this.a = 0.32; this.b = 0.29;
    this.shoulder = new THREE.Vector3(0.22 * side, -0.32, 0.25);
    this.pole = new THREE.Vector3(0.6 * side, -1, 0.25).normalize();
    this.hand = buildHand(S);
    this.forearm = buildForearm(S, this.b, side);
    this.upper = buildUpperArm(S, this.a);
    this.hand.root.matrixAutoUpdate = false;
    this.elbow = new THREE.Vector3();
    this.lastP = new THREE.Vector3(); this.lastQ = new THREE.Quaternion();     // last solved hand pose
    this.fromP = new THREE.Vector3(); this.fromQ = new THREE.Quaternion(); this.blend = 1;
  }
  addTo(o) { o.add(this.upper, this.forearm, this.hand.root); }
  setVisible(v) { this.upper.visible = this.forearm.visible = this.hand.root.visible = v; }
  // place the hand from an anchor object (in world space) and solve the arm, all in `space` (the ViewArms object3d) local coordinates
  solve(space, anchorObj, handQ, restPos, restQ) {
    const hm = _m1;
    if (anchorObj) {
      anchorObj.updateWorldMatrix(true, false);
      _inv.copy(space.matrixWorld).invert();
      _m2.compose(_pos.set(0, 0, 0), handQ, ONE);
      hm.multiplyMatrices(_inv, anchorObj.matrixWorld).multiply(_m2);
      hm.decompose(_pos, _q, _s);
    } else { _pos.copy(restPos); _q.copy(restQ); }
    if (this.blend < 1) {                                    // glide from the previous grip instead of snapping
      const t = this.blend * this.blend * (3 - 2 * this.blend);
      _pos.lerpVectors(this.fromP, _pos, t); _q.slerpQuaternions(this.fromQ, _q.clone(), t);
      _pos.y -= Math.sin(t * PI) * 0.025;
    }
    this.lastP.copy(_pos); this.lastQ.copy(_q);
    this.hand.root.matrix.compose(_pos, _q, this.side < 0 ? MIRROR : ONE);
    this.hand.root.matrixWorldNeedsUpdate = true;
    // wrist point in space coordinates
    const W = _v1.copy(this.hand.wrist).applyMatrix4(this.hand.root.matrix);
    // two-bone IK shoulder -> elbow -> wrist, shoulder slides forward when out of reach
    const S = _v2.copy(this.shoulder), a = this.a, b = this.b;
    _u.subVectors(W, S); let d = _u.length(); _u.divideScalar(d || 1);
    if (d > a + b - 0.002) { S.copy(W).addScaledVector(_u, -(a + b - 0.002)); d = a + b - 0.002; }
    d = Math.max(d, Math.abs(a - b) + 0.01);
    const cosA = THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
    _p.copy(this.pole).addScaledVector(_u, -this.pole.dot(_u)).normalize();
    const E = this.elbow.copy(S).addScaledVector(_u, a * cosA).addScaledVector(_p, a * sinA);
    // orient segments (-Z toward the next joint); roll the forearm with the back of the hand
    _v3.set(this.side, 0, 0).applyQuaternion(_q); // back-of-hand direction (canonical +X, mirrored for the left)
    lookAlong(this.upper, S, E, _p);
    lookAlong(this.forearm, E, W, _v3);
  }
}
const _lm = new THREE.Matrix4(), _up = new THREE.Vector3();
function lookAlong(obj, from, to, upHint) {
  _up.copy(upHint);
  _lm.lookAt(from, to, _up);
  obj.position.copy(from);
  obj.quaternion.setFromRotationMatrix(_lm);
}

export class ViewArms {
  constructor({ style = 'red' } = {}) {
    this.style = STYLES[style] ? style : 'red';
    const S = STYLES[this.style];
    this.object3d = new THREE.Group();
    this.object3d.name = 'viewArms';
    this.right = new Arm(S, 1);
    this.left = new Arm(S, -1);
    this.right.addTo(this.object3d); this.left.addTo(this.object3d);
    this.gun = null;
    this.grip = 'none';
    this.leftTarget = null;
    this.restR = new THREE.Vector3(0.16, -0.22, -0.32);
    this.restL = new THREE.Vector3(-0.16, -0.22, -0.32);
    this.setGrip(S.zombie ? 'claw' : 'none');
  }
  attach(gun) {
    if (this.gun && this.gun.parent === this.object3d && this.gun !== gun) this.object3d.remove(this.gun);
    this.gun = gun || null;
    this.leftTarget = null; this.left.blend = 1;
    if (gun) {
      this.object3d.add(gun);
      const ud = gun.userData;
      this.setGrip(ud.grip || (ud.kind === 'pistol' ? 'pistol' : ud.kind === 'melee' ? 'knife' : ud.kind === 'grenade' ? 'grenade' : 'rifle'));
    } else this.setGrip('none');
    this.update();
  }
  setGrip(name) {
    this.grip = GRIPS[name] ? name : 'none';
    poseHand(this.right.hand, this.style === 'zombie' && this.grip === 'none' ? 'claw' : this.grip);
    this._poseLeft();
  }
  // temporarily retarget the left hand (e.g. to the magazine during reload); null restores the gun's leftHand anchor
  setLeftTarget(obj, grip = 'grab') {
    if (this.leftTarget === (obj || null)) return;
    this.leftTarget = obj || null; this.leftGrip = grip;
    this.left.fromP.copy(this.left.lastP); this.left.fromQ.copy(this.left.lastQ); this.left.blend = 0;
    this._poseLeft();
  }
  _poseLeft() {
    let p = this.grip === 'pistol' ? 'supportPistol' : this.grip === 'none' ? 'none' : 'support';
    if (this.leftTarget) p = this.leftGrip || 'grab';
    if (this.style === 'zombie' && !this.gun) p = 'claw';
    poseHand(this.left.hand, p);
  }
  update(dt = 0) {
    this.left.blend = Math.min(1, this.left.blend + dt * 6.5);
    const o = this.object3d;
    o.updateWorldMatrix(true, true);
    const A = this.gun?.userData.anchors || NO_ANCHORS;
    const rA = A.rightHand || null;
    this.right.solve(o, rA, handQOf(rA, DEFAULT_RQ), this.restR, DEFAULT_RQ);
    let lA = A.leftHand || null;
    if (this.leftTarget) lA = this.leftTarget.getObjectByName?.('handGrab') || this.leftTarget;
    const showLeft = !!lA || !this.gun;
    this.left.setVisible(showLeft);
    if (showLeft) this.left.solve(o, lA, handQOf(lA, DEFAULT_LQ), this.restL, DEFAULT_LQ);
  }
}
const NO_ANCHORS = Object.freeze({});
const _hq = new THREE.Quaternion();
function handQOf(a, def) {
  const q = a?.userData?.handQ;
  return q ? _hq.set(q[0], q[1], q[2], q[3]) : def;
}

// ------------------------------------------------------------------ zombie claws (zombie-mode first person)
const ZK = {
  normal: { flesh: 0x6f7a5c, claw: 0.045, thick: 1 },
  host: { flesh: 0x7d5248, claw: 0.07, thick: 1.15, spikes: true },
  fast: { flesh: 0x77706c, claw: 0.06, thick: 0.85 },
  heavy: { flesh: 0x6a6660, claw: 0.04, thick: 1.35 },
  exploder: { flesh: 0x7c8250, claw: 0.035, thick: 1.05, pustules: true },
  boss: { flesh: 0x6e4238, claw: 0.09, thick: 1.4, spikes: true },
};
export function buildZombieClaws(kind = 'normal') {
  const K = ZK[kind] || ZK.normal;
  const S = { ...K, id: `z_${kind}`, zombie: true, deep: 0x47180f };
  const make = side => {
    const g = new THREE.Group(); g.name = 'zombieClaw_' + (side > 0 ? 'R' : 'L');
    const h = buildHand(S);
    poseHand(h, 'claw');
    // palm down, wrist at the origin
    const hp = new THREE.Group(); hp.rotation.z = PI / 2; g.add(hp);
    h.root.position.copy(h.wrist).negate(); hp.add(h.root);
    h.root.scale.setScalar(K.thick > 1 ? 1 + (K.thick - 1) * 0.5 : 1);
    const fa = buildForearm(S, 0.32, 1);
    fa.position.z = 0.32; // elbow end at +Z, wrist at the origin
    g.add(fa);
    if (side < 0) g.scale.x = -1;
    g.userData.hand = h;
    return g;
  };
  return { left: make(-1), right: make(1) };
}
