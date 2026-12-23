// Kill-streak support for respawn modes, plus combat medals. Streak rewards queue up and are called in with G.
import * as THREE from 'three';
import { Audio } from '../audio/index.js';

export const STREAKS = {
  scan: { need: 3, name: '侦察扫描', tip: '12 秒内在雷达上显示所有敌人' },
  resupply: { need: 5, name: '火力补给', tip: '弹药全满、护甲恢复，并在 12 秒内提高伤害' },
  strike: { need: 7, name: '空中打击', tip: '沿准星方向投下一排炸弹' },
};

export class Streaks {
  constructor(game) { this.game = game; this.ready = []; this.scanT = 0; this.bombs = []; this.firstBlood = false; }

  // called for every kill in the match
  onKill(victim, killer, info) {
    const g = this.game, p = g.player;
    if (!killer || killer === victim) return;
    if (!this.firstBlood) { this.firstBlood = true; if (killer.isPlayer) this.medal('首杀', 50); }
    if (victim.isPlayer) this.nemesis = killer;
    if (!killer.isPlayer) return;
    if (info.headshot && info.dist > 35) this.medal('远距离爆头', 75);
    else if (info.dist > 45) this.medal('远程击杀', 50);
    if (info.wallbang) this.medal('穿墙击杀', 60);
    if (info.weapon === 'drum') this.medal('就地取材', 60);
    if (p.hp <= 20 && p.alive) this.medal('绝地反击', 50);
    if (p.sliding || !p.onGround) this.medal('动中取敌', 50);
    if (this.nemesis === victim) { this.medal('复仇', 40); this.nemesis = null; }
    for (const [id, s] of Object.entries(STREAKS)) if (p.streak === s.need && info.weapon !== 'strike') {
      this.ready.push(id);
      g.hud.toast(`${s.need} 连杀 · ${s.name} 就绪，按 G 使用`);
      Audio.play('streak', { volume: 0.6 });
    }
  }
  medal(text, points) {
    const p = this.game.player;
    p.medals = (p.medals || 0) + 1;
    p.bonus = (p.bonus || 0) + points;
    this.game.hud.medal(text, points);
  }

  use(p) {
    const id = this.ready.pop(), g = this.game;
    if (!id) return;
    g.hud.bigMessage(STREAKS[id].name, STREAKS[id].tip, 1.8);
    if (id === 'scan') { this.scanT = 12; Audio.play('radar', { volume: 0.6 }); }
    else if (id === 'resupply') {
      p.armor = 100; p.hp = Math.min(p.maxHp, p.hp + 40);
      for (const s of Object.values(p.slots)) if (s) { if (s.def.mag) { s.ammo = s.def.mag; s.reserve = Math.max(s.reserve, s.def.reserve); } else if (s.def.count) s.count = s.def.count; }
      p.chestBuff = { dmg: 1.35, t: 12 };
      Audio.play('chest', { volume: 0.6 });
    } else this.callStrike(p);
  }
  callStrike(p) {
    const g = this.game, dir = p.aimDir(new THREE.Vector3()), hit = g.world.raycast(p.eye, dir, 120);
    const c = hit ? hit.point : p.eye.clone().addScaledVector(dir, 45);
    dir.setY(0).normalize();
    Audio.play('jet', { volume: 0.9 });
    for (let i = 0; i < 7; i++) {
      const q = c.clone().addScaledVector(dir, (i - 2) * 4.2); q.x += (Math.random() - 0.5) * 3; q.z += (Math.random() - 0.5) * 3;
      this.bombs.push({ at: 1.7 + i * 0.16, x: q.x, z: q.z, owner: p });
    }
  }

  update(dt) {
    const g = this.game;
    if (this.scanT > 0) { this.scanT -= dt; for (const a of g.actors) if (a.alive && g.isEnemy(g.player, a)) a.revealT = Math.max(a.revealT || 0, 0.3); }
    for (const b of this.bombs) {
      b.at -= dt;
      if (b.at > 0) continue;
      b.done = true;
      const y = g.world.groundHeight(b.x, b.z, 60);
      if (y > g.killY) g.explode(new THREE.Vector3(b.x, y + 0.3, b.z), { radius: 6, damage: 150, owner: b.owner, weapon: 'strike', scale: 1.3 });
    }
    this.bombs = this.bombs.filter((b) => !b.done);
  }
}
