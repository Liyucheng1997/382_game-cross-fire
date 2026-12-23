// Baked light volume for a map: a 3-D texture holding sky visibility (R) and one bounce of sunlight (G) per half-metre cell.
// All lit materials scale their ambient light with it, so interiors, alleys and the gaps between containers get dark
// while spots next to sunlit walls pick up warm fill. Built on the CPU from the static geometry in well under a second.
import * as THREE from 'three';

const blank = () => {
  const t = new THREE.Data3DTexture(new Uint8Array([255, 0]), 1, 1, 1);
  t.format = THREE.RGFormat; t.type = THREE.UnsignedByteType; t.needsUpdate = true;
  return t;
};
export const GI = {
  uniforms: { giMap: { value: blank() }, giMin: { value: new THREE.Vector3() }, giInv: { value: new THREE.Vector3(1, 1, 1) }, giBounce: { value: new THREE.Color(0, 0, 0) }, giOn: { value: 0 }, giCell: { value: 0.5 } },
  volume: null,
};

export function attachGI(shader) { Object.assign(shader.uniforms, GI.uniforms); }

const PARS = /* glsl */`
#if defined( STANDARD )
	precision highp sampler3D;
	uniform sampler3D giMap; uniform vec3 giMin, giInv, giBounce; uniform float giOn, giCell;
#endif
`;
const APPLY = /* glsl */`
#if defined( STANDARD ) && defined( RE_IndirectDiffuse )
	if ( giOn > 0.5 ) {
		vec3 giP = cameraPosition - vViewPosition * mat3( viewMatrix );
		vec3 giN = geometryNormal * mat3( viewMatrix );
		vec3 giC = ( giP + giN * giCell * 0.85 - giMin ) * giInv;
		vec2 giV = texture( giMap, giC ).rg;
		vec2 giE = step( vec2( 0.0 ), giC.xz ) * step( giC.xz, vec2( 1.0 ) );
		giV = mix( vec2( 1.0, 0.0 ), giV, giE.x * giE.y * step( giC.y, 1.0 ) );
		float giS = 0.16 + 0.84 * giV.r;
		irradiance = irradiance * giS + giBounce * giV.g;
		#if defined( USE_ENVMAP )
			iblIrradiance *= giS;
			radiance *= mix( giS, 1.0, 0.12 );
			#ifdef USE_CLEARCOAT
				clearcoatRadiance *= mix( giS, 1.0, 0.12 );
			#endif
		#endif
	}
#endif
`;

let installed = false;
export function installGI() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk;
  C.lights_pars_begin = PARS + C.lights_pars_begin;
  C.lights_fragment_end = APPLY + C.lights_fragment_end;
  // stock materials share the same uniform objects
  THREE.Material.prototype.onBeforeCompile = function onBeforeCompile(shader) { attachGI(shader); };
}

// ---------------------------------------------------------------- baking
const DIRS = [[0, 0, 1.5]];
for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; DIRS.push([Math.cos(a) * 0.8, Math.sin(a) * 0.8, 1]); }
for (let i = 0; i < 8; i++) { const a = (i + 0.5) / 8 * Math.PI * 2; DIRS.push([Math.cos(a) * 2.1, Math.sin(a) * 2.1, 0.5]); }

// walk down from the top layer; each layer looks up at the one above through an offset (sx, sz) in cells
function sweep(occ, nx, ny, nz, sx, sz, visit) {
  let above = new Float32Array(nx * nz).fill(1), cur = new Float32Array(nx * nz);
  const ix = Math.floor(sx), iz = Math.floor(sz), fx = sx - ix, fz = sz - iz, layer = nx * nz;
  const w00 = (1 - fx) * (1 - fz), w10 = fx * (1 - fz), w01 = (1 - fx) * fz, w11 = fx * fz;
  for (let y = ny - 1; y >= 0; y--) {
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const X = x + ix, Z = z + iz;
      const get = (a, b) => (a < 0 || b < 0 || a >= nx || b >= nz ? 1 : above[b * nx + a]);
      cur[z * nx + x] = y === ny - 1 ? 1 : w00 * get(X, Z) + w10 * get(X + 1, Z) + w01 * get(X, Z + 1) + w11 * get(X + 1, Z + 1);
    }
    visit(y, cur);
    const o = y * layer;
    for (let i = 0; i < layer; i++) cur[i] *= 1 - occ[o + i] / 255;
    const t = above; above = cur; cur = t;
  }
}

