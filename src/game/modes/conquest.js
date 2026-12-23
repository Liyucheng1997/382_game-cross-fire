// 据点争夺: three capture points. Standing on a point turns it; every held point earns score each second.
import * as THREE from 'three';
import { BaseMode, TEAM_NAMES } from './base.js';
import { Audio } from '../../audio/index.js';

const RADIUS = 4.6, CAPTURE = 5.5;
const COLORS = { red: new THREE.Color(1.0, 0.16, 0.08), blue: new THREE.Color(0.1, 0.42, 1.0), none: new THREE.Color(0.75, 0.75, 0.7) };

class Point {
  constructor(game, letter, pos) {
    this.letter = letter; this.pos = pos; this.owner = null; this.p = 0;      // p: -1 fully red .. +1 fully blue
    this.group = new THREE.Group(); this.group.position.copy(pos);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(RADIUS - 0.12, RADIUS, 72).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
    this.ring.position.y = 0.05;
    // light curtain that fades upward
    const c = new THREE.CylinderGeometry(RADIUS - 0.06, RADIUS - 0.06, 1.1, 72, 1, true), a = new Float32Array(c.attributes.position.count * 4);
    for (let i = 0; i < c.attributes.position.count; i++) a.set([1, 1, 1, c.attributes.position.getY(i) > 0 ? 0 : 0.34], i * 4);
    c.setAttribute('color', new THREE.BufferAttribute(a, 4)); c.translate(0, 0.58, 0);
    this.wall = new THREE.Mesh(c, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    this.group.add(this.ring, this.wall);
    game.scene.add(this.group);
  }
  tint(time) {
    const c = this.p > 0 ? COLORS.blue : COLORS.red, k = Math.abs(this.p), pulse = this.contested ? 0.6 + 0.4 * Math.sin(time * 9) : 1;
    this.ring.material.color.copy(COLORS.none).lerp(c, k).multiplyScalar(1.7 * pulse);
    this.wall.material.color.copy(this.ring.material.color).multiplyScalar(0.6);
  }
}

export class ConquestMode extends BaseMode {
  constructor(game, cfg) {
    super(game, cfg);
    this.id = 'conquest'; this.name = '据点争夺';
    this.target = cfg.limit || 250;
    this.score = { red: 0, blue: 0 };
    this.tick = 0;
  }
  setup() {
    const g = this.game;
    this.points = this.choosePoints().map((p, i) => new Point(g, 'ABC'[i], p));
    this.createTeams('red', 'blue', Math.max(1, this.cfg.botsPerTeam || 6), this.cfg.team || 'blue');
    this.spawnAll();
    Audio.play('round_start', { volume: 0.6 });
    g.hud.bigMessage('据点争夺', `占领 A、B、C 三个据点，先得 ${this.target} 分获胜`, 3);
  }
  // spread three reachable spots across the map, balanced between both spawns
  choosePoints() {
    const g = this.game, mean = (l) => l.reduce((a, s) => [a[0] + s[0] / l.length, a[1] + s[2] / l.length], [0, 0]);
    const R = mean(g.meta.spawns.red), B = mean(g.meta.spawns.blue), d = (p, q) => Math.hypot(p[0] - q[0], p[2] - q[1]);
    const open = (h) => [[2, 0], [-2, 0], [0, 2], [0, -2]].filter(([x, z]) => Math.abs(g.world.groundHeight(h[0] + x, h[2] + z, h[1] + 1) - h[1]) < 0.6).length;
    const list = (g.meta.hotspots || []).filter((h) => open(h) >= 3 && d(h, R) > 11 && d(h, B) > 11);
    while (list.length < 12) { const q = g.nav.randomPoint(); list.push([q.x, q.y, q.z]); }
    const bias = (h) => (d(h, R) - d(h, B)) / (d(h, R) + d(h, B));
    const near = (want, taken) => list.filter((h) => taken.every((t) => Math.hypot(t[0] - h[0], t[2] - h[2]) > 14)).sort((a, b) => Math.abs(bias(a) - want) - Math.abs(bias(b) - want))[0] || list[taken.length];
    const mid = near(0, []), a = near(-0.32, [mid]), c = near(0.32, [mid, a]);
    return [a, mid, c].map((h) => new THREE.Vector3(h[0], h[1], h[2]));
  }
  respawnDelay() { return 4; }
  canBuy(p) { return !p.alive || p.protectT > 0; }
  update(dt) {
    if (this.over) return;
    const g = this.game;
    this.handleRespawns(dt);
    for (const q of this.points) {
      let r = 0, b = 0;
      for (const a of g.actors) if (a.alive && Math.abs(a.pos.y - q.pos.y) < 2.5 && Math.hypot(a.pos.x - q.pos.x, a.pos.z - q.pos.z) < RADIUS) a.team === 'red' ? r++ : b++;
      q.contested = r > 0 && b > 0;
      q.playerOn = g.player.alive && Math.hypot(g.player.pos.x - q.pos.x, g.player.pos.z - q.pos.z) < RADIUS && Math.abs(g.player.pos.y - q.pos.y) < 2.5;
      const push = Math.max(-3, Math.min(3, b - r));
      if (push && !q.contested) q.p = Math.max(-1, Math.min(1, q.p + Math.sign(push) * dt / CAPTURE * (0.7 + Math.abs(push) * 0.3)));
      const owner = q.p >= 1 ? 'blue' : q.p <= -1 ? 'red' : q.owner === 'blue' && q.p <= 0 || q.owner === 'red' && q.p >= 0 ? null : q.owner;
      if (owner !== q.owner) this.flip(q, owner);
      q.tint(g.time);
    }
    this.tick += dt;
    if (this.tick >= 1) { this.tick -= 1; for (const q of this.points) if (q.owner) this.score[q.owner]++; }
    if (Math.max(this.score.red, this.score.blue) >= this.target || this.tickTimer(dt)) {
      const { red, blue } = this.score, win = red === blue ? null : red > blue ? 'red' : 'blue';
      this.finish({ winner: win, text: win ? `${TEAM_NAMES[win]}胜利  ${red} : ${blue}` : '平局', playerWon: win === g.player.team });
    }
  }
  flip(q, owner) {
    const g = this.game, mine = g.player.team, was = q.owner;
    q.owner = owner;
    if (owner) {
      for (const a of g.actors) if (a.alive && a.team === owner && a.pos.distanceTo(q.pos) < RADIUS + 1) a.score += 3;
      if (q.playerOn && owner === mine) g.streaks.medal(`占领据点 ${q.letter}`, 100);
      g.hud.toast(owner === mine ? `我方占领了据点 ${q.letter}` : `敌方占领了据点 ${q.letter}`);
      Audio.play(owner === mine ? 'capture' : 'capture_lost', { volume: 0.5 });
    } else if (was === mine) g.hud.toast(`据点 ${q.letter} 失守！`);
  }
  botGoal(brain) {
    const a = brain.a, t = this.game.time;
    if (!brain.point || t > brain.pointT) {
      const w = this.points.map((q) => a.pos.distanceTo(q.pos) * (q.owner === a.team ? (q.contested ? 0.6 : 5) : 1) * (0.6 + Math.random() * 0.8));
      brain.point = this.points[w.indexOf(Math.min(...w))];
      brain.pointT = t + 16 + Math.random() * 8;
      const r = Math.random() * 2.6, an = Math.random() * 6.28;
      brain.pointAt = new THREE.Vector3(brain.point.pos.x + Math.cos(an) * r, brain.point.pos.y, brain.point.pos.z + Math.sin(an) * r);
      brain.task = { radius: 1.4 };
    }
    if (brain.point.owner === a.team && !brain.point.contested && a.pos.distanceTo(brain.point.pos) < 4 && Math.random() < 0.03) brain.pointT = 0;   // taken: push on to the next one
    return brain.pointAt;
  }
  markers() { return this.points.map((q) => ({ pos: q.pos, label: q.letter, cls: q.owner || 'none', p: Math.abs(q.p), side: q.p > 0 ? 'blue' : 'red', hot: q.contested })); }
  hudInfo() {
    const on = this.points.find((q) => q.playerOn);
    return {
      type: 'teams', left: { name: TEAM_NAMES.red, score: this.score.red, cls: 'red' }, right: { name: TEAM_NAMES.blue, score: this.score.blue, cls: 'blue' }, time: this.timeLeft, goal: `目标 ${this.target}`,
      center: on ? (on.contested ? `据点 ${on.letter} 争夺中！` : on.owner === this.game.player.team ? `驻守据点 ${on.letter}` : `正在占领 ${on.letter}  ${Math.round(Math.max(0, on.p * (this.game.player.team === 'blue' ? 1 : -1)) * 100)}%`) : '',
    };
  }
}
