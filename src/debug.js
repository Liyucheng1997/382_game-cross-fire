// Dev-only helpers for automated checks: ?debug on the main page exposes window.dbg. Not loaded in normal play.
export function installDebug(app) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.dbg = {
    wait,
    async start(mode = 'tdm', map = 'transport', extra = {}) {
      Object.assign(app.room, { mode, map }, extra);
      await app.startMatch();
      document.querySelector('#clicklock').style.display = 'none';
      const g = app.game;
      g.input.lock = () => {}; g.input.locked = true; g.paused = false;
      return g;
    },
    // place the player and freeze the bots so a shot can be composed
    pose(x, y, z, yaw = 0, pitch = 0, { god = true, freeze = true } = {}) {
      const p = app.game.player;
      p.pos.set(x, y, z); p.vel.set(0, 0, 0); p.yaw = yaw; p.pitch = pitch;
      if (god) p.protectT = 1e9;
      for (const a of app.game.actors) if (a.bot) { a.bot._u ||= a.bot.update; a.bot.update = freeze ? () => ({ wish: { x: 0, y: 0, z: 0 }, jump: false }) : a.bot._u; if (freeze) Object.assign(a.bot.input, { fire: false, fire2: false }); }
    },
    async gun(id, aim = false) {
      const g = app.game, p = g.player;
      p.loadout = { primary: null, secondary: null, melee: 'knife', grenade: 'he' };
      const { WeaponState } = await import('./game/actor.js');
      const w = new WeaponState(id); p.slots[w.def.slot] = w; p.cur = w.def.slot; p.switchT = 0; p.reloadT = 0; p.scope = 0;
      g.view.equip(p); g.view.drawT = 0; g.input.mouse.right = aim;
      await wait(aim ? 900 : 350);
    },
    // advance the game by hand (works while the window is covered and requestAnimationFrame sleeps)
    async sim(seconds, dt = 1 / 60) {
      const g = app.game, n = Math.round(seconds / dt);
      g.renderer.setAnimationLoop(null);
      for (let i = 0; i < n && g.running; i++) {
        g.lastDt = dt; if (!g.paused) g.update(dt); g.render(); g.input.endFrame();
        if (i % 20 === 19) await wait(0);
      }
      await app.renderer.post.idle();
    },
    // let the bots play a whole stretch of a match without drawing; returns a short report
    async soak(mode, map, seconds = 60, extra = {}) {
      const errs = [], onErr = (e) => errs.push(String(e.message || e.reason));
      window.addEventListener('error', onErr); window.addEventListener('unhandledrejection', onErr);
      if (app.game) app.exitMatch();
      app.renderer.setAnimationLoop(null);
      const g = await this.start(mode, map, extra);
      g.renderer.setAnimationLoop(null);
      let worst = 0, nan = 0; const t0 = performance.now();
      try {
        for (let i = 0; i < seconds * 30; i++) {
          const t = performance.now(); g.lastDt = 1 / 30; g.update(1 / 30); if (i % 15 === 0) g.render(); g.input.endFrame(); worst = Math.max(worst, performance.now() - t);
          for (const a of g.actors) if (!Number.isFinite(a.pos.x + a.pos.y + a.pos.z)) nan++;
          if (i % 60 === 59) await wait(0);
          if (g.ended) break;
        }
      } catch (e) { errs.push(e.stack.split('\n').slice(0, 4).join(' | ')); }
      window.removeEventListener('error', onErr); window.removeEventListener('unhandledrejection', onErr);
      return { mode, map, simmed: Math.round(g.time), ended: g.ended, ms: Math.round(performance.now() - t0), worst: Math.round(worst), nan, kills: g.actors.reduce((s, a) => s + a.kills, 0), falls: g.actors.filter((a) => !a.alive).length, drums: g.drums.length + '/' + g.drums.filter((d) => d.dead).length, drops: g.drops.length, info: JSON.stringify(g.mode.hudInfo(), (k, v) => (k === 'me' || k === 'leader' ? v.name : v)).slice(0, 220), errs: errs.slice(0, 4) };
    },
    // milliseconds per frame: script time and script + GPU time, with every frame fully finished before the next
    async perf(frames = 40) {
      const g = app.game, r = app.renderer; let cpu = 0;
      g.renderer.setAnimationLoop(null);
      await r.post.idle();
      r.info.autoReset = false; r.info.reset();
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) { const t = performance.now(); g.lastDt = 1 / 60; g.update(1 / 60); g.render(); g.input.endFrame(); cpu += performance.now() - t; if (i % 10 === 9) { const gl = r.getContext(), px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } }
      const total = performance.now() - t0, c = r.info.render.calls / frames, k = r.info.render.triangles / frames / 1000;
      r.info.autoReset = true;
      return { cpuMs: +(cpu / frames).toFixed(2), totalMs: +(total / frames).toFixed(2), calls: Math.round(c), ktris: Math.round(k), programs: r.info.programs.length };
    },
  };
}
