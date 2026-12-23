// Procedural characters: soldiers (潜伏者 red / 保卫者 blue, 4 variants each) and zombies (normal, fast, host 母体, heavy, exploder, boss).
//
// Every character is a hierarchy of Object3D joints with meshes attached, animated procedurally by rotating joints:
//   root (feet centre, faces -Z) → body (death-fall pivot) → hips → spine → chest → neck → head
//   chest → clavicle_L/R → upperArm_L/R → forearm_L/R → hand_L/R        chest → gunMount
//   hips  → thigh_L/R → shin_L/R → foot_L/R
// Limb joints point down their local -Y axis. Legs always use analytic 2-bone IK (foot planting driven by distance travelled),
// soldier arms use 2-bone IK to the held gun's anchors every frame (so recoil / pitch / reload keep the hands on the gun).
//
// The visible body is one skinned mesh per character (plus a lighter one for distance): soldier.js and creature.js sculpt the
// geometry in an A-pose bind, the joints below act as its bones. update() allocates nothing.
import * as THREE from 'three';
import { rng } from '../gfx/textures.js';
import { cloneSurface } from '../gfx/surface.js';
import { soldierGeometry } from './soldier.js';
import { creatureGeometry } from './creature.js';
import { Ragdoll } from './ragdoll.js';

const PI = Math.PI, TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const damp = (dt, rate) => 1 - Math.exp(-dt * rate);

// =====================================================================================================================
// Hand grip frames. Soldier hand frame: wrist at origin, fingers toward -Z, back of hand up (+Y = thumb side),
// palm faces -X (right hand) / +X (left hand). Offsets are expressed in the gun anchor frame.
// =====================================================================================================================
const GRIP = (() => {
  const qR = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, 0, 0));
  const gR = new THREE.Vector3(-0.03, 0, -0.06);                                  // grip point inside the right fist
  const wristR = new THREE.Vector3(0, -0.04, 0.005).sub(gR.clone().applyQuaternion(qR));
  // left hand cupping a handguard from below-left, fingers wrapping up the right side
  const f = new THREE.Vector3(0.7, 0.35, -0.45).normalize();
  const p0 = new THREE.Vector3(0.3, 1, 0), p = p0.clone().addScaledVector(f, -p0.dot(f)).normalize();
  const Z = f.clone().negate(), Y = new THREE.Vector3().crossVectors(Z, p);
  const qL = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(p, Y, Z));
  const gL = new THREE.Vector3(0.03, 0, -0.06);
  const wristL = new THREE.Vector3(0, -0.028, 0).sub(gL.clone().applyQuaternion(qL));
  // left hand wrapping the right fist on a pistol (support grip)
  const qLp = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.25, 0, 0));
  const wristLp = new THREE.Vector3(-0.012, -0.075, 0.012).sub(gL.clone().applyQuaternion(qLp));
  const qId = new THREE.Quaternion();
  const qZombieFix = new THREE.Quaternion().setFromEuler(new THREE.Euler(PI / 2, 0, 0)); // zombie hand (-Y fingers) → grip frame
  return { qR, wristR, qL, wristL, qLp, wristLp, qId, qZombieFix };
})();

// Hold presets: gun-origin (right grip) position relative to the shoulder-line pivot, in the aim frame (yaw · pitch).
const HOLD = {
  rifle: { off: [0.1, -0.015, -0.24], blade: -0.32, cheek: 1, twoHand: true, pitchF: 1, poleR: [0.9, -1.0, 0.35], poleL: [-0.45, -1.0, -0.1] },
  pistol: { off: [0.035, -0.08, -0.43], blade: -0.1, twoHand: true, pitchF: 1, poleR: [0.7, -1.0, 0.2], poleL: [-0.7, -1.0, 0.2] },
  melee: { off: [0.22, -0.32, -0.3], blade: 0.05, twoHand: false, pitchF: 0.4, poleR: [0.6, -0.8, 0.5], poleL: [-0.6, -1, 0.3] },
  grenade: { off: [0.21, 0.03, -0.14], blade: 0.1, twoHand: false, pitchF: 0.3, poleR: [0.8, -1.0, 0.3], poleL: [-0.6, -1, 0.3] },
};
const HOLD_ALIAS = { smg: 'rifle', sniper: 'rifle', shotgun: 'rifle', mg: 'rifle', knife: 'melee' };

// =====================================================================================================================
// Proportions
// =====================================================================================================================
function makeDims(H, { w = 1, armF = 1, legF = 1, headF = 1, belly = 1, bigArm = 0, wide = 0 } = {}) {
  const s = H / 1.8;
  const thigh = 0.44 * s * legF, shin = 0.4 * s * legF, ankle = 0.08 * s, hipDrop = 0.06 * s;
  const hipY = ankle + shin + thigh + hipDrop;
  const k = (H - hipY) / 0.82;          // torso length factor (soldier = 1)
  const hs = s * headF;                 // head size factor
  const hipX = 0.1 * s * Math.pow(w, 0.7);
  const d = {
    H, s, w, k, hs, thigh, shin, ankle, hipDrop, hipY, hipX, footX: hipX + 0.012 * s + wide * s, belly,
    hipToSpine: 0.1 * k, spineLen: 0.18 * k, chestLen: 0.24 * k, neckLen: 0.08 * k,
    shoulderX: 0.2 * s * Math.pow(w, 0.85), shoulderY: 0.19 * k,
    armA: [0.3 * s * armF, 0.3 * s * armF * (bigArm ? 1.1 : 1)],
    armB: [0.27 * s * armF, 0.27 * s * armF * (bigArm ? 1.15 : 1)],
  };
  d.eye = hipY + d.hipToSpine + d.spineLen + d.chestLen + d.neckLen + 0.075 * hs;
  d.lift = 0.15 * s * Math.pow(w, 0.9) * (belly > 1 ? 0.8 + belly * 0.35 : 1);
  return d;
}

