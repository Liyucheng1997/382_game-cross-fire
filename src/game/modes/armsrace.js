// 军备竞赛: free-for-all where every two kills hand you the next weapon. Finish the ladder with the knife to win.
// A melee kill knocks the victim one step down.
import { FFAMode } from './tdm.js';
import { Audio } from '../../audio/index.js';
import { weaponDef } from '../../data/weapons.js';

export const LADDER = ['mp5', 'uzi', 'p90', 'xm1014', 'm870', 'ak47', 'm4a1', 'an94', 'sg552', 'm249', 'svd', 'awm', 'deagle', 'glock18', 'usp', 'knife'];
const PER_LEVEL = 2;

export class ArmsRaceMode extends FFAMode {
  constructor(game, cfg) {
    super(game, cfg);
    this.id = 'arms'; this.name = '军备竞赛';
    this.noDrops = true;
    this.killLimit = Infinity;
  }
  loadoutFor(level) {
    const id = LADDER[Math.min(level, LADDER.length - 1)], slot = weaponDef(id).slot;
    return { primary: slot === 'primary' ? id : null, secondary: slot === 'secondary' ? id : null, melee: 'knife', grenade: null };
  }
  botLoadout() { return this.loadoutFor(0); }
  setup() {
    this.cfg.loadout = this.loadoutFor(0);
    super.setup();
    for (const a of this.game.actors) { a.level = 0; a.step = 0; }
    this.game.hud.bigMessage('军备竞赛', '每 2 次击杀升级一把武器，最后用军刀终结比赛', 3.5);
  }
  canBuy() { return false; }
  onKill(victim, killer, info) {
    if (!killer || killer === victim || this.over) return;
    if (info.melee && victim.level > 0) { victim.level--; victim.step = 0; victim.loadout = this.loadoutFor(victim.level); if (victim.isPlayer) this.game.hud.toast('被近战击杀，武器降级！'); }
    if (killer.level >= LADDER.length - 1) {
      if (info.melee) this.finish({ winner: killer.name, text: killer.isPlayer ? '你率先完成了军备竞赛！' : `${killer.name} 完成了军备竞赛`, playerWon: killer.isPlayer });
      return;
    }
    if (++killer.step < PER_LEVEL) return;
    killer.step = 0; killer.level++;
    killer.loadout = this.loadoutFor(killer.level);
    if (!killer.alive) return;
    killer.setLoadout(killer.loadout); killer.events.push('draw');
    if (killer.isPlayer) {
      this.game.view.equip(killer);
      Audio.play('streak', { volume: 0.5 });
      this.game.hud.toast(`升级！第 ${killer.level + 1} 级 · ${weaponDef(LADDER[killer.level]).name}`);
    }
  }
  rank() { return [...this.game.actors].sort((a, b) => b.level - a.level || b.step - a.step || b.kills - a.kills); }
  update(dt) {
    if (this.over) return;
    this.handleRespawns(dt, () => 'ffa');
    if (this.tickTimer(dt)) { const top = this.rank()[0]; this.finish({ winner: top.name, text: top.isPlayer ? '时间到，你的等级最高！' : `时间到，${top.name} 等级最高`, playerWon: top.isPlayer }); }
  }
  hudInfo() {
    const r = this.rank(), p = this.game.player, next = LADDER[p.level + 1];
    return { type: 'arms', leader: r[0], level: p.level + 1, total: LADDER.length, rank: r.indexOf(p) + 1, time: this.timeLeft, goal: next ? `下一把 ${weaponDef(next).name}（${p.step}/${PER_LEVEL}）` : '用军刀完成最后一击！' };
  }
}
