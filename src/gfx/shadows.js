// PCSS-style soft sun shadows: blocker search -> penumbra that widens with the gap between caster and receiver ->
// Vogel-disk PCF rotated per pixel (interleaved gradient noise), with a receiver-plane depth bias.
// Installed by patching three's shader chunks, so every lit material picks it up for directional lights only
// (spot / point shadows keep three's stock filter).
//
// Contract with the light (see setupEnvironment): the shadow camera is square, `shadow.radius = 1 / frustumWidthMetres`
// and `far - near = DEPTH_OVER_WIDTH * frustumWidthMetres`, which lets the shader work in metres without extra uniforms.
import * as THREE from 'three';

export const DEPTH_OVER_WIDTH = 2.5;
const SEARCH_TAPS = 10, FILTER_TAPS = 16;

const PCSS = /* glsl */`
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	float cfIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
	vec2 cfVogel( int i, int n, float phi ) {
		float r = sqrt( ( float( i ) + 0.5 ) / float( n ) );
		float th = float( i ) * 2.39996323 + phi;
		return r * vec2( cos( th ), sin( th ) );
	}
	float getShadowPCSS( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float uvPerMetre, vec4 shadowCoord ) {
		shadowCoord.xyz /= shadowCoord.w;
		vec3 sc = shadowCoord.xyz;
		if ( sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0 ) return 1.0;
		vec2 texel = 1.0 / shadowMapSize;
		// receiver plane depth bias: how the receiver's depth changes across shadow-map uv
		vec3 dx = dFdx( sc ), dy = dFdy( sc );
		float det = dx.x * dy.y - dx.y * dy.x;
		vec2 dz = vec2( 0.0 );
		if ( abs( det ) > 1e-12 ) dz = vec2( dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z ) / det;
		float maxSlope = 0.0025 / max( texel.x, texel.y );
		dz = clamp( dz, vec2( - maxSlope ), vec2( maxSlope ) );
		float zr = sc.z + shadowBias - ( abs( dz.x ) * texel.x + abs( dz.y ) * texel.y ) * 0.5;
		float phi = cfIGN( gl_FragCoord.xy ) * 6.2831853;
		// blocker search over ~0.4 m
		float searchR = 0.4 * uvPerMetre;
		float blk = 0.0, nb = 0.0;
		for ( int i = 0; i < ${SEARCH_TAPS}; i ++ ) {
			vec2 o = cfVogel( i, ${SEARCH_TAPS}, phi ) * searchR;
			float d = unpackRGBAToDepth( textureLod( shadowMap, sc.xy + o, 0.0 ) );
			if ( d < zr + dot( o, dz ) ) { blk += d; nb += 1.0; }
		}
		if ( nb < 0.5 ) return 1.0;
		// penumbra grows with the caster -> receiver gap (sun half-angle exaggerated a little for look)
		float gapM = max( zr - blk / nb, 0.0 ) * ${DEPTH_OVER_WIDTH.toFixed(1)} / uvPerMetre;
		float penUv = max( min( gapM * 0.05, 0.7 ) * uvPerMetre, 1.4 * max( texel.x, texel.y ) );
		float lit = 0.0;
		for ( int i = 0; i < ${FILTER_TAPS}; i ++ ) {
			vec2 o = cfVogel( i, ${FILTER_TAPS}, phi + 1.7 ) * penUv;
			lit += step( zr + dot( o, dz ), unpackRGBAToDepth( textureLod( shadowMap, sc.xy + o, 0.0 ) ) );
		}
		return mix( 1.0, lit / ${FILTER_TAPS}.0, shadowIntensity );
	}
#endif
`;

let installed = false;
export function installSoftShadows() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk;
  const call = 'getShadow( directionalShadowMap[ i ]';
  if (!C.lights_fragment_begin.includes(call)) { console.warn('[shadows] three shader layout changed, keeping stock shadows'); return; }
  C.shadowmap_pars_fragment += PCSS;
  C.lights_fragment_begin = C.lights_fragment_begin.replace(call, 'getShadowPCSS( directionalShadowMap[ i ]');
}

// Configure a directional light's shadow so it satisfies the contract above. `half` = half-extent of the map in metres.
export function fitSunShadow(sun, sunDir, half) {
  const width = half * 2;
  sun.position.copy(sunDir).multiplyScalar(width * 1.1);
  const sc = sun.shadow.camera;
  sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half;
  sc.near = 1; sc.far = 1 + DEPTH_OVER_WIDTH * width;
  sc.updateProjectionMatrix();
  sun.shadow.radius = 1 / width;
  sun.shadow.bias = -0.00012;
  sun.shadow.normalBias = 0.035;
}