const ZK = {
  normal: { H: 1.85, w: 1.0, armF: 1.05, legF: 1.0, headF: 1.0, skin: 'zombieSkin', eyes: 'Y', hunch: 0.42, pose: 'reach', radius: 0.34, claw: 'normal', gait: 0.85, lift: 0.6 },
  fast: { H: 1.75, w: 0.82, armF: 1.22, legF: 1.06, headF: 0.95, skin: 'zombieSkinGrey', eyes: 'Y', hunch: 0.32, pose: 'trail', radius: 0.3, claw: 'long', gait: 1.0, lift: 1.1 },
  host: { H: 2.05, w: 1.28, armF: 1.1, legF: 1.0, headF: 1.0, skin: 'zombieSkinRed', eyes: 'R', hunch: 0.36, pose: 'claw', radius: 0.42, claw: 'long', gait: 0.95, lift: 0.9 },
  heavy: { H: 2.4, w: 1.45, armF: 1.0, legF: 0.85, headF: 0.78, skin: 'zombieSkinGrey', eyes: 'R', hunch: 0.26, pose: 'brute', radius: 0.62, claw: 'normal', belly: 1.6, wide: 0.05, gait: 0.9, lift: 0.7 },
  exploder: { H: 1.7, w: 1.2, armF: 0.95, legF: 0.9, headF: 1.0, skin: 'zombieSkin', eyes: 'Y', hunch: 0.3, pose: 'hang', radius: 0.4, claw: 'normal', belly: 1.5, wide: 0.02, gait: 0.85, lift: 0.7 },
  boss: { H: 4.0, w: 1.35, armF: 1.2, legF: 1.0, headF: 0.75, skin: 'zombieSkinRed', eyes: 'R', hunch: 0.38, pose: 'boss', radius: 1.0, claw: 'long', bigArm: 1, wide: 0.04, gait: 0.9, lift: 0.8 },
};

// =====================================================================================================================
// Temps (no per-frame allocation)
// =====================================================================================================================
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3();
const _T = new THREE.Vector3(), _T2 = new THREE.Vector3(), _pole = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qA = new THREE.Quaternion(), _qE = new THREE.Quaternion();
const _qRoot = new THREE.Quaternion(), _qAim = new THREE.Quaternion(), _qPole = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const _A = new THREE.Vector3(), _D = new THREE.Vector3(), _P = new THREE.Vector3(), _U = new THREE.Vector3(), _E = new THREE.Vector3();
const _X = new THREE.Vector3(), _Y = new THREE.Vector3(), _Z = new THREE.Vector3(), _Y2 = new THREE.Vector3(), _Z2 = new THREE.Vector3(), _TT = new THREE.Vector3();
const _qU = new THREE.Quaternion(), _qL = new THREE.Quaternion(), _qP = new THREE.Quaternion(), _mIK = new THREE.Matrix4();
const _atk = [0, 0, 0, 0, 0, 0, 0];

/**
 * Analytic 2-bone IK. Bones point along their local -Y. `pole` = world direction the middle joint should point to.
 * bend = +1: lower bone folds toward the upper's local -Z (elbow), -1: toward +Z (knee). endQ: optional world rotation for `end`.
 */
