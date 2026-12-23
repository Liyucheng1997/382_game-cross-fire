// Verlet ragdoll for the character rig: 15 particles, distance constraints with bend limits, collision against the map's
// boxes and floors. Each frame the solved points are turned back into joint rotations, so the skinned mesh follows.
import * as THREE from 'three';

const PEL = 0, NECK = 1, HEAD = 2, SHL = 3, SHR = 4, ELL = 5, ELR = 6, HAL = 7, HAR = 8, HIL = 9, HIR = 10, KNL = 11, KNR = 12, ANL = 13, ANR = 14, N = 15;
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _t = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const qHip = new THREE.Quaternion(), qChest = new THREE.Quaternion(), qSpine = new THREE.Quaternion(), qHead = new THREE.Quaternion(), qNeck = new THREE.Quaternion(), qUp = new THREE.Quaternion(), qLo = new THREE.Quaternion();
const torsoZ = new THREE.Vector3();

export class Ragdoll {
  constructor(char, world, { velocity = null, dir = null, force = 4, point = null, up = 0 } = {}) {
    this.c = char; this.world = world;
    this.s = char.d.s;
    this.time = 0; this.asleep = false; this.acc = 0;
    const j = char.joints, s = this.s;
    char.root.updateMatrixWorld(true);
    const at = (o, out) => o.getWorldPosition(out);
    this.p = Array.from({ length: N }, () => new THREE.Vector3());
    at(j.hips, this.p[PEL]); at(j.neck, this.p[NECK]);
    this.p[HEAD].set(0, 0.16 * char.d.hs, 0); j.head.localToWorld(this.p[HEAD]);
    at(j.upperArm_L, this.p[SHL]); at(j.upperArm_R, this.p[SHR]); at(j.forearm_L, this.p[ELL]); at(j.forearm_R, this.p[ELR]);
    at(j.hand_L, this.p[HAL]); at(j.hand_R, this.p[HAR]); at(j.thigh_L, this.p[HIL]); at(j.thigh_R, this.p[HIR]);
    at(j.shin_L, this.p[KNL]); at(j.shin_R, this.p[KNR]); at(j.foot_L, this.p[ANL]); at(j.foot_R, this.p[ANR]);
    this.r = [0.12, 0.1, 0.115, 0.075, 0.075, 0.05, 0.05, 0.045, 0.045, 0.1, 0.1, 0.065, 0.065, 0.07, 0.07].map((v) => v * s * Math.sqrt(char.d.w));
    // initial velocities: body motion plus the hit, strongest near the impact point
    const dt = 1 / 60;
    this.o = this.p.map((p) => {
      const v = new THREE.Vector3();
      if (velocity) v.copy(velocity);
      if (dir) {
        const near = point ? Math.exp(-p.distanceToSquared(point) / (0.3 * s * s)) : 0.6;
        v.addScaledVector(dir, force * (0.32 + near));
        v.y += up;
      }
      v.x += (Math.random() - 0.5) * 0.5; v.z += (Math.random() - 0.5) * 0.5;
      return p.clone().addScaledVector(v, -dt);
    });
    this.links = [];
    const link = (a, b, k = 1) => this.links.push([a, b, this.p[a].distanceTo(this.p[b]), k, 0]);
    const torso = [PEL, NECK, SHL, SHR, HIL, HIR];
    for (let i = 0; i < torso.length; i++) for (let k = i + 1; k < torso.length; k++) link(torso[i], torso[k], 0.9);
    const bone = (a, b, L) => this.links.push([a, b, L, 1, 0]);
    char.arms.forEach((arm, i) => { bone(SHL + i, ELL + i, arm.a); bone(ELL + i, HAL + i, arm.b); });
    char.legs.forEach((leg, i) => { bone(HIL + i, KNL + i, leg.a); bone(KNL + i, ANL + i, leg.b); });
    link(NECK, HEAD); link(HEAD, SHL, 0.25); link(HEAD, SHR, 0.25);
    // minimum distances keep joints from folding through themselves
    const min = (a, b, L) => this.links.push([a, b, L, 0.5, 1]);
    char.arms.forEach((arm, i) => { min(SHL + i, HAL + i, (arm.a + arm.b) * 0.36); min(HAL + i, PEL, 0.2 * s); min(ELL + i, PEL, 0.24 * s); });
    char.legs.forEach((leg, i) => { min(HIL + i, ANL + i, (leg.a + leg.b) * 0.5); min(KNL + i, NECK, 0.42 * s); });
    min(KNL, KNR, 0.13 * s); min(ANL, ANR, 0.12 * s); min(ELL, ELR, 0.26 * s);
    this.list = [];
  }

  kick(point, dir, force) {
    this.asleep = false; this.time = Math.min(this.time, 3);
    for (let i = 0; i < N; i++) this.o[i].addScaledVector(dir, -force / 60 * Math.exp(-this.p[i].distanceToSquared(point) / 0.12));
  }

  step(h) {
    const g = -17 * h * h;
    for (let i = 0; i < N; i++) {
      const p = this.p[i], o = this.o[i];
      _a.subVectors(p, o).multiplyScalar(0.992);
      const l = _a.length(); if (l > 0.35) _a.multiplyScalar(0.35 / l);
      o.copy(p); p.add(_a); p.y += g;
    }
    for (let it = 0; it < 7; it++) {
      for (const [a, b, L, k, isMin] of this.links) {
        const A = this.p[a], B = this.p[b];
        _a.subVectors(B, A);
        const d = _a.length() || 1e-5;
        if (isMin && d > L) continue;
        _a.multiplyScalar((d - L) / d * 0.5 * k);
        A.add(_a); B.sub(_a);
      }
      if (it % 2 === 0) this.collide();
    }
    this.collide();
  }

