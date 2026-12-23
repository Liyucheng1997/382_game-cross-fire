// MeshKit: merges many parts into one geometry for the Surface material (see gfx/surface.js), plus bevelled primitives
// and a voxel ambient-occlusion bake for hard-surface models.
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PATTERN } from '../gfx/surface.js';

export const P = PATTERN;
const lin = new Map();
// sRGB hex -> linear [r, g, b]
export function hex(c) {
  if (Array.isArray(c)) return c;
  if (!lin.has(c)) { const k = new THREE.Color(c); lin.set(c, [k.r, k.g, k.b]); }
  return lin.get(c);
}

// ---------------------------------------------------------------- bevelled primitives
// box with 45-degree chamfers; chamfer faces carry aEdge = 1 so they catch wear and highlights
export function cbox(w, h, d, c = Math.min(w, h, d) * 0.12) {
  c = Math.min(c, Math.min(w, h, d) * 0.49);
  const X = w / 2, Y = h / 2, Z = d / 2, pos = [], nor = [], edge = [], idx = [];
  const s2 = Math.SQRT1_2, s3 = 1 / Math.sqrt(3);
  const poly = (pts, n, e) => {
    const b = pos.length / 3;
    const [p, q, r] = pts, ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2], vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    const flip = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2] < 0;
    for (const v of pts) { pos.push(...v); nor.push(...n); edge.push(e); }
    for (let i = 1; i < pts.length - 1; i++) flip ? idx.push(b, b + i + 1, b + i) : idx.push(b, b + i, b + i + 1);
  };
  for (const s of [1, -1]) {
    poly([[s * X, -Y + c, -Z + c], [s * X, Y - c, -Z + c], [s * X, Y - c, Z - c], [s * X, -Y + c, Z - c]], [s, 0, 0], 0);
    poly([[-X + c, s * Y, -Z + c], [X - c, s * Y, -Z + c], [X - c, s * Y, Z - c], [-X + c, s * Y, Z - c]], [0, s, 0], 0);
    poly([[-X + c, -Y + c, s * Z], [X - c, -Y + c, s * Z], [X - c, Y - c, s * Z], [-X + c, Y - c, s * Z]], [0, 0, s], 0);
    for (const t of [1, -1]) {
      poly([[s * X, t * (Y - c), -Z + c], [s * (X - c), t * Y, -Z + c], [s * (X - c), t * Y, Z - c], [s * X, t * (Y - c), Z - c]], [s * s2, t * s2, 0], 1);
      poly([[s * X, -Y + c, t * (Z - c)], [s * (X - c), -Y + c, t * Z], [s * (X - c), Y - c, t * Z], [s * X, Y - c, t * (Z - c)]], [s * s2, 0, t * s2], 1);
      poly([[-X + c, s * Y, t * (Z - c)], [-X + c, s * (Y - c), t * Z], [X - c, s * (Y - c), t * Z], [X - c, s * Y, t * (Z - c)]], [0, s * s2, t * s2], 1);
      for (const r of [1, -1]) poly([[s * X, t * (Y - c), r * (Z - c)], [s * (X - c), t * Y, r * (Z - c)], [s * (X - c), t * (Y - c), r * Z]], [s * s3, t * s3, r * s3], 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 1));
  g.setIndex(idx);
  return g;
}

// soft rounded box (pouches, pads, boots): r = corner radius in metres, puff = how much the faces bulge (metres)
export function softbox(w, h, d, r = Math.min(w, h, d) * 0.28, { seg = 6, puff = 0, taper = null, bend = null } = {}) {
  const g = new THREE.BoxGeometry(w, h, d, seg, seg, seg), p = g.attributes.position, n = g.attributes.normal, e = new Float32Array(p.count);
  const v = new THREE.Vector3(), q = new THREE.Vector3();
  const X = w / 2 - r, Y = h / 2 - r, Z = d / 2 - r;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // pull interior rows toward the corners so the rounding gets enough vertices
    q.set(Math.max(-X, Math.min(X, v.x)), Math.max(-Y, Math.min(Y, v.y)), Math.max(-Z, Math.min(Z, v.z)));
    v.sub(q);
    const l = v.length() || 1; v.divideScalar(l);
    const k = (Math.abs(v.x) > 0.35) + (Math.abs(v.y) > 0.35) + (Math.abs(v.z) > 0.35);
    e[i] = k >= 2 ? 0.8 : 0;
    n.setXYZ(i, v.x, v.y, v.z);
    q.addScaledVector(v, r);
    if (puff) {
      const u = 2 * q.x / w, t = 2 * q.y / h, s = 2 * q.z / d;
      const b = Math.max(0, 1 - u * u) * Math.max(0, 1 - t * t) + Math.max(0, 1 - s * s) * Math.max(0, 1 - t * t) * 0.5;
      q.addScaledVector(v, puff * Math.min(1, b));
    }
    if (taper) { const [tx, tz] = taper(q.y / h + 0.5); q.x *= tx; q.z *= tz; }
    if (bend) bend(q);
    p.setXYZ(i, q.x, q.y, q.z);
  }
  if (puff || taper || bend) weldNormals(g);
  g.setAttribute('aEdge', new THREE.BufferAttribute(e, 1));
  g.deleteAttribute('uv');
  return g;
}

