// Implicit-surface modeller: smooth-blended primitives -> watertight mesh (surface nets) with analytic normals, skin weights,
// ambient occlusion and per-vertex paint. Used for bodies, heads, hands and creatures.
//
// Primitives live in bone space and are moved to model space with the bone's bind matrix, so one description can be
// re-used for differently proportioned rigs.
import * as THREE from 'three';

const { abs, min, max, sqrt, floor, exp, hypot } = Math;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const mix = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- noise
function hash3(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function noise3(x, y, z) {
  const xi = floor(x), yi = floor(y), zi = floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const a = mix(mix(hash3(xi, yi, zi), hash3(xi + 1, yi, zi), u), mix(hash3(xi, yi + 1, zi), hash3(xi + 1, yi + 1, zi), u), v);
  const b = mix(mix(hash3(xi, yi, zi + 1), hash3(xi + 1, yi, zi + 1), u), mix(hash3(xi, yi + 1, zi + 1), hash3(xi + 1, yi + 1, zi + 1), u), v);
  return mix(a, b, w);
}
export const ridge = (x, y, z) => 1 - abs(noise3(x, y, z) * 2 - 1);
export function fbm(x, y, z, oct = 3) {
  let s = 0, a = 0.5, t = 0;
  for (let i = 0; i < oct; i++) { s += a * noise3(x, y, z); t += a; a *= 0.5; x *= 2.03; y *= 2.01; z *= 2.07; }
  return s / t;
}

// ---------------------------------------------------------------- primitives
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const CONE = 0, ELL = 1, BOX = 2;

export class Sculpt {
  // bones: ordered [{ name, matrix: Matrix4 (bind pose, model space) }]
  constructor(bones) {
    this.bones = bones;
    this.index = new Map(bones.map((b, i) => [b.name, i]));
    this.prims = [];
    this.displace = null;   // (x, y, z, primIndex) => metres added to the distance (positive carves)
    this.weightFalloff = 0.028;
  }
  _push(p, bone, o) {
    const i = this.index.get(bone);
    if (i === undefined) throw new Error('unknown bone ' + bone);
    p.bone = i;
    p.k = o.k ?? 0.02;
    p.cut = !!o.cut;
    p.tag = o.tag || '';
    p.w = o.w ?? 1;         // how strongly this primitive claims skin weight
    p.i = this.prims.length;
    this.prims.push(p);
    return this;
  }
  // round cone from a (radius ra) to b (radius rb)
  cone(bone, a, b, ra, rb, o = {}) {
    const M = this.bones[this.index.get(bone)].matrix;
    const A = _v.set(...a).applyMatrix4(M), ax = A.x, ay = A.y, az = A.z;
    const B = _v.set(...b).applyMatrix4(M);
    const dx = B.x - ax, dy = B.y - ay, dz = B.z - az, l2 = dx * dx + dy * dy + dz * dz || 1e-9;
    // optional flattening: squash across a model-space axis
    return this._push({ t: CONE, ax, ay, az, dx, dy, dz, l2, ra, rb, cx: ax + dx / 2, cy: ay + dy / 2, cz: az + dz / 2, R: sqrt(l2) / 2 + max(ra, rb) }, bone, o);
  }
  ball(bone, c, r, o = {}) { return this.cone(bone, c, c, r, r, o); }
  _framed(t, bone, c, s, rot, o) {
    const M = this.bones[this.index.get(bone)].matrix;
    _m.compose(_v.set(...c), _q.setFromEuler(_e.set(...(rot || [0, 0, 0]))), _w.set(1, 1, 1)).premultiply(M);
    const e = _m.elements;
    return this._push({
      t, cx: e[12], cy: e[13], cz: e[14], sx: s[0], sy: s[1], sz: s[2],
      m0: e[0], m1: e[1], m2: e[2], m4: e[4], m5: e[5], m6: e[6], m8: e[8], m9: e[9], m10: e[10],
      r: o.r ?? 0, R: hypot(s[0], s[1], s[2]),
    }, bone, o);
  }
  // ellipsoid, semi-axes s
  ell(bone, c, s, rot = null, o = {}) { return this._framed(ELL, bone, c, s, rot, o); }
  // rounded box, half extents s, corner radius o.r
  box(bone, c, s, rot = null, o = {}) { return this._framed(BOX, bone, c, s, rot, { r: min(...s) * 0.4, ...o }); }

  dist(p, x, y, z) {
    if (p.t === CONE) {
      const px = x - p.ax, py = y - p.ay, pz = z - p.az;
      const h = clamp((px * p.dx + py * p.dy + pz * p.dz) / p.l2, 0, 1);
      const qx = px - p.dx * h, qy = py - p.dy * h, qz = pz - p.dz * h;
      return sqrt(qx * qx + qy * qy + qz * qz) - (p.ra + (p.rb - p.ra) * h);
    }
    const X = x - p.cx, Y = y - p.cy, Z = z - p.cz;
    const lx = X * p.m0 + Y * p.m1 + Z * p.m2, ly = X * p.m4 + Y * p.m5 + Z * p.m6, lz = X * p.m8 + Y * p.m9 + Z * p.m10;
    if (p.t === ELL) {
      const a = lx / p.sx, b = ly / p.sy, c = lz / p.sz, k0 = sqrt(a * a + b * b + c * c);
      if (k0 < 1e-5) return -min(p.sx, p.sy, p.sz);
      const d = a / p.sx, e = b / p.sy, f = c / p.sz, k1 = sqrt(d * d + e * e + f * f);
      return k0 * (k0 - 1) / k1;
    }
    const qx = abs(lx) - p.sx + p.r, qy = abs(ly) - p.sy + p.r, qz = abs(lz) - p.sz + p.r;
    const ox = max(qx, 0), oy = max(qy, 0), oz = max(qz, 0);
    return sqrt(ox * ox + oy * oy + oz * oz) + min(max(qx, qy, qz), 0) - p.r;
  }

  field(x, y, z, list = this.prims, detail = true) {
    let d = 1e3, near = -1, nd = 1e3;
    for (let i = 0; i < list.length; i++) {
      const p = list[i], q = this.dist(p, x, y, z), k = p.k;
      if (p.cut) {
        const h = clamp(0.5 - 0.5 * (d + q) / k, 0, 1);
        d = mix(d, -q, h) + k * h * (1 - h);
      } else {
        if (q < nd) { nd = q; near = p.i; }
        if (d > 900) d = q;
        else {
          const h = clamp(0.5 + 0.5 * (q - d) / k, 0, 1);
          d = mix(q, d, h) - k * h * (1 - h);
        }
      }
    }
    this.near = near;
    if (detail && this.displace && abs(d) < 0.05) d += this.displace(x, y, z, near);
    return d;
  }

  // cell: grid size (m) · paint(ctx) fills ctx.color/rough/metal/pattern · returns plain arrays ready for MeshKit
  mesh(cell, paint, { bounds = null, normalEps = cell * 0.45 } = {}) {
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
    for (const p of this.prims) if (!p.cut) {
      x0 = min(x0, p.cx - p.R); y0 = min(y0, p.cy - p.R); z0 = min(z0, p.cz - p.R);
      x1 = max(x1, p.cx + p.R); y1 = max(y1, p.cy + p.R); z1 = max(z1, p.cz + p.R);
    }
    if (bounds) { x0 = max(x0, bounds[0]); y0 = max(y0, bounds[1]); z0 = max(z0, bounds[2]); x1 = min(x1, bounds[3]); y1 = min(y1, bounds[4]); z1 = min(z1, bounds[5]); }
    const pad = cell * 3, B = 8;
    x0 -= pad; y0 -= pad; z0 -= pad;
    const bx = Math.ceil((x1 + pad - x0) / cell / B), by = Math.ceil((y1 + pad - y0) / cell / B), bz = Math.ceil((z1 + pad - z0) / cell / B);
    const nx = bx * B + 1, ny = by * B + 1, nz = bz * B + 1;
    const val = new Float32Array(nx * ny * nz).fill(1);
    const active = [];
    const half = B * cell / 2, diag = half * 1.7321;
    const kMax = this.prims.reduce((a, p) => max(a, p.k), 0) + 0.012;
    for (let k = 0; k < bz; k++) for (let j = 0; j < by; j++) for (let i = 0; i < bx; i++) {
      const cx = x0 + (i * B) * cell + half, cy = y0 + (j * B) * cell + half, cz = z0 + (k * B) * cell + half;
      let dm = 1e3;
      const ds = this.prims.map((p) => { const q = this.dist(p, cx, cy, cz); if (!p.cut) dm = min(dm, q); return q; });
      if (dm > diag * 1.35 + kMax) continue;
      const list = this.prims.filter((p, n) => ds[n] < max(dm, 0) + diag * 2.4 + kMax);
      const c = this.field(cx, cy, cz, list, false);
      if (abs(c) > diag * 1.6 + kMax) {
        if (c < 0) for (let kk = 0; kk <= B; kk++) for (let jj = 0; jj <= B; jj++) for (let ii = 0; ii <= B; ii++) {
          const id = ((k * B + kk) * ny + j * B + jj) * nx + i * B + ii; if (val[id] === 1) val[id] = -0.5;
        }
        continue;
      }
      active.push([i * B, j * B, k * B, list]);
      for (let kk = 0; kk <= B; kk++) for (let jj = 0; jj <= B; jj++) for (let ii = 0; ii <= B; ii++) {
        const X = i * B + ii, Y = j * B + jj, Z = k * B + kk;
        val[(Z * ny + Y) * nx + X] = this.field(x0 + X * cell, y0 + Y * cell, z0 + Z * cell, list);
      }
    }

    // ---- surface nets: one vertex per crossed cell, one quad per crossed edge
    const vid = new Map(), pos = [], lists = [], quads = [];
    const ox = [0, 1, 0, 1, 0, 1, 0, 1], oy = [0, 0, 1, 1, 0, 0, 1, 1], oz = [0, 0, 0, 0, 1, 1, 1, 1];
    const E = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]];
    const c8 = new Float32Array(8);
    for (const [bX, bY, bZ, list] of active) {
      for (let kk = 0; kk < B; kk++) for (let jj = 0; jj < B; jj++) for (let ii = 0; ii < B; ii++) {
        const X = bX + ii, Y = bY + jj, Z = bZ + kk;
        let mask = 0;
        for (let n = 0; n < 8; n++) { c8[n] = val[((Z + oz[n]) * ny + Y + oy[n]) * nx + X + ox[n]]; if (c8[n] < 0) mask |= 1 << n; }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, c = 0;
        for (const [a, b] of E) {
          if ((c8[a] < 0) === (c8[b] < 0)) continue;
          const t = c8[a] / (c8[a] - c8[b]);
          sx += ox[a] + (ox[b] - ox[a]) * t; sy += oy[a] + (oy[b] - oy[a]) * t; sz += oz[a] + (oz[b] - oz[a]) * t; c++;
        }
        vid.set((Z * ny + Y) * nx + X, pos.length / 3);
        pos.push(x0 + (X + sx / c) * cell, y0 + (Y + sy / c) * cell, z0 + (Z + sz / c) * cell);
        lists.push(list);
      }
    }
    const at = (X, Y, Z) => vid.get((Z * ny + Y) * nx + X);
    for (const [bX, bY, bZ] of active) {
      for (let kk = 0; kk < B; kk++) for (let jj = 0; jj < B; jj++) for (let ii = 0; ii < B; ii++) {
        const X = bX + ii, Y = bY + jj, Z = bZ + kk, id = (Z * ny + Y) * nx + X, v = val[id] < 0;
        if (Y > 0 && Z > 0 && (val[id + 1] < 0) !== v) quads.push([at(X, Y, Z), at(X, Y - 1, Z), at(X, Y - 1, Z - 1), at(X, Y, Z - 1), v]);
        if (X > 0 && Z > 0 && (val[id + nx] < 0) !== v) quads.push([at(X, Y, Z), at(X, Y, Z - 1), at(X - 1, Y, Z - 1), at(X - 1, Y, Z), v]);
        if (X > 0 && Y > 0 && (val[id + nx * ny] < 0) !== v) quads.push([at(X, Y, Z), at(X - 1, Y, Z), at(X - 1, Y - 1, Z), at(X, Y - 1, Z), v]);
      }
    }

    // ---- per-vertex attributes
    const n = pos.length / 3;
    const out = {
      position: new Float32Array(n * 3), normal: new Float32Array(n * 3), color: new Float32Array(n * 3), surf: new Float32Array(n * 4), edge: new Float32Array(n),
      skinIndex: new Uint16Array(n * 4), skinWeight: new Float32Array(n * 4), index: null,
    };
    const ctx = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, tag: '', bone: '', prim: null, color: [0.5, 0.5, 0.5], rough: 0.8, metal: 0, pattern: 0, edge: 0, ao: 1 };
    const eps = normalEps, bw = new Float32Array(this.bones.length);
    for (let i = 0; i < n; i++) {
      let x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      const L = lists[i];
      let gx, gy, gz;
      for (let it = 0; it < 2; it++) {
        const d = this.field(x, y, z, L);
        gx = this.field(x + eps, y, z, L) - this.field(x - eps, y, z, L);
        gy = this.field(x, y + eps, z, L) - this.field(x, y - eps, z, L);
        gz = this.field(x, y, z + eps, L) - this.field(x, y, z - eps, L);
        const l = hypot(gx, gy, gz) || 1;
        gx /= l; gy /= l; gz /= l;
        if (it === 0) { const s = clamp(d, -cell * 0.5, cell * 0.5); x -= gx * s; y -= gy * s; z -= gz * s; }
      }
      this.field(x, y, z, L, false);
      const near = this.prims[this.near];
      // cavity occlusion straight from the field
      let occ = 0;
      for (const [h, w, all] of [[0.012, 0.34, false], [0.035, 0.34, false], [0.1, 0.32, true]]) occ += w * clamp(1 - this.field(x + gx * h, y + gy * h, z + gz * h, all ? this.prims : L, false) / h, 0, 1);
      out.position.set([x, y, z], i * 3);
      out.normal.set([gx, gy, gz], i * 3);
      ctx.x = x; ctx.y = y; ctx.z = z; ctx.nx = gx; ctx.ny = gy; ctx.nz = gz;
      ctx.tag = near.tag; ctx.prim = near; ctx.bone = this.bones[near.bone].name;
      ctx.rough = 0.8; ctx.metal = 0; ctx.pattern = 0; ctx.edge = 0; ctx.ao = 1 - occ * 0.85;
      paint(ctx);
      out.color.set(ctx.color, i * 3);
      out.surf.set([ctx.rough, ctx.metal, ctx.pattern, ctx.ao], i * 4);
      out.edge[i] = ctx.edge;
      // skin weights: primitives compete by distance
      bw.fill(0);
      for (const p of L) if (!p.cut) { const e = exp(-max(0, this.dist(p, x, y, z)) / this.weightFalloff * 2.2) * p.w; if (e > bw[p.bone]) bw[p.bone] = e; }
      let sum = 0;
      for (let s = 0; s < 4; s++) {
        let b = 0;
        for (let q = 1; q < bw.length; q++) if (bw[q] > bw[b]) b = q;
        const w = bw[b] ** 1.6;
        out.skinIndex[i * 4 + s] = b; out.skinWeight[i * 4 + s] = w; sum += w; bw[b] = 0;
      }
      for (let s = 0; s < 4; s++) out.skinWeight[i * 4 + s] /= sum || 1;
    }
    const idx = [];
    for (const [a, b, c, d, flip] of quads) {
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
    }
    // orient consistently with the normals (first triangle decides per quad set)
    let vote = 0;
    const P = out.position, N = out.normal;
    for (let t = 0; t < idx.length; t += 3 * 37) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      vote += Math.sign((uy * vz - uz * vy) * N[a] + (uz * vx - ux * vz) * N[a + 1] + (ux * vy - uy * vx) * N[a + 2]);
    }
    if (vote < 0) for (let t = 0; t < idx.length; t += 3) { const q = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = q; }
    out.index = idx;
    return out;
  }
}
