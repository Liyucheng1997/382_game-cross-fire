// World objects players interact with: dropped weapons, volatile fuel drums, and loose debris (magazines, splinters).
import * as THREE from 'three';
import { buildGun } from '../models/guns.js';
import { MeshKit, P, turned, cbox, bakeVoxelAO } from '../models/kit.js';
import { surfaceMaterial } from '../gfx/surface.js';
import { Audio } from '../audio/index.js';

const _v = new THREE.Vector3(), _d = new THREE.Vector3();

// ---------------------------------------------------------------- dropped weapons
export class DroppedWeapon {
  constructor(game, state, pos, vel) {
    this.game = game;
    this.state = state;
    this.life = 40;
    this.vel = vel.clone();
    this.rest = false;
    this.mesh = new THREE.Group();
    const g = buildGun(state.def.base || state.id, { variant: state.def.variant || 'default', lite: true });
    const box = new THREE.Box3().setFromObject(g), c = box.getCenter(_v);
    this.flat = (box.max.x - box.min.x) / 2;
    g.position.sub(c);
    this.mesh.add(g);
    this.mesh.position.copy(pos);
    this.mesh.rotation.set(0, Math.random() * 6.28, 0);
    this.roll = 0; this.spin = 5 + Math.random() * 4;
    game.scene.add(this.mesh);
  }
  update(dt) {
    this.life -= dt;
    if (this.life <= 0) return this.remove();
    if (this.rest) return;
    this.vel.y -= 16 * dt;
    const p = this.mesh.position, sp = this.vel.length();
    _d.copy(this.vel).divideScalar(sp || 1);
    const hit = this.game.world.raycast(p, _d, sp * dt + 0.08);
    if (hit) {
      p.copy(hit.point).addScaledVector(hit.normal, this.flat + 0.005);
      if (hit.normal.y > 0.6) {
        if (Math.abs(this.vel.y) > 1.5) Audio.play('mag_drop', { pos: p, volume: 0.7, rate: 0.8, maxDist: 30 });
        this.vel.y *= -0.22; this.vel.x *= 0.45; this.vel.z *= 0.45;
        if (this.vel.length() < 1.1) { this.rest = true; this.mesh.rotation.set(0, this.mesh.rotation.y, Math.PI / 2, 'YXZ'); this.mesh.rotation.order = 'YXZ'; p.y = hit.point.y + this.flat + 0.004; return; }
      } else this.vel.addScaledVector(hit.normal, -1.5 * this.vel.dot(hit.normal));
    } else p.addScaledVector(this.vel, dt);
    this.roll = Math.min(Math.PI / 2, this.roll + dt * this.spin);
    this.mesh.rotation.z = this.roll; this.mesh.rotation.y += dt * this.spin * 0.3;
    if (p.y < this.game.killY - 1) this.remove();
  }
  remove() { this.dead = true; this.mesh.removeFromParent(); }
}

