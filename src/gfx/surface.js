// "Surface" uber-material: one PBR material for guns, gear, bodies and props.
// Everything that varies is a vertex attribute, so a whole weapon or soldier merges into a single draw call:
//   color  vec3  linear base colour
//   aSurf  vec4  roughness, metalness, pattern id, baked ambient occlusion
//   aEdge  float 1 on chamfers and corners (paint wears through to bare metal there)
// Fine detail (weave, grain, scratches, pores, wood, camo) is triplanar-mapped in rest space from two tileable textures,
// so nothing needs UVs and skinned meshes keep their texture while they move.
import * as THREE from 'three';
import { rng } from './textures.js';
import { attachGI } from './gi.js';

export const PATTERN = { plain: 0, cloth: 1, polymer: 2, metal: 3, skin: 4, wood: 5, leather: 6, camo: 7, glow: 8, flesh: 9, knurl: 10, paint: 11 };

const HAS_DOM = typeof document !== 'undefined';
const SIZE = 512;
let detail = null;

function tileNoise(size, cellsX, cellsY, seed, octaves = 4) {
  const out = new Float32Array(size * size), r = rng(seed);
  let amp = 1, total = 0;
  for (let o = 0; o < octaves; o++) {
    const gx = cellsX << o, gy = cellsY << o;
    if (gx > size || gy > size) break;
    const g = new Float32Array(gx * gy).map(() => r());
    for (let y = 0; y < size; y++) {
      const v = (y / size) * gy, y0 = Math.floor(v), fy = v - y0, sy = fy * fy * (3 - 2 * fy), a = y0 * gx, b = ((y0 + 1) % gy) * gx;
      for (let x = 0; x < size; x++) {
        const u = (x / size) * gx, x0 = Math.floor(u), fx = u - x0, sx = fx * fx * (3 - 2 * fx), x2 = (x0 + 1) % gx;
        out[y * size + x] += amp * ((g[a + x0] * (1 - sx) + g[a + x2] * sx) * (1 - sy) + (g[b + x0] * (1 - sx) + g[b + x2] * sx) * sy);
      }
    }
    total += amp; amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function packTexture(channels) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) for (let c = 0; c < 4; c++) data[i * 4 + c] = Math.max(0, Math.min(255, channels[c][i] * 255));
  const t = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}
function slopes(h, k) {
  const X = new Float32Array(h.length), Y = new Float32Array(h.length);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x;
    X[i] = 0.5 + 0.5 * Math.max(-1, Math.min(1, (h[y * SIZE + ((x + SIZE - 1) % SIZE)] - h[y * SIZE + ((x + 1) % SIZE)]) * k));
    Y[i] = 0.5 + 0.5 * Math.max(-1, Math.min(1, (h[((y + SIZE - 1) % SIZE) * SIZE + x] - h[((y + 1) % SIZE) * SIZE + x]) * k));
  }
  return [X, Y];
}

export function detailTextures() {
  if (detail || !HAS_DOM) return detail;
  const N = SIZE * SIZE;
  // plain weave: over/under threads
  const weave = new Float32Array(N), threads = 64;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const u = (x / SIZE) * threads, v = (y / SIZE) * threads;
    const a = Math.sin(Math.PI * (u % 1)), b = Math.sin(Math.PI * (v % 1)), over = (Math.floor(u) + Math.floor(v)) % 2;
    weave[y * SIZE + x] = over ? 0.45 * a + 0.55 * a * (0.6 + 0.4 * b) : 0.45 * b + 0.55 * b * (0.6 + 0.4 * a);
  }
  // pebbled grain: cellular bumps
  const grain = tileNoise(SIZE, 64, 64, 771, 3), cells = new Float32Array(N), r = rng(9917), C = 40;
  const pts = Array.from({ length: C * C }, () => [r(), r()]);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const u = (x / SIZE) * C, v = (y / SIZE) * C, xi = Math.floor(u), yi = Math.floor(v);
    let d1 = 9;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const p = pts[((yi + j + C) % C) * C + ((xi + i + C) % C)], dx = xi + i + p[0] - u, dy = yi + j + p[1] - v;
      d1 = Math.min(d1, dx * dx + dy * dy);
    }
    cells[y * SIZE + x] = Math.min(1, Math.sqrt(d1));
  }
  const bump = grain.map((g, i) => g * 0.55 - cells[i] * 0.5);
  // scratches: long hairlines at random angles with varying strength
  const scratch = new Float32Array(N);
  for (let s = 0; s < 520; s++) {
    let x = r() * SIZE, y = r() * SIZE;
    const a = r() * Math.PI * 2, len = 14 + r() ** 3 * 190, amp = 0.2 + r() ** 2 * 0.8, bend = (r() - 0.5) * 0.006;
    let ang = a;
    for (let i = 0; i < len; i++) {
      const X = (Math.floor(x) + SIZE) % SIZE, Y = (Math.floor(y) + SIZE) % SIZE, f = Math.sin(Math.PI * i / len) * amp;
      scratch[Y * SIZE + X] = Math.max(scratch[Y * SIZE + X], f);
      x = (x + Math.cos(ang) + SIZE) % SIZE; y = (y + Math.sin(ang) + SIZE) % SIZE; ang += bend;
    }
  }
  const [wx, wy] = slopes(weave, 0.9), [bx, by] = slopes(bump, 3.4);
  const blotch = tileNoise(SIZE, 5, 5, 1201, 5), broad = tileNoise(SIZE, 4, 4, 4441, 3);
  detail = {
    normal: packTexture([wx, wy, bx, by]),
    mask: packTexture([scratch, blotch, broad, weave.map((w, i) => w * 0.5 + (1 - cells[i]) * 0.5)]),
  };
  return detail;
}

