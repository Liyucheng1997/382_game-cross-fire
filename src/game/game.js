// Match orchestrator: world, actors, player control, rendering, damage/kill flow.
import * as THREE from 'three';
import { setupEnvironment } from '../gfx/env.js';
import { World } from '../world/world.js';
import { MapBuilder } from '../world/mapkit.js';
import { NavGrid } from '../world/nav.js';
import { Effects } from './effects.js';
import { ViewModel } from './viewmodel.js';
import { Input } from './input.js';
import { Actor, ZOMBIES, RADIUS } from './actor.js';
import { BotBrain } from './bot.js';
import { updateWeapon, switchWeapon, emit } from './weaponctl.js';
import { Audio } from '../audio/index.js';
import { buildGun, buildShell } from '../models/guns.js';
import { createSoldier, createZombie } from '../models/characters.js';
import { MAPS } from '../maps/index.js';
import { createMode } from './modes/index.js';
import { weaponDef } from '../data/weapons.js';
import { bakeGI, clearGI } from '../gfx/gi.js';
import { DroppedWeapon, FuelDrum, Debris } from './props.js';
import { rng } from '../gfx/textures.js';
import { Streaks } from './streaks.js';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const UP = new THREE.Vector3(0, 1, 0);

export class Game {
  constructor(renderer, hud, settings) {
    this.renderer = renderer;
    this.hud = hud;
    this.settings = settings;
    this.input = new Input(renderer.domElement);
    this.running = false;
    this.paused = false;
    this.onExit = null;
  }

  async start(cfg) {
    this.cfg = cfg;
    const mapDef = MAPS[cfg.map];
    this.mapDef = mapDef;
    const scene = (this.scene = new THREE.Scene());
    this.camera = new THREE.PerspectiveCamera(this.settings.fov, innerWidth / innerHeight, 0.05, 2500);
    this.camera.rotation.order = 'YXZ';
    scene.add(this.camera);
    this.env = setupEnvironment(scene, this.renderer, mapDef.env?.preset || 'day', mapDef.env || {}, mapDef.size || 80);
    this.world = new World();
    const mb = (this.mb = new MapBuilder(scene, this.world));
    this.meta = mapDef.build(mb);
    mb.finalize();
    this.killY = this.meta.killY ?? -20;
    const sunP = this.env.sun, pre = this.env.preset;
    bakeGI(mb.staticGroup, { bounds: this.meta.bounds, sunDir: pre.night ? null : sunP.position.clone().normalize(), sunColor: pre.sunColor, sunIntensity: pre.sunIntensity, albedo: mapDef.albedo ?? 0xa89a86 });
    this.nav = new NavGrid(this.world, this.meta.bounds, this.killY);
    this.fx = new Effects(scene);
    this.fx.onCasingBounce = (p) => { if (this.player && p.distanceTo(this.player.pos) < 6) Audio.play('casing', { pos: p, volume: 0.25, ref: 1 }); };
    this.view = new ViewModel(this.renderer, scene);
    this.view.syncLighting(this.env);
    this.debris = new Debris(scene);
    this.view.onMagDrop = (mag, matrix) => {
      const m = mag.clone(true); matrix.decompose(m.position, m.quaternion, m.scale);
      m.position.copy(this.view._toWorld(this.camera, m.position)); m.quaternion.premultiply(this.camera.quaternion);
      m.traverse((o) => { if (o.isMesh) { o.frustumCulled = true; o.castShadow = true; } });
      this.debris.add(m, _v.copy(this.player.vel).multiplyScalar(0.7).setY(-0.8), 8);
    };
    this.fogVisRange = mapDef.env?.preset === 'night' ? 45 : 95;
    Audio.setReverb(mapDef.env?.preset === 'night' ? 0.35 : 0.2);
    Audio.startAmbience(mapDef.ambience || (mapDef.env?.preset === 'night' ? 'night' : 'wind'), 0.45);
    Audio.occluded = (p) => { const c = this.camera.position; return c.distanceToSquared(p) > 4 && !this.world.lineOfSight(c, p); };

    this.actors = [];
    this.projectiles = []; this.drops = []; this.drums = [];
    this.cam = { rec: 0, recYaw: 0, dip: 0, dipV: 0, roll: 0, punchX: 0, punchZ: 0, fov: this.settings.fov, step: 0, slide: 0 };
    this.pathQueue = [];
    this.time = 0;
    this.shakeAmt = 0;
    this.killfeed = [];
    this.gunCache = new Map();
    this.ended = false;

    this.mode = createMode(cfg.mode, this, cfg);
    this.placeDrums();
    this.streaks = new Streaks(this);
    this.mode.setup();
    this.player = this.actors.find((a) => a.isPlayer);
    this.view.setStyle(this.player.team === 'blue' || this.player.team === 'human' ? 'blue' : 'red');
    this.view.equip(this.player);
    for (const s of Object.values(this.player.slots)) if (s) this.view.getGun(s.def.base || s.id, s.def.variant || 'default');   // no hitch on the first swap
    this.hud.startMatch(this);
    this.hud.buildMinimap(this.nav, this.meta.bounds);

    this.input.enabled = true;
    this.input.onLockChange = (locked) => {
      if (!locked && this.running && !this.ended) this.setPaused(true);
    };
    this.running = true;
    this.clock = new THREE.Clock();
    this._resize = () => {
      this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix();
      this.view.resize(); this.renderer.setSize(innerWidth, innerHeight);
      this.fx.add.mat.uniforms.scale.value = this.fx.alpha.mat.uniforms.scale.value = innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    };
    addEventListener('resize', this._resize);
    this._resize();
    // compile shaders and upload geometry behind the loading screen, then start the clock
    this.view.root.visible = true;
    for (const a of this.actors) if (a.model && !a.isPlayer) a.model.root.visible = true;
    await this.renderer.post.warm(scene, this.camera, this.view);
    if (!this.running) return;
    this.clock.getDelta();
    this.renderer.setAnimationLoop(() => this.frame());
    this.input.lock();
  }

