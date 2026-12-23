// Three daily missions per calendar day, drawn deterministically from the pool.
export const POOL = [
  { id: 'kills', text: '累计击杀 30 名敌人', goal: 30, gp: 800, stat: (p) => p.kills },
  { id: 'heads', text: '完成 10 次爆头', goal: 10, gp: 900, stat: (p) => p.headshots },
  { id: 'wins', text: '赢得 2 场对局', goal: 2, gp: 1000, stat: (p, r) => (r.playerWon ? 1 : 0) },
  { id: 'medals', text: '获得 12 枚战斗奖章', goal: 12, gp: 900, stat: (p) => p.medals || 0 },
  { id: 'played', text: '完成 3 场对局', goal: 3, gp: 600, stat: () => 1 },
  { id: 'assists', text: '完成 8 次助攻', goal: 8, gp: 700, stat: (p) => p.assists || 0 },
  { id: 'arms', text: '在军备竞赛中达到第 8 级', goal: 1, gp: 900, stat: (p) => (p.level >= 7 ? 1 : 0) },
  { id: 'points', text: '在据点争夺中获胜', goal: 1, gp: 900, stat: (p, r, mode) => (mode === 'conquest' && r.playerWon ? 1 : 0) },
];
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

export function missions(profile) {
  const day = today();
  if (profile.daily?.day !== day) {
    let h = 7; for (const c of day) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const ids = POOL.map((m) => m.id), pick = [];
    while (pick.length < 3) { h = (h * 1103515245 + 12345) >>> 0; pick.push(ids.splice(h % ids.length, 1)[0]); }
    profile.daily = { day, list: pick.map((id) => ({ id, n: 0, done: false })) };
  }
  return profile.daily.list.map((s) => ({ ...POOL.find((m) => m.id === s.id), state: s }));
}
// returns the missions completed by this match; rewards are added to the profile
export function progress(profile, player, result, mode) {
  const done = [];
  for (const m of missions(profile)) {
    if (m.state.done) continue;
    m.state.n = Math.min(m.goal, m.state.n + m.stat(player, result, mode));
    if (m.state.n >= m.goal) { m.state.done = true; profile.gp += m.gp; done.push(m); }
  }
  return done;
}