export function bakeGI(root, { bounds, sunDir, sunColor, sunIntensity, cell = 0.5, albedo = 0xb0a08c }) {
  const [minX, minZ, maxX, maxZ] = bounds, pad = 4;
  const x0 = minX - pad, z0 = minZ - pad;
  const box = new THREE.Box3();
  root.updateMatrixWorld(true);
  // vertical range of whatever stands inside the playable area
  let y0 = Infinity, y1 = -Infinity;
  const meshes = [];
  root.traverse((o) => { if (o.isMesh && !o.material.transparent && o.geometry.attributes.position) { meshes.push(o); box.setFromObject(o); y0 = Math.min(y0, box.min.y); y1 = Math.max(y1, box.max.y); } });
  y0 = Math.max(y0, -4); y1 = Math.min(y1 + 1, 22);
  const nx = Math.ceil((maxX - minX + pad * 2) / cell), nz = Math.ceil((maxZ - minZ + pad * 2) / cell), ny = Math.max(4, Math.ceil((y1 - y0) / cell));
  const layer = nx * nz, N = layer * ny, occ = new Uint8Array(N);
  // splat triangles into the grid
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const m of meshes) {
    const p = m.geometry.attributes.position, idx = m.geometry.index, n = idx ? idx.count : p.count;
    for (let i = 0; i < n; i += 3) {
      a.fromBufferAttribute(p, idx ? idx.getX(i) : i).applyMatrix4(m.matrixWorld);
      b.fromBufferAttribute(p, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(m.matrixWorld);
      c.fromBufferAttribute(p, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(m.matrixWorld);
      const area = Math.hypot((b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y), (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z), (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
      if (area < 0.0004) continue;
      const L = Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c));
      const S = Math.min(400, Math.max(1, Math.ceil(L / (cell * 0.5))));
      const add = Math.min(255, Math.ceil(area / (cell * cell) * 1100 / (S * S)) + 6);
      for (let u = 0; u < S; u++) for (let v = 0; v < S - u; v++) {
        const s = (u + 0.33) / S, t = (v + 0.33) / S;
        const X = Math.floor((a.x + (b.x - a.x) * s + (c.x - a.x) * t - x0) / cell), Y = Math.floor((a.y + (b.y - a.y) * s + (c.y - a.y) * t - y0 - 0.01) / cell), Z = Math.floor((a.z + (b.z - a.z) * s + (c.z - a.z) * t - z0) / cell);
        if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
        const k = Y * layer + Z * nx + X;
        occ[k] = Math.min(255, occ[k] + add);
      }
    }
  }
  const sky = new Float32Array(N), sun = new Float32Array(N);
  let total = 0;
  for (const [dx, dz, w] of DIRS) { total += w; sweep(occ, nx, ny, nz, dx, dz, (y, l) => { const o = y * layer; for (let i = 0; i < layer; i++) sky[o + i] += l[i] * w; }); }
  for (let i = 0; i < N; i++) sky[i] /= total;
  if (sunDir && sunDir.y > 0.05) sweep(occ, nx, ny, nz, Math.max(-6, Math.min(6, sunDir.x / sunDir.y)), Math.max(-6, Math.min(6, sunDir.z / sunDir.y)), (y, l) => sun.set(l, y * layer));
  // bounce: light leaving sunlit surfaces, relaxed through open cells
  let e = new Float32Array(N), f = new Float32Array(N);
  const near = [1, -1, nx, -nx, layer, -layer];
  for (let i = layer; i < N - layer; i++) if (occ[i] < 128 && sun[i] > 0.05) { let s = 0; for (const d of near) if (occ[i + d] > 60) s++; e[i] = sun[i] * Math.min(1, s * 0.6); }
  const src = e.slice();
  for (let it = 0; it < 9; it++) {
    for (let i = layer; i < N - layer; i++) {
      if (occ[i] > 200) { f[i] = 0; continue; }
      let s = 0;
      for (const d of near) s += e[i + d];
      f[i] = Math.max(src[i] * 0.6, s / 6 * 0.97);
    }
    const t = e; e = f; f = t;
  }
  // solid cells borrow from their open neighbours so filtering does not smear darkness over walls
  const out = new Uint8Array(N * 2);
  for (let i = 0; i < N; i++) {
    let s = sky[i], g = e[i];
    if (occ[i] > 90 && i >= layer && i < N - layer) {
      let n = 0, ss = 0, gg = 0;
      for (const d of near) if (occ[i + d] <= 90) { n++; ss = Math.max(ss, sky[i + d]); gg = Math.max(gg, e[i + d]); }
      if (n) { s = ss; g = gg; }
    }
    out[i * 2] = Math.min(255, Math.pow(Math.min(1, s * 1.08), 0.9) * 255);
    out[i * 2 + 1] = Math.min(255, g * 255);
  }
  // reorder y-major storage (y, z, x) into the texture's (z, y, x)
  const tex = new Uint8Array(N * 2);
  for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) { const from = (y * layer + z * nx) * 2; tex.set(out.subarray(from, from + nx * 2), (z * ny + y) * nx * 2); }
  const map = new THREE.Data3DTexture(tex, nx, ny, nz);
  map.format = THREE.RGFormat; map.type = THREE.UnsignedByteType;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.wrapS = map.wrapT = map.wrapR = THREE.ClampToEdgeWrapping;
  map.unpackAlignment = 1; map.needsUpdate = true;
  const U = GI.uniforms;
  U.giMap.value.dispose();
  U.giMap.value = map; U.giMin.value.set(x0, y0, z0); U.giInv.value.set(1 / (nx * cell), 1 / (ny * cell), 1 / (nz * cell));
  U.giCell.value = cell; U.giOn.value = 1;
  U.giBounce.value.set(sunColor).multiply(new THREE.Color(albedo)).multiplyScalar(sunIntensity * 0.62);
  GI.volume = { out, sun, nx, ny, nz, x0, y0, z0, cell, layer };
  return GI.volume;
}
export function clearGI() { GI.uniforms.giOn.value = 0; GI.volume = null; }

// CPU lookups for the first-person view model: { sky, sun, bounce } at a point
const _r = { sky: 1, sun: 1, bounce: 0 };
export function sampleGI(p) {
  const v = GI.volume;
  _r.sky = 1; _r.sun = 1; _r.bounce = 0;
  if (!v) return _r;
  const x = Math.floor((p.x - v.x0) / v.cell), y = Math.floor((p.y - v.y0) / v.cell), z = Math.floor((p.z - v.z0) / v.cell);
  if (x < 0 || y < 0 || z < 0 || x >= v.nx || y >= v.ny || z >= v.nz) return _r;
  const i = y * v.layer + z * v.nx + x;
  _r.sky = v.out[i * 2] / 255; _r.bounce = v.out[i * 2 + 1] / 255; _r.sun = v.sun[i];
  return _r;
}
