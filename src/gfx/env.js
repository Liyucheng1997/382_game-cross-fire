// Sky, sun, hemisphere light, fog and PMREM environment for reflections.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createSky } from './sky.js';
import { installSoftShadows, fitSunShadow } from './shadows.js';
import { PostFX } from './post.js';
import { installGI } from './gi.js';
import { ENVIRO } from './enviro.js';

// sky: zenith / cloud colours are linear HDR; horizon = fog colour so distant geometry melts into the sky.
export const ENV_PRESETS = {
  day: { sunDir: [0.45, 0.8, 0.35], sunColor: 0xfff1dc, sunIntensity: 3.2, hemiSky: 0xbcd6ff, hemiGround: 0x6b5d48, hemiIntensity: 1.1, fogColor: 0xb9cde0, fogDensity: 0.0045, exposure: 0.85,
    sky: { zenith: [0.10, 0.27, 0.66], cover: 0.46, cloudLit: [1.25, 1.22, 1.16], cloudDark: [0.42, 0.48, 0.58], glow: 0.15, sunScale: 1.0, disk: 90, diskCos: 0.99993 } },
  dusk: { sunDir: [-0.7, 0.18, 0.4], sunColor: 0xffb070, sunIntensity: 2.8, hemiSky: 0x8a90b8, hemiGround: 0x4a3a30, hemiIntensity: 0.9, fogColor: 0xc89a78, fogDensity: 0.005, exposure: 0.75,
    sky: { zenith: [0.09, 0.13, 0.32], cover: 0.56, cloudLit: [0.95, 0.52, 0.30], cloudDark: [0.13, 0.12, 0.18], glow: 1.6, sunScale: 1.3, disk: 70, diskCos: 0.99993 } },
  desert: { sunDir: [0.3, 0.75, -0.5], sunColor: 0xfff0dc, sunIntensity: 4.2, hemiSky: 0xcfe0f5, hemiGround: 0xa08f74, hemiIntensity: 1.25, fogColor: 0xd9d3c6, fogDensity: 0.0042, exposure: 0.84,
    sky: { zenith: [0.13, 0.32, 0.70], cover: 0.27, cloudLit: [1.3, 1.24, 1.12], cloudDark: [0.55, 0.55, 0.58], glow: 0.25, sunScale: 1.0, disk: 90, diskCos: 0.99993 } },
  night: { sunDir: [0.3, 0.6, -0.4], sunColor: 0x9db6ff, sunIntensity: 1.55, hemiSky: 0x4a5f8c, hemiGround: 0x24211f, hemiIntensity: 1.0, fogColor: 0x182234, fogDensity: 0.016, exposure: 1.35, night: true,
    sky: { zenith: [0.004, 0.007, 0.018], cover: 0.42, cloudLit: [0.05, 0.06, 0.09], cloudDark: [0.008, 0.01, 0.016], glow: 0.0, sunScale: 0.5, disk: 9, diskCos: 0.9995, groundScale: 0.2 } },
};

export function setupEnvironment(scene, renderer, presetName = 'day', overrides = {}, bounds = 80) {
  const base = ENV_PRESETS[presetName] || ENV_PRESETS.day;
  const p = { ...base, ...overrides, sky: { ...base.sky, ...(overrides.sky || {}) } };
  const objs = [];
  renderer.toneMappingExposure = p.exposure;
  ENVIRO.uWet.value = p.wet ?? 0;

  const sunDir = new THREE.Vector3(...p.sunDir).normalize();
  // Sky dome (procedural clouds; stars + moon at night)
  const sky = createSky(p, sunDir);
  scene.add(sky); objs.push(sky);
  scene.background = null;

  // Environment map for PBR reflections / ambient: the same sky without the sun disk; a soft room env at night
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT;
  if (p.night) {
    envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environmentIntensity = 0.32;
  } else {
    const envScene = new THREE.Scene();
    const sky2 = createSky(p, sunDir, { env: true });
    envScene.add(sky2);
    envRT = pmrem.fromScene(envScene, 0);
    sky2.geometry.dispose(); sky2.material.dispose();
    scene.environmentIntensity = 0.95;
  }
  scene.environment = envRT.texture;
  pmrem.dispose();

  const hemi = new THREE.HemisphereLight(p.hemiSky, p.hemiGround, p.hemiIntensity * 1.35);
  scene.add(hemi); objs.push(hemi);

  const sun = new THREE.DirectionalLight(p.sunColor, p.sunIntensity);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  fitSunShadow(sun, sunDir, bounds);
  scene.add(sun); scene.add(sun.target); objs.push(sun, sun.target);

  scene.fog = new THREE.FogExp2(p.fogColor, p.fogDensity);

  const post = renderer.post;
  if (post) {
    post.setSun(p.night ? null : sunDir, new THREE.Color(p.sunColor).multiplyScalar(p.sky.sunScale));
    post.reset();
  }

  return {
    sun, hemi, preset: p,
    dispose() {
      for (const o of objs) scene.remove(o);
      sky.geometry.dispose(); sky.material.dispose();
      envRT.dispose(); scene.environment = null; scene.fog = null;
      if (post) post.setSun(null);
    },
  };
}

export function createRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  installSoftShadows();
  installGI();
  renderer.post = new PostFX(renderer);   // HDR pipeline; callers draw through renderer.post.render(scene, camera)
  return renderer;
}
