// HDR post pipeline. The scene is rendered linear into a half-float target, then:
//   bloom (prefilter -> dual-filter mip chain -> additive upsample) · eye adaptation + occlusion-tested sun visibility (1x1 ping-pong)
//   -> composite: chromatic aberration, bloom, lens flare, exposure, ACES/AgX filmic curve, grade, vignette  (to an 8-bit target, luma in alpha)
//   -> final: FXAA, light sharpen, film grain, dither  (to the canvas)
// When `enabled` is false it falls back to a plain forward render (three's own ACES tone mapping).
import * as THREE from 'three';

const VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const COMMON = /* glsl */`
varying vec2 vUv;
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
`;

// scene -> half res: 4 bilinear taps, soft threshold. Alpha carries the un-thresholded luminance for eye adaptation.
const PREFILTER_FS = COMMON + /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold, uBase;
void main(){
  vec3 c = min(texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb, vec3(32.0)) + min(texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb, vec3(32.0))
         + min(texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb, vec3(32.0)) + min(texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb, vec3(32.0));
  c *= 0.25;
  float l = luma(c);
  float k = smoothstep(uThreshold * 0.6, uThreshold * 2.6, l);
  gl_FragColor = vec4(c * mix(uBase, 1.0, k), min(l, 8.0));
}`;
const DOWN_FS = COMMON + /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel;
void main(){
  vec4 c = texture2D(tSrc, vUv) * 4.0;
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)) + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0));
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)) + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0));
  gl_FragColor = c / 8.0;
}`;
const UP_FS = COMMON + /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel;
void main(){
  vec4 c = texture2D(tSrc, vUv + uTexel * vec2(-1.0, 0.0)) + texture2D(tSrc, vUv + uTexel * vec2(1.0, 0.0));
  c += texture2D(tSrc, vUv + uTexel * vec2(0.0, -1.0)) + texture2D(tSrc, vUv + uTexel * vec2(0.0, 1.0));
  c += (texture2D(tSrc, vUv + uTexel * vec2(-0.5, -0.5)) + texture2D(tSrc, vUv + uTexel * vec2(0.5, -0.5))
      + texture2D(tSrc, vUv + uTexel * vec2(-0.5, 0.5)) + texture2D(tSrc, vUv + uTexel * vec2(0.5, 0.5))) * 2.0;
  gl_FragColor = c / 12.0;
}`;

// 1x1: r = smoothed log-average scene luminance, g = smoothed sun visibility (depth test round the sun's screen position)
const ADAPT_FS = COMMON + /* glsl */`
uniform sampler2D tLum, tDepth, tPrev; uniform vec2 uSunUv; uniform float uDt, uSunOn, uAspect, uInit;
void main(){
  float sum = 0.0, ws = 0.0;
  for (int y = 0; y < 6; y++) for (int x = 0; x < 8; x++) {
    vec2 uv = (vec2(float(x), float(y)) + 0.5) / vec2(8.0, 6.0);
    float w = 1.0 - 0.7 * length(uv - 0.5);
    sum += log(max(textureLod(tLum, uv, 0.0).a, 1e-3)) * w; ws += w;
  }
  float lum = exp(sum / ws);
  float vis = 0.0;
  if (uSunOn > 0.5) {
    for (int i = 0; i < 12; i++) {
      float r = sqrt((float(i) + 0.5) / 12.0), th = float(i) * 2.39996323;
      vec2 p = uSunUv + r * vec2(cos(th), sin(th)) * 0.011 * vec2(1.0 / uAspect, 1.0);
      if (p.x > 0.0 && p.x < 1.0 && p.y > 0.0 && p.y < 1.0 && textureLod(tDepth, p, 0.0).r > 0.99999) vis += 1.0 / 12.0;
    }
  }
  vec4 prev = texture2D(tPrev, vec2(0.5));
  float kl = max(1.0 - exp(-uDt * 1.6), uInit), kv = max(1.0 - exp(-uDt * 14.0), uInit);
  gl_FragColor = vec4(mix(prev.r, lum, kl), mix(prev.g, vis, kv), 0.0, 1.0);
}`;

const COMPOSITE_FS = COMMON + /* glsl */`
uniform sampler2D tScene, tBloom, tAdapt;
uniform vec3 uSunCol; uniform vec2 uSunUv;
uniform sampler2D tShaft; uniform float uShaft, uAim;
uniform float uTime, uAspect, uBloom, uFlare, uCA, uVignette, uExposure, uAuto, uKey, uSaturation, uLowHealth, uAgxMix, uContrast, uTone;

