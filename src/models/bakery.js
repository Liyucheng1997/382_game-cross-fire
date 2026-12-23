// Background baking of character geometry. The lobby starts it; a match awaits whatever is still missing.
// If workers are unavailable everything falls back to building on demand on the main thread.
import * as THREE from 'three';
import { primeSoldier } from './soldier.js';
import { primeCreature } from './creature.js';

const jobs = new Map();
let pool = null, seq = 0;

function workers() {
  if (pool) return pool;
  pool = [];
  try {
    const n = Math.max(2, Math.min(5, (navigator.hardwareConcurrency || 4) - 2));
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./bake.worker.js', import.meta.url), { type: 'module' });
      w.queue = []; w.busy = null;
      w.onmessage = ({ data }) => { w.busy.done(data.lods); w.busy = null; next(); };
      w.onerror = (e) => { console.warn('[bakery] worker failed, building on demand', e.message); const b = w.busy; w.busy = null; w.dead = true; b?.done(null); next(); };
      pool.push(w);
    }
  } catch (e) { pool = []; }
  return pool;
}
const waiting = [];
function next() {
  for (const w of pool) if (!w.busy && !w.dead && waiting.length) { w.busy = waiting.shift(); w.postMessage(w.busy.msg); }
  if (pool.every((w) => w.dead)) while (waiting.length) waiting.shift().done(null);
}
function rebuild({ attrs, index }) {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(attrs)) g.setAttribute(name, new THREE.BufferAttribute(a.array, a.size));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}

// returns a promise that settles once this character's geometry is cached (or has to be built on demand)
export function bake(kind, args, urgent = false) {
  const key = kind + JSON.stringify(args);
  const known = jobs.get(key);
  if (known) {
    if (urgent) { const i = waiting.indexOf(known.job); if (i > 0) waiting.unshift(...waiting.splice(i, 1)); }
    return known.promise;
  }
  if (!workers().length) return Promise.resolve();
  const job = { msg: { id: ++seq, kind, args } };
  const promise = new Promise((resolve) => {
    job.done = (lods) => {
      if (lods) lods.forEach((l, i) => (kind === 'soldier' ? primeSoldier(args, i, rebuild(l)) : primeCreature(args, i, rebuild(l))));
      resolve();
    };
  });
  jobs.set(key, { promise, job });
  urgent ? waiting.unshift(job) : waiting.push(job);
  next();
  return promise;
}

export const SOLDIERS = ['blue', 'red'].flatMap((team) => [0, 1, 2, 3].map((variant) => ({ team, variant })));
export const CREATURES = [{ kind: 'normal', seed: 0 }, { kind: 'normal', seed: 1 }, { kind: 'normal', seed: 2 }, ...['fast', 'host', 'heavy', 'exploder', 'boss'].map((kind) => ({ kind, seed: 0 }))];
export function bakeAll() { for (const s of SOLDIERS) bake('soldier', s); for (const c of CREATURES) bake('zombie', c); }
export function bakeFor(mode) {
  const list = SOLDIERS.map((s) => bake('soldier', s, true));
  if (mode === 'zombie' || mode === 'challenge') list.push(...CREATURES.map((c) => bake('zombie', c, true)));
  return Promise.all(list);
}