// smooth normals across coincident vertices (box faces have split vertices)
export function weldNormals(g, tol = 1e4) {
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal, m = new Map();
  const key = (i) => `${Math.round(p.getX(i) * tol)},${Math.round(p.getY(i) * tol)},${Math.round(p.getZ(i) * tol)}`;
  for (let i = 0; i < p.count; i++) { const k = key(i), a = m.get(k) || [0, 0, 0]; a[0] += n.getX(i); a[1] += n.getY(i); a[2] += n.getZ(i); m.set(k, a); }
  for (let i = 0; i < p.count; i++) { const a = m.get(key(i)), l = Math.hypot(...a) || 1; n.setXYZ(i, a[0] / l, a[1] / l, a[2] / l); }
  return g;
}

// lathe around +Y from [[radius, y], ...] with hard-edge detection: sharp profile corners become wear edges
export function turned(profile, seg = 28) {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-5), y)), seg);
  const n = profile.length, e = new Float32Array(g.attributes.position.count);
  for (let i = 0; i < n; i++) {
    let sharp = 0;
    if (i > 0 && i < n - 1) {
      const a = Math.atan2(profile[i][1] - profile[i - 1][1], profile[i][0] - profile[i - 1][0]), b = Math.atan2(profile[i + 1][1] - profile[i][1], profile[i + 1][0] - profile[i][0]);
      sharp = Math.min(1, Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) / 1.2);
    }
    for (let j = 0; j <= seg; j++) e[j * n + i] = sharp;
  }
  g.setAttribute('aEdge', new THREE.BufferAttribute(e, 1));
  g.deleteAttribute('uv');
  return toCreasedNormals(g, 0.62);
}

// split long edges of a non-indexed geometry so per-vertex ambient occlusion has something to land on
export function tessellate(geo, maxEdge) {
  const g = geo.index ? geo.toNonIndexed() : geo, names = Object.keys(g.attributes).filter((n) => n !== 'uv'), sizes = names.map((n) => g.attributes[n].itemSize);
  const stride = sizes.reduce((a, b) => a + b, 0), po = names.slice(0, names.indexOf('position')).reduce((a, n, i) => a + sizes[i], 0);
  const read = (i) => { const v = []; names.forEach((n) => { const a = g.attributes[n]; for (let k = 0; k < a.itemSize; k++) v.push(a.array[i * a.itemSize + k]); }); return v; };
  const out = [], L2 = maxEdge * maxEdge;
  const d2 = (a, b) => (a[po] - b[po]) ** 2 + (a[po + 1] - b[po + 1]) ** 2 + (a[po + 2] - b[po + 2]) ** 2;
  const mid = (a, b) => a.map((v, i) => (v + b[i]) / 2);
  const n = g.attributes.position.count;
  for (let i = 0; i < n; i += 3) {
    const stack = [[read(i), read(i + 1), read(i + 2), 0]];
    while (stack.length) {
      const [a, b, c, depth] = stack.pop(), ab = d2(a, b), bc = d2(b, c), ca = d2(c, a), m = Math.max(ab, bc, ca);
      if (m <= L2 || depth > 9) { out.push(a, b, c); continue; }
      if (m === ab) { const q = mid(a, b); stack.push([a, q, c, depth + 1], [q, b, c, depth + 1]); }
      else if (m === bc) { const q = mid(b, c); stack.push([a, b, q, depth + 1], [a, q, c, depth + 1]); }
      else { const q = mid(c, a); stack.push([a, b, q, depth + 1], [q, b, c, depth + 1]); }
    }
  }
  const r = new THREE.BufferGeometry();
  let o = 0;
  names.forEach((name, k) => { const s = sizes[k], arr = new Float32Array(out.length * s); for (let i = 0; i < out.length; i++) for (let j = 0; j < s; j++) arr[i * s + j] = out[i][o + j]; r.setAttribute(name, new THREE.BufferAttribute(arr, s)); o += s; });
  void stride;
  return r;
}

