// Procedural HDR sky: gradient + sun aureole + an fbm cloud deck lit from the sun side, stars and a moon at night.
// The same shader (with uEnv = 1: no sun disk, clamped) is captured by PMREM so reflections and ambient match the sky.
import * as THREE from 'three';

let noiseTex = null;
// 256² white noise; value noise / fbm is built from bilinear taps of it in the shader (one fetch per octave)
export function skyNoise() {
  if (noiseTex) return noiseTex;
  const d = new Uint8Array(256 * 256 * 4);
  let s = 0x9e3779b9;
  const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  for (let i = 0; i < 256 * 256; i++) { d[i * 4] = r() * 256; d[i * 4 + 1] = r() * 256; d[i * 4 + 2] = r() * 256; d[i * 4 + 3] = 255; }
  noiseTex = new THREE.DataTexture(d, 256, 256, THREE.RGBAFormat);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  noiseTex.minFilter = noiseTex.magFilter = THREE.LinearFilter;
  noiseTex.needsUpdate = true;
  return noiseTex;
}

const VS = /* glsl */`
varying vec3 vDir;
void main(){
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = p.xyww;   // always on the far plane
}`;

const FS = /* glsl */`
varying vec3 vDir;
uniform sampler2D tNoise;
uniform vec3 uSunDir, uZenith, uHorizon, uGround, uSunCol, uCloudLit, uCloudDark;
uniform float uTime, uEnv, uCover, uNight, uGlow, uDisk, uDiskCos;

float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return texture2D(tNoise, (i + f + 0.5) / 256.0).r; }
float fbm5(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; } return s / 0.96875; }
float fbm3(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 3; i++){ s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; } return s / 0.875; }

void main(){
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  float mu = dot(d, uSunDir);
  float s = max(mu, 0.0);
  // how much this azimuth faces the sun (0 away .. 1 toward)
  float ts = clamp(dot(normalize(d.xz + vec2(1e-5)), normalize(uSunDir.xz + vec2(1e-5))) * 0.5 + 0.5, 0.0, 1.0);

  // ---- clear sky ----
  vec3 hor = uHorizon + uSunCol * uGlow * pow(ts, 4.0) * 0.30;
  vec3 col = mix(hor, uZenith, 1.0 - exp(-h * 3.4));
  col += uSunCol * uGlow * pow(ts, 6.0) * exp(-h * 7.0) * 0.35;
  // aureole round the sun
  col += uSunCol * (pow(s, 8.0) * 0.05 + pow(s, 64.0) * 0.22 + pow(s, 700.0) * 1.1);

  // ---- stars ----
  if (uNight > 0.0) {
    vec2 sp = d.xz / (abs(d.y) + 0.35) * 70.0;
    vec4 r = texture2D(tNoise, (floor(sp) + 0.5) / 256.0);
    vec2 f = fract(sp) - 0.5 - (r.gb - 0.5) * 0.6;
    float star = step(0.985, r.r) * smoothstep(0.16, 0.0, length(f)) * (0.55 + 0.45 * sin(uTime * (1.0 + r.g * 3.0) + r.b * 40.0));
    col += vec3(0.85, 0.92, 1.0) * star * uNight * 1.6 * smoothstep(0.02, 0.2, h) * (1.0 - uEnv);
  }

  // ---- cloud deck ----
  vec2 q = d.xz / (h + 0.12) * 0.55 + vec2(0.010, 0.004) * uTime;
  float warp = fbm3(q * 0.5 + 7.1);
  vec2 qq = q + (warp - 0.5) * 1.1;
  float dens = fbm5(qq);
  float ridge = 1.0 - abs(2.0 * fbm3(qq * 3.1 + 5.0) - 1.0);
  dens = dens * 0.88 + (ridge - 0.6) * 0.14 * smoothstep(0.03, 0.25, h);
  float lo = mix(0.74, 0.30, uCover);
  float cov = smoothstep(lo, lo + 0.17, dens) * smoothstep(0.0, 0.07, h);
  // self shadowing: density gradient toward the sun
  vec2 sd = normalize(uSunDir.xz + vec2(1e-5));
  float densS = fbm5(qq + sd * 0.20);
  float relief = clamp((dens - densS) * 4.5 + 0.5, 0.0, 1.0);
  float thick = smoothstep(lo + 0.08, lo + 0.42, dens);
  vec3 cloudC = mix(uCloudLit, uCloudDark, thick * 0.75) * (0.55 + 0.75 * relief);
  cloudC += uSunCol * pow(s, 6.0) * (1.0 - thick) * 0.55;          // silver lining
  cloudC += uSunCol * uGlow * pow(ts, 3.0) * relief * 0.25;        // low sun rakes the underside
  cloudC = mix(hor, cloudC, 1.0 - exp(-h * 8.0));                  // far cloud melts into the haze
  col = mix(col, cloudC, cov * 0.96);

  // sun / moon disk (not in the environment capture: the directional light is the sun there)
  float disk = smoothstep(uDiskCos, uDiskCos + (1.0 - uDiskCos) * 0.35, mu);
  col += uSunCol * disk * uDisk * (1.0 - cov * 0.95) * (1.0 - uEnv);

  // below the horizon: haze fading to ground bounce
  if (d.y < 0.0) col = mix(hor, uGround, clamp(-d.y * 4.0, 0.0, 1.0));

  col = mix(col, min(col, vec3(8.0)), uEnv);   // keep the PMREM free of fireflies
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const lin = (hex) => new THREE.Color(hex);          // hex is sRGB, Color stores linear
const vec = (a) => new THREE.Color().setRGB(a[0], a[1], a[2], THREE.LinearSRGBColorSpace);

// p: merged env preset. Returns a far-plane sky mesh; env=true gives the variant used for the PMREM capture.
export function createSky(p, sunDir, { env = false } = {}) {
  const k = p.sky;
  const sunCol = lin(p.sunColor).multiplyScalar(k.sunScale);
  const uniforms = {
    tNoise: { value: skyNoise() },
    uSunDir: { value: sunDir.clone() },
    uZenith: { value: vec(k.zenith) },
    uHorizon: { value: lin(p.fogColor).multiplyScalar(k.horizonScale ?? 1) },
    uGround: { value: lin(p.hemiGround).multiplyScalar(k.groundScale ?? 0.35) },
    uSunCol: { value: sunCol },
    uCloudLit: { value: vec(k.cloudLit) },
    uCloudDark: { value: vec(k.cloudDark) },
    uTime: { value: 0 }, uEnv: { value: env ? 1 : 0 },
    uCover: { value: k.cover }, uNight: { value: p.night ? 1 : 0 }, uGlow: { value: k.glow },
    uDisk: { value: k.disk }, uDiskCos: { value: k.diskCos },
  };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: VS, fragmentShader: FS, side: THREE.BackSide, depthWrite: false, fog: false });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  if (!env) mesh.onBeforeRender = () => { uniforms.uTime.value = performance.now() / 1000; };
  mesh.userData.noMerge = true;
  return mesh;
}