  setPaused(p) {
    this.paused = p;
    this.hud.showPause(p);
    if (!p) this.input.lock();
  }

  stop() {
    this.running = false;
    this.renderer.setAnimationLoop(null);
    this.input.enabled = false;
    this.input.unlock();
    removeEventListener('resize', this._resize);
    // dispose scene
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    this.env.dispose();
    clearGI(); Audio.stopAmbience(); Audio.occluded = null;
    this.hud.endMatchCleanup();
  }

  // ---------------- actors ----------------
  createActor({ name, team, isPlayer = false, loadout, bot = false, difficulty }) {
    const a = new Actor({ name, team, isPlayer });
    a.loadout = loadout;
    a.setLoadout(loadout);
    a.events = [];
    this.setSoldierModel(a);
    if (bot) a.bot = new BotBrain(a, this, difficulty || this.cfg.difficulty);
    if (isPlayer) this.player = a;
    this.actors.push(a);
    return a;
  }

  setSoldierModel(a) {
    if (a.model) { this.scene.remove(a.model.root); a.model.dispose?.(); }
    const team = a.team === 'red' ? 'red' : a.team === 'blue' || a.team === 'human' ? 'blue' : a.id % 2 ? 'red' : 'blue';
    a.model = createSoldier({ team, variant: a.id % 4 });
    a.hitboxes = a.model.getHitboxes();
    a.model.root.visible = false;
    this.scene.add(a.model.root);
    a.heldKey = null;
    this.updateHeldWeapon(a);
  }

  setZombieModel(a, kind) {
    if (a.model) { this.scene.remove(a.model.root); a.model.dispose?.(); }
    a.model = createZombie({ kind, seed: a.id });
    a.hitboxes = a.model.getHitboxes();
    this.scene.add(a.model.root);
    a.heldKey = null;
  }

  updateHeldWeapon(a) {
    if (a.zombie || !a.model) return;
    const w = a.weapon;
    const key = w ? w.id : 'none';
    if (a.heldKey === key) return;
    a.heldKey = key;
    if (a.heldGun) a.heldGun.removeFromParent();
    if (!w) { a.model.holdWeapon(null, 'none'); return; }
    const id = w.def.base || w.id;
    const g = buildGun(id, { variant: w.def.variant || 'default', lite: true });
    a.heldGun = g;
    const hold = w.def.cat === 'pistol' ? 'pistol' : w.def.cat === 'melee' ? 'melee' : w.def.cat === 'grenade' ? 'grenade' : 'rifle';
    a.model.holdWeapon(g, hold);
  }

  spawnActor(a, sp) {
    a.pos.set(sp[0], sp[1] + 0.02, sp[2]);
    a.vel.set(0, 0, 0);
    a.yaw = sp[3] ?? 0; a.pitch = 0;
    a.alive = true;
    a.hp = a.maxHp; a.armor = a.zombie ? 0 : 100;
    a.recoil = 0; a.recoilYaw = 0; a.flashT = 0; a.spreadAdd = 0;
    a.protectT = this.mode.spawnProtect ?? 3;
    a.damageBy.clear();
    a.onGround = true; a.mantle = null; a.sliding = a.sprinting = false; a.ads = 0; a.adsHeld = false;
    if (!a.zombie) {
      a.setLoadout(a.loadout);
      if (this.cfg.mode === 'zombie' || this.cfg.mode === 'challenge') for (const k of ['primary', 'secondary']) if (a.slots[k]) a.slots[k].reserve = 999;
    }
    if (a.model) { a.model.reset(); a.model.root.visible = !a.isPlayer; }
    a.heldKey = null;
    this.updateHeldWeapon(a);
    if (a.bot) { a.bot.path = null; a.bot.target = null; a.bot.aimYaw = a.yaw; a.bot.aimPitch = 0; a.bot.campSpot = null; a.bot.roamGoal = null; }
    if (a.isPlayer) { this.view.setStyle(a.zombie ? 'zombie' : a.hero ? 'hero' : (a.team === 'red' ? 'red' : 'blue')); this.view.equip(a); this.deathCam = null; }
  }

  // turn an actor into a zombie (zombie / challenge modes)
  makeZombie(a, kind = 'normal', hpOverride = null) {
    a.zombie = kind;
    a.zombieDef = ZOMBIES[kind];
    a.maxHp = hpOverride ?? a.zombieDef.hp;
    a.hp = a.maxHp; a.armor = 0;
    a.slots = { primary: null, secondary: null, melee: { def: weaponDef('knife'), id: 'claw', ammo: 0, reserve: 0 }, grenade: null };
    a.cur = 'melee';
    a.scope = 0; a.reloadT = 0; a.switchT = 0.3;
    this.setZombieModel(a, kind);
    a.radius = Math.min(0.6, a.zombieDef.radius);
    a.model.root.visible = !a.isPlayer;
    if (a.isPlayer) { this.view.setStyle('zombie'); this.view.equip(a); }
  }

  makeHuman(a, team) {
    a.zombie = null; a.zombieDef = null; a.hero = false;
    a.team = team; a.maxHp = 100; a.radius = RADIUS;
    this.setSoldierModel(a);
  }