const VERT_PARS = /* glsl */`
attribute vec4 aSurf; attribute float aEdge;
varying vec3 vRestP; varying vec3 vRestN; varying vec4 vSurf; varying float vEdge; flat varying float vPat;
`;
const FRAG_PARS = /* glsl */`
uniform sampler2D tDetN; uniform sampler2D tDetM; uniform float uGrime; uniform float uGlow; uniform vec3 uTint; uniform float uFlash; uniform vec3 uFlashCol;
varying vec3 vRestP; varying vec3 vRestN; varying vec4 vSurf; varying float vEdge; flat varying float vPat;
#ifdef SF_WOUNDS
	uniform vec4 uWounds[ 6 ];
#endif
vec4 sfM, sfN; vec3 sfSlope; float sfWear;
void sfSample( float s, vec3 w ) {
	vec3 p = vRestP * s;
	vec4 nx = texture2D( tDetN, p.zy ), ny = texture2D( tDetN, p.xz ), nz = texture2D( tDetN, p.xy );
	sfM = texture2D( tDetM, p.zy ) * w.x + texture2D( tDetM, p.xz ) * w.y + texture2D( tDetM, p.xy ) * w.z;
	nx = nx * 2.0 - 1.0; ny = ny * 2.0 - 1.0; nz = nz * 2.0 - 1.0;
	bool cloth = vPat > 0.5 && vPat < 1.5 || vPat > 6.5 && vPat < 7.5;
	vec2 a = cloth ? nx.xy : nx.zw, b = cloth ? ny.xy : ny.zw, c = cloth ? nz.xy : nz.zw;
	sfSlope = vec3( 0.0, a.y, a.x ) * w.x + vec3( b.x, 0.0, b.y ) * w.y + vec3( c.x, c.y, 0.0 ) * w.z;
}
`;