// ---- AgX (same fit three.js ships) ----
const mat3 REC2020_TO_SRGB = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
const mat3 SRGB_TO_REC2020 = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
vec3 agxContrast(vec3 x){ vec3 x2 = x * x; vec3 x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
vec3 agx(vec3 color){
  const mat3 inset = mat3(vec3(0.856627153315983, 0.137318972929847, 0.11189821299995), vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
  const mat3 outset = mat3(vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
  const float minEv = -12.47393, maxEv = 4.026069;
  color = inset * (SRGB_TO_REC2020 * color);
  color = clamp((log2(max(color, 1e-10)) - minEv) / (maxEv - minEv), 0.0, 1.0);
  color = agxContrast(color);
  // a punchier look than base AgX: a little more contrast and chroma
  float l = luma(color);
  color = pow(max(color, vec3(0.0)), vec3(1.25));
  color = l + (color - l) * 1.3;
  color = outset * color;
  color = pow(max(color, vec3(0.0)), vec3(2.2));
  return clamp(REC2020_TO_SRGB * color, 0.0, 1.0);
}
// ---- ACES (Stephen Hill fit) ----
vec3 rrtOdt(vec3 v){ vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 aces(vec3 c){
  const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  return clamp(outM * rrtOdt(inM * (c / 0.6)), 0.0, 1.0);
}
vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }

vec3 flare(vec2 uv, vec2 sun){
  vec2 asp = vec2(uAspect, 1.0);
  vec2 p = (uv - 0.5) * asp, s = (sun - 0.5) * asp;
  vec2 dv = p - s; float r = length(dv);
  // veiling glare + soft diffraction spikes
  float ang = atan(dv.y, dv.x);
  float spikes = pow(abs(cos(ang * 3.0 + 0.4)), 24.0) + 0.6 * pow(abs(cos(ang * 4.0 - 1.1)), 40.0);
  vec3 c = uSunCol * (0.016 / (r * r * 9.0 + 0.012) + 0.07 * exp(-r * 3.4) + spikes * 0.20 * exp(-r * 6.0));
  // ghosts on the sun -> centre axis, and a faint halo
  vec3 g = vec3(0.30, 0.75, 0.55) * smoothstep(0.085, 0.06, length(p + s * 0.38)) * 0.045;
  g += vec3(0.85, 0.45, 0.25) * smoothstep(0.045, 0.030, length(p + s * 0.82)) * 0.07;
  float k2 = length(p + s * 1.35);
  g += vec3(0.35, 0.50, 0.95) * smoothstep(0.17, 0.12, k2) * (0.4 + 0.6 * smoothstep(0.05, 0.16, k2)) * 0.035;
  g += vec3(0.80, 0.70, 0.35) * smoothstep(0.030, 0.018, length(p - s * 0.45)) * 0.05;
  g += vec3(0.45, 0.55, 0.85) * exp(-pow((length(p + s * 0.15) - 0.52) * 16.0, 2.0)) * 0.03 * smoothstep(0.1, 0.5, length(s));
  return c + g * uSunCol * 2.2;
}

void main(){
  vec2 c = vUv - 0.5;
  float r2 = dot(c * vec2(uAspect, 1.0), c * vec2(uAspect, 1.0)) / (0.25 * (uAspect * uAspect + 1.0));   // 0 centre .. 1 corner
  vec4 ad = texture2D(tAdapt, vec2(0.5));
  // radial chromatic aberration, only toward the corners
  vec2 off = c * r2 * uCA;
  vec3 col = vec3(texture2D(tScene, vUv + off).r, texture2D(tScene, vUv).g, texture2D(tScene, vUv - off).b);
  if (uAim > 0.01) {                                      // sights up: periphery softens
    float k = uAim * smoothstep(0.10, 0.75, r2) * 0.0042; vec3 q = vec3(0.0);
    for (int i = 0; i < 8; i++) { float a = float(i) * 0.7854; q += textureLod(tScene, vUv + vec2(cos(a) / uAspect, sin(a)) * k * (1.0 + float(i & 1)), 0.0).rgb; }
    col = mix(col, q / 8.0, uAim * smoothstep(0.08, 0.4, r2));
  }
  col += texture2D(tBloom, vUv).rgb * uBloom;
  col += uSunCol * texture2D(tShaft, vUv).r * uShaft;
  if (ad.g > 0.003) col += flare(vUv, uSunUv) * ad.g * uFlare;
  // exposure: preset * eye adaptation (bounded so gameplay visibility stays predictable)
  col *= uExposure * mix(1.0, clamp(pow(uKey / max(ad.r, 1e-3), 0.55), 0.7, 1.45), uAuto);
  // filmic curve: ACES for punch, pulled toward AgX so highlights roll off to white instead of clipping to hue
  col = mix(aces(col), agx(col), uAgxMix);

  // ---- grade (display-linear) ----
  float l = luma(col);
  col *= mix(vec3(0.94, 1.0, 1.06), vec3(1.04, 1.0, 0.95), smoothstep(0.03, 0.55, l) * uTone + (1.0 - uTone) * 0.5);   // cool shadows, warm highlights
  col = mix(col, col * col * (3.0 - 2.0 * col), uContrast);                                                              // gentle S-curve
  l = luma(col);
  col = mix(vec3(l), col, uSaturation * (1.0 - 0.6 * uLowHealth));
  float vr = smoothstep(0.15, 1.05, r2);
  col *= 1.0 - (uVignette + uLowHealth * 0.45) * vr * vr * (3.0 - 2.0 * vr);
  float edge = smoothstep(0.25, 1.0, r2);
  col = mix(col, vec3(0.5, 0.02, 0.01) * (0.35 + l), uLowHealth * edge * edge * 0.3 * (0.75 + 0.25 * sin(uTime * 5.0)));
  col = toSRGB(clamp(col, 0.0, 1.0));
  gl_FragColor = vec4(col, dot(col, vec3(0.299, 0.587, 0.114)));
}`;

const FINAL_FS = COMMON + /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uTime, uGrain, uSharpen;
void main(){
  vec4 M = texture2D(tSrc, vUv);
  vec3 col = M.rgb;
  vec4 NW = texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel), NE = texture2D(tSrc, vUv + vec2(1.0, -1.0) * uTexel);
  vec4 SW = texture2D(tSrc, vUv + vec2(-1.0, 1.0) * uTexel), SE = texture2D(tSrc, vUv + vec2(1.0, 1.0) * uTexel);
  float lMin = min(M.a, min(min(NW.a, NE.a), min(SW.a, SE.a)));
  float lMax = max(M.a, max(max(NW.a, NE.a), max(SW.a, SE.a)));
  float contrast = lMax - lMin;
  // FXAA (console variant): blur along the local edge direction
  if (contrast > max(0.0312, lMax * 0.10)) {
    vec2 dir = vec2(-((NW.a + NE.a) - (SW.a + SE.a)), (NW.a + SW.a) - (NE.a + SE.a));
    float dirReduce = max((NW.a + NE.a + SW.a + SE.a) * 0.03125, 0.0078125);
    float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcp, vec2(-8.0), vec2(8.0)) * uTexel;
    vec4 A = 0.5 * (texture2D(tSrc, vUv + dir * (1.0 / 3.0 - 0.5)) + texture2D(tSrc, vUv + dir * (2.0 / 3.0 - 0.5)));
    vec4 B = A * 0.5 + 0.25 * (texture2D(tSrc, vUv - dir * 0.5) + texture2D(tSrc, vUv + dir * 0.5));
    col = (B.a < lMin || B.a > lMax) ? A.rgb : B.rgb;
  }
  // light unsharp mask, backed off on strong edges (those belong to FXAA)
  col += (M.rgb - (NW.rgb + NE.rgb + SW.rgb + SE.rgb) * 0.25) * uSharpen * (1.0 - smoothstep(0.04, 0.22, contrast));
  // animated film grain, weaker in highlights
  vec2 seed = gl_FragCoord.xy + fract(uTime * vec2(7.31, 3.17)) * vec2(311.7, 173.3);
  float g = hash12(seed) + hash12(seed + 57.3) - 1.0;
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col += g * uGrain * mix(1.0, 0.3, smoothstep(0.25, 0.9, l)) * (0.35 + 0.65 * smoothstep(0.0, 0.08, l));
  // dither against banding in sky gradients
  col += (hash12(gl_FragCoord.xy * 1.37 + 11.0) + hash12(gl_FragCoord.xy * 0.71 + 3.0) - 1.0) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

// screen-space ambient occlusion from depth only (half resolution): normals from derivatives, 12 spiral taps, then a
// depth-aware blur. Multiplied over the scene before the view model is drawn.
const AO_FS = COMMON + /* glsl */`
uniform sampler2D tDepth; uniform vec4 uProj; uniform vec2 uTexel, uClip; uniform float uRadius, uTime;
float viewZ(float d){ return uClip.x * uClip.y / (uClip.y - d * (uClip.y - uClip.x)); }
vec3 posAt(vec2 uv){ float z = viewZ(textureLod(tDepth, uv, 0.0).r); return vec3((uv * 2.0 - 1.0) * uProj.xy * z, -z); }
void main(){
  float d = texture2D(tDepth, vUv).r;
  if (d > 0.99999) { gl_FragColor = vec4(1.0, 1.0, 0.0, 1.0); return; }
  vec3 P = posAt(vUv);
  vec3 r = posAt(vUv + vec2(uTexel.x, 0.0)) - P, l = P - posAt(vUv - vec2(uTexel.x, 0.0));
  vec3 u = posAt(vUv + vec2(0.0, uTexel.y)) - P, b = P - posAt(vUv - vec2(0.0, uTexel.y));
  vec3 N = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(b.z) ? u : b));
  float phi = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float rad = uRadius / max(-P.z, 0.4); rad = min(rad, 0.16);
  float occ = 0.0;
  for (int i = 0; i < 12; i++) {
    float t = (float(i) + 0.5) / 12.0, a = float(i) * 2.39996323 + phi;
    vec2 o = vec2(cos(a), sin(a) * uProj.x / uProj.y) * rad * t;
    vec3 v = posAt(vUv + o) - P; float dd = dot(v, v), inv = inversesqrt(dd + 1e-6);
    occ += max(dot(v, N) * inv - 0.12, 0.0) * smoothstep(1.0, 0.25, sqrt(dd) / 0.9);
  }
  float ao = clamp(1.0 - occ / 12.0 * 2.7, 0.0, 1.0);
  ao = mix(ao, 1.0, smoothstep(35.0, 70.0, -P.z));
  gl_FragColor = vec4(ao, min(-P.z / 80.0, 1.0), 0.0, 1.0);
}`;
const AOBLUR_FS = COMMON + /* glsl */`
uniform sampler2D tSrc; uniform vec2 uDir;
void main(){
  vec2 c = texture2D(tSrc, vUv).rg; float s = c.r, w = 1.0;
  for (int i = 1; i <= 3; i++) for (int k = -1; k <= 1; k += 2) {
    vec2 q = textureLod(tSrc, vUv + uDir * float(i * k), 0.0).rg;
    float g = exp(-float(i * i) * 0.16) * exp(-abs(q.g - c.g) * 80.0 / (c.g * 3.0 + 0.04));
    s += q.r * g; w += g;
  }
  gl_FragColor = vec4(s / w, c.g, 0.0, 1.0);
}`;
const AOMUL_FS = `varying vec2 vUv; uniform sampler2D tSrc; void main(){ float a = texture2D(tSrc, vUv).r; gl_FragColor = vec4(mix(vec3(0.10, 0.085, 0.08), vec3(1.0), a), 1.0); }`;
// light shafts: march from each pixel toward the sun through the sky mask
const SHAFT_FS = COMMON + /* glsl */`
uniform sampler2D tDepth, tScene; uniform vec2 uSunUv; uniform float uAspect;
void main(){
  vec2 d = (uSunUv - vUv) / 26.0; float j = hash12(gl_FragCoord.xy); vec2 p = vUv + d * j; float s = 0.0, w = 1.0, t = 0.0;
  for (int i = 0; i < 26; i++) {
    vec2 q = clamp(p, vec2(0.001), vec2(0.999));
    s += step(0.99999, textureLod(tDepth, q, 0.0).r) * w * exp(-length((q - uSunUv) * vec2(uAspect, 1.0)) * 2.6); t += w; w *= 0.955; p += d;
  }
  gl_FragColor = vec4(vec3(s / t), 1.0);
}`;

const LEVELS = 6;
const _size = new THREE.Vector2();
const _v = new THREE.Vector3(), _p = new THREE.Vector3();

export class PostFX {
  constructor(renderer) {
    this.renderer = renderer;
    this.enabled = true;
    this.autoExposure = true;
    this.lowHealth = 0; this.aim = 0;
    // look parameters (tweak live from the console: app.renderer.post.params)
    this.params = { bloom: 0.5, threshold: 1.0, base: 0.05, flare: 1.0, ca: 0.0035, vignette: 0.22, key: 0.2, saturation: 1.06, agxMix: 0.3, contrast: 0.14, tone: 1.0, grain: 0.018, sharpen: 0.38, ao: 1, shafts: 0.34 };
    this.sun = null;         // { dir: Vector3, color: Color } while a map with a visible sun is loaded
    this.w = 0; this.h = 0;
    this.first = true;
    this.time = 0;
    this.last = performance.now();

    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    tri.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this.quad = new THREE.Mesh(tri, null);
    this.quad.frustumCulled = false;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const mk = (fs, uniforms, extra = {}) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, toneMapped: false, ...extra });
    const tex = () => ({ value: null });
    this.mPre = mk(PREFILTER_FS, { tSrc: tex(), uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1 }, uBase: { value: 0.05 } });
    this.mDown = mk(DOWN_FS, { tSrc: tex(), uTexel: { value: new THREE.Vector2() } });
    this.mUp = mk(UP_FS, { tSrc: tex(), uTexel: { value: new THREE.Vector2() } }, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true });
    this.mAdapt = mk(ADAPT_FS, { tLum: tex(), tDepth: tex(), tPrev: tex(), uSunUv: { value: new THREE.Vector2() }, uDt: { value: 0 }, uSunOn: { value: 0 }, uAspect: { value: 1 }, uInit: { value: 1 } });
    this.mComp = mk(COMPOSITE_FS, {
      tScene: tex(), tBloom: tex(), tAdapt: tex(), uSunCol: { value: new THREE.Color(1, 1, 1) }, uSunUv: { value: new THREE.Vector2() },
      uTime: { value: 0 }, uAspect: { value: 1 }, uBloom: { value: 0 }, uFlare: { value: 0 }, uCA: { value: 0 }, uVignette: { value: 0 }, uExposure: { value: 1 },
      uAuto: { value: 1 }, uKey: { value: 0.2 }, uSaturation: { value: 1 }, uLowHealth: { value: 0 }, uAgxMix: { value: 0.3 }, uContrast: { value: 0.1 }, uTone: { value: 1 }, tShaft: tex(), uShaft: { value: 0 }, uAim: { value: 0 },
    });
    this.mAO = mk(AO_FS, { tDepth: tex(), uProj: { value: new THREE.Vector4() }, uTexel: { value: new THREE.Vector2() }, uClip: { value: new THREE.Vector2() }, uRadius: { value: 0.42 }, uTime: { value: 0 } });
    this.mAOBlur = mk(AOBLUR_FS, { tSrc: tex(), uDir: { value: new THREE.Vector2() } });
    this.mAOMul = mk(AOMUL_FS, { tSrc: tex() }, { blending: THREE.MultiplyBlending, transparent: true, premultipliedAlpha: true });
    this.mShaft = mk(SHAFT_FS, { tDepth: tex(), tScene: tex(), uSunUv: { value: new THREE.Vector2() }, uAspect: { value: 1 } });
    this.mFinal = mk(FINAL_FS, { tSrc: tex(), uTexel: { value: new THREE.Vector2() }, uTime: { value: 0 }, uGrain: { value: 0 }, uSharpen: { value: 0 } });

    const hdr = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, generateMipmaps: false };
    this.sceneRT = new THREE.WebGLRenderTarget(4, 4, { ...hdr, depthBuffer: true });
    this.sceneRT.depthTexture = new THREE.DepthTexture(4, 4);
    this.mips = [];
    for (let i = 0; i < LEVELS; i++) this.mips.push(new THREE.WebGLRenderTarget(2, 2, hdr));
    this.adapt = [new THREE.WebGLRenderTarget(1, 1, { ...hdr, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), new THREE.WebGLRenderTarget(1, 1, { ...hdr, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })];
    const small = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, generateMipmaps: false };
    this.ao = [new THREE.WebGLRenderTarget(2, 2, small), new THREE.WebGLRenderTarget(2, 2, small)];
    this.shaft = new THREE.WebGLRenderTarget(2, 2, small);
    this.ldr = new THREE.WebGLRenderTarget(4, 4, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, generateMipmaps: false });
  }

  setSun(dir, color) { this.sun = dir ? { dir: dir.clone(), color: color.clone() } : null; }
  // forget the adapted exposure (scene change)
  reset() { this.first = true; }

  _resize(w, h) {
    this.w = w; this.h = h;
    this.sceneRT.setSize(w, h);
    this.ldr.setSize(w, h);
    for (const t of this.ao) t.setSize(w >> 1, h >> 1);
    this.shaft.setSize(w >> 2, h >> 2);
    let mw = w, mh = h;
    for (const m of this.mips) { mw = Math.max(2, mw >> 1); mh = Math.max(2, mh >> 1); m.setSize(mw, mh); }
    this.first = true;
  }

  _pass(mat, target) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quad, this.cam);
  }

  // compile every material in the background for the target it will really be drawn into
  async warm(scene, camera, overlay = null) {
    const r = this.renderer;
    if (this.enabled) { r.getDrawingBufferSize(_size); if (_size.x !== this.w || _size.y !== this.h) this._resize(_size.x, _size.y); }
    r.setRenderTarget(this.enabled ? this.sceneRT : null);
    const jobs = [r.compileAsync(scene, camera)];
    if (overlay) jobs.push(r.compileAsync(overlay.scene, overlay.camera));
    r.setRenderTarget(null);
    await Promise.all(jobs);
    this.render(scene, camera, overlay);                     // first draw uploads buffers and builds the shadow programs
    await this.idle();
  }

  // resolves when the GPU has worked through everything submitted so far (drivers compile shaders on first use)
  async idle(limit = 60000) {
    const gl = this.renderer.getContext(), t0 = performance.now();
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    while (performance.now() - t0 < limit) {
      const s = gl.clientWaitSync(sync, 0, 0);
      if (s === gl.ALREADY_SIGNALED || s === gl.CONDITION_SATISFIED || s === gl.WAIT_FAILED) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    gl.deleteSync(sync);
  }

  _occlusion(camera) {
    const u = this.mAO.uniforms, ty = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), W = this.ao[0].width, H = this.ao[0].height;
    u.tDepth.value = this.sceneRT.depthTexture; u.uProj.value.set(ty * camera.aspect, ty, 0, 0);
    u.uTexel.value.set(1 / this.w, 1 / this.h); u.uClip.value.set(camera.near, camera.far); u.uRadius.value = 0.42 / ty * 0.5 * this.params.ao;
    this._pass(this.mAO, this.ao[0]);
    const b = this.mAOBlur.uniforms;
    b.tSrc.value = this.ao[0].texture; b.uDir.value.set(1 / W, 0); this._pass(this.mAOBlur, this.ao[1]);
    b.tSrc.value = this.ao[1].texture; b.uDir.value.set(0, 1 / H); this._pass(this.mAOBlur, this.ao[0]);
    this.mAOMul.uniforms.tSrc.value = this.ao[0].texture;
    this._pass(this.mAOMul, this.sceneRT);
  }
  // returns 0..1: how much of the effect applies (sun roughly in view)
  _shafts(camera) {
    if (!this.sun || !this.params.shafts) return 0;
    _v.copy(this.sun.dir).multiplyScalar(1000).add(camera.getWorldPosition(_p)).applyMatrix4(camera.matrixWorldInverse);
    if (_v.z >= 0) return 0;
    _v.applyMatrix4(camera.projectionMatrix);
    const k = 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(_v.x), Math.abs(_v.y)), 1.0, 1.7);
    if (k <= 0) return 0;
    const u = this.mShaft.uniforms;
    u.tDepth.value = this.sceneRT.depthTexture; u.uSunUv.value.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5); u.uAspect.value = this.w / this.h;
    this._pass(this.mShaft, this.shaft);
    return k;
  }

  // overlay: optional { scene, camera } drawn on top with a cleared depth buffer (the first-person viewmodel)
  render(scene, camera, overlay = null) {
    const r = this.renderer;
    if (!this.enabled) {
      r.setRenderTarget(null);
      r.autoClear = true;
      r.render(scene, camera);
      if (overlay) { r.autoClear = false; r.clearDepth(); overlay.before?.(); r.render(overlay.scene, overlay.camera); overlay.after?.(); r.autoClear = true; }
      return;
    }
    r.getDrawingBufferSize(_size);
    if (_size.x !== this.w || _size.y !== this.h) this._resize(_size.x, _size.y);
    const now = performance.now();
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now; this.time += dt;
    const P = this.params;

    // ---- scene (linear HDR) ----
    r.setRenderTarget(this.sceneRT);
    r.autoClear = true;
    r.render(scene, camera);
    r.autoClear = false;
    if (P.ao > 0) this._occlusion(camera);
    const shafts = this._shafts(camera);
    if (overlay) {
      r.setRenderTarget(this.sceneRT);
      r.clearDepth();
      overlay.before?.(); r.render(overlay.scene, overlay.camera); overlay.after?.();
    }

    // ---- bloom down chain ----
    this.mPre.uniforms.tSrc.value = this.sceneRT.texture;
    this.mPre.uniforms.uTexel.value.set(0.5 / this.w, 0.5 / this.h);
    this.mPre.uniforms.uThreshold.value = P.threshold; this.mPre.uniforms.uBase.value = P.base;
    this._pass(this.mPre, this.mips[0]);
    for (let i = 1; i < LEVELS; i++) {
      const s = this.mips[i - 1];
      this.mDown.uniforms.tSrc.value = s.texture;
      this.mDown.uniforms.uTexel.value.set(1 / s.width, 1 / s.height);
      this._pass(this.mDown, this.mips[i]);
    }

    // ---- eye adaptation + sun visibility (reads the smallest mip's alpha before the up chain touches it) ----
    let sunOn = 0;
    const cu = this.mComp.uniforms;
    if (this.sun) {
      _v.copy(this.sun.dir).multiplyScalar(1000).add(camera.getWorldPosition(_p)).applyMatrix4(camera.matrixWorldInverse);
      if (_v.z < 0) {
        _v.applyMatrix4(camera.projectionMatrix);
        cu.uSunUv.value.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5);
        sunOn = 1;
        cu.uSunCol.value.copy(this.sun.color);
      }
    }
    const [prev, next] = this.adapt;
    const au = this.mAdapt.uniforms;
    au.tLum.value = this.mips[LEVELS - 1].texture; au.tDepth.value = this.sceneRT.depthTexture; au.tPrev.value = prev.texture;
    au.uSunUv.value.copy(cu.uSunUv.value); au.uSunOn.value = sunOn; au.uDt.value = dt; au.uAspect.value = this.w / this.h; au.uInit.value = this.first ? 1 : 0;
    this._pass(this.mAdapt, next);
    this.adapt.reverse();
    this.first = false;

    // ---- bloom up chain (additive into the next larger mip) ----
    for (let i = LEVELS - 1; i > 0; i--) {
      const s = this.mips[i];
      this.mUp.uniforms.tSrc.value = s.texture;
      this.mUp.uniforms.uTexel.value.set(1 / s.width, 1 / s.height);
      this._pass(this.mUp, this.mips[i - 1]);
    }

    // ---- composite ----
    cu.tScene.value = this.sceneRT.texture; cu.tBloom.value = this.mips[0].texture; cu.tAdapt.value = next.texture;
    cu.uTime.value = this.time; cu.uAspect.value = this.w / this.h;
    cu.uBloom.value = P.bloom / LEVELS; cu.uFlare.value = P.flare; cu.uCA.value = P.ca; cu.uVignette.value = P.vignette;
    cu.uExposure.value = r.toneMappingExposure; cu.uAuto.value = this.autoExposure ? 1 : 0; cu.uKey.value = P.key;
    cu.uSaturation.value = P.saturation; cu.uLowHealth.value = this.lowHealth; cu.uAgxMix.value = P.agxMix; cu.uContrast.value = P.contrast; cu.uTone.value = P.tone;
    cu.tShaft.value = this.shaft.texture; cu.uShaft.value = shafts * P.shafts; cu.uAim.value = this.aim;
    this._pass(this.mComp, this.ldr);

    // ---- final ----
    const fu = this.mFinal.uniforms;
    fu.tSrc.value = this.ldr.texture; fu.uTexel.value.set(1 / this.w, 1 / this.h);
    fu.uTime.value = this.time; fu.uGrain.value = P.grain; fu.uSharpen.value = P.sharpen;
    this._pass(this.mFinal, null);
    r.autoClear = true;
  }
}