  // ---------------- rules ----------------
  isEnemy(a, b) { return this.mode.isEnemy ? this.mode.isEnemy(a, b) : a.team !== b.team; }
  canDamage(a, b) { return !a || this.isEnemy(a, b); }
  infiniteReserve(a) { return this.cfg.mode === 'zombie' || this.cfg.mode === 'challenge' ? !a.zombie : false; }

  applyDamage(target, dmg, attacker, info = {}) {
    if (!target.alive || (target.protectT > 0 && attacker && attacker !== target)) return;
    if (this.mode.onDamage) {
      const r = this.mode.onDamage(target, dmg, attacker, info);
      if (r === false) return;
      if (typeof r === 'number') dmg = r;
    }
    const dealt = target.takeDamage(dmg, attacker, info);
    if (dealt <= 0 && target.protectT > 0) return;
    // knockback (zombies are pushed by bullets)
    if (target.zombie && info.dir && info.knock) {
      const mass = target.zombie === 'boss' ? 8 : target.zombie === 'heavy' ? 2.2 : 1;
      const k = info.knock * 0.15 / mass * (target.onGround ? 1 : 1.6);
      target.knock.x += info.dir.x * k; target.knock.z += info.dir.z * k;
      if (info.explosion) target.knock.y += info.knock * 0.12 / mass;
    } else if (info.explosion && info.dir) {
      target.knock.x += info.dir.x * info.knock * 0.08; target.knock.z += info.dir.z * info.knock * 0.08;
    }
    target.model?.flinch?.(info.dir || _v.set(0, 0, 1));
    if (attacker?.isPlayer && attacker !== target) {
      this.hud.hitMarker(info.headshot, target.hp <= 0);
      Audio.play(info.headshot ? 'headshot' : target.armor > 0 && !target.zombie && info.part === 'chest' ? 'armor_hit' : 'hitmarker', { volume: info.headshot ? 0.5 : 0.4 });
      if (target.hp <= 0) Audio.play('kill_confirm', { volume: 0.5, delay: 0.03 });
      this.hud.damageNumber?.(info.point || target.eye, dealt, info.headshot, target.hp <= 0);
      if (target.zombie) this.hud.showTargetHp(target);
    }
    if (target.isPlayer) {
      if (attacker && attacker !== target) this.hud.damageFrom(attacker.pos, this.player);
      this.hud.hurtFlash(dealt);
      this.shakeAmt = Math.max(this.shakeAmt, Math.min(0.6, dealt / 60));
      if (info.dir) {                                        // the hit turns the head away from the shot
        const side = info.dir.x * Math.cos(target.yaw) - info.dir.z * Math.sin(target.yaw), k = Math.min(1, dealt / 45);
        this.cam.punchZ += side * 0.09 * k; this.cam.punchX += 0.045 * k;
      }
      Audio.play('hurt', { volume: 0.5 });
    } else if (dealt > 0 && Math.random() < 0.35) {
      Audio.play(target.zombie ? 'growl' : 'hurt', { variants: target.zombie ? 4 : undefined, pos: target.eye, volume: 0.6 });
    }
    if (target.hp <= 0) this.kill(target, attacker, info);
  }