  collide() {
    const w = this.world;
    for (let i = 0; i < N; i++) {
      const p = this.p[i], r = this.r[i], o = this.o[i];
      const list = w.query(p.x - r, p.z - r, p.x + r, p.z + r, this.list);
      for (const c of list) {
        if (c.ramp) {
          if (p.x < c.min[0] || p.x > c.max[0] || p.z < c.min[2] || p.z > c.max[2]) continue;
          const top = w.constructor.rampHeight(c, p.x, p.z);
          if (p.y < top + r && p.y > c.min[1] - 0.3) { p.y = top + r; this.rub(p, o); }
          continue;
        }
        const cx = Math.max(c.min[0], Math.min(c.max[0], p.x)), cy = Math.max(c.min[1], Math.min(c.max[1], p.y)), cz = Math.max(c.min[2], Math.min(c.max[2], p.z));
        let dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r * r) continue;
        if (d2 > 1e-9) {
          const d = Math.sqrt(d2), k = (r - d) / d;
          p.x += dx * k; p.y += dy * k; p.z += dz * k;
        } else {
          // centre inside the box: leave through the nearest face, preferring up
          const e = [[c.max[1] - p.y, 1, 1], [p.x - c.min[0], 0, -1], [c.max[0] - p.x, 0, 1], [p.z - c.min[2], 2, -1], [c.max[2] - p.z, 2, 1]];
          let best = e[0]; for (const q of e) if (q[0] < best[0] * (best[1] === 1 ? 0.6 : 1)) best = q;
          const push = (best[0] + r) * best[2];
          if (best[1] === 0) p.x += push; else if (best[1] === 1) p.y += push; else p.z += push;
        }
        this.rub(p, o);
      }
    }
  }
  rub(p, o) { o.x += (p.x - o.x) * 0.22; o.z += (p.z - o.z) * 0.22; o.y += (p.y - o.y) * 0.3; }

  update(dt) {
    if (this.asleep) return;
    this.time += dt; this.acc = Math.min(this.acc + dt, 0.06);
    const h = 1 / 60;
    while (this.acc >= h) { this.step(h); this.acc -= h; }
    let motion = 0;
    for (let i = 0; i < N; i++) motion = Math.max(motion, this.p[i].distanceToSquared(this.o[i]));
    if (this.time > 1.6 && motion < 2.5e-6 || this.time > 9) this.asleep = true;
    this.pose();
  }

  basis(x, y, out) {               // x is approximate, y is exact
    _y.copy(y).normalize(); _z.crossVectors(x, _y).normalize(); _x.crossVectors(_y, _z);
    return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
  }
  local(joint, parentQ, worldQ) { joint.quaternion.copy(_qi.copy(parentQ).invert()).multiply(worldQ); }

  pose() {
    const c = this.c, j = c.joints, p = this.p;
    c.body.position.set(0, 0, 0); c.body.quaternion.identity();
    c.root.updateMatrixWorld(true);
    c.root.getWorldQuaternion(_q);
    // torso
    _a.addVectors(p[HIL], p[HIR]).multiplyScalar(0.5);
    _t.subVectors(p[NECK], _a);
    this.basis(_b.subVectors(p[HIR], p[HIL]), _t, qHip);
    this.basis(_b.subVectors(p[SHR], p[SHL]), _t, qChest);
    qSpine.slerpQuaternions(qHip, qChest, 0.5);
    _b.copy(_a).add(_t.set(0, c.d.hipDrop, 0).applyQuaternion(qHip));
    c.root.worldToLocal(_b); c.hips.position.copy(_b);
    this.local(c.hips, _q, qHip); this.local(c.spine, qHip, qSpine); this.local(c.chest, qSpine, qChest);
    _x.set(1, 0, 0).applyQuaternion(qChest);
    this.basis(_b.copy(_x), _t.subVectors(p[HEAD], p[NECK]), qHead);
    qNeck.slerpQuaternions(qChest, qHead, 0.5);
    this.local(c.neck, qChest, qNeck); this.local(c.head, qNeck, qHead);
    // limbs
    c.arms.forEach((arm, i) => {
      arm.clav.position.copy(arm.clavBase); torsoZ.set(0, 0, 1).applyQuaternion(qChest);
      this.limb(p[SHL + i], p[ELL + i], p[HAL + i], arm.upper, arm.fore, qChest, -1);
    });
    c.legs.forEach((leg, i) => {
      torsoZ.set(0, 0, 1).applyQuaternion(qHip);
      this.limb(p[HIL + i], p[KNL + i], p[ANL + i], leg.thigh, leg.shin, qHip, 1);
      leg.foot.rotation.set(-0.35, 0, 0);
    });
    void j;
  }
  limb(A, B, C, upper, lower, parentQ, sign) {
    _a.subVectors(B, A).normalize(); _b.subVectors(C, B).normalize();
    // the hinge plane comes from the bend; nearly straight limbs fall back to the torso's facing
    _t.copy(_b).addScaledVector(_a, -_b.dot(_a)).multiplyScalar(sign).addScaledVector(torsoZ, 0.25);
    const seg = (dir, out) => { _y.copy(dir).negate(); _z.copy(_t).addScaledVector(_y, -_t.dot(_y)).normalize(); _x.crossVectors(_y, _z); return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z)); };
    seg(_a, qUp); seg(_b, qLo);
    this.local(upper, parentQ, qUp); this.local(lower, qUp, qLo);
  }
}
