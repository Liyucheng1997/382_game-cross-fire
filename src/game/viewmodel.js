// First-person weapon view: a separate scene drawn over the world.
// Motion is layered: a blended base pose (hip / aim / sprint / wall / inspect), springs for recoil, sway and landing,
// and key-framed actions (reloads, bolt, pump, melee, grenades) that also drive the gun's moving parts and the left hand.
import * as THREE from 'three';
import { buildGun } from '../models/guns.js';
import { ViewArms, buildZombieClaws } from '../models/viewarms.js';
import * as T from '../gfx/textures.js';
import { GI, sampleGI } from '../gfx/gi.js';
import { Audio } from '../audio/index.js';

const { lerp, clamp } = THREE.MathUtils;
const ease = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const bump = (x, a, b) => (x < a || x > b ? 0 : Math.sin(((x - a) / (b - a)) * Math.PI));
// piecewise smooth curve through [time, value] pairs
function keys(u, k) {
  if (u <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++) if (u <= k[i][0]) return lerp(k[i - 1][1], k[i][1], ease((u - k[i - 1][0]) / (k[i][0] - k[i - 1][0])));
  return k[k.length - 1][1];
}

// base poses per category: hip position/rotation, recoil kick (back, pitch, yaw, roll) and handling weight
const HOLD = {
  rifle: { pos: [0.125, -0.178, -0.385], rot: [0.015, 0.045, 0.05], kick: [0.03, 0.045, 0.012, 0.03], weight: 1 },
  smg: { pos: [0.12, -0.168, -0.36], rot: [0.015, 0.05, 0.05], kick: [0.02, 0.028, 0.012, 0.024], weight: 0.8 },
  sniper: { pos: [0.128, -0.182, -0.38], rot: [0.015, 0.04, 0.045], kick: [0.075, 0.13, 0.02, 0.05], weight: 1.35 },
  shotgun: { pos: [0.125, -0.175, -0.385], rot: [0.015, 0.045, 0.05], kick: [0.07, 0.13, 0.025, 0.06], weight: 1.1 },
  mg: { pos: [0.135, -0.198, -0.4], rot: [0.015, 0.045, 0.05], kick: [0.026, 0.03, 0.018, 0.035], weight: 1.6 },
  pistol: { pos: [0.085, -0.122, -0.4], rot: [0.02, 0.03, 0.02], kick: [0.028, 0.12, 0.015, 0.03], weight: 0.6 },
  melee: { pos: [0.14, -0.13, -0.29], rot: [0.42, 0.3, 0.28], kick: [0, 0, 0, 0], weight: 0.7 },
  grenade: { pos: [0.13, -0.13, -0.31], rot: [0.2, 0.2, 0], kick: [0, 0, 0, 0], weight: 0.6 },
};
const EYE_BEHIND_GRIP = 0.185, PISTOL_RELIEF = 0.36;   // metres: cheek-weld position for long guns, arm's length for pistols

class Spring {
  constructor(stiffness, damping) { this.k = stiffness; this.d = damping; this.x = new THREE.Vector3(); this.v = new THREE.Vector3(); this.to = new THREE.Vector3(); }
  step(dt) {
    let left = dt;
    while (left > 0) {
      const h = Math.min(left, 0.008);
      this.v.x += ((this.to.x - this.x.x) * this.k - this.v.x * this.d) * h;
      this.v.y += ((this.to.y - this.x.y) * this.k - this.v.y * this.d) * h;
      this.v.z += ((this.to.z - this.x.z) * this.k - this.v.z * this.d) * h;
      this.x.addScaledVector(this.v, h);
      left -= h;
    }
  }
}

const _v = new THREE.Vector3(), _q = new THREE.Quaternion();