// ---------------------------------------------------------------- fuel drums
let drumGeo = null, burntGeo = null;
function drum(burnt) {
  const kit = new MeshKit(), r = 0.29, h = 0.88, body = burnt ? 0x1a1512 : 0x8f2318;
  const prof = [[0, 0], [r - 0.02, 0], [r, 0.012], [r, 0.02], [r - 0.008, 0.035]];
  for (const y of [0.29, 0.59]) prof.push([r - 0.008, y - 0.03], [r + 0.008, y - 0.012], [r + 0.008, y + 0.012], [r - 0.008, y + 0.03]);
  prof.push([r - 0.008, h - 0.035], [r, h - 0.02], [r, h], [r - 0.014, h], [r - 0.02, h - 0.018], [0, h - 0.018]);
  kit.add(turned(prof, 36), { color: body, rough: burnt ? 0.95 : 0.5, metal: burnt ? 0.2 : 0.35, pattern: P.paint });
  if (!burnt) {
    kit.add(turned([[r - 0.0072, 0.36], [r - 0.0072, 0.52]], 36), { color: 0xc89a1e, rough: 0.6, metal: 0.2, pattern: P.paint });
    for (const a of [0, 2.1, 4.2]) kit.add(cbox(0.11, 0.11, 0.004, 0.001), { color: 0x14110d, rough: 0.7, pattern: P.plain, pos: [Math.sin(a) * (r - 0.0065), 0.44, Math.cos(a) * (r - 0.0065)], rot: [0, a, Math.PI / 4] });
  }
  kit.add(turned([[0, 0], [0.034, 0], [0.034, 0.012], [0.026, 0.016], [0, 0.016]], 16), { color: 0x77736a, rough: 0.4, metal: 0.9, pattern: P.metal, pos: [0.16, h - 0.02, 0] });
  const g = kit.build();
  bakeVoxelAO([g], 0.02, { reach: 5, strength: 0.6 });
  return g;
}
export class FuelDrum {
  constructor(game, x, y, z) {
    this.game = game;
    this.hp = 60; this.burn = 0; this.leak = 0;
    this.mesh = new THREE.Mesh(drumGeo ||= drum(false), surfaceMaterial('props'));
    this.mesh.position.set(x, y, z); this.mesh.rotation.y = x * 7.3;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    game.scene.add(this.mesh);
    this.box = game.world.addBox([x - 0.26, y, z - 0.26], [x + 0.26, y + 0.88, z + 0.26], 'metal', { nav: false });
    this.box.prop = this;
  }
  hit(dmg, attacker, point, dir) {
    if (this.dead) return;
    this.hp -= dmg; this.owner = attacker || this.owner;
    this.game.fx.sparks?.(point, _d.copy(dir).negate(), 6);
    if (this.hp <= 0) this.explode();
    else if (this.hp < 40 && !this.burn) this.burn = 2.4;          // punctured: it catches fire and cooks off
  }
  update(dt) {
    if (this.dead || !this.burn) return;
    this.burn -= dt; this.leak -= dt;
    if (this.leak <= 0) { this.leak = 0.03; this.game.fx.flame?.(_v.copy(this.mesh.position).setY(this.mesh.position.y + 0.75), 0.6); }
    if (this.burn <= 0) this.explode();
  }
  explode() {
    this.dead = true;
    const p = this.mesh.position.clone(); p.y += 0.45;
    this.game.world.removeBox(this.box);
    this.mesh.geometry = burntGeo ||= drum(true);
    this.mesh.rotation.z = Math.PI / 2 * (Math.random() < 0.5 ? 1 : -1); this.mesh.position.y += 0.25;
    this.game.explode(p, { radius: 6.5, damage: 145, owner: this.owner, weapon: 'drum', scale: 1.25 });
  }
}

// ---------------------------------------------------------------- loose debris
export class Debris {
  constructor(scene) { this.scene = scene; this.items = []; }
  add(object, vel, life = 6, radius = 0.02) {
    if (this.items.length > 28) this.drop(this.items.shift());
    this.scene.add(object);
    this.items.push({ o: object, vel: vel.clone(), spin: new THREE.Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 14), life, radius, rest: false });
  }
  drop(it) { it.o.removeFromParent(); }
  update(dt, world) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.life -= dt;
      if (it.life <= 0) { this.drop(it); this.items.splice(i, 1); continue; }
      if (it.rest) continue;
      it.vel.y -= 14 * dt;
      it.o.position.addScaledVector(it.vel, dt);
      it.o.rotation.x += it.spin.x * dt; it.o.rotation.y += it.spin.y * dt; it.o.rotation.z += it.spin.z * dt;
      const gh = world.groundHeight(it.o.position.x, it.o.position.z, it.o.position.y + 0.3) + it.radius;
      if (it.o.position.y < gh) {
        it.o.position.y = gh;
        if (Math.abs(it.vel.y) > 1.2) { it.vel.multiplyScalar(0.4); it.vel.y = Math.abs(it.vel.y) * 0.7; it.spin.multiplyScalar(0.45); Audio.play('mag_drop', { pos: it.o.position, volume: 0.25, maxDist: 10, ref: 1 }); }
        else { it.rest = true; it.o.rotation.x = 0; it.o.rotation.z = Math.PI / 2; }
      }
    }
  }
}