// round tube through points; r may be a number or a function of t (0..1)
export function tube(points, r = 0.004, { seg = 24, sides = 8, closed = false, tension = 0.5, flat = 1 } = {}) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed, 'catmullrom', tension);
  const g = new THREE.TubeGeometry(curve, seg, 1, sides, closed);
  const p = g.attributes.position, c = new THREE.Vector3(), v = new THREE.Vector3(), N = g.attributes.normal;
  for (let i = 0; i <= seg; i++) {
    curve.getPointAt(i / seg, c);
    const rr = typeof r === 'function' ? r(i / seg) : r;
    for (let j = 0; j <= sides; j++) {
      const k = i * (sides + 1) + j;
      v.fromBufferAttribute(N, k);
      p.setXYZ(k, c.x + v.x * rr, c.y + v.y * rr * flat, c.z + v.z * rr);
    }
  }
  g.deleteAttribute('uv');
  return g;
}

// ---------------------------------------------------------------- assembler
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _v = new THREE.Vector3(), _n3 = new THREE.Matrix3();

export class MeshKit {
  constructor() { this.parts = []; }

  // o: pos, rot, scale (or matrix) · color, rough, metal, pattern, edge, ao · bone (index) · base (matrix applied last)
  add(geo, o = {}) {
    if (o.matrix) _m.copy(o.matrix);
    else {
      const s = o.scale ?? 1;
      _m.compose(_p.set(...(o.pos || [0, 0, 0])), _q.setFromEuler(_e.set(...(o.rot || [0, 0, 0]))), Array.isArray(s) ? _s.set(...s) : _s.setScalar(s));
    }
    if (o.base) _m.premultiply(o.base);
    this.parts.push({ geo, matrix: _m.clone(), o: { ...o } });
    return this;
  }
  // output of Sculpt.mesh()
  addSculpt(raw) { this.parts.push({ raw }); return this; }