export class ViewModel {
  constructor(renderer, mainScene) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.01, 10);
    this.root = new THREE.Group();
    this.scene.add(this.root, this.camera);
    this.hemi = new THREE.HemisphereLight(0xdde6ff, 0x5a4a3a, 1.2);
    this.sun = new THREE.DirectionalLight(0xffffff, 2.2);
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.flash = new THREE.PointLight(0xffb060, 0, 2.4, 1.6);
    this.scene.add(this.flash);
    this.mainScene = mainScene;
    this.cache = new Map();
    this.cur = null; this.arms = null; this.style = 'red';
    this.t = 0;
    this.kickP = new Spring(210, 17); this.kickR = new Spring(170, 13);
    this.sway = new Spring(120, 15); this.body = new Spring(95, 12);
    this.ads = 0; this.sprint = 0; this.wall = 0; this.drawT = 0; this.slideW = 0; this.pulse = 0; this.heat = 0;
    this.anim = null; this.inspectT = -1;
    this.zclaws = null; this.clawSide = 1;
    this.visible = true;
    this.onMagDrop = null;             // (magObject, worldMatrix) => void
    this.lit = { sun: 1, sky: 1 };
    // muzzle flash: two crossed streaks and a star facing the shooter
    const fm = new THREE.MeshBasicMaterial({ map: T.muzzleFlash(), color: 0xffc890, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
    fm.color.multiplyScalar(5);
    this.fx = new THREE.Group(); this.fx.visible = false;
    const star = new THREE.Mesh(new THREE.PlaneGeometry(0.17, 0.17), fm);
    const long = new THREE.PlaneGeometry(0.075, 0.24).rotateX(-Math.PI / 2).translate(0, 0, -0.09);
    const a = new THREE.Mesh(long, fm), b = new THREE.Mesh(long, fm); b.rotation.z = Math.PI / 2;
    this.fx.add(star, a, b);
    this.root.add(this.fx);
    this.fxT = 0;
  }

  syncLighting(env) {
    this.scene.environment = this.mainScene.environment;
    this.baseEnv = (this.mainScene.environmentIntensity ?? 1) * 1.35;
    if (env) {
      this.hemi.color.copy(env.hemi.color); this.hemi.groundColor.copy(env.hemi.groundColor);
      this.baseHemi = env.hemi.intensity * 1.05 + 0.18;
      this.sun.color.copy(env.sun.color);
      this.baseSun = Math.max(0.35, env.sun.intensity * 0.85);
      this.sunDir = env.sun.position.clone().normalize();
    }
  }

  resize() { this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix(); }

  setStyle(style) {
    if (this.style === style && this.arms) return;
    this.style = style;
    if (this.arms) this.root.remove(this.arms.object3d);
    this.arms = new ViewArms({ style });
    this.root.add(this.arms.object3d);
    this.cur = null;
  }

  getGun(id, variant) {
    const key = `${id}:${variant}`;
    if (!this.cache.has(key)) {
      const g = buildGun(id, { variant });
      g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });
      const parts = g.userData.parts || {};
      for (const k in parts) if (parts[k]) parts[k].userData.rest = { p: parts[k].position.clone(), r: parts[k].rotation.clone() };
      g.userData.aim = this.aimPose(g);
      this.cache.set(key, g);
    }
    return this.cache.get(key);
  }

  // gun position and pitch that put its line of sight on the camera axis
  aimPose(g) {
    const kind = g.userData.kind;
    if (kind === 'melee' || kind === 'grenade') return null;
    let s = g.userData.sight;
    if (!s) {                                                     // read the tops of the rear and front sights off the mesh
      const L = g.userData.length || 0.8, front = -(g.userData.anchors.muzzle?.position.z ?? -0.5);
      const top = { r: -1, f: -1 }, rf = kind === 'pistol' ? [-0.04, 0.03] : [-0.06, 0.16];
      g.updateMatrixWorld(true);
      g.traverse((o) => {
        if (!o.isMesh || o.userData.clear) return;
        const p = o.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) {
          _v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
          const f = -_v.z, x = Math.abs(_v.x);
          if (x < 0.012 && f > rf[0] && f < rf[1]) top.r = Math.max(top.r, _v.y);
          if (x < 0.004 && f > front - L * 0.16) top.f = Math.max(top.f, _v.y);
        }
      });
      s = { rear: [top.r + 0.0012, (rf[0] + rf[1]) / 2], front: [Math.max(top.f, top.r - 0.03) + 0.0006, front - 0.02] };
    }
    const pitch = -Math.atan2(s.front[0] - s.rear[0], s.front[1] - s.rear[1]);
    const relief = kind === 'pistol' ? PISTOL_RELIEF : s.rear[1] + (s.back ?? EYE_BEHIND_GRIP);
    const p = new THREE.Vector3(0, s.rear[0], -s.rear[1]).applyEuler(new THREE.Euler(pitch, 0, 0));
    return { pos: new THREE.Vector3(-p.x, -p.y, -relief - p.z), pitch };
  }

  equip(actor) {
    if (actor.zombie) {
      if (this.cur) { this.cur.gun.removeFromParent(); this.cur = null; }
      if (this.arms) this.arms.object3d.visible = false;
      if (!this.zclaws || this.zclaws.kind !== actor.zombie) {
        if (this.zclaws) this.root.remove(this.zclaws.left, this.zclaws.right);
        const c = buildZombieClaws(actor.zombie);
        c.kind = actor.zombie;
        this.root.add(c.left, c.right);
        this.zclaws = c;
      }
      this.zclaws.left.visible = this.zclaws.right.visible = true;
      return;
    }
    if (this.zclaws) this.zclaws.left.visible = this.zclaws.right.visible = false;
    if (this.arms) this.arms.object3d.visible = true;
    const w = actor.weapon;
    if (!w) return;
    const id = w.def.base || w.id, variant = w.def.variant || 'default';
    if (this.cur && this.cur.key === id + variant) return;
    if (this.cur) { this.resetParts(); this.cur.gun.removeFromParent(); }
    const gun = this.getGun(id, variant);
    gun.visible = true;
    this.cur = { key: id + variant, gun, kind: gun.userData.kind || w.def.cat, def: w.def, hold: HOLD[w.def.cat] || HOLD.rifle };
    this.arms.attach(gun);
    if (!gun.parent) this.root.add(gun);
    this.arms.setGrip(w.def.cat === 'melee' ? 'knife' : w.def.cat === 'grenade' ? 'grenade' : w.def.cat === 'pistol' ? 'pistol' : 'rifle');
    this.drawT = 1; this.anim = null; this.inspectT = -1; this.heat = 0;
    this.resetParts();
  }

  resetParts() {
    const parts = this.cur?.gun.userData.parts || {};
    for (const k in parts) { const p = parts[k]; if (p?.userData.rest) { p.position.copy(p.userData.rest.p); p.rotation.copy(p.userData.rest.r); p.visible = true; } }
    this.arms?.setLeftTarget(null);
  }

  play(type, dur, extra = {}) { this.anim = { type, t: 0, dur, fired: new Set(), ...extra }; this.inspectT = -1; }

  onEvent(ev, actor) {
    const d = actor.weapon?.def;
    switch (ev) {
      case 'fire': {
        const [z, p, y, r] = this.cur?.hold.kick || HOLD.rifle.kick, m = (d.viewKick || 1) * lerp(1, 0.42, this.ads);
        const side = Math.random() - 0.5;
        this.kickP.v.z += z * 21 * m; this.kickP.v.y += z * 2.4 * m; this.kickP.v.x += side * z * 3 * m;
        this.kickR.v.x += p * 17 * m; this.kickR.v.y += side * y * 30 * m; this.kickR.v.z += (Math.random() - 0.5) * r * 34 * m;
        this.pulse = 1; this.inspectT = -1;
        this.heat = Math.min(1, this.heat + (d.cat === 'mg' ? 0.035 : 0.06));
        const quiet = d.sound === 'm4s';
        this.flash.intensity = quiet ? 0.5 : 4.5;
        if (!quiet) {
          this.fxT = 0.042; this.fx.visible = true;
          const s = d.cat === 'sniper' || d.cat === 'shotgun' ? 1.6 : d.cat === 'pistol' ? 0.75 : 1;
          this.fx.scale.setScalar(s * (0.75 + Math.random() * 0.55)); this.fxRoll = Math.random() * 6.28;
        }
        break;
      }
      case 'reload': d.shellReload ? this.play('shellStart', 0.25) : this.play('reload', actor.reloadDur || d.reload, { empty: actor.weapon.ammo === 0 }); break;
      case 'shell': this.play('shell', d.reload); break;
      case 'reloadEnd': if (this.anim && /^shell/.test(this.anim.type)) { this.play('pumpBack', 0.4); } break;
      case 'bolt': this.play('bolt', 1.2); break;
      case 'pump': this.play('pump', 0.55); break;
      case 'draw': this.drawT = 1; this.anim = null; this.inspectT = -1; this.resetParts(); break;
      case 'melee': this.play(actor.zombie ? 'claw' : 'slash', actor.zombie ? 0.45 : 0.44, { side: (this.clawSide = -this.clawSide) }); break;
      case 'meleeHeavy': this.play(actor.zombie ? 'clawHeavy' : 'stab', actor.zombie ? 0.6 : 0.85); break;
      case 'pin': this.play('pin', 0.35); break;
      case 'throw': this.play('throw', 0.45); break;
      case 'inspect': if (!this.anim && this.cur) this.inspectT = 0; break;
    }
  }

  // env: { dx, dy mouse, camera, wallDist, aiming }
  update(dt, actor, env) {
    this.t += dt;
    const def = actor.weapon?.def, scoped = !!def?.zoom;
    // ---- blended base state
    const wantAds = actor.adsHeld && !actor.zombie && this.cur?.gun.userData.aim && !this.anim && actor.switchT <= 0 ? 1 : 0;
    const wantScope = scoped && actor.scope > 0 ? 1 : 0;
    const aimRate = (def?.adsRate || 7.5) / (this.cur?.hold.weight || 1);
    this.ads += clamp((scoped ? wantScope : wantAds) - this.ads, -dt * aimRate * 1.15, dt * aimRate);
    actor.ads = this.ads;
    const k = (rate) => 1 - Math.exp(-dt * rate);
    this.sprint += ((actor.sprinting && !this.anim ? 1 : 0) - this.sprint) * k(9);
    this.slideW += ((actor.sliding ? 1 : 0) - this.slideW) * k(10);
    const L = (this.cur?.gun.userData.length || 0) * 0.72 + 0.12;
    const near = !this.anim && this.cur && env.wallDist < L ? clamp((L - env.wallDist) / 0.45, 0, 1) : 0;
    this.wall += (near - this.wall) * k(11);
    this.drawT = Math.max(0, this.drawT - dt * 2.5 / (this.cur?.hold.weight || 1));
    if (this.inspectT >= 0) { this.inspectT += dt / 3.4; if (this.inspectT >= 1 || wantAds || actor.sprinting) this.inspectT = -1; }

    const overlay = scoped && this.ads > 0.93;                    // glass takes over the whole screen
    actor.scopeReady = overlay;
    this.root.visible = this.visible && actor.alive && !overlay;
    this.camera.fov = lerp(60, 46, scoped ? 0 : ease(this.ads));
    this.camera.updateProjectionMatrix();
    if (!actor.alive) return;
    this.light(dt, env.camera);

    // ---- springs
    const calm = lerp(1, 0.22, this.ads);
    this.sway.to.set(clamp(-env.dx * 0.0016, -0.075, 0.075) * calm, clamp(env.dy * 0.0016, -0.06, 0.06) * calm, clamp(-env.dx * 0.0011, -0.06, 0.06) * calm);
    this.sway.step(dt);
    if (actor.landed) { this.body.v.y -= actor.landed * 1.15; this.body.v.x += (Math.random() - 0.5) * 0.4; actor.landed = 0; }
    this.body.to.set(-actor.localMove.x * Math.min(1, actor.moveSpeed / 5) * 0.012 * calm, clamp(-actor.vel.y * 0.0045, -0.035, 0.035) * calm, actor.localMove.z * Math.min(1, actor.moveSpeed / 5) * 0.012 * calm);
    this.body.step(dt);
    this.kickP.step(dt); this.kickR.step(dt);
    this.flash.intensity *= Math.max(0, 1 - dt * 38);
    this.pulse = Math.max(0, this.pulse - dt * 13);
    this.heat = Math.max(0, this.heat - dt * 0.22);

    // ---- walk cycle: figure-eight, heavier when sprinting
    const sp = Math.min(1, actor.moveSpeed / 5) * (actor.onGround ? 1 : 0.15) * (1 - this.slideW), ph = actor.stepDist * 1.55;
    const amp = lerp(1, 0.1, this.ads) * (1 + this.sprint * 1.7);
    const bx = Math.sin(ph) * 0.0085 * sp * amp, by = -Math.abs(Math.cos(ph)) * 0.0085 * sp * amp + 0.004 * sp * amp;
    const breathe = Math.sin(this.t * 1.5) * 0.0016 * lerp(1, 0.35, this.ads), drift = Math.sin(this.t * 0.77) * 0.0012 * lerp(1, 0.3, this.ads);

    if (actor.zombie && this.zclaws) return this.updateClaws(dt, actor, bx * 1.4, by * 1.4 + breathe);
    if (!this.cur) return;
    const g = this.cur.gun, H = this.cur.hold, parts = g.userData.parts || {}, aim = g.userData.aim, A = ease(this.ads), S = ease(this.sprint) * (1 - A), W = ease(this.wall) * (1 - A), D = ease(this.drawT);

    // ---- compose pose
    const pos = g.position, big = this.cur.kind !== 'melee' && this.cur.kind !== 'grenade' ? 1 : 0.35;
    pos.set(H.pos[0], H.pos[1], H.pos[2]);
    let rx = H.rot[0], ry = H.rot[1], rz = H.rot[2];
    if (aim) { pos.lerp(aim.pos, A); rx = lerp(rx, aim.pitch, A); ry = lerp(ry, 0, A); rz = lerp(rz, 0, A); pos.y += Math.sin(A * Math.PI) * -0.012; rz += Math.sin(A * Math.PI) * 0.05; }
    // sprint: muzzle across the body
    pos.x += S * -0.02 * big; pos.y += S * -0.028 * big; pos.z += S * 0.05 * big;
    rx += S * -0.22 * big; ry += S * 0.62 * big; rz += S * 0.32 * big;
    // against a wall: pull in and raise
    pos.z += W * 0.13; pos.y += W * -0.03; rx += W * 0.62; ry += W * 0.25;
    // slide: roll outward
    rz += this.slideW * -0.26 * (1 - A); pos.y += this.slideW * 0.012;
    // draw from below
    pos.y -= D * 0.24; pos.z += D * 0.05; rx -= D * 0.95; rz += D * 0.35;
    pos.y -= actor.crouch * 0.006 * (1 - A);
    if (this.inspectT >= 0) {
      const u = this.inspectT, side = keys(u, [[0, 0], [0.14, 1], [0.44, 1], [0.56, -1], [0.86, -1], [1, 0]]), lift = keys(u, [[0, 0], [0.14, 1], [0.86, 1], [1, 0]]);
      ry += side * 0.72; rz += side * -0.55 + lift * 0.05; rx += lift * 0.16 + Math.sin(u * 22) * 0.012; pos.x -= lift * 0.035 + side * 0.03; pos.y += lift * 0.035; pos.z -= lift * 0.03;
      if (u > 0.05 && u < 0.92) this.arms.setLeftTarget(this.holdPoint('inspect', -0.3, -0.42, -0.1), 'none'); else this.arms.setLeftTarget(null);
    }
    const strafe = actor.localMove.x * Math.min(1, actor.moveSpeed / 5) * (1 - A * 0.8);
    pos.x += bx + drift + this.sway.x.x * 0.55 + this.body.x.x + this.kickP.x.x;
    pos.y += by + breathe + this.sway.x.y * 0.5 + this.body.x.y + this.kickP.x.y;
    pos.z += this.body.x.z + this.kickP.x.z;
    rx += this.sway.x.y * 0.9 * (1 - A * 0.5) + this.body.x.y * 1.4 + this.kickR.x.x + by * 0.8;
    ry += this.sway.x.x * 1.15 * (1 - A * 0.5) + this.kickR.x.y + bx * 1.2;
    rz += this.sway.x.z * 1.6 + this.kickR.x.z - strafe * 0.045 + bx * 1.6;
    g.rotation.set(rx, ry, rz);

    // ---- cycling parts
    const cyc = Math.sin(Math.min(1, this.pulse * 1.15) * Math.PI) * (this.pulse > 0 ? 1 : 0);
    const locked = actor.weapon.ammo === 0 && !(this.anim?.type === 'reload' && this.anim.t / this.anim.dur > 0.8);
    if (parts.slide?.userData.rest) parts.slide.position.z = parts.slide.userData.rest.p.z + (locked ? 0.032 : cyc * 0.036);
    if (parts.hammer?.userData.rest) parts.hammer.rotation.x = parts.hammer.userData.rest.r.x + cyc * 0.5;
    if (parts.trigger?.userData.rest) parts.trigger.rotation.x = parts.trigger.userData.rest.r.x - Math.min(1, this.pulse * 2) * 0.28;
    if (parts.bolt?.userData.rest && !this.cur.def.bolt && !this.anim) parts.bolt.position.z = parts.bolt.userData.rest.p.z + cyc * 0.055;
    if (parts.belt?.userData.rest) parts.belt.position.x = parts.belt.userData.rest.p.x + (this.pulse > 0 ? this.pulse * 0.012 : 0);

    if (this.anim) this.animate(dt, g, parts, actor);
    this.arms.update(dt);

    // ---- flash and lamp follow the muzzle
    const mz = g.userData.anchors.muzzle;
    if (mz) {
      mz.updateWorldMatrix(true, false);
      mz.getWorldPosition(this.fx.position); g.getWorldQuaternion(this.fx.quaternion);
      this.fx.rotateZ(this.fxRoll || 0);
      this.flash.position.copy(this.fx.position); this.flash.position.z += 0.08; this.flash.position.y += 0.03;
    }
    if (this.fx.visible) { this.fxT -= dt; if (this.fxT <= 0) this.fx.visible = false; }
  }

  // light the gun like the spot the player is standing in
  light(dt, camera) {
    const s = sampleGI(camera.getWorldPosition(_v)), a = 1 - Math.exp(-dt * 7);
    this.lit.sun += (s.sun - this.lit.sun) * a; this.lit.sky += (Math.min(1, s.sky + s.bounce * 0.5) - this.lit.sky) * a;
    this.sun.intensity = (this.baseSun ?? 2) * this.lit.sun;
    const sky = 0.16 + 0.84 * this.lit.sky;
    this.hemi.intensity = (this.baseHemi ?? 1) * sky;
    this.scene.environmentIntensity = (this.baseEnv ?? 1) * sky;
    if (this.sunDir) { this.sun.position.copy(this.sunDir).applyQuaternion(camera.getWorldQuaternion(_q).invert()); }
  }

  // reusable empty the left hand can be sent to (gun space unless `free`)
  holdPoint(name, x, y, z) {
    const m = this._points || (this._points = new Map());
    if (!m.has(name)) { const o = new THREE.Object3D(); m.set(name, o); this.root.add(o); }
    const o = m.get(name); o.position.set(x, y, z); o.updateMatrixWorld(true);
    return o;
  }
  cue(a, u, at, fn) { if (u >= at && !a.fired.has(at)) { a.fired.add(at); fn(); } }
  jolt(z, p, r = 0) { this.kickP.v.z += z; this.kickR.v.x += p; this.kickR.v.z += r; }

  animate(dt, g, parts, actor) {
    const a = this.anim;
    a.t += dt;
    const u = Math.min(1, a.t / a.dur), rest = (p) => p?.userData.rest, end = () => { this.anim = null; this.resetParts(); };
    const snd = (name, v) => Audio.play(name, { volume: v });
    switch (a.type) {
      case 'reload': {
        const mag = parts.mag, pistol = this.cur.kind === 'pistol', E = a.empty;
        // timeline (fractions): grab, out, new mag in, optional charge, settle
        const t = E ? [0.1, 0.17, 0.3, 0.5, 0.58, 0.7, 0.86] : [0.13, 0.22, 0.4, 0.64, 0.74, 2, 2];
        const show = keys(u, [[0, 0], [t[0], 1], [t[4], 1], [E ? 0.94 : 0.98, 0]]);
        g.rotation.z += show * (pistol ? 0.3 : 0.52); g.rotation.x += show * (pistol ? 0.34 : 0.2); g.rotation.y += show * 0.12;
        g.position.x -= show * (pistol ? 0.03 : 0.045); g.position.y += show * (pistol ? 0.035 : 0.028); g.position.z += show * 0.02;
        const wob = bump(u, t[1], t[3]) * 0.03; g.rotation.z += Math.sin(u * 30) * wob * 0.4; g.rotation.x += Math.cos(u * 23) * wob * 0.3;
        this.cue(a, u, t[1], () => { snd(E ? 'mag_drop' : 'mag_out', 0.5); if (E) snd('mag_out', 0.4); this.jolt(0.12, -0.5, 0.4); if (mag && E) this.dropMag(mag); });
        this.cue(a, u, t[4] - 0.015, () => { snd('mag_in', 0.6); this.jolt(-0.2, 1.15, -0.7); });
        this.cue(a, u, t[4] + 0.05, () => { if (!pistol) { snd('mag_tap', 0.4); this.jolt(-0.08, 0.5); } });
        if (mag && rest(mag)) {
          const out = E ? (u < t[1] ? 0 : u < t[2] ? 1 : 1 - ease((u - t[2]) / (t[4] - t[2]))) : (u < t[1] ? 0 : u < t[2] ? ease((u - t[1]) / (t[2] - t[1])) : 1 - ease((u - t[2] - 0.04) / (t[4] - t[2] - 0.04)));
          const R = rest(mag), top = this.cur.def.base === 'p90' ? -1 : 1;
          mag.position.set(R.p.x - out * 0.07, R.p.y - out * 0.27 * top, R.p.z + out * 0.09);
          mag.rotation.set(R.r.x + out * 0.5, R.r.y, R.r.z - out * 0.25);
          mag.visible = !(E && u >= t[1] && u < t[2]) ;
        }
        const charge = parts.charging || parts.bolt || null;
        if (E && u > t[5] - 0.09 && u < t[6]) {
          const pull = pistol ? 0 : bump(u, t[5], t[6] - 0.03);
          if (charge && rest(charge)) { charge.position.z = rest(charge).p.z + pull * 0.07; this.arms.setLeftTarget(charge, 'pinch'); }
          else if (parts.slide) this.arms.setLeftTarget(parts.slide, 'pinch');
          g.rotation.z -= bump(u, t[5] - 0.08, t[6]) * 0.75; g.rotation.y -= bump(u, t[5] - 0.08, t[6]) * 0.1;
          this.cue(a, u, t[5] + 0.01, () => { snd('charge', 0.6); this.jolt(0.14, 0.2); });
          this.cue(a, u, t[6] - 0.05, () => this.jolt(-0.24, -0.6, 0.5));
        } else if (u > 0.03 && u < t[4] + 0.07 && mag) this.arms.setLeftTarget(mag);
        else this.arms.setLeftTarget(null);
        if (u >= 1) end();
        break;
      }
      case 'shellStart': case 'shellHold': case 'shell': {
        const k = a.type === 'shellStart' ? ease(u) : 1;
        g.rotation.z += 0.42 * k; g.rotation.x += 0.18 * k; g.position.y += 0.02 * k; g.position.x -= 0.03 * k;
        if (a.type === 'shell') {
          const f = -(g.userData.anchors.eject?.position.z ?? -0.1) + 0.02, m = keys(u, [[0, 0], [0.45, 1], [0.7, 1], [1, 0]]);
          this.shellPoint ||= new THREE.Object3D();
          if (this.shellPoint.parent !== g) g.add(this.shellPoint);
          this.shellPoint.position.set(-0.045 - (1 - m) * 0.05, -0.035 - (1 - m) * 0.16, -f - m * 0.03 + (1 - m) * 0.08);
          this.arms.setLeftTarget(this.shellPoint, 'pinch');
          this.cue(a, u, 0.62, () => this.jolt(-0.1, 0.4, -0.2));
        }
        if (u >= 1 && a.type !== 'shellHold') this.anim = { type: 'shellHold', t: 0, dur: 99, fired: new Set() };
        break;
      }
      case 'pumpBack': case 'pump': {
        const start = a.type === 'pumpBack' ? 1 - ease(u * 2.2) : 0;
        if (u > 0.02) this.arms.setLeftTarget(null);
        g.rotation.z += 0.42 * start + bump(u, 0.25, 0.95) * 0.1; g.rotation.x += 0.18 * start + bump(u, 0.3, 0.8) * 0.06; g.position.y += 0.02 * start; g.position.x -= 0.03 * start;
        if (rest(parts.pump)) {
          const back = keys(u, [[0.24, 0], [0.48, 1], [0.58, 1], [0.8, 0]]);
          parts.pump.position.z = rest(parts.pump).p.z + back * 0.1;
          const la = g.userData.anchors.leftHand;                 // support hand rides the pump
          if (la) { la.userData.rest ||= la.position.clone(); la.position.z = la.userData.rest.z + back * 0.1; }
          this.cue(a, u, 0.3, () => this.jolt(0.16, 0.3)); this.cue(a, u, 0.72, () => this.jolt(-0.2, -0.3));
        }
        if (u >= 1) end();
        break;
      }
      case 'bolt': {
        g.rotation.z += bump(u, 0.12, 0.96) * 0.3; g.position.y -= bump(u, 0.12, 0.96) * 0.018; g.rotation.x += bump(u, 0.2, 0.9) * 0.08;
        const b = parts.bolt;
        if (rest(b)) {
          b.rotation.z = rest(b).r.z + keys(u, [[0.22, 0], [0.32, 1], [0.74, 1], [0.84, 0]]) * 1.05;
          b.position.z = rest(b).p.z + keys(u, [[0.34, 0], [0.48, 1], [0.56, 1], [0.72, 0]]) * 0.095;
          this.arms.setLeftTarget(u > 0.08 && u < 0.88 ? b : null, 'pinch');
        }
        this.cue(a, u, 0.46, () => this.jolt(0.12, 0.35, 0.3)); this.cue(a, u, 0.71, () => this.jolt(-0.16, -0.35));
        if (u >= 1) end();
        break;
      }
      case 'slash': {
        const s = a.side, w = keys(u, [[0, 0], [0.24, 1], [0.27, 1], [0.6, 0], [1, 0]]), c = keys(u, [[0.24, 0], [0.5, 1], [0.66, 1], [1, 0]]);
        g.rotation.y += s * (w * -0.75 + c * 1.05); g.rotation.z += s * (w * 0.5 + c * 1.15); g.rotation.x += w * 0.35 - c * 0.7;
        g.position.x += s * (w * 0.09 - c * 0.24); g.position.y += w * 0.07 - c * 0.02; g.position.z += w * 0.04 - c * 0.13;
        this.cue(a, u, 0.3, () => { this.kickR.v.y += -s * 0.8; });
        if (u >= 1) this.anim = null;
        break;
      }
      case 'stab': {
        const back = keys(u, [[0, 0], [0.32, 1], [0.38, 1], [0.48, 0]]), fwd = keys(u, [[0.36, 0], [0.48, 1], [0.6, 1], [1, 0]]);
        g.position.z += back * 0.12 - fwd * 0.27; g.position.x += back * 0.05 - fwd * 0.09; g.position.y += back * 0.05 + fwd * 0.02;
        g.rotation.x += back * 0.5 - fwd * 1.15; g.rotation.y -= fwd * 0.25; g.rotation.z += back * 0.5 - fwd * 0.3;
        this.cue(a, u, 0.42, () => { this.kickP.v.z -= 0.5; });
        if (u >= 1) this.anim = null;
        break;
      }
      case 'pin': {
        const k = ease(u);
        g.position.x -= k * 0.05; g.position.y += k * 0.03; g.position.z += k * 0.05; g.rotation.x += k * 0.3;
        if (parts.pin && u < 0.95) { this.arms.setLeftTarget(parts.pin, 'pinch'); if (u > 0.55) parts.pin.position.x = rest(parts.pin).p.x - (u - 0.55) * 0.5; }
        if (u >= 1) { a.t = a.dur; this.arms.setLeftTarget(null); if (parts.pin) parts.pin.visible = false; }
        break;
      }
      case 'throw': {
        const back = keys(u, [[0, 0], [0.18, 1], [0.22, 1], [0.4, 0]]), fwd = keys(u, [[0.2, 0], [0.42, 1], [1, 0]]);
        g.position.z += back * 0.12 - fwd * 0.3; g.position.y += back * 0.12 + fwd * 0.1; g.rotation.x += back * 0.8 - fwd * 1.5;
        g.traverse((o) => { if (o.isMesh) o.visible = u < 0.32; });
        if (u >= 1) { g.traverse((o) => { if (o.isMesh) o.visible = true; }); this.drawT = 1; end(); }
        break;
      }
    }
  }

  dropMag(mag) {
    if (!this.onMagDrop) return;
    mag.updateWorldMatrix(true, true);
    this.onMagDrop(mag, mag.matrixWorld);
  }

  updateClaws(dt, actor, bx, by) {
    const L = this.zclaws.left, R = this.zclaws.right, t = this.t, run = this.sprint + Math.min(1, actor.moveSpeed / 6) * 0.6;
    const twitch = Math.sin(t * 13) * Math.max(0, Math.sin(t * 0.9) - 0.7) * 0.08;
    const sx = this.sway.x.x, sy = this.sway.x.y, y = -0.235 + by + sy + this.body.x.y;
    L.position.set(-0.19 + bx + sx, y + Math.sin(t * 2.1) * 0.012 + Math.sin(actor.stepDist * 1.55) * 0.03 * run, -0.36 - run * 0.03);
    R.position.set(0.19 + bx + sx, y - Math.sin(t * 2.1) * 0.012 - Math.sin(actor.stepDist * 1.55) * 0.03 * run, -0.36 - run * 0.03);
    L.rotation.set(0.24 + twitch, 0.22 + this.kickR.x.y, 0.32 + sx); R.rotation.set(0.24 - twitch, -0.22 + this.kickR.x.y, -0.32 + sx);
    const a = this.anim;
    if (a && (a.type === 'claw' || a.type === 'clawHeavy')) {
      a.t += dt;
      const u = Math.min(1, a.t / a.dur), w = keys(u, [[0, 0], [0.26, 1], [0.3, 1], [0.5, 0]]), c = keys(u, [[0.28, 0], [0.48, 1], [0.6, 1], [1, 0]]);
      for (const arm of a.type === 'clawHeavy' ? [L, R] : [a.side > 0 ? R : L]) {
        const s = arm === R ? 1 : -1;
        arm.position.x += s * (w * 0.08 - c * 0.27); arm.position.y += w * 0.15 + c * 0.05; arm.position.z += w * 0.08 - c * 0.2;
        arm.rotation.z += s * (w * 0.5 - c * 1.1); arm.rotation.x += w * 0.6 - c * 0.55; arm.rotation.y += s * c * 0.45;
      }
      if (u >= 1) this.anim = null;
    }
  }

  // view-space point -> world, corrected for the view model's own field of view so tracers leave the visible muzzle
  _toWorld(cam, p) {
    const k = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    p.x *= k; p.y *= k;
    return cam.localToWorld(p);
  }
  muzzleWorld(cam, out) {
    const m = this.cur?.gun.userData.anchors?.muzzle;
    if (!m || !this.root.visible) return cam.localToWorld(out.set(0.02, -0.06, -0.6));
    this.root.updateMatrixWorld(true);
    return this._toWorld(cam, m.getWorldPosition(out));
  }
  ejectWorld(cam, out) {
    const e = this.cur?.gun.userData.anchors?.eject;
    if (!e || !this.root.visible) return cam.localToWorld(out.set(0.12, -0.08, -0.3));
    return this._toWorld(cam, e.getWorldPosition(out));
  }

  // the light volume belongs to world space, so it is switched off while this scene draws
  before() { this._gi = GI.uniforms.giOn.value; GI.uniforms.giOn.value = 0; }
  after() { GI.uniforms.giOn.value = this._gi; }
}