const COLOR = /* glsl */`
#include <color_fragment>
float sfRough = vSurf.x, sfMetal = vSurf.y, sfBump = 0.0; vec3 sfEmit = vec3( 0.0 );
{
	vec3 bw = pow( abs( normalize( vRestN ) ), vec3( 5.0 ) ); bw /= bw.x + bw.y + bw.z;
	float pat = vPat;
	float scale = pat < 0.5 ? 5.0 : pat < 1.5 ? 9.0 : pat < 2.5 ? 16.0 : pat < 3.5 ? 6.0 : pat < 4.5 ? 11.0 : pat < 5.5 ? 5.0 : pat < 6.5 ? 11.0 : pat < 7.5 ? 9.0 : pat < 8.5 ? 4.0 : pat < 9.5 ? 7.0 : pat < 10.5 ? 26.0 : 3.0;
	sfSample( scale, bw );
	vec3 mp = vRestP * 1.7;
	vec4 macro = texture2D( tDetM, mp.zy ) * bw.x + texture2D( tDetM, mp.xz + 0.31 ) * bw.y + texture2D( tDetM, mp.xy + 0.57 ) * bw.z;
	float blotch = macro.g, broad = macro.b;
	vec3 c = diffuseColor.rgb * uTint;
	float cav = 1.0 - vSurf.w;
	if ( pat > 0.5 && pat < 1.5 || pat > 6.5 && pat < 7.5 ) {          // woven cloth, optionally camouflaged
		if ( pat > 6.5 ) {
			vec3 q = vRestP * 2.3;
			vec4 k = texture2D( tDetM, q.zy + 0.13 ) * bw.x + texture2D( tDetM, q.xz ) * bw.y + texture2D( tDetM, q.xy + 0.41 ) * bw.z;
			float e = ( sfM.a - 0.5 ) * 0.05;
			c = mix( c, c * vec3( 0.42, 0.44, 0.46 ), smoothstep( 0.53, 0.55, k.g + e ) );
			c = mix( c, c * vec3( 1.75, 1.6, 1.4 ), smoothstep( 0.57, 0.59, k.b + e ) );
			c = mix( c, vec3( 0.018, 0.017, 0.015 ), smoothstep( 0.60, 0.615, macro.g * 0.55 + k.b * 0.45 + e ) );
		}
		c *= 0.72 + 0.5 * sfM.a; c *= 0.82 + 0.36 * blotch;
		c = mix( c, c * 1.35 + 0.012, vEdge * 0.55 );                    // frayed, sun-bleached seams
		sfBump = 0.55;
	} else if ( pat < 0.5 ) { sfBump = 0.12; c *= 0.9 + 0.2 * blotch; }
	else if ( pat < 2.5 ) {                                             // moulded polymer
		sfBump = 0.34; sfRough += ( sfM.g - 0.5 ) * 0.22 - vEdge * 0.16; c *= 0.86 + 0.28 * blotch;
		c = mix( c, c * 1.9 + 0.02, vEdge * smoothstep( 0.42, 0.62, sfM.g ) * 0.55 );
		c += sfM.r * 0.012;
	} else if ( pat < 3.5 || pat > 10.5 ) {                             // finished / painted metal wearing through to steel
		float painted = pat > 10.5 ? 1.0 : 0.0;
		float wear = clamp( vEdge * smoothstep( 0.34, 0.66, sfM.g * 0.6 + blotch * 0.5 ) * 1.25, 0.0, 1.0 );
		wear = max( wear, sfM.r * smoothstep( 0.42, 0.72, blotch ) * ( 0.42 + 0.3 * painted ) );
		sfRough += ( sfM.g - 0.5 ) * 0.26 + sfM.r * 0.1 + ( broad - 0.5 ) * 0.12;
		c *= 0.88 + 0.24 * blotch;
		c = mix( c, vec3( 0.46, 0.45, 0.43 ), wear * 0.82 ); sfMetal = mix( sfMetal, 1.0, wear ); sfRough = mix( sfRough, 0.3, wear * 0.7 );
		sfBump = 0.05 + painted * 0.12;
	} else if ( pat < 4.5 ) {                                           // skin
		c *= mix( vec3( 0.84, 0.74, 0.70 ), vec3( 1.10, 1.03, 1.0 ), smoothstep( 0.3, 0.7, blotch ) );
		c = mix( c, c * vec3( 1.12, 0.68, 0.60 ), cav * 0.7 ); sfRough += ( sfM.g - 0.5 ) * 0.2; sfBump = 0.22;
	} else if ( pat < 5.5 ) {                                           // oiled walnut: noise stretched along the bore
		vec3 q = vec3( vRestP.x * 34.0, vRestP.y * 34.0, vRestP.z * 2.6 );
		float g1 = texture2D( tDetM, vec2( q.z, q.y + q.x * 0.35 ) ).g, g2 = texture2D( tDetM, vec2( q.z * 2.7, q.y * 2.3 + q.x ) ).g;
		float rings = 0.5 + 0.5 * sin( ( vRestP.y * 150.0 + g1 * 11.0 + vRestP.x * 60.0 ) );
		c *= mix( vec3( 0.38, 0.30, 0.25 ), vec3( 1.32, 1.22, 1.08 ), clamp( rings * 0.55 + g2 * 0.6 - 0.05, 0.0, 1.0 ) );
		c = mix( c, c * 1.6 + vec3( 0.05, 0.03, 0.015 ), vEdge * smoothstep( 0.4, 0.65, blotch ) * 0.6 );
		c *= 1.0 - sfM.r * 0.35; sfRough += ( g2 - 0.5 ) * 0.25; sfBump = 0.07;
	} else if ( pat < 6.5 ) {                                           // leather / rubberised gear
		c *= 0.8 + 0.4 * blotch; c = mix( c, c * 1.7 + 0.02, vEdge * smoothstep( 0.35, 0.65, sfM.g ) * 0.6 ); sfRough += ( sfM.g - 0.5 ) * 0.3; sfBump = 0.5;
	} else if ( pat < 8.5 ) { sfEmit = c * vSurf.x * 9.0 * uGlow; sfRough = 0.35; }
	else if ( pat < 9.5 ) {                                             // necrotic flesh with veins and wet patches
		float vein = 1.0 - smoothstep( 0.0, 0.07, abs( sfM.b - 0.5 ) ); float wet = smoothstep( 0.52, 0.68, blotch );
		c *= mix( vec3( 0.58, 0.52, 0.50 ), vec3( 1.25, 1.16, 1.05 ), smoothstep( 0.28, 0.72, sfM.g ) );
		c = mix( c, c * vec3( 0.42, 0.26, 0.40 ), vein * 0.65 ); c = mix( c, vec3( 0.13, 0.012, 0.010 ), wet * 0.45 + cav * 0.4 );
		sfRough = mix( sfRough, 0.24, wet * 0.75 ); sfBump = 0.75;
	} else { sfBump = 0.95; sfRough += ( sfM.g - 0.5 ) * 0.2; c *= 0.7 + 0.5 * sfM.a; }
	float dust = clamp( cav * 1.25 - 0.12, 0.0, 1.0 ) * uGrime * ( 0.4 + 0.9 * blotch );
	c = mix( c, vec3( 0.082, 0.068, 0.050 ), dust * 0.55 ); sfRough = mix( sfRough, 0.95, dust * 0.6 ); sfMetal *= 1.0 - dust * 0.5;
	#ifdef SF_WOUNDS
	for ( int i = 0; i < 6; i ++ ) {
		vec4 wd = uWounds[ i ];
		if ( wd.w <= 0.0 ) continue;
		vec3 dl = vRestP - wd.xyz; dl.y *= dl.y < 0.0 ? 0.55 : 1.0;                 // blood runs down
		float r = length( dl ) / wd.w + ( blotch - 0.5 ) * 0.9 + ( sfM.g - 0.5 ) * 0.5;
		float stain = 1.0 - smoothstep( 0.55, 1.0, r ), hole = 1.0 - smoothstep( 0.10, 0.17, length( vRestP - wd.xyz ) / wd.w );
		c = mix( c, vec3( 0.085, 0.004, 0.003 ), stain * 0.88 ); c = mix( c, vec3( 0.008, 0.001, 0.001 ), hole );
		sfRough = mix( sfRough, 0.22, stain * 0.8 ); sfMetal *= 1.0 - stain;
	}
	#endif
	diffuseColor.rgb = c;
}
`;

