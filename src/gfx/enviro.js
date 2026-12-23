// World-space detail for map materials. Tiled albedo maps alone look flat up close and repetitive from afar, so every
// environment material also gets: crisp micro relief, large-scale colour drift, vertical dirt streaks, worn metal and puddles.
// Works on the merged static geometry without touching its UVs.
import * as THREE from 'three';
import { attachGI } from './gi.js';
import { detailTextures } from './surface.js';

// bump: micro relief · macro: large colour variation · streak: rain/rust runs on walls · sat: saturation of the base map · wet: puddles on flat ground
const KINDS = {
  metal:    { scale: 0.9, bump: 0.35, macro: 0.42, streak: 0.55, sat: 0.92, wet: 1, metal: 1 },
  concrete: { scale: 1.3, bump: 1.0, macro: 0.5, streak: 0.5, sat: 0.8, wet: 1, metal: 0 },
  plaster:  { scale: 1.6, bump: 0.95, macro: 0.4, streak: 0.42, sat: 0.62, wet: 0, metal: 0 },
  brick:    { scale: 1.8, bump: 0.8, macro: 0.45, streak: 0.4, sat: 0.75, wet: 0, metal: 0 },
  sand:     { scale: 1.1, bump: 1.25, macro: 0.38, streak: 0, sat: 0.55, wet: 0, metal: 0 },
  wood:     { scale: 1.4, bump: 0.5, macro: 0.4, streak: 0.25, sat: 0.72, wet: 0.5, metal: 0 },
};
// shared across all environment materials; a map sets the wetness it wants
export const ENVIRO = { uWet: { value: 0 } };

const PARS = /* glsl */`
uniform sampler2D tDetN, tDetM; uniform float uWet; uniform vec4 uEnvA, uEnvB; varying vec3 vWp;
vec3 enSlope; float enRough, enWet;
vec4 enTri( sampler2D t, vec3 p, vec3 w ) { return texture2D( t, p.zy ) * w.x + texture2D( t, p.xz ) * w.y + texture2D( t, p.xy ) * w.z; }
`;
const COLOR = /* glsl */`
#include <map_fragment>
{
	vec3 wn = normalize( cross( dFdx( vWp ), dFdy( vWp ) ) );
	vec3 w = pow( abs( wn ), vec3( 6.0 ) ); w /= w.x + w.y + w.z;
	float dist = length( vWp - cameraPosition );
	vec4 fine = enTri( tDetM, vWp * uEnvA.x, w ), broad = enTri( tDetM, vWp * 0.085 + 0.37, w ), mid = enTri( tDetM, vWp * 0.31 + 0.11, w );
	vec3 c = diffuseColor.rgb;
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	c = mix( vec3( l ), c, uEnvB.x );
	// colour drift: warm/cool and light/dark patches metres across, then blotches at arm's length
	float drift = ( broad.g - 0.5 ) * 1.5 + ( mid.g - 0.5 ) * 0.9;
	c *= 1.0 + drift * uEnvA.z; c *= mix( vec3( 1.05, 1.0, 0.93 ), vec3( 0.94, 1.0, 1.06 ), broad.b );
	c *= 0.86 + 0.28 * fine.g;
	float wall = 1.0 - smoothstep( 0.3, 0.7, abs( wn.y ) );
	// streaks run down walls: noise squeezed horizontally and stretched vertically
	vec2 su = vec2( ( vWp.x + vWp.z ) * 0.62, vWp.y * 0.045 );
	float run = smoothstep( 0.50, 0.72, texture2D( tDetM, su ).g * 0.65 + texture2D( tDetM, su * 2.7 + 0.4 ).g * 0.35 ) * wall * uEnvA.w;
	vec3 stain = uEnvB.z > 0.5 ? vec3( 0.16, 0.062, 0.022 ) : vec3( 0.055, 0.048, 0.040 );
	c = mix( c, c * 0.35 + stain * 0.65, run * 0.75 );
	enRough = ( fine.g - 0.5 ) * 0.3 + run * 0.2;
	// scuffs: bright on metal, faint on everything else
	float scuff = fine.r * smoothstep( 0.45, 0.7, mid.g ); c = mix( c, uEnvB.z > 0.5 ? vec3( 0.42 ) : c * 1.35, scuff * ( uEnvB.z > 0.5 ? 0.5 : 0.35 ) );
	// standing water in the low spots of flat ground
	float flat_ = smoothstep( 0.93, 0.99, wn.y );
	enWet = flat_ * uWet * uEnvB.y * smoothstep( 0.505, 0.57, broad.g * 0.6 + mid.g * 0.4 );
	float damp = flat_ * uWet * uEnvB.y * smoothstep( 0.38, 0.55, broad.g * 0.6 + mid.g * 0.4 );
	c *= 1.0 - 0.5 * damp; enRough -= damp * 0.06;
	vec4 nx = texture2D( tDetN, vWp.zy * uEnvA.x ) * 2.0 - 1.0, ny = texture2D( tDetN, vWp.xz * uEnvA.x ) * 2.0 - 1.0, nz = texture2D( tDetN, vWp.xy * uEnvA.x ) * 2.0 - 1.0;
	vec4 bx = texture2D( tDetN, vWp.zy * uEnvA.x * 0.23 ) * 2.0 - 1.0, by = texture2D( tDetN, vWp.xz * uEnvA.x * 0.23 ) * 2.0 - 1.0, bz = texture2D( tDetN, vWp.xy * uEnvA.x * 0.23 ) * 2.0 - 1.0;
	nx += bx * 0.8; ny += by * 0.8; nz += bz * 0.8;
	enSlope = ( vec3( 0.0, nx.w, nx.z ) * w.x + vec3( ny.z, 0.0, ny.w ) * w.y + vec3( nz.z, nz.w, 0.0 ) * w.z ) * uEnvA.y * ( 1.0 - enWet ) * ( 1.0 - smoothstep( 25.0, 70.0, dist ) );
	diffuseColor.rgb = c;
}
`;
const NORMAL = /* glsl */`
#include <normal_fragment_maps>
normal = normalize( mix( normal, normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ), enWet ) );
normal = normalize( normal + ( viewMatrix * vec4( enSlope, 0.0 ) ).xyz * 0.55 );
`;

export function enviro(m, kind) {
  const K = KINDS[kind], d = detailTextures();
  if (!d) return m;
  const u = {
    tDetN: { value: d.normal }, tDetM: { value: d.mask }, uWet: ENVIRO.uWet,
    uEnvA: { value: new THREE.Vector4(K.scale, K.bump, K.macro, K.streak) }, uEnvB: { value: new THREE.Vector4(K.sat, K.wet, K.metal, 0) },
  };
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    attachGI(s);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = ( modelMatrix * vec4( position, 1.0 ) ).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + PARS)
      .replace('#include <map_fragment>', COLOR)
      .replace('#include <normal_fragment_maps>', NORMAL)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix( clamp( roughnessFactor + enRough, 0.08, 1.0 ), 0.05, enWet * enWet * enWet );')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - enWet;');
  };
  m.customProgramCacheKey = () => 'enviro';
  return m;
}