function solveIK(upper, lower, end, a, b, target, pole, bend, endQ) {
  const par = upper.parent;
  par.getWorldQuaternion(_qP);                                   // also refreshes par.matrixWorld
  _A.copy(upper.position).applyMatrix4(par.matrixWorld);
  _D.subVectors(target, _A);
  let dist = _D.length();
  if (dist < 1e-6) { _D.set(0, -1, 0); dist = 1e-6; } else _D.divideScalar(dist);
  const L = clamp(dist, Math.abs(a - b) + 1e-4, (a + b) * 0.9995);
  const cosA = clamp((a * a + L * L - b * b) / (2 * a * L), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
  _P.copy(pole).addScaledVector(_D, -pole.dot(_D));
  if (_P.lengthSq() < 1e-10) { _P.set(0, 0, 1).addScaledVector(_D, -_D.z); if (_P.lengthSq() < 1e-10) _P.set(1, 0, 0); }
  _P.normalize();
  _U.copy(_D).multiplyScalar(cosA).addScaledVector(_P, sinA);           // upper bone direction
  _E.copy(_A).addScaledVector(_U, a);                                    // middle joint
  _Y.copy(_U).negate();
  _Z.copy(_D).multiplyScalar(-sinA).addScaledVector(_P, cosA).multiplyScalar(bend);
  _X.crossVectors(_Y, _Z);
  _qU.setFromRotationMatrix(_mIK.makeBasis(_X, _Y, _Z));
  upper.quaternion.copy(_qP.invert()).multiply(_qU);
  _TT.copy(_A).addScaledVector(_D, L);
  _Y2.subVectors(_E, _TT).normalize();
  _Z2.crossVectors(_X, _Y2);
  _qL.setFromRotationMatrix(_mIK.makeBasis(_X, _Y2, _Z2));
  lower.quaternion.copy(_qU).invert().multiply(_qL);
  if (endQ && end) end.quaternion.copy(_qL).invert().multiply(endQ);
}

const DEF_STATE = { speed: 0, moveX: 0, moveZ: 0, crouch: false, airborne: false, pitch: 0, firing: false, reloading: false, alive: true };

// =====================================================================================================================
// CharacterModel
// =====================================================================================================================
// near the camera the light mesh is kept only for its shadow
const SHADOW_ONLY = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

class CharacterModel {
  constructor({ kind, isZombie, dims, seed = 1, zc = null, team = null, variant = 0 }) {
    this.kind = kind; this.isZombie = isZombie; this.team = team; this.variant = variant; this.seed = seed;
    this.d = dims; this.zc = zc;
    this.height = dims.H; this.eyeHeight = dims.eye; this.radius = zc ? zc.radius : 0.32;
    this.rand = rng(seed * 31 + 7);
    this.meshes = [];
    this.pulse = [];
    const d = dims;
    const J = (parent, name, x, y, z) => { const o = new THREE.Object3D(); o.name = name; o.position.set(x, y, z); parent.add(o); return o; };
    this.root = new THREE.Group(); this.root.name = isZombie ? `zombie_${kind}` : `soldier_${team}_${variant}`;
    this.root.userData.character = this;
    this.body = J(this.root, 'body', 0, 0, 0);
    this.hips = J(this.body, 'hips', 0, d.hipY, 0);
    this.spine = J(this.hips, 'spine', 0, d.hipToSpine, 0);
    this.chest = J(this.spine, 'chest', 0, d.spineLen, 0);
    this.neck = J(this.chest, 'neck', 0, d.chestLen, 0);
    this.head = J(this.neck, 'head', 0, d.neckLen, 0);
    if (isZombie) this.jaw = J(this.head, 'jaw', 0, 0.045 * d.hs, 0);
    this.mount = J(this.chest, 'gunMount', 0, 0, 0);
    this.arms = [-1, 1].map((m, i) => {
      const sd = m < 0 ? 'L' : 'R';
      const clav = J(this.chest, `clavicle_${sd}`, m * d.shoulderX, d.shoulderY, 0);
      const upper = J(clav, `upperArm_${sd}`, 0, 0, 0);
      const fore = J(upper, `forearm_${sd}`, 0, -d.armA[i], 0);
      const hand = J(fore, `hand_${sd}`, 0, -d.armB[i], 0);
      return { m, clav, upper, fore, hand, a: d.armA[i], b: d.armB[i], clavBase: clav.position.clone(), rU: 0.05 * d.s, rF: 0.044 * d.s };
    });
    this.legs = [-1, 1].map((m) => {
      const sd = m < 0 ? 'L' : 'R';
      const thigh = J(this.hips, `thigh_${sd}`, m * d.hipX, -d.hipDrop, 0);
      const shin = J(thigh, `shin_${sd}`, 0, -d.thigh, 0);
      const foot = J(shin, `foot_${sd}`, 0, -d.shin, 0);
      return { m, thigh, shin, foot, a: d.thigh, b: d.shin, tx: m * d.footX, ty: d.ankle, tz: 0, toe: 0, rT: 0.085 * d.s, rS: 0.06 * d.s };
    });
    this.joints = {};
    this.root.traverse((o) => { if (!o.isMesh && o !== this.root) this.joints[o.name] = o; });
    this._blend = [this.spine, this.chest, this.neck, this.head, ...this.arms.flatMap((a) => [a.upper, a.fore, a.hand]), ...this.legs.flatMap((l) => [l.thigh, l.shin, l.foot])];
    this._blendQ = this._blend.map(() => new THREE.Quaternion());
    // animation state
    this.time = this.rand() * 10; this.phase = 0; this.spd = 0; this.dirX = 0; this.dirZ = -1;
    this.crouchW = 0; this.airW = 0; this.blade = 0; this.recoil = 0; this.reloadT = 0; this.reloadW = 0;
    this.attackT = -1; this.attackDur = 0.45; this.attackSide = 1;
    this.flinchT = 0; this.flX = 0; this.flZ = 0;
    this.dead = false; this.deathT = 0; this.headshot = false;
    this.fallDir = new THREE.Vector3(0, 0, 1); this.fallAxis = new THREE.Vector3(1, 0, 0);
    this.gun = null; this.hold = 'none';
    this._anchorR = null; this._anchorL = null;
    this._fbR = J(this.mount, 'fallbackRightHand', 0, 0, 0);
    this._fbL = J(this.mount, 'fallbackLeftHand', 0, 0.02, -0.32);
    this._mag = null; this._magBase = new THREE.Vector3(); this._magHome = new THREE.Vector3(0, -0.1, -0.12);
    this._handFix = isZombie ? GRIP.qZombieFix : GRIP.qId;
    this.headTilt = (this.rand() - 0.5) * 0.4;
    this.armAsym = this.rand() < 0.5 ? -1 : 1;
  }

  // attach the sculpted geometry: put the rig into its A-pose, read the bind matrices, build one skeleton
  _skin(makeGeometry) {
    for (const arm of this.arms) { arm.upper.rotation.set(0, 0, arm.m * 0.68); arm.hand.rotation.set(this.isZombie ? 0 : -PI / 2, 0, 0); }
    for (const leg of this.legs) leg.thigh.rotation.set(0, 0, leg.m * 0.07);
    this.root.updateMatrixWorld(true);
    const names = ['hips', 'spine', 'chest', 'neck', 'head', ...(this.jaw ? ['jaw'] : []),
      ...['L', 'R'].flatMap((q) => [`upperArm_${q}`, `forearm_${q}`, `hand_${q}`, `thigh_${q}`, `shin_${q}`, `foot_${q}`])];
    const bones = names.map((n) => this.joints[n]);
    this.bind = names.map((name, i) => ({ name, matrix: bones[i].matrixWorld.clone() }));
    this.boneIndex = new Map(names.map((n, i) => [n, i]));
    this.skeleton = new THREE.Skeleton(bones, this.bind.map((b) => b.matrix.clone().invert()));
    this.material = cloneSurface({ wounds: true });
    this.uniforms = this.material.userData.uniforms;
    this.lods = [0, 1].map((lod) => {
      const m = new THREE.SkinnedMesh(makeGeometry(this.bind, lod), this.material);
      m.name = `skin${lod}`;
      m.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, this.height * 0.5, 0), this.height * 1.1);
      m.receiveShadow = true;
      m.castShadow = lod === 1;                              // the light mesh always casts the shadow
      this.root.add(m);
      m.bind(this.skeleton, new THREE.Matrix4());
      return m;
    });
    this.lods[1].material = SHADOW_ONLY;
    this.far = false;
    this.meshes = this.lods;
    this.woundN = 0;
  }

  // camera distance picks the mesh; shadows follow the visible one
  setDistance(dist) {
    const far = dist > 17 * this.d.s;
    if (this.far === far) return;
    this.far = far;
    this.lods[0].visible = !far; this.lods[1].material = far ? this.material : SHADOW_ONLY;
  }

  // paint a bullet wound where a hitbox was struck (point in world space)
  addWound(boneName, worldPoint, size = 0.05) {
    const i = this.boneIndex.get(boneName);
    if (i === undefined) return;
    const b = this.skeleton.bones[i];
    _v1.copy(worldPoint); b.worldToLocal(_v1).applyMatrix4(this.bind[i].matrix);
    const w = this.uniforms.uWounds.value;
    w[this.woundN % w.length].set(_v1.x, _v1.y, _v1.z, size);
    this.woundN++;
  }

  _finish() {
    const d = this.d, sw = d.s * d.w, k = d.k, hs = d.hs;
    const bel = d.belly, bx = 1 + (bel - 1) * 0.6, bz = bel;
    const hb = [
      { part: 'head', bone: this.head, half: [0.12 * hs, 0.13 * hs, 0.128 * hs], offset: [0, 0.105 * hs, -0.005 * hs] },
      { part: 'chest', bone: this.chest, half: [0.205 * sw, 0.17 * k, 0.145 * sw], offset: [0, 0.1 * k, 0] },
      { part: 'stomach', bone: this.spine, half: [0.17 * sw * bx, 0.12 * k * (1 + (bel - 1) * 0.35), 0.13 * sw * bz], offset: [0, 0.08 * k, -0.035 * d.s * (bel - 1)] },
      { part: 'stomach', bone: this.hips, half: [0.175 * sw, 0.11 * d.s, 0.13 * sw], offset: [0, -0.03 * d.s, 0] },
    ];
    for (const arm of this.arms) {
      hb.push({ part: 'arm', bone: arm.upper, half: [arm.rU * 1.3, arm.a / 2 + 0.01 * d.s, arm.rU * 1.3], offset: [0, -arm.a / 2, 0] });
      const fl = arm.b + 0.07 * d.s;
      hb.push({ part: 'arm', bone: arm.fore, half: [arm.rF * 1.4, fl / 2, arm.rF * 1.4], offset: [0, -fl / 2, 0] });
    }
    for (const leg of this.legs) {
      hb.push({ part: 'leg', bone: leg.thigh, half: [leg.rT * 1.08, leg.a / 2 + 0.01 * d.s, leg.rT * 1.08], offset: [0, -leg.a / 2, 0] });
      const sl = leg.b + d.ankle;
      hb.push({ part: 'leg', bone: leg.shin, half: [leg.rS * 1.25, sl / 2, leg.rS * 1.25 + 0.03 * d.s], offset: [0, -sl / 2, -0.025 * d.s] });
    }
    this.hitboxes = hb;
    this.meshCount = this.meshes.length;
    this.update(0, DEF_STATE);
  }

  // -------------------------------------------------------------------------------------------------------------------
  holdWeapon(gun, hold = 'rifle') {
    if (this.gun) {
      this._restoreMag();
      if (this.gun.parent) this.gun.parent.remove(this.gun);
    }
    this.gun = null; this._anchorR = this._anchorL = null; this._mag = null;
    hold = HOLD_ALIAS[hold] || hold;
    this.hold = gun ? (HOLD[hold] || hold === 'none' ? hold : 'rifle') : 'none';
    if (!gun) return;
    this.gun = gun;
    const an = gun.userData && gun.userData.anchors;
    if (this.hold === 'none') {
      // carried in the hand, arms relaxed
      const hand = this.arms[1].hand;
      hand.add(gun);
      _q1.copy(GRIP.qR).multiply(this._handFix).invert();
      gun.quaternion.copy(_q1);
      gun.position.copy(GRIP.wristR).applyQuaternion(gun.quaternion).negate();
      return;
    }
    this.mount.add(gun);
    gun.position.set(0, 0, 0); gun.quaternion.identity();
    this._anchorR = (an && an.rightHand) || this._fbR;
    this._anchorL = an ? (an.leftHand || null) : (this.hold === 'rifle' ? this._fbL : null);
    const mag = gun.userData && gun.userData.parts && gun.userData.parts.mag;
    if (mag && mag.isObject3D) {
      this._mag = mag; this._magBase.copy(mag.position);
      gun.updateWorldMatrix(true, true);
      mag.getWorldPosition(this._magHome); gun.worldToLocal(this._magHome);
    } else this._magHome.set(0, this.hold === 'pistol' ? -0.09 : -0.1, this.hold === 'pistol' ? 0.01 : -0.12);
    this.update(0, DEF_STATE);
  }

  _restoreMag() { if (this._mag) this._mag.position.copy(this._magBase); }

  attack() {
    if (this.dead) return;
    this.attackT = 0;
    this.attackSide = -this.attackSide;
    this.attackDur = this.kind === 'boss' ? 0.8 : this.kind === 'heavy' ? 0.6 : 0.45;
  }

  flinch(dirWorld) {
    if (this.dead) return;
    let x = 0, z = 1;
    if (dirWorld && dirWorld.lengthSq() > 1e-8) {
      this.root.getWorldQuaternion(_q1);
      _v1.copy(dirWorld).applyQuaternion(_q1.invert()); x = _v1.x; z = _v1.z;
      const l = Math.hypot(x, z) || 1; x /= l; z /= l;
    }
    this.flX = x; this.flZ = z; this.flinchT = 0.3;
  }

  // phys: { world, velocity, force, point, up } switches from the canned fall to a physical ragdoll
  die(dirWorld, headshot = false, phys = null) {
    if (this.dead) return;
    this.dead = true; this.deathT = 0; this.headshot = !!headshot;
    if (phys?.world) {
      this._restoreMag();
      this.ragdoll = new Ragdoll(this, phys.world, { dir: dirWorld, ...phys });
      return;
    }
    let x = 0, z = 1;
    if (dirWorld && dirWorld.lengthSq && dirWorld.lengthSq() > 1e-8) {
      this.root.getWorldQuaternion(_q1);
      _v1.copy(dirWorld).applyQuaternion(_q1.invert()); x = _v1.x; z = _v1.z;
    }
    let l = Math.hypot(x, z);
    if (l < 1e-4) { x = 0; z = 1; l = 1; }
    x /= l; z /= l;
    const a = (this.rand() - 0.5) * 0.5, c = Math.cos(a), s = Math.sin(a);
    const fx = x * c + z * s, fz = -x * s + z * c;
    this.fallDir.set(fx, 0, fz);
    this.fallAxis.set(fz, 0, -fx);                      // up × dir: tips +Y toward the fall direction
    this.deathSpin = (this.rand() - 0.5) * 0.6;
    // ground clearance of the lying body: back / front / side extents
    const d = this.d, legR = this.legs[0].rT;
    const back = d.lift, front = d.lift + 0.045 * d.s * d.belly, side = Math.max(d.lift, d.hipX + legR * 1.05);
    this._lift = (fz >= 0 ? back : front) * fz * fz + side * fx * fx;
    for (let i = 0; i < this._blend.length; i++) this._blendQ[i].copy(this._blend[i].quaternion);
    this._hipStartY = this.hips.position.y; this._hipStartZ = this.hips.position.z;
    this._restoreMag();
    if (this.gun && this.gun.parent === this.mount) { this.root.updateWorldMatrix(true, true); this.arms[1].hand.attach(this.gun); }
  }

  reset() {
    this.dead = false; this.deathT = 0; this.ragdoll = null;
    for (const w of this.uniforms.uWounds.value) w.set(0, 0, 0, 0);
    this.woundN = 0;
    this.body.position.set(0, 0, 0); this.body.quaternion.identity();
    this.phase = 0; this.spd = 0; this.recoil = 0; this.attackT = -1; this.flinchT = 0; this.crouchW = 0; this.airW = 0;
    this.reloadT = 0; this.reloadW = 0;
    for (const j of this._blend) j.quaternion.identity();
    for (const a of this.arms) a.clav.position.copy(a.clavBase);
    if (this.gun) {
      if (this.hold !== 'none') { this.mount.add(this.gun); this.gun.position.set(0, 0, 0); this.gun.quaternion.identity(); }
      this._restoreMag();
    }
    this.update(0, DEF_STATE);
  }

  getHitboxes() { return this.hitboxes; }

  setHighlight(color) {
    this.uniforms.uFlash.value = color === null || color === undefined || color === false ? 0 : 0.28;
    if (color) this.uniforms.uFlashCol.value.set(color);
  }

  dispose() {
    this.material.dispose(); this.skeleton.dispose();
    if (this.gun) { this._restoreMag(); if (this.gun.parent) this.gun.parent.remove(this.gun); this.gun = null; }
    if (this.root.parent) this.root.parent.remove(this.root);
    this.disposed = true;
  }

  // -------------------------------------------------------------------------------------------------------------------
  update(dt, st = DEF_STATE) {
    if (this.disposed) return;
    st = st || DEF_STATE;
    dt = clamp(dt || 0, 0, 0.1);
    this.time += dt;
    if (st.alive === false && !this.dead) this.die(null, false);
    this.root.updateWorldMatrix(true, false);
    this.root.getWorldQuaternion(_qRoot);
    for (let i = 0; i < this.pulse.length; i++) {
      const p = this.pulse[i];
      p.mesh.scale.copy(p.base).multiplyScalar(1 + 0.07 * Math.sin(this.time * 4.5 + i * 1.9));
    }
    if (this.jaw) this.jaw.rotation.x = -0.12 - 0.2 * (0.5 + 0.5 * Math.sin(this.time * (this.attackT >= 0 ? 14 : 2.3)));
    if (this.dead) { this.deathT += dt; if (this.ragdoll) this.ragdoll.update(dt); else this._animDeath(); return; }

    const d = this.d, zc = this.zc;
    // ---------- smoothed inputs ----------
    this.crouchW += ((st.crouch ? 1 : 0) - this.crouchW) * damp(dt, 9);
    this.airW += ((st.airborne ? 1 : 0) - this.airW) * damp(dt, 12);
    this.spd += (Math.max(0, st.speed || 0) - this.spd) * damp(dt, 8);
    let mx = st.moveX || 0, mz = st.moveZ || 0;
    const ml = Math.hypot(mx, mz);
    if (ml > 0.05) { mx /= ml; mz /= ml; } else { mx = this.dirX; mz = this.dirZ; }
    const kd = damp(dt, 10);
    this.dirX += (mx - this.dirX) * kd; this.dirZ += (mz - this.dirZ) * kd;
    let dl = Math.hypot(this.dirX, this.dirZ);
    if (dl < 1e-3) { this.dirX = 0; this.dirZ = -1; dl = 1; }
    const dx = this.dirX / dl, dz = this.dirZ / dl;
    const sN = this.spd / d.s;
    const moveW = clamp(sN / 0.8, 0, 1), runW = clamp((sN - 2.6) / 2.2, 0, 1);
    const crouchW = this.crouchW, airW = this.airW;

    // ---------- gait: foot targets in root space (stance foot moves at ground speed → no sliding) ----------
    const legLen = d.thigh + d.shin;
    const gaitF = zc ? zc.gait : 1;
    const cycleLen = legLen * (1.3 + 0.24 * Math.min(sN, 8)) * (1 - 0.3 * crouchW) * gaitF;
    if (airW < 0.5) this.phase = (this.phase + (this.spd * dt) / cycleLen) % 1;
    const sf = lerp(0.6, 0.4, runW), stride = sf * cycleLen;
    const liftH = (0.07 + 0.09 * runW) * d.s * (1 - 0.4 * crouchW) * (zc ? zc.lift : 1);
    // ---------- hips ----------
    const bob = moveW * (0.012 + 0.03 * runW) * d.s * (0.5 + 0.5 * Math.cos(this.phase * TAU * 2));
    const hunchDrop = zc ? 0.05 * d.s : 0;
    const crouchDrop = (this.isZombie ? 0.38 : 0.56) * d.s;
    const twist = -0.12 * moveW * Math.cos(TAU * this.phase) * (-dz) * (1 - airW);
    this.hips.position.set(
      Math.sin(this.phase * TAU) * 0.018 * d.s * moveW * (1 - runW) + Math.sin(this.time * 0.6) * 0.004 * d.s,
      d.hipY - 0.018 * d.s - bob - 0.035 * runW * d.s - crouchDrop * crouchW - hunchDrop - airW * 0.03 * d.s,
      0.09 * d.s * crouchW);
    this.hips.rotation.set(0, twist, 0.04 * moveW * Math.sin(TAU * this.phase) * (1 - runW));
    const armed = !!(this.gun && this.hold !== 'none');
    for (const leg of this.legs) {
      const m = leg.m, p = (this.phase + (m < 0 ? 0 : 0.5)) % 1;
      let along, lift = 0, toe = 0;
      if (p < sf) along = stride * (0.5 - p / sf);
      else {
        const t = (p - sf) / (1 - sf);
        along = stride * (-0.5 + smooth(t)); lift = Math.sin(PI * t); toe = Math.sin(PI * t) * (-0.7 + 0.9 * t);
      }
      let nz = armed && !this.isZombie ? (m < 0 ? -0.07 : 0.07) * d.s : 0;
      nz = lerp(nz, (m < 0 ? -0.15 : 0.3) * d.s, crouchW);
      const nx = m * d.footX * (1 + 0.15 * crouchW);
      let fx = nx + dx * along * moveW, fz = nz + dz * along * moveW, fy = d.ankle + lift * liftH * moveW;
      fx = lerp(fx, nx, airW);
      fy = lerp(fy, d.ankle + (m < 0 ? 0.3 : 0.17) * d.s, airW);
      fz = lerp(fz, nz + (m < 0 ? -0.12 : 0.1) * d.s, airW);
      // keep the target inside the leg's reach: lift the heel instead of dragging the planted foot
      const hjx = m * d.hipX - fx, hjz = this.hips.position.z - fz, hjy = this.hips.position.y - d.hipDrop;
      const rr = legLen * 0.985, hh = hjx * hjx + hjz * hjz;
      const minY = hjy - Math.sqrt(Math.max(rr * rr - hh, 0));
      if (fy < minY) { toe -= (minY - fy) * 6 / d.s; fy = minY; }
      leg.tx = fx; leg.ty = fy; leg.tz = fz; leg.p = p;
      leg.toe = lerp(clamp(toe, -1.1, 0.6) * moveW, -0.35, airW);
      if (crouchW > 0.01 && m > 0) leg.toe = lerp(leg.toe, -0.6, crouchW * (1 - moveW)); // back foot on its toes
    }
    const g = this._g || (this._g = {});
    g.moveW = moveW; g.runW = runW; g.dx = dx; g.dz = dz; g.twist = twist;
    g.side = -0.1 * dx * moveW;
    g.lean = (0.08 + 0.14 * runW) * moveW * Math.max(0, -dz) - 0.05 * moveW * Math.max(0, dz) + 0.45 * crouchW + 0.08 * airW;

    // ---------- flinch / attack ----------
    let fl = 0;
    if (this.flinchT > 0) { this.flinchT = Math.max(0, this.flinchT - dt); fl = Math.sin(PI * (1 - this.flinchT / 0.3)); }
    g.flx = this.flX * fl * 0.2; g.flz = this.flZ * fl * 0.2;
    g.atk = -1;
    if (this.attackT >= 0) {
      this.attackT += dt;
      const a = this.attackT / this.attackDur;
      if (a >= 1) this.attackT = -1; else g.atk = a;
    }
    const pitch = clamp(st.pitch || 0, -1.45, 1.45);
    if (this.isZombie) this._upperZombie(dt, st, g, pitch);
    else this._upperSoldier(dt, st, g, pitch);

    // ---------- legs IK ----------
    for (const leg of this.legs) {
      _T.set(leg.tx, leg.ty, leg.tz); this.root.localToWorld(_T);
      const kneel = leg.m > 0 ? crouchW : 0;
      _pole.set(leg.m * 0.12, -0.55 * kneel, -1).applyQuaternion(_qRoot).normalize();
      _qE.copy(_qRoot).multiply(_q1.setFromEuler(_e1.set(leg.toe, leg.m * 0.06, 0)));
      solveIK(leg.thigh, leg.shin, leg.foot, leg.a, leg.b, _T, _pole, -1, _qE);
    }
  }

  // Attack keyframes: writes [yaw, roll, x, y, z, lean, w] into _atk for phase a (0..1)
  _attackCurve(a, W, S) {
    let u, from, to;
    if (a < 0.32) { u = smooth(a / 0.32); from = null; to = W; }
    else if (a < 0.6) { u = smooth((a - 0.32) / 0.28); from = W; to = S; }
    else { u = smooth((a - 0.6) / 0.4); from = S; to = null; }
    for (let i = 0; i < 6; i++) _atk[i] = lerp(from ? from[i] : 0, to ? to[i] : 0, u);
    _atk[6] = a < 0.6 ? 1 : 1 - u;
  }

  _relaxArm(arm, g, ux0 = 0, fx0 = 0) {
    const m = arm.m, sw = Math.cos(TAU * this.phase) * m * (-g.dz >= 0 ? 1 : -1);
    arm.clav.position.copy(arm.clavBase);
    arm.upper.rotation.set(sw * lerp(0.32, 0.75, g.runW) * g.moveW + 0.06 + this.airW * 0.5 + ux0 + 0.025 * Math.sin(this.time * 1.7),
      0, m * (0.12 + this.airW * 0.35 + 0.05 * this.crouchW));
    arm.fore.rotation.set(0.18 + g.runW * 1.1 + g.moveW * 0.15 + this.airW * 0.3 + fx0, 0, 0);
    arm.hand.rotation.set(this.isZombie ? 0.15 : -PI / 2 + 0.12, 0, 0);
  }

  _reachArm(arm, target) {
    arm.clav.position.copy(arm.clavBase);
    _v5.copy(arm.clavBase).applyMatrix4(this.chest.matrixWorld);
    const dist = _v5.distanceTo(target), reach = (arm.a + arm.b) * 0.96;
    if (dist > reach) {
      const ex = Math.min(dist - reach, 0.07 * this.d.s);
      _v5.copy(target); this.chest.worldToLocal(_v5).sub(arm.clavBase).normalize();
      arm.clav.position.addScaledVector(_v5, ex);
    }
  }

  _upperSoldier(dt, st, g, pitch) {
    const d = this.d;
    const holdName = this.gun ? this.hold : 'none';
    const H = HOLD[holdName] || null;
    if (st.firing) this.recoil = 1;
    this.recoil = Math.max(0, this.recoil - dt * 9);
    const rk = this.recoil * this.recoil;
    const reloading = !!(st.reloading && H && H.twoHand);
    this.reloadT = reloading ? this.reloadT + dt : 0;
    this.reloadW += ((reloading ? 1 : 0) - this.reloadW) * damp(dt, 8);
    const rw = this.reloadW;
    const bladeT = H ? H.blade * (1 - 0.5 * rw) : 0;
    this.blade += (bladeT - this.blade) * damp(dt, 6);
    // attack: knife slash / weapon bash
    for (let i = 0; i < 7; i++) _atk[i] = 0;
    if (g.atk >= 0) this._attackCurve(g.atk, SLASH_W, SLASH_S);
    const aYaw = _atk[0], aRoll = _atk[1], aX = _atk[2], aY = _atk[3], aZ = _atk[4], aLean = _atk[5];
    const breath = Math.sin(this.time * 1.7) * 0.014;
    const lean = g.lean;
    this.spine.rotation.set(-lean * 0.5 + pitch * 0.22 + g.flz * 0.6, -g.twist * 0.5 + this.blade * 0.45 + aYaw * 0.25, g.side - g.flx * 0.6);
    this.chest.rotation.set(-lean * 0.5 + pitch * 0.22 + breath + rk * 0.04 + g.flz * 0.4 - aLean, -g.twist * 0.4 + this.blade * 0.55 + aYaw * 0.3, -g.flx * 0.4);
    this.neck.rotation.set(lean * 0.5 + pitch * 0.26 - rk * 0.02, -this.blade * 0.5 - aYaw * 0.3, 0);
    const cheek = H && H.cheek ? 1 - rw : 0;
    this.head.rotation.set(lean * 0.5 + pitch * 0.3 + 0.12 * rw - g.flz * 0.5 - 0.12 * cheek, -this.blade * 0.5 - aYaw * 0.25, g.flx * 0.3 - 0.12 * cheek);

    if (!H) {
      const L = this.arms[0], R = this.arms[1];
      this._relaxArm(L, g);
      this._relaxArm(R, g);
      if (_atk[6] > 0) { // unarmed / carried: right-arm swing
        const w = _atk[6];
        R.upper.rotation.x = lerp(R.upper.rotation.x, 1.2 + aYaw * 0.6, w);
        R.upper.rotation.z = lerp(R.upper.rotation.z, 0.2 + aYaw * 0.6, w);
        R.fore.rotation.x = lerp(R.fore.rotation.x, 0.5 - aYaw * 0.4, w);
      }
      return;
    }
    // ---------- weapon mount (aim frame = root yaw · pitch) ----------
    const aimPitch = pitch * H.pitchF + rk * 0.08 - 0.25 * rw + (holdName === 'melee' ? -0.2 : 0);
    _qAim.copy(_qRoot).multiply(_q1.setFromEuler(_e1.set(aimPitch, aYaw, aRoll - 0.4 * rw, 'YXZ')));
    this.chest.getWorldQuaternion(_q2);
    _v1.set(0, d.shoulderY * 0.92, 0); this.chest.localToWorld(_v1);
    _v2.set(H.off[0] + aX - 0.02 * rw, H.off[1] + aY + 0.02 * rw, H.off[2] + aZ + rk * 0.035 + 0.07 * rw).applyQuaternion(_qAim);
    _v1.add(_v2);
    this.mount.position.copy(this.chest.worldToLocal(_v1));
    this.mount.quaternion.copy(_q2.invert()).multiply(_qAim);
    _qPole.copy(_qRoot).multiply(_q1.setFromEuler(_e1.set(pitch * 0.5, 0, 0)));

    // ---------- right arm → grip ----------
    const R = this.arms[1], L = this.arms[0];
    this._anchorR.getWorldPosition(_T); this._anchorR.getWorldQuaternion(_qA);
    _v3.copy(GRIP.wristR).applyQuaternion(_qA); _T.add(_v3);
    _qE.copy(_qA).multiply(GRIP.qR).multiply(this._handFix);
    _pole.set(H.poleR[0], H.poleR[1], H.poleR[2]).applyQuaternion(_qPole).normalize();
    this._reachArm(R, _T);
    solveIK(R.upper, R.fore, R.hand, R.a, R.b, _T, _pole, 1, _qE);

    // ---------- left arm → handguard / support / reload ----------
    let leftIK = false;
    if (H.twoHand && this._anchorL) {
      this._anchorL.getWorldPosition(_T); this._anchorL.getWorldQuaternion(_qA);
      const pistol = holdName === 'pistol';
      _v3.copy(pistol ? GRIP.wristLp : GRIP.wristL).applyQuaternion(_qA); _T.add(_v3);
      _qE.copy(_qA).multiply(pistol ? GRIP.qLp : GRIP.qL).multiply(this._handFix);
      leftIK = true;
    } else if (holdName === 'pistol') {
      this._anchorR.getWorldPosition(_T); this._anchorR.getWorldQuaternion(_qA);
      _v3.copy(GRIP.wristLp).applyQuaternion(_qA); _T.add(_v3);
      _qE.copy(_qA).multiply(GRIP.qLp).multiply(this._handFix);
      leftIK = true;
    }
    if (leftIK && (rw > 0.01 || this._mag)) this._reloadLeft(rw);
    if (leftIK) {
      _pole.set(H.poleL[0], H.poleL[1], H.poleL[2]).applyQuaternion(_qPole).normalize();
      this._reachArm(L, _T);
      solveIK(L.upper, L.fore, L.hand, L.a, L.b, _T, _pole, 1, _qE);
    } else {
      this._relaxArm(L, g, holdName === 'melee' ? 0.35 : 0.1, holdName === 'melee' ? 1.1 : 0.2);
    }
  }

  // Blends the left-hand target (_T, world) toward the reload path and moves the gun's mag with the hand.
  _reloadLeft(rw) {
    if (rw <= 0.01) { this._restoreMag(); return; }
    const RL = 1.9, u = (this.reloadT % RL) / RL;
    const mount = this.mount, home = this._magHome;
    _v1.copy(_T); mount.worldToLocal(_v1);                                     // H0: handguard (mount local)
    _v2.copy(home).add(_v4.set(-0.07, -0.05, 0.03));                          // H1: on the magazine
    _v3.copy(home).add(_v4.set(-0.12, -0.27, 0.15));                          // H2: down at the vest pouches
    let magT = 0;
    if (u < 0.15) _v4.lerpVectors(_v1, _v2, smooth(u / 0.15));
    else if (u < 0.4) { magT = smooth((u - 0.15) / 0.25); _v4.lerpVectors(_v2, _v3, magT); }
    else if (u < 0.55) { magT = 1; _v4.copy(_v3); }
    else if (u < 0.8) { magT = 1 - smooth((u - 0.55) / 0.25); _v4.lerpVectors(_v2, _v3, magT); }
    else _v4.lerpVectors(_v2, _v1, smooth((u - 0.8) / 0.2));
    if (this._mag) {
      if (this._mag.parent === this.gun && magT > 0) this._mag.position.copy(this._magBase).addScaledVector(_v5.subVectors(_v3, _v2), magT * rw);
      else this._restoreMag();
    }
    mount.localToWorld(_v4);
    _T.lerp(_v4, rw);
    // hand palm up-ish while handling the mag
    _q1.setFromEuler(_e1.set(0, 0, 0.6 * rw));
    _qE.multiply(_q1);
  }

  _upperZombie(dt, st, g, pitch) {
    const zc = this.zc, h = zc.hunch, d = this.d;
    for (let i = 0; i < 7; i++) _atk[i] = 0;
    const lurch = Math.sin(TAU * this.phase) * 0.07 * g.moveW + Math.sin(this.time * 0.9 + this.seed) * 0.04;
    const breath = Math.sin(this.time * (1.3 + g.runW)) * 0.025;
    // attack: claw swipe with alternating arm
    const side = this.attackSide;
    let atkW = 0, twistA = 0, leanA = 0;
    if (g.atk >= 0) {
      this._attackCurve(g.atk, CLAW_W, CLAW_S);
      atkW = _atk[6]; twistA = _atk[0] * side; leanA = _atk[5];
    }
    const lean = g.lean + h * 0.15 * g.runW * (zc.pose === 'trail' ? 2 : 1);
    this.spine.rotation.set(-h * 0.5 - lean * 0.5 + pitch * 0.1 + g.flz * 0.7, -g.twist * 0.5 + twistA * 0.4, lurch + g.side - g.flx * 0.7);
    this.chest.rotation.set(-h * 0.5 - lean * 0.5 + breath + pitch * 0.1 + g.flz * 0.5 - leanA, twistA * 0.6, lurch * 0.5 - g.flx * 0.4);
    this.neck.rotation.set(h * 0.55 + lean * 0.4 + pitch * 0.3, -twistA * 0.3, -lurch * 0.6);
    this.head.rotation.set(h * 0.35 + lean * 0.4 + pitch * 0.35 - g.flz * 0.6 + 0.03 * Math.sin(this.time * 7.3) * (1 - g.moveW),
      Math.sin(this.time * 0.7 + this.seed) * 0.15 - twistA * 0.3, this.headTilt + Math.sin(this.time * 1.1) * 0.06);
    // arms (FK)
    for (const arm of this.arms) {
      const m = arm.m;
      const sw = Math.cos(TAU * this.phase) * m * (-g.dz >= 0 ? 1 : -1) * g.moveW;
      const t = this.time * 1.3 + m * 1.7 + this.seed;
      let ux, uz, fx;
      switch (zc.pose) {
        case 'reach': {
          const hi = arm.m === this.armAsym ? 1 : 0.75;
          ux = (1.25 + 0.1 * Math.sin(t)) * hi + 0.12 * sw - 0.3 * g.runW + h * 0.5; uz = m * (0.1 + 0.05 * Math.sin(t * 0.7)); fx = 0.25 + 0.12 * Math.sin(t * 1.3);
          break;
        }
        case 'trail':
          ux = lerp(0.25 + 0.5 * sw, -0.85 + 0.15 * sw, g.runW) + h * 0.4; uz = m * lerp(0.2, 0.3, g.runW); fx = lerp(0.45, 0.25, g.runW) + 0.1 * Math.sin(t);
          break;
        case 'claw':
          ux = 0.55 + 0.35 * sw + 0.08 * Math.sin(t) + h * 0.4; uz = m * 0.28; fx = 0.9 + 0.15 * Math.sin(t * 1.2);
          break;
        case 'brute':
          ux = 0.15 + 0.4 * sw + h * 0.5; uz = m * 0.32; fx = 0.45 + 0.1 * Math.sin(t);
          break;
        case 'boss':
          if (m > 0) { ux = 0.1 + 0.2 * sw + h * 0.55; uz = 0.3; fx = 0.25; }
          else { ux = 0.45 + 0.35 * sw + h * 0.5; uz = -0.25; fx = 0.7 + 0.1 * Math.sin(t); }
          break;
        default: // hang
          ux = 0.12 + 0.35 * sw + 0.04 * Math.sin(t) + h * 0.45; uz = m * 0.35; fx = 0.35 + 0.2 * g.moveW;
      }
      ux += this.airW * 0.6; uz += m * this.airW * 0.3;
      if (atkW > 0 && m === side) {
        ux = lerp(ux, _atk[2], atkW); uz = lerp(uz, m * _atk[3], atkW); fx = lerp(fx, _atk[4], atkW);
      } else if (atkW > 0) {
        ux = lerp(ux, 0.6, atkW * 0.5);
      }
      arm.clav.position.copy(arm.clavBase);
      arm.clav.position.y += 0.01 * d.s * Math.sin(this.time * 1.3);
      arm.upper.rotation.set(ux, 0, uz);
      arm.fore.rotation.set(fx, 0, 0);
      arm.hand.rotation.set(0.2 + 0.15 * Math.sin(t * 1.7) + (atkW > 0 && m === side ? 0.4 * atkW : 0), 0, 0);
    }
  }

  _animDeath() {
    const d = this.d, dur = this.kind === 'boss' ? 1.4 : 1.0;
    const t = Math.min(this.deathT / dur, 1);
    const fallMax = PI / 2 - 0.035;
    const th = t < 0.82 ? Math.pow(t / 0.82, 2.1) * fallMax : fallMax - Math.sin(((t - 0.82) / 0.18) * PI) * 0.07;
    const lie = th / fallMax;
    this.body.quaternion.setFromAxisAngle(this.fallAxis, th);
    _q1.setFromAxisAngle(_v1.set(0, 1, 0), this.deathSpin * lie);
    this.body.quaternion.premultiply(_q1);
    this.body.position.set(0, this._lift * smooth(clamp(lie * 1.15, 0, 1)), 0);
    const bk = smooth(clamp(t / 0.45, 0, 1));
    this.hips.position.set(0, lerp(this._hipStartY, d.hipY - d.s * 0.16, bk), lerp(this._hipStartZ, 0, bk));
    const w = smooth(clamp(t / 0.4, 0, 1));
    const fz = this.fallDir.z, fx = this.fallDir.x, hsK = this.headshot ? 1 : 0;
    this._dw = w;
    const set = this._dsetB || (this._dsetB = this._dset.bind(this));
    const afz = Math.abs(fz), afx = Math.abs(fx), early = 1 - lie;
    set(0, 0.12 * fz * early - 0.1 * early, this.deathSpin * 0.3, 0.1 * fx * lie);
    set(1, 0.1 * fz * early, this.deathSpin * 0.4, 0.06 * fx * lie);
    set(2, 0.45 * hsK * early - 0.12 * fz * lie, 0, -0.25 * fx);
    set(3, 0.5 * hsK * early - 0.1 * fz * lie, this.deathSpin, (0.35 + 0.2 * this.headTilt) * (fx >= 0 ? 1 : -1) * (0.4 + 0.6 * afz));
    let i = 4;
    for (const arm of this.arms) {
      const m = arm.m, bottom = m * fx > 0;
      arm.clav.position.copy(arm.clavBase);
      const uxFB = -0.25 * fz * lie + 0.5 * early, uzFB = m * (0.3 + 0.9 * lie);
      const uxS = bottom ? 1.3 * lie + 0.4 * early : 0.4, uzS = bottom ? -m * 0.3 * lie : m * 0.1 + fx * 0.6 * lie;
      set(i++, uxFB * afz + uxS * afx, 0, (bottom ? uzFB * afz * afz : uzFB * afz) + uzS * afx);
      set(i++, 0.35 + 0.25 * early, 0, 0);
      set(i++, this.isZombie ? 0.3 : -PI / 2 + 0.4, 0, 0);
    }
    for (const leg of this.legs) {
      const m = leg.m, buck = bk * early;
      set(i++, 0.15 + 0.5 * buck + lie * (0.22 * fz + (m > 0 ? 0.1 : -0.05)), 0, m * 0.08 - fx * 0.1 * lie);
      set(i++, -0.2 - 0.85 * buck - lie * (fz < 0 ? 0.45 * afz : 0.15) - (m > 0 ? 0.12 : 0), 0, 0);
      set(i++, 0.35, 0, 0);
    }
  }
}