const NORMAL = /* glsl */`
#include <normal_fragment_maps>
{
	vec3 px = dFdx( vRestP ), py = dFdy( vRestP ), rn = normalize( vRestN );
	vec3 r1 = cross( py, rn ), r2 = cross( rn, px ); float det = dot( px, r1 );
	if ( abs( det ) > 1e-14 && sfBump > 0.0 ) {
		// express the rest-space slope in screen derivatives, then rebuild it in view space (works for skinned meshes too)
		vec3 vx = - dFdx( vViewPosition ), vy = - dFdy( vViewPosition );
		vec3 g = ( dot( sfSlope, r1 ) * vx + dot( sfSlope, r2 ) * vy ) / det;
		normal = normalize( normal + clamp( g, vec3( - 1.5 ), vec3( 1.5 ) ) * sfBump );
	}
}
`;

const cache = new Map();
// key identifies a shared instance. Options: glow, tint, grime, side, transparent
export function surfaceMaterial(key = 'default', { glow = 1, tint = 0xffffff, grime = 1, side = THREE.FrontSide, wounds = false } = {}) {
  if (cache.has(key)) return cache.get(key);
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, side });
  const d = detailTextures();
  const u = {
    tDetN: { value: d?.normal ?? null }, tDetM: { value: d?.mask ?? null }, uGrime: { value: grime }, uGlow: { value: glow },
    uTint: { value: new THREE.Color(tint) }, uFlash: { value: 0 }, uFlashCol: { value: new THREE.Color(1, 1, 1) },
  };
  if (wounds) { u.uWounds = { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, 0)) }; m.defines.SF_WOUNDS = ''; }
  m.userData.uniforms = u;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    attachGI(s);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRestP = position; vRestN = normal; vSurf = aSurf; vEdge = aEdge; vPat = aSurf.z;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + FRAG_PARS)
      .replace('#include <color_fragment>', COLOR)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp( sfRough, 0.06, 1.0 );')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = clamp( sfMetal, 0.0, 1.0 );')
      .replace('#include <normal_fragment_maps>', NORMAL)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += sfEmit + uFlashCol * uFlash * pow( 1.0 - abs( dot( normal, normalize( vViewPosition ) ) ), 2.0 );')
      .replace('#include <aomap_fragment>', `
	float sfAO = vSurf.w; reflectedLight.indirectDiffuse *= sfAO;
	reflectedLight.indirectSpecular *= clamp( pow( max( dot( normal, normalize( vViewPosition ) ), 0.0 ) + sfAO, exp2( - 16.0 * material.roughness - 1.0 ) ) - 1.0 + sfAO, 0.0, 1.0 );
	reflectedLight.directDiffuse *= 0.45 + 0.55 * sfAO;`);
  };
  m.customProgramCacheKey = () => (wounds ? 'surface-w' : 'surface');
  cache.set(key, m);
  return m;
}
// an unshared copy (own flash / tint uniforms) for things that flash or fade individually
export function cloneSurface(opts = {}) {
  const key = 'inst' + Math.random();
  const m = surfaceMaterial(key, opts);
  cache.delete(key);
  return m;
}