  kill(victim, killer, info = {}) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.deaths++;
    victim.streak = 0;
    victim.scope = 0; victim.sprinting = victim.sliding = false; victim.mantle = null;
    if (!victim.zombie) this.dropWeapon(victim);
    victim.respawnT = this.mode.respawnDelay?.(victim) ?? 5;
    if (victim.model) {
      victim.model.root.visible = true;
      victim.model.root.position.copy(victim.pos); victim.model.root.rotation.y = victim.yaw;
      const cat = weaponDef(info.weapon)?.cat, force = info.explosion ? 9 : cat === 'sniper' ? 6.5 : cat === 'shotgun' ? 6 : info.melee ? 3.5 : 3.2;
      victim.model.die(info.dir || _v.set(0, 0, 1), !!info.headshot, {
        world: this.world, velocity: victim.vel, point: info.point || null, up: info.explosion ? 4.5 : 0.4,
        force: force * (victim.zombie === 'boss' ? 0.4 : victim.zombie === 'heavy' ? 0.6 : 1),
      });
    }
    Audio.play(victim.zombie ? 'zdie' : 'die', { pos: victim.isPlayer ? null : victim.eye, volume: victim.zombie ? 0.9 : 0.6 });
    if (killer && killer !== victim) {
      killer.kills++;
      if (info.headshot) killer.headshots++;
      killer.score += victim.zombie ? 2 : 1;
      killer.streak++;
      if (this.time - killer.lastKillT < 4.5) killer.multi++; else killer.multi = 1;
      killer.lastKillT = this.time;
      // assists
      for (const [att, d] of victim.damageBy) if (att !== killer && d >= 40) att.assists++;
      if (killer.isPlayer) this.hud.killBanner(killer.multi, info.headshot, info.melee, info.weapon === 'he', victim);
    }
    this.hud.killfeed(killer, victim, info);
    if (victim.isPlayer) {
      this.deathCam = { t: 0, killer: killer && killer !== victim ? killer : null, from: this.camera.position.clone() };
      this.hud.showDeath(killer, info, victim.respawnT);
      Audio.play('heartbeat', { volume: 0.5 });
    }
    if (this.streaksOn()) this.streaks.onKill(victim, killer, info);
    this.mode.onKill?.(victim, killer, info);
  }

  // ---------------- paths (budgeted) ----------------
  requestPath(brain) {
    if (!this.pathQueue.includes(brain)) this.pathQueue.push(brain);
    return true;
  }

  pickRoamPoint(brain) {
    const hs = this.meta.hotspots;
    if (hs && hs.length && Math.random() < 0.6) {
      const h = hs[Math.floor(Math.random() * hs.length)];
      return new THREE.Vector3(h[0], h[1], h[2]);
    }
    const p = this.nav.randomPoint();
    return new THREE.Vector3(p.x, p.y, p.z);
  }

  // ---------------- world objects ----------------
  // a handful of fuel drums next to walls, away from the spawns; same places every match on a given map
  placeDrums() {
    const n = this.mode.noDrums ? 0 : this.mapDef.drums ?? 9, r = rng(this.mapDef.id.length * 7919 + 13), spawns = Object.values(this.meta.spawns).flat(), placed = [];
    for (let i = 0; i < 900 && placed.length < n; i++) {
      const p = this.nav.randomPoint(r); if (!p) break;
      if (spawns.some((q) => Math.hypot(q[0] - p.x, q[2] - p.z) < 6) || placed.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 11)) continue;
      const walls = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => this.world.raycast(_v.set(p.x, p.y + 0.6, p.z), _v2.set(dx, 0, dz), 0.85));
      if (!walls.length || walls.length > 2) continue;    // tucked against a wall or into a corner
      const [dx, dz] = walls[0];
      if (this.world.raycast(_v.set(p.x, p.y + 0.6, p.z), _v2.set(-dx, 0, -dz), 2.4)) continue;                // but never where it would plug a passage
      placed.push(p);
      this.drums.push(new FuelDrum(this, p.x + dx * 0.12, p.y, p.z + dz * 0.12));
    }
  }
  // support strikes only make sense where people respawn
  streaksOn() { return ['tdm', 'ffa', 'conquest'].includes(this.cfg.mode); }
  hitProp(prop, dmg, attacker, point, dir) { prop.hit(dmg, attacker, point, dir); }

  explode(p, { radius = 7, damage = 120, owner = null, weapon = 'he', scale = 1, zombieMul = 8 } = {}) {
    this.fx.explosion(p, scale, this.world);
    Audio.play('explosion', { pos: p, volume: 1.4 * scale, ref: 9, maxDist: 260, rolloff: 0.6 });
    for (const a of this.actors) {
      if (!a.alive) continue;
      const c = new THREE.Vector3(a.pos.x, a.pos.y + a.height * 0.5, a.pos.z), d = c.distanceTo(p);
      if (d > radius || !this.world.lineOfSight(p.clone().setY(p.y + 0.2), c)) continue;
      if (a !== owner && owner && !this.canDamage(owner, a)) continue;
      const f = 1 - d / radius, dmg = damage * f * f + 10 * f, dir = c.clone().sub(p).normalize();
      this.applyDamage(a, a.zombie ? dmg * zombieMul : dmg, owner, { weapon, headshot: false, dir, point: c, knock: 40 * f, explosion: true });
    }
    for (const q of this.drums) if (!q.dead && q.mesh.position.distanceTo(p) < radius * 0.8) { q.owner = owner || q.owner; q.burn = Math.max(0.08, 0.1 + Math.random() * 0.25); }
    for (const a of this.actors) if (!a.alive && a.model?.ragdoll && a.pos.distanceTo(p) < radius + 2) a.model.ragdoll.kick(p, _v.copy(a.pos).sub(p).setY(2).normalize(), 9);
    this.shake(p, 1.3 * scale);
    const near = 1 - this.camera.position.distanceTo(p) / (radius * 1.7);
    if (near > 0) Audio.concuss(Math.min(0.9, near), 1.8);
  }

  dropWeapon(a) {
    const w = a.weapon && a.weapon.def.mag ? a.weapon : a.slots.primary || a.slots.secondary;
    if (this.mode.noDrops || !w || !w.def.mag || (w.ammo <= 0 && w.reserve <= 0)) return;
    if (this.drops.length > 14) this.drops.shift().remove();
    const at = a.heldGun?.parent ? a.heldGun.getWorldPosition(new THREE.Vector3()) : a.eye.clone().setY(a.pos.y + 1.2);
    if (a.heldGun) { a.heldGun.removeFromParent(); if (a.model.gun === a.heldGun) a.model.gun = null; a.heldGun = null; }
    a.heldKey = 'dropped';
    this.drops.push(new DroppedWeapon(this, w, at, _v.copy(a.vel).multiplyScalar(0.6).add(_v2.set((Math.random() - 0.5) * 1.6, 1.8, (Math.random() - 0.5) * 1.6))));
  }

  // nearest dropped gun the player is looking at
  lookedAtDrop() {
    const p = this.player, dir = p.aimDir(_fwd);
    let best = null, bs = 0.86;
    for (const d of this.drops) {
      if (!d.rest) continue;
      _v.copy(d.mesh.position).sub(p.eye);
      const l = _v.length(); if (l > 2.6) continue;
      const c = _v.dot(dir) / l;
      if (c > bs) { bs = c; best = d; }
    }
    return best;
  }
  pickUp(drop) {
    const p = this.player, slot = drop.state.def.slot, old = p.slots[slot];
    p.slots[slot] = drop.state;
    if (this.infiniteReserve(p)) drop.state.reserve = 999;
    drop.remove();
    if (old) this.drops.push(new DroppedWeapon(this, old, p.eye.clone().addScaledVector(p.aimDir(new THREE.Vector3()), 0.4), p.aimDir(new THREE.Vector3()).multiplyScalar(3).setY(1)));
    p.cur = slot; p.switchT = 0.6; p.reloadT = 0; p.scope = 0; emit(p, 'draw');
    Audio.play('pickup', { volume: 0.6 });
    this.hud.toast(`拾取 ${drop.state.def.name}`);
  }

  // bullets cracking past make the view flinch slightly
  suppress(k) { this.cam.punchX += (Math.random() - 0.5) * 0.012 * k; this.cam.punchZ += (Math.random() - 0.5) * 0.02 * k; }

  // ---------------- misc hooks ----------------
  muzzlePos(a) {
    if (a.isPlayer && this.view.cur && !(a.weapon?.def.zoom && a.scopeReady)) return this.view.muzzleWorld(this.camera, new THREE.Vector3());
    const m = a.heldGun?.userData.anchors?.muzzle;
    if (m) return m.getWorldPosition(new THREE.Vector3());
    return a.eye.clone();
  }

  ejectCasing(a, kind) {
    const isP = a.isPlayer;
    if (!isP && a.pos.distanceTo(this.camera.position) > 25) return;
    const pos = isP ? this.view.ejectWorld(this.camera, new THREE.Vector3()) : (a.heldGun?.userData.anchors?.eject?.getWorldPosition(new THREE.Vector3()) || a.eye.clone());
    const right = _v2.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw));
    const vel = right.clone().multiplyScalar(2 + Math.random()).add(new THREE.Vector3(0, 2 + Math.random(), 0)).add(_fwd.set(-Math.sin(a.yaw), 0, -Math.cos(a.yaw)).multiplyScalar(-0.5));
    this.fx.casing(this._shellFactory || (this._shellFactory = (k) => { const m = buildShell(k); m.castShadow = false; return m; }), pos, vel, kind);
  }

  makeGrenadeMesh(type) {
    const g = buildGun(type);
    g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    return g;
  }

  addProjectile(p) { this.projectiles.push(p); }

  onShot(a, res) {
    // gunshots alert bots nearby; suppressed weapons are quiet
    const quiet = a.weapon.def.sound === 'm4s';
    for (const b of this.actors) if (b.bot && b.alive && b !== a && this.isEnemy(b, a)) {
      const d = b.pos.distanceTo(a.pos);
      if (d < (quiet ? 14 : 45)) b.bot.hear(a.pos);
    }
    a.revealT = 1.2; // minimap reveal
  }

  shake(pos, amount) {
    const d = pos.distanceTo(this.camera.position);
    if (d < 25) this.shakeAmt = Math.max(this.shakeAmt, amount * (1 - d / 25));
  }

  zombieSkill(a) {
    if ((a.skillCd || 0) > 0) return;
    a.sprintT = 4; a.skillCd = 15;
    Audio.play('scream', { pos: a.isPlayer ? null : a.eye, volume: 0.8 });
    if (a.isPlayer) this.hud.toast('疾跑技能发动！');
  }

  respawnPoint(team) {
    const list = this.meta.spawns[team] || this.meta.spawns.ffa || this.meta.spawns.red;
    // pick the spawn farthest from enemies among a few random candidates
    let best = list[0], bestScore = -Infinity;
    for (let i = 0; i < 5; i++) {
      const sp = list[Math.floor(Math.random() * list.length)];
      let minD = 1e9;
      for (const a of this.actors) if (a.alive && a.team !== team) minD = Math.min(minD, Math.hypot(a.pos.x - sp[0], a.pos.z - sp[2]));
      const occupied = this.actors.some((a) => a.alive && Math.hypot(a.pos.x - sp[0], a.pos.z - sp[2]) < 0.9);
      const score = Math.min(minD, 40) - (occupied ? 100 : 0) + Math.random() * 3;
      if (score > bestScore) { bestScore = score; best = sp; }
    }
    return best;
  }

  // ---------------- frame ----------------
  frame() {
    if (!this.running) return;
    const rawDt = this.clock.getDelta();
    const dt = Math.min(rawDt, 0.05);
    this.lastDt = this.paused ? 0 : dt;
    if (!this.paused) this.update(dt);
    this.render();
    this.input.endFrame();
  }

  update(dt) {
    this.time += dt;
    const inp = this.input, p = this.player;

    // ---- player control ----
    if (!this.ended) this.updatePlayer(dt);

    // ---- bots ----
    // path budget
    let budget = 4;
    while (budget-- > 0 && this.pathQueue.length) { const b = this.pathQueue.shift(); if (b.a.alive) b.computePath(); }
    for (const a of this.actors) {
      if (a.isPlayer) continue;
      if (!a.alive) continue;
      if (this.mode.frozen?.(a)) { a.move(dt, _v.set(0, 0, 0), false, this.world); continue; }
      const r = a.bot ? a.bot.update(dt) : null;
      a.move(dt, r ? r.wish : _v.set(0, 0, 0), r ? r.jump : false, this.world);
      updateWeapon(this, a, dt, a.bot.input);
    }

    // ---- timers, separation, kill plane ----
    for (const a of this.actors) {
      if (!a.alive) continue;
      a.protectT = Math.max(0, a.protectT - dt);
      a.flashT = Math.max(0, a.flashT - dt);
      if (a.sprintT > 0) a.sprintT -= dt;
      if (a.skillCd > 0) a.skillCd -= dt;
      if (a.revealT > 0) a.revealT -= dt;
      if (a.pos.y < this.killY) this.kill(a, a.lastAttacker && this.time - a.lastHurtT < 5 ? a.lastAttacker : null, { weapon: 'fall' });
    }
    this.separate();

    // ---- projectiles ----
    for (const pr of this.projectiles) pr.update(dt);
    this.projectiles = this.projectiles.filter((x) => !x.dead);
    for (const d of this.drops) d.update(dt);
    this.drops = this.drops.filter((x) => !x.dead);
    for (const d of this.drums) d.update(dt);
    this.debris.update(dt, this.world);

    // ---- mode ----
    this.mode.update(dt);
    this.streaks.update(dt);

    // ---- animate models ----
    for (const a of this.actors) this.animateActor(a, dt);

    this.mb.animated.forEach((x) => x.update(dt, this.time));
    this.fx.update(dt, this.camera, this.world);
  }

  updatePlayer(dt) {
    const inp = this.input, p = this.player, s = this.settings;
    if (inp.hit('Tab') || inp.down('Tab')) this.hud.showScores(true); else this.hud.showScores(false);
    if (inp.hit('Escape')) { this.setPaused(true); return; }
    if (inp.hit('KeyB') && this.mode.canBuy?.(p)) this.hud.openLoadout(this);
    if (!p.alive) {
      // spectate / death cam
      if (this.deathCam) this.deathCam.t += dt;
      return;
    }
    if (this.mode.frozen?.(p)) { p.move(dt, _v.set(0, 0, 0), false, this.world); return; }
    // look
    const zoom = p.scope && p.weapon?.def.zoom ? p.weapon.def.zoom[p.scope - 1] : 1 + (p.ads || 0) * 0.3;
    const sens = s.sensitivity * 0.0022 / (zoom > 1 ? zoom * 0.8 : 1);
    p.yaw -= inp.mouse.dx * sens;
    p.pitch = THREE.MathUtils.clamp(p.pitch - inp.mouse.dy * sens * (s.invertY ? -1 : 1), -1.45, 1.45);
    // move
    let fx = 0, fz = 0;
    if (inp.down('KeyW')) fz -= 1;
    if (inp.down('KeyS')) fz += 1;
    if (inp.down('KeyA')) fx -= 1;
    if (inp.down('KeyD')) fx += 1;
    const c = Math.cos(p.yaw), sn = Math.sin(p.yaw);
    _v.set(fx * c + fz * sn, 0, -fx * sn + fz * c);
    if (_v.lengthSq() > 0) _v.normalize();
    const wantC = inp.down('ControlLeft') || inp.down('KeyC'), hitC = inp.hit('ControlLeft') || inp.hit('KeyC');
    // sprint: double-tap W (or Shift, depending on the setting); it needs forward motion and free hands
    const shift = inp.down('ShiftLeft'), shiftRuns = s.shiftMode === 'sprint';
    if (inp.hit('KeyW')) { if (this.time - (this._tapW || -9) < 0.28) this._runTap = true; this._tapW = this.time; }
    if (!inp.down('KeyW')) this._runTap = false;
    p.sprinting = !p.zombie && fz < 0 && p.crouch < 0.3 && !p.adsHeld && !p.scope && p.reloadT <= 0 && !inp.mouse.left && !p.sliding && ((shiftRuns && shift) || this._runTap) && (p.onGround || p.sprinting);
    p.walking = shiftRuns ? inp.down('AltLeft') : shift && !this._runTap;
    p.slideCd = Math.max(0, (p.slideCd || 0) - dt);
    if (hitC && p.onGround && !p.zombie && p.moveSpeed > 5.4 && p.slideCd <= 0 && (p.sprinting || this._wasSprint > 0)) {
      p.sliding = true; p.slideT = 0.8; p.slideCd = 1.3; p.slideDir.set(p.vel.x, 0, p.vel.z).normalize(); p.sprinting = false;
      Audio.play('slide', { volume: 0.55 });
    }
    this._wasSprint = p.sprinting ? 0.15 : Math.max(0, (this._wasSprint || 0) - dt);
    if (p.sliding && !wantC && p.slideT < 0.45) p.sliding = false;
    p.wantCrouch = wantC || p.sliding;
    const jumpKey = inp.down('Space');
    if ((inp.hit('Space') || (jumpKey && !p.onGround)) && fz < 0 && p.tryMantle(_v2.set(-sn, 0, -c), this.world)) { Audio.play('mantle', { volume: 0.6 }); this.view.drawT = 0.75; }
    p.move(dt, _v, jumpKey, this.world);
    if (p.jumped) { p.jumped = false; Audio.play('cloth', { volume: 0.4 }); }
    if (p.landed) { this.cam.dipV -= p.landed * 1.5; Audio.play('jump_land', { volume: 0.25 + p.landed * 0.4 }); }
    // weapon input
    if (!p.zombie) {
      if (inp.hit('Digit1')) switchWeapon(p, 'primary');
      if (inp.hit('Digit2')) switchWeapon(p, 'secondary');
      if (inp.hit('Digit3')) switchWeapon(p, 'melee');
      if (inp.hit('Digit4')) switchWeapon(p, 'grenade');
      if (inp.hit('KeyQ')) switchWeapon(p, p.lastSlot);
      if (inp.mouse.wheel) {
        const order = ['primary', 'secondary', 'melee', 'grenade'].filter((k) => p.slots[k] && (k !== 'grenade' || p.slots[k].count > 0));
        const i = order.indexOf(p.cur);
        switchWeapon(p, order[(i + (inp.mouse.wheel > 0 ? 1 : -1) + order.length) % order.length]);
      }
    } else if (inp.hit('KeyF') || inp.hit('KeyG')) this.zombieSkill(p);
    const winput = this._pin || (this._pin = {});
    winput.fire = inp.mouse.left; winput.fire2 = inp.mouse.right;
    winput.firePressed = inp.mouse.leftPressed; winput.fire2Pressed = inp.mouse.rightPressed;
    winput.reload = inp.hit('KeyR');
    p.adsHeld = !p.zombie && !!p.weapon?.def.mag && !p.weapon.def.zoom && (s.adsToggle ? (this._adsOn = inp.mouse.rightPressed ? !this._adsOn : this._adsOn && !p.sprinting && p.switchT <= 0) : inp.mouse.right);
    if (!p.zombie && inp.hit('KeyF')) emit(p, 'inspect');
    this.drop = p.zombie || this.mode.noDrops ? null : this.lookedAtDrop();
    if (this.drop && inp.hit('KeyE') && !this.mode.usingE?.(p)) this.pickUp(this.drop);
    if (!p.zombie && this.streaksOn() && (inp.hit('KeyG') || inp.hit('Digit5'))) this.streaks.use(p);
    if (p.flashT > 2.5) { /* blinded: still can shoot */ }
    const before = p.cur;
    updateWeapon(this, p, dt, winput);
    if (p.cur !== before) this.view.equip(p);
    this.mode.playerUse?.(p, inp.down('KeyE'), dt);
    // footsteps
    if (p.onGround && p.moveSpeed > 2.2 && !p.walking && p.crouch < 0.5) {
      if (p.stepDist - (p.lastStep || 0) > (p.sprinting ? 2.5 : 2.05) && !p.sliding) { Audio.play('rattle', { volume: p.sprinting ? 0.14 : 0.05 }); p.lastStep = p.stepDist; Audio.step(p.groundMat, null, true, 0.4); }
    }
  }

  animateActor(a, dt) {
    const m = a.model;
    if (!m) return;
    // bots' footsteps
    if (!a.isPlayer && a.alive && a.onGround && a.moveSpeed > 2.5 && !a.walking && a.crouch < 0.5) {
      if (a.stepDist - (a.lastStep || 0) > 2.1) { a.lastStep = a.stepDist; if (a.pos.distanceTo(this.camera.position) < 35) Audio.step(a.zombie ? 'concrete' : a.groundMat, a.pos, false, a.zombie ? 0.5 : 0.4); }
    }
    let firing = false, reloading = a.reloadT > 0;
    if (a.events.length) {
      for (const e of a.events) {
        if (e === 'fire') firing = true;
        if (a.isPlayer) { if (e === 'draw') this.view.equip(a); this.view.onEvent(e, a); }
        if (e === 'draw' && !a.isPlayer) this.updateHeldWeapon(a);
        if ((e === 'melee' || e === 'meleeHeavy') && m.attack && !a.zombie) m.attack();
      }
      a.events.length = 0;
    }
    a.firedThisFrame = false;
    if (!a.isPlayer && a.heldKey !== (a.weapon ? a.weapon.id : 'none')) this.updateHeldWeapon(a);
    m.root.position.copy(a.pos);
    if (a.alive) m.root.rotation.y = a.yaw;
    if (!a.alive && m.ragdoll?.asleep) return;
    // skip animation work for far invisible actors
    const d2 = a.pos.distanceToSquared(this.camera.position), far = d2 > 90 * 90;
    m.setDistance(Math.sqrt(d2) * (this.camera.fov / 72));
    if (!far || !a.alive) {
      const st = this._st || (this._st = {});
      st.speed = a.moveSpeed; st.moveX = a.localMove.x; st.moveZ = a.localMove.z;
      st.crouch = a.crouch > 0.5; st.airborne = !a.onGround && !a.mantle; st.pitch = a.pitch + THREE.MathUtils.degToRad(a.recoil * 0.5);
      st.firing = firing; st.reloading = reloading; st.alive = a.alive;
      m.update(dt, st);
      m.root.updateMatrixWorld(true);
    }
    // spawn protection shimmer
    if (m.setHighlight) {
      const want = a.protectT > 0 ? 0x66ccff : a.hero ? 0xffcc33 : null;
      if (want !== a._hl) { m.setHighlight(want); a._hl = want; }
    }
  }

  separate() {
    const A = this.actors;
    for (let i = 0; i < A.length; i++) {
      const a = A[i]; if (!a.alive) continue;
      for (let j = i + 1; j < A.length; j++) {
        const b = A[j]; if (!b.alive) continue;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const r = a.radius + b.radius;
        if (Math.abs(b.pos.y - a.pos.y) > 1.6) continue;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r || d2 < 1e-8) continue;
        const d = Math.sqrt(d2), push = (r - d) * 0.5;
        const nx = dx / d, nz = dz / d;
        a.pos.x -= nx * push; a.pos.z -= nz * push;
        b.pos.x += nx * push; b.pos.z += nz * push;
      }
    }
  }

  // eye position, head movement and the feel of recoil, hits and landings
  placeCamera(p, dt) {
    const cam = this.camera, C = this.cam, k = (r) => 1 - Math.exp(-dt * r);
    const ads = p.weapon?.def.zoom ? (p.scope ? 1 : 0) : p.ads || 0;
    // the view follows part of the recoil from the hip and all of it down the sights, smoothed so shots push instead of snapping
    const f = THREE.MathUtils.lerp(0.4, 1, ads);
    C.rec += (p.recoil * f - C.rec) * k(26); C.recYaw += (p.recoilYaw * f - C.recYaw) * k(22);
    C.dipV += (-C.dip * 130 - C.dipV * 13) * dt; C.dip += C.dipV * dt;
    C.punchX *= 1 - k(8); C.punchZ *= 1 - k(7);
    C.slide += ((p.sliding ? 1 : 0) - C.slide) * k(9);
    const moving = Math.min(1, p.moveSpeed / 5) * (p.onGround && !p.sliding ? 1 : 0), run = p.sprinting ? 1 : 0;
    C.step += (moving - C.step) * k(8);
    const ph = p.stepDist * 1.55, bob = (1 - ads * 0.85) * (this.settings.bob ?? 1), side = Math.cos(p.yaw), fwd = -Math.sin(p.yaw);
    const bx = Math.sin(ph) * 0.016 * C.step * bob * (1 + run), by = -Math.abs(Math.cos(ph)) * 0.022 * C.step * bob * (1 + run * 0.8);
    C.roll += ((-p.localMove.x * 0.011 * moving + C.slide * 0.055 + (p.mantle ? 0.05 : 0)) - C.roll) * k(8);
    cam.position.set(p.pos.x + side * bx, p.pos.y + p.eyeHeight + by + C.dip, p.pos.z + fwd * bx);
    cam.rotation.set(
      p.pitch + THREE.MathUtils.degToRad(C.rec) + C.punchX + C.dip * 0.25 + (p.mantle ? -0.12 * Math.sin(p.mantle.t / p.mantle.dur * Math.PI) : 0),
      p.yaw + THREE.MathUtils.degToRad(C.recYaw),
      C.roll + C.punchZ + Math.sin(ph) * 0.004 * C.step * bob * (1 + run * 2));
  }

  deathCamera(p, dt) {
    const dc = this.deathCam, cam = this.camera, rag = p.model?.ragdoll;
    const body = rag ? rag.p[1] : _v2.copy(p.pos).setY(p.pos.y + 0.6);
    // pull back over the body, stop at walls, then turn to the killer
    if (!dc.dir) { dc.dir = new THREE.Vector3(dc.killer ? p.pos.x - dc.killer.pos.x : Math.sin(p.yaw), 0, dc.killer ? p.pos.z - dc.killer.pos.z : Math.cos(p.yaw)).normalize().setY(0.62).normalize(); }
    const u = Math.min(1, dc.t / 0.9), want = 0.4 + 2.6 * u * (2 - u), wall = this.world.raycast(body, dc.dir, want + 0.25);
    _v.copy(body).addScaledVector(dc.dir, Math.max(0.25, wall ? wall.t - 0.25 : want));
    cam.position.lerp(_v, 1 - Math.exp(-dt * 9));
    const look = dc.killer && dc.t > 1.1 ? _v.copy(dc.killer.pos).setY(dc.killer.pos.y + 1.3) : body;
    this._lookM ||= new THREE.Matrix4(); this._lookQ ||= new THREE.Quaternion();
    this._lookQ.setFromRotationMatrix(this._lookM.lookAt(cam.position, look, UP));
    cam.quaternion.slerp(this._lookQ, 1 - Math.exp(-dt * 6));
  }

  render() {
    const p = this.player, cam = this.camera, dt = this.lastDt || 0;
    if (p) {
      if (p.alive || !this.deathCam) this.placeCamera(p, dt);
      else this.deathCamera(p, dt);
      // trauma shake: smooth pseudo-random wobble instead of per-frame jitter
      if (this.shakeAmt > 0.001) {
        const t = this.time * 31, s = this.shakeAmt * this.shakeAmt + this.shakeAmt * 0.3;
        cam.rotateX(Math.sin(t * 1.13) * Math.cos(t * 0.71) * 0.028 * s); cam.rotateY(Math.sin(t * 0.93 + 2) * 0.024 * s); cam.rotateZ(Math.sin(t * 1.31 + 4) * 0.035 * s);
        this.shakeAmt = Math.max(0, this.shakeAmt - dt * 1.7);
      }
      // FOV: scope magnification, iron-sight zoom, sprint and slide stretch
      const w = p.weapon?.def, scoped = p.alive && w?.zoom, base = this.settings.fov;
      const zoom = scoped ? (p.scope && p.scopeReady ? w.zoom[p.scope - 1] : 1 + (p.ads || 0) * 0.25) : 1 + (p.alive ? p.ads || 0 : 0) * ((w?.adsZoom || 1.28) - 1);
      const want = base / zoom + (p.alive ? (p.sprinting ? 5 : 0) + (p.sliding ? 8 : 0) : 0);
      this.cam.fov = scoped && p.scope ? want : THREE.MathUtils.lerp(this.cam.fov, want, 1 - Math.exp(-dt * 14));
      if (Math.abs(cam.fov - this.cam.fov) > 0.01) {
        cam.fov = this.cam.fov; cam.updateProjectionMatrix();
        this.fx.add.mat.uniforms.scale.value = this.fx.alpha.mat.uniforms.scale.value = innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
      }
      cam.updateMatrixWorld();
      _fwd.set(0, 0, -1).applyQuaternion(cam.quaternion);
      _up.set(0, 1, 0).applyQuaternion(cam.quaternion);
      Audio.setListener(cam.position, _fwd, _up);
      const V = this._viewEnv || (this._viewEnv = { dx: 0, dy: 0, camera: cam, wallDist: 9 });
      V.dx = this.paused ? 0 : this.input.mouse.dx; V.dy = this.paused ? 0 : this.input.mouse.dy;
      V.wallDist = p.alive ? this.world.raycast(p.eye, _fwd, 1.2)?.t ?? 9 : 9;
      this.view.update(dt, p, V);
      if (this.view.heat > 0.55 && p.alive && !this.paused && Math.random() < 0.5 && this.view.root.visible) this.fx.wisp(this.view.muzzleWorld(cam, _v2), this.view.heat);
      this.hud.update(this);
    }
    const post = this.renderer.post;
    post.autoExposure = true;
    post.lowHealth = p && p.alive && !p.isZombie ? THREE.MathUtils.clamp(1 - p.hp / (p.maxHp * 0.35), 0, 1) : 0;
    post.aim = p?.alive && !p.weapon?.def.zoom ? p.ads || 0 : 0;
    post.render(this.scene, cam, p && p.alive && this.view.root.visible ? this.view : null);
  }

  endMatch(result) {
    if (this.ended) return;
    this.ended = true;
    this.input.unlock();
    setTimeout(() => this.hud.showResults(this, result), 1800);
  }
}