CharacterModel.prototype._dset = function (i, x, y, z) {
  _q1.setFromEuler(_e1.set(x, y, z));
  this._blend[i].quaternion.copy(this._blendQ[i]).slerp(_q1, this._dw);
};

const SLASH_W = [0.8, -0.5, 0.1, 0.12, 0.08, -0.05];
const SLASH_S = [-0.9, 0.5, -0.22, -0.12, -0.18, 0.15];
// zombie claw: [twist, -, upperX, upperZ(abduct), foreX, lean]
const CLAW_W = [-0.4, 0, 2.7, 0.5, 1.4, -0.08];
const CLAW_S = [0.5, 0, 0.55, -0.35, 0.15, 0.3];

// =====================================================================================================================
// Public API
// =====================================================================================================================
export function createSoldier({ team = 'red', variant = 0 } = {}) {
  team = team === 'blue' ? 'blue' : 'red';
  variant = (((variant | 0) % 4) + 4) % 4;
  const c = new CharacterModel({ kind: 'soldier', isZombie: false, dims: makeDims(1.8), seed: variant * 7 + (team === 'blue' ? 3 : 1), team, variant });
  for (const arm of c.arms) { arm.rU = 0.056; arm.rF = 0.048; }
  for (const leg of c.legs) { leg.rT = 0.09; leg.rS = 0.066; }
  c._skin((bind, lod) => soldierGeometry(bind, team, variant, lod));
  c._finish();
  return c;
}

export function createZombie({ kind = 'normal', seed } = {}) {
  if (!ZK[kind]) kind = 'normal';
  const zc = ZK[kind];
  seed = seed === undefined || seed === null ? (Math.random() * 1e9) | 0 : seed | 0;
  const c = new CharacterModel({ kind, isZombie: true, dims: makeDims(zc.H, zc), seed, zc });
  c._skin((bind, lod) => creatureGeometry(c, bind, kind, seed, lod));
  c._finish();
  return c;
}

export const ZOMBIE_KINDS = Object.keys(ZK);