  build({ skinned = false, ao = 0, paint = null } = {}) {
    let nv = 0, ni = 0;
    for (const p of this.parts) {
      if (p.raw) { nv += p.raw.position.length / 3; ni += p.raw.index.length; }
      else { const c = p.geo.attributes.position.count; nv += c; ni += p.geo.index ? p.geo.index.count : c; }
    }
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), surf = new Float32Array(nv * 4), edge = new Float32Array(nv);
    const si = skinned ? new Uint16Array(nv * 4) : null, sw = skinned ? new Float32Array(nv * 4) : null;
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let v = 0, t = 0;
    for (const p of this.parts) {
      if (p.raw) {
        const r = p.raw;
        pos.set(r.position, v * 3); nor.set(r.normal, v * 3); col.set(r.color, v * 3); surf.set(r.surf, v * 4); edge.set(r.edge, v);
        if (skinned) { si.set(r.skinIndex, v * 4); sw.set(r.skinWeight, v * 4); }
        for (let i = 0; i < r.index.length; i++) idx[t + i] = r.index[i] + v;
        v += r.position.length / 3; t += r.index.length;
        continue;
      }
      const { geo, matrix, o } = p, P0 = geo.attributes.position, N0 = geo.attributes.normal, E0 = geo.attributes.aEdge, A0 = geo.attributes.aAO, C0 = geo.attributes.color;
      const c = hex(o.color ?? 0x808080);
      _n3.getNormalMatrix(matrix);
      const mirrored = matrix.determinant() < 0;
      for (let i = 0; i < P0.count; i++) {
        const k = v + i;
        _v.fromBufferAttribute(P0, i).applyMatrix4(matrix); pos[k * 3] = _v.x; pos[k * 3 + 1] = _v.y; pos[k * 3 + 2] = _v.z;
        _v.fromBufferAttribute(N0, i).applyMatrix3(_n3).normalize(); nor[k * 3] = _v.x; nor[k * 3 + 1] = _v.y; nor[k * 3 + 2] = _v.z;
        const m = C0 ? [C0.getX(i), C0.getY(i), C0.getZ(i)] : [1, 1, 1];
        col[k * 3] = c[0] * m[0]; col[k * 3 + 1] = c[1] * m[1]; col[k * 3 + 2] = c[2] * m[2];
        surf[k * 4] = o.rough ?? 0.6; surf[k * 4 + 1] = o.metal ?? 0; surf[k * 4 + 2] = o.pattern ?? 0; surf[k * 4 + 3] = (o.ao ?? 1) * (A0 ? A0.getX(i) : 1);
        edge[k] = (E0 ? E0.getX(i) : 0) * (o.edge ?? 1);
        if (skinned) { si[k * 4] = o.bone ?? 0; sw[k * 4] = 1; }
      }
      const I = geo.index, cnt = I ? I.count : P0.count;
      for (let i = 0; i < cnt; i += 3) {
        const a = I ? I.getX(i) : i, b = I ? I.getX(i + 1) : i + 1, d = I ? I.getX(i + 2) : i + 2;
        idx[t + i] = a + v; idx[t + i + 1] = (mirrored ? d : b) + v; idx[t + i + 2] = (mirrored ? b : d) + v;
      }
      v += P0.count; t += cnt;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aSurf', new THREE.BufferAttribute(surf, 4));
    g.setAttribute('aEdge', new THREE.BufferAttribute(edge, 1));
    if (skinned) { g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); }
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    if (ao) bakeVoxelAO([g], ao);
    if (paint) paint(g);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

// ---------------------------------------------------------------- voxel ambient occlusion
const HEMI = (() => {
  const d = [];
  for (let i = 0; i < 22; i++) { const y = 1 - (2 * i + 1) / 22, r = Math.sqrt(1 - y * y), a = i * 2.39996323; d.push([Math.cos(a) * r, y, Math.sin(a) * r]); }
  return d;
})();
// geos share one space. Multiplies aSurf.w. `extra` geometries only occlude.
export function bakeVoxelAO(geos, cell = 0.004, { extra = [], reach = 9, strength = 1 } = {}) {
  const box = new THREE.Box3(), all = [...geos, ...extra];
  for (const g of all) { g.computeBoundingBox(); box.union(g.boundingBox); }
  const x0 = box.min.x - cell * 2, y0 = box.min.y - cell * 2, z0 = box.min.z - cell * 2;
  const nx = Math.ceil((box.max.x - x0) / cell) + 3, ny = Math.ceil((box.max.y - y0) / cell) + 3, nz = Math.ceil((box.max.z - z0) / cell) + 3;
  const occ = new Uint8Array(nx * ny * nz);
  for (const g of all) {
    const p = g.attributes.position.array, I = g.index.array;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2], e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
      const S = Math.min(300, Math.ceil(Math.max(Math.hypot(e1x, e1y, e1z), Math.hypot(e2x, e2y, e2z), Math.hypot(e1x - e2x, e1y - e2y, e1z - e2z)) / (cell * 0.7)) + 1);
      for (let u = 0; u < S; u++) for (let v = 0; v < S - u; v++) {
        const s = (u + 0.33) / S, w = (v + 0.33) / S;
        occ[(Math.floor((p[a + 2] + e1z * s + e2z * w - z0) / cell) * ny + Math.floor((p[a + 1] + e1y * s + e2y * w - y0) / cell)) * nx + Math.floor((p[a] + e1x * s + e2x * w - x0) / cell)] = 1;
      }
    }
  }
  for (const g of geos) {
    const p = g.attributes.position.array, n = g.attributes.normal.array, s = g.attributes.aSurf.array;
    for (let i = 0; i < p.length / 3; i++) {
      const Nx = n[i * 3], Ny = n[i * 3 + 1], Nz = n[i * 3 + 2];
      const X = (p[i * 3] - x0) / cell + Nx * 1.6, Y = (p[i * 3 + 1] - y0) / cell + Ny * 1.6, Z = (p[i * 3 + 2] - z0) / cell + Nz * 1.6;
      let hit = 0, tot = 0;
      for (const [dx, dy, dz] of HEMI) {
        const c = dx * Nx + dy * Ny + dz * Nz;
        if (c < 0.12) continue;
        tot += c;
        for (let k = 1; k <= reach; k++) {
          const xi = (X + dx * k) | 0, yi = (Y + dy * k) | 0, zi = (Z + dz * k) | 0;
          if (xi < 0 || yi < 0 || zi < 0 || xi >= nx || yi >= ny || zi >= nz) break;
          if (occ[(zi * ny + yi) * nx + xi]) { hit += c * (1 - (k - 1) / (reach * 1.15)); break; }
        }
      }
      s[i * 4 + 3] *= 1 - (hit / (tot || 1)) * strength;
    }
  }
}
