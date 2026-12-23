// Sculpts character geometry off the main thread. In: { id, kind: 'soldier'|'zombie', args }. Out: { id, lods: [{ attrs, index }] }.
import { createSoldier, createZombie } from './characters.js';

self.onmessage = ({ data }) => {
  const c = data.kind === 'soldier' ? createSoldier(data.args) : createZombie(data.args);
  const transfer = [];
  const lods = c.lods.map(({ geometry: g }) => {
    const attrs = {};
    for (const [name, a] of Object.entries(g.attributes)) { attrs[name] = { array: a.array, size: a.itemSize }; transfer.push(a.array.buffer); }
    transfer.push(g.index.array.buffer);
    return { attrs, index: g.index.array };
  });
  self.postMessage({ id: data.id, lods }, transfer);
};
