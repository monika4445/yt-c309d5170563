import { Color, DirectionalLight, FloatType, HemisphereLight, MathUtils, PerspectiveCamera, PMREMGenerator, Scene, Vector3, WebGLRenderTarget } from 'three';
import { Sky } from './vendor/Sky.js';
import { ORIGIN_LAT, ORIGIN_LON, TIMEZONE_HOURS } from './geo.js';
import { configureSkyClouds, renderSkyClouds, setCloudLight } from './clouds.js';
import { patchShader } from './shaderpatch.js';

export const DEFAULT_DATE = { year: 2026, month: 7, day: 15 };
export const DEFAULT_HOUR = 15;
const REFERENCE_HOUR = 15;
const SUN_DISTANCE = 900;
const SHADOW_HALF = 320;
const SHADOW_MAP_SIZE = 4096;
const SKY_SCALE = 1000;
const FOCUS_AHEAD = 150;
const MIE_COEFFICIENT = 0.0025;
const RAYLEIGH = 1.15;
const MIE_G = 0.8;
const SKY_GAIN = 0.082;
const SKY_BOOST_POWER = 0.7;
const SKY_BOOST_MAX = 3;
const HORIZON_DIM_DAY = 0.36;
const HAZE_TINT = new Color(0.94, 0.99, 1.1);
const HAZE_BLEND = 0.55;
const BASE_EXPOSURE = 0.95;
const MAX_ADAPT = 1.6;
const ADAPT_POWER = 0.3;
const SUN_POWER = 3.1;
const ENV_INTENSITY = 1.0;
const FILL_DAY = 0.55;
const FILL_NIGHT = 0.2;
const FOG_DENSITY = 1.0e-4;
const FOG_FALLOFF = 1 / 420;
const FOG_BASE = 900;
const FOG_START = 1500;
const HAZE_FACTOR = 0.98;
const HAZE_DAY_TINT = new Color(0.84, 0.96, 1.26);
const WHITE = new Color(1, 1, 1);
const SAMPLE_ELEVATION = 1.5;
const LEVEL_ELEVATION = 35;
const DEG = Math.PI / 180;
const NOON_SUN = new Color(1.0, 0.96, 0.9);
const LOW_SUN = new Color(1.0, 0.54, 0.28);
const MIE_COLOR = new Color(0.451084, 0.681483, 1.0);
const LOW_MIE_COLOR = new Color(1.0, 0.78, 0.5);
const LOW_MIE = 0.0045;
const DUSK_TINT = new Color(1.35, 0.78, 0.46);
const LOW_RAYLEIGH = 1.6;
const NIGHT_ZENITH = new Color(0.0028, 0.0056, 0.0165);
const NIGHT_HORIZON = new Color(0.0062, 0.0078, 0.0125);
const FILL_SKY_DAY = new Color(0.62, 0.72, 0.9);
const FILL_GROUND_DAY = new Color(0.62, 0.5, 0.38);
const FILL_SKY_NIGHT = new Color(0.3, 0.38, 0.6);
const FILL_GROUND_NIGHT = new Color(0.5, 0.36, 0.22);
const MOON_COLOR = new Color(0.62, 0.74, 1.0);
const MOON_POWER = 0.16;
const MOON_ALTITUDE = 40;
const MOON_AZIMUTH = 140;

const SKY_HEADER = `uniform float uSkyGain;
uniform float uHorizonDim;
uniform vec3 uHazeTint;
uniform float uHazeBlend;
uniform float uNight;
uniform float uDusk;
uniform vec3 uDuskTint;
uniform vec3 uNightZenith;
uniform vec3 uNightHorizon;
vec3 yerevanNightSky( vec3 dir ) {
  float h = clamp( dir.y, 0.0, 1.0 );
  return mix( uNightHorizon, uNightZenith, sqrt( h ) ) * uNight;
}
vec3 yerevanHorizon( vec3 color, vec3 dir ) {
  float low = 1.0 - smoothstep( -0.02, 0.32, dir.y );
  float luma = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec3 hazy = mix( color, luma * uHazeTint, uHazeBlend * low * low );
  float toSun = max( dot( dir, vSunDirection ), 0.0 );
  float glow = uDusk * ( 1.0 - smoothstep( -0.05, 0.45, dir.y ) ) * ( 0.3 + 0.7 * toSun * toSun * toSun );
  return hazy * mix( 1.0, uHorizonDim, low ) * mix( vec3( 1.0 ), uDuskTint, glow );
}
void main() {`;

const SKY_PATCHES = [
  [/void main\(\) \{/, SKY_HEADER],
  ['vec3 skyInscatter = Lin * 0.04 + vec3( 0.0, 0.0003, 0.00075 );', 'vec3 skyInscatter = yerevanHorizon( Lin * 0.04 + vec3( 0.0, 0.0003, 0.00075 ), direction );'],
  ['vec3 texColor = skyInscatter + L0 * 0.04 + sundiscColor;', 'vec3 texColor = skyInscatter + L0 * 0.04 + sundiscColor + yerevanNightSky( direction ) / uSkyGain;'],
  ['gl_FragColor = vec4( texColor, 1.0 );', 'gl_FragColor = vec4( texColor * uSkyGain, 1.0 );']
];

function patchSky(sky) {
  const material = sky.material;
  material.uniforms.uSkyGain = { value: SKY_GAIN };
  material.uniforms.uHorizonDim = { value: HORIZON_DIM_DAY };
  material.uniforms.uHazeTint = { value: HAZE_TINT.clone() };
  material.uniforms.uHazeBlend = { value: HAZE_BLEND };
  material.uniforms.uNight = { value: 0 };
  material.uniforms.uDusk = { value: 0 };
  material.uniforms.uDuskTint = { value: DUSK_TINT.clone() };
  material.uniforms.uNightZenith = { value: NIGHT_ZENITH.clone() };
  material.uniforms.uNightHorizon = { value: NIGHT_HORIZON.clone() };
  material.fragmentShader = patchShader(material.fragmentShader, SKY_PATCHES, 'Sky');
}

function normalizeDegrees(value) {
  return ((value % 360) + 360) % 360;
}

function smooth(a, b, v) {
  const t = MathUtils.clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function airMass(altitude) {
  const s = Math.max(0, Math.sin(altitude));
  return 1 / (s + 0.15 * Math.pow(Math.max(0.1, altitude / DEG + 3.885), -1.253));
}

function sunTransmittance(altitude) {
  return Math.exp(-0.105 * airMass(altitude));
}

export function solarPosition(year, month, day, localHour) {
  const utcMs = Date.UTC(year, month - 1, day) + (localHour - TIMEZONE_HOURS) * 3600000;
  const jd = utcMs / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const meanLon = normalizeDegrees(280.46 + 0.9856474 * n) * DEG;
  const meanAnomaly = normalizeDegrees(357.528 + 0.9856003 * n) * DEG;
  const eclipticLon = meanLon + (1.915 * Math.sin(meanAnomaly) + 0.02 * Math.sin(2 * meanAnomaly)) * DEG;
  const obliquity = (23.439 - 0.0000004 * n) * DEG;
  const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(eclipticLon), Math.cos(eclipticLon));
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(eclipticLon));
  const gmst = normalizeDegrees(280.46061837 + 360.98564736629 * n);
  const hourAngle = (normalizeDegrees(gmst + ORIGIN_LON) * DEG) - rightAscension;
  const lat = ORIGIN_LAT * DEG;
  const altitude = Math.asin(Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle));
  const azimuthFromSouth = Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(lat) - Math.tan(declination) * Math.cos(lat));
  return { altitude, azimuth: azimuthFromSouth + Math.PI };
}

export function sunVector(altitude, azimuth, out) {
  const c = Math.cos(altitude);
  return out.set(c * Math.sin(azimuth), Math.sin(altitude), -c * Math.cos(azimuth)).normalize();
}

function patchMaterial(material, uniforms) {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uFogColor = uniforms.color;
    shader.uniforms.uFogDensity = uniforms.density;
    shader.uniforms.uFogFalloff = uniforms.falloff;
    shader.uniforms.uFogBase = uniforms.base;
    shader.uniforms.uFogStart = uniforms.start;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAtmWorld;')
      .replace('#include <project_vertex>', `#include <project_vertex>
vec4 atmLocal = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
atmLocal = instanceMatrix * atmLocal;
#endif
vAtmWorld = (modelMatrix * atmLocal).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vAtmWorld;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uFogFalloff;
uniform float uFogBase;
uniform float uFogStart;`)
      .replace('#include <fog_fragment>', `vec3 atmDelta = vAtmWorld - cameraPosition;
float atmDist = length(atmDelta);
float atmScale = exp(-uFogFalloff * (cameraPosition.y - uFogBase));
float atmPath = abs(atmDelta.y) > 0.01 ? (1.0 - exp(-uFogFalloff * atmDelta.y)) / (uFogFalloff * atmDelta.y) : 1.0;
float atmOptical = uFogDensity * atmScale * max(atmDist - uFogStart, 0.0) * atmPath;
gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogColor, 1.0 - exp(-atmOptical));`);
  };
  material.customProgramCacheKey = () => `yerevan-atmosphere|${previousKey.call(material)}`;
}

export class Atmosphere {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    this.hours = DEFAULT_HOUR;
    this.sunDir = new Vector3(0, 1, 0);
    this.keyDir = new Vector3(0, 1, 0);
    this.moonDir = sunVector(MOON_ALTITUDE * DEG, MOON_AZIMUTH * DEG, new Vector3());
    this.sunColor = new Color();
    this.ambient = new Color();
    this.dayFactor = 1;
    this.exposure = BASE_EXPOSURE;
    this.fogEnabled = true;
    this.fog = {
      color: { value: new Color() },
      density: { value: FOG_DENSITY },
      falloff: { value: FOG_FALLOFF },
      base: { value: FOG_BASE },
      start: { value: FOG_START }
    };
    this.sun = new DirectionalLight(0xffffff, 0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    this.sun.shadow.camera.left = -SHADOW_HALF;
    this.sun.shadow.camera.right = SHADOW_HALF;
    this.sun.shadow.camera.top = SHADOW_HALF;
    this.sun.shadow.camera.bottom = -SHADOW_HALF;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 2400;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.4;
    this.sun.shadow.radius = 1.5;
    this.fill = new HemisphereLight(0xbcd0f0, 0x3d342c, 0);
    this.sky = new Sky();
    this.sky.scale.setScalar(SKY_SCALE);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = 1000000;
    this.envSky = new Sky();
    this.envSky.scale.setScalar(SKY_SCALE);
    patchSky(this.sky);
    patchSky(this.envSky);
    configureSkyClouds(this.sky, true);
    configureSkyClouds(this.envSky, false);
    this.envScene = new Scene();
    this.envScene.add(this.envSky);
    this.pmrem = new PMREMGenerator(renderer);
    this.envTarget = null;
    this.sampleTarget = new WebGLRenderTarget(4, 4, { type: FloatType, depthBuffer: false });
    this.sampleCamera = new PerspectiveCamera(2, 1, 0.1, 5000);
    this.sampleCamera.rotation.order = 'YXZ';
    this.samplePixels = new Float32Array(4 * 4 * 4);
    this.sampleColor = new Color();
    this.hazeTint = new Color();
    this.configureSky(this.sky, true);
    this.configureSky(this.envSky, false);
    scene.add(this.sky, this.sun, this.sun.target, this.fill);
    this.focus = new Vector3();
    this.lightDir = new Vector3();
    this.right = new Vector3();
    this.up = new Vector3();
    this.referenceLevel = 0;
    this.setTime(REFERENCE_HOUR);
    this.referenceLevel = this.skyLevel;
    this.setTime(DEFAULT_HOUR);
  }

  configureSky(sky, showSunDisc) {
    const uniforms = sky.material.uniforms;
    uniforms.mieCoefficient.value = MIE_COEFFICIENT;
    uniforms.rayleigh.value = RAYLEIGH;
    uniforms.mieDirectionalG.value = MIE_G;
    uniforms.showSunDisc.value = showSunDisc ? 1 : 0;
  }

  setTime(hours) {
    this.hours = ((hours % 24) + 24) % 24;
    const { altitude, azimuth } = solarPosition(DEFAULT_DATE.year, DEFAULT_DATE.month, DEFAULT_DATE.day, this.hours);
    this.altitude = altitude;
    sunVector(altitude, azimuth, this.sunDir);
    this.dayFactor = smooth(-6 * DEG, 4 * DEG, altitude);
    this.applySkyUniforms();
    this.setSkyGain(SKY_GAIN);
    const level = this.sampleSky(LEVEL_ELEVATION, this.sampleColor);
    setCloudLight(this.sky, 1 - this.dayFactor, smooth(28 * DEG, 6 * DEG, this.altitude), this.sampleColor, SKY_GAIN);
    const ratio = this.referenceLevel > 0 ? this.referenceLevel / Math.max(level, 1e-6) : 1;
    const boost = MathUtils.clamp(Math.pow(ratio, SKY_BOOST_POWER), 1, SKY_BOOST_MAX);
    this.setSkyGain(SKY_GAIN * boost);
    this.skyLevel = level;
    this.applyExposure(ratio / boost);
    this.applySun();
    this.applyFog();
    this.regenerateEnvironment();
    return this.label();
  }

  setSkyGain(gain) {
    this.sky.material.uniforms.uSkyGain.value = gain;
    this.envSky.material.uniforms.uSkyGain.value = gain;
  }

  applyExposure(ratio) {
    this.exposure = BASE_EXPOSURE * MathUtils.clamp(Math.pow(ratio, ADAPT_POWER), 1, MAX_ADAPT);
    this.renderer.toneMappingExposure = this.exposure;
  }

  applySun() {
    const sunAmount = smooth(-1 * DEG, 5 * DEG, this.altitude);
    const warm = smooth(28 * DEG, 6 * DEG, this.altitude);
    this.sunColor.copy(LOW_SUN).lerp(NOON_SUN, 1 - warm);
    this.sun.color.copy(this.sunColor);
    const transmittance = sunTransmittance(Math.max(this.altitude, 0)) / sunTransmittance(60 * DEG);
    this.low = smooth(24 * DEG, 4 * DEG, this.altitude) * sunAmount;
    this.sun.intensity = SUN_POWER * sunAmount * Math.min(1.05, transmittance) * (1 + 0.3 * this.low);
    const moon = smooth(-3 * DEG, -9 * DEG, this.altitude);
    this.keyDir.copy(sunAmount > 0 ? this.sunDir : this.moonDir);
    if (sunAmount <= 0) {
      this.sun.color.copy(MOON_COLOR);
      this.sun.intensity = MOON_POWER * moon;
    }
    this.renderer.shadowMap.autoUpdate = sunAmount > 0 || moon > 0;
    const night = 1 - this.dayFactor;
    this.fill.color.copy(FILL_SKY_NIGHT).lerp(FILL_SKY_DAY, this.dayFactor);
    this.fill.groundColor.copy(FILL_GROUND_NIGHT).lerp(FILL_GROUND_DAY, this.dayFactor);
    this.fill.intensity = FILL_DAY * this.dayFactor * (0.35 + 0.65 * Math.min(1, transmittance)) * (1 - 0.35 * this.low) + FILL_NIGHT * night;
    this.sunColor.multiplyScalar(this.sun.intensity);
    this.ambient.setRGB(0.42, 0.5, 0.62).multiplyScalar(0.25 + 0.75 * this.dayFactor);
  }

  applySkyUniforms() {
    const night = 1 - this.dayFactor;
    const dim = MathUtils.lerp(1, HORIZON_DIM_DAY, smooth(4 * DEG, 30 * DEG, this.altitude));
    const low = smooth(24 * DEG, 4 * DEG, this.altitude);
    for (const sky of [this.sky, this.envSky]) {
      const uniforms = sky.material.uniforms;
      uniforms.mieCoefficient.value = MathUtils.lerp(MIE_COEFFICIENT, LOW_MIE, low);
      uniforms.rayleigh.value = MathUtils.lerp(RAYLEIGH, LOW_RAYLEIGH, low);
      uniforms.mieColor.value.copy(MIE_COLOR).lerp(LOW_MIE_COLOR, low * 0.8);
      uniforms.sunPosition.value.copy(this.sunDir).multiplyScalar(SKY_SCALE);
      uniforms.uNight.value = night;
      uniforms.uDusk.value = low * smooth(-5 * DEG, 1 * DEG, this.altitude);
      uniforms.uHorizonDim.value = dim;
    }
  }

  sampleSky(elevationDeg, out) {
    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    const shadowUpdate = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = 0; k < 4; k++) {
      this.sampleCamera.rotation.set(elevationDeg * DEG, k * Math.PI / 2 + Math.PI / 4, 0);
      this.sampleCamera.updateMatrixWorld();
      this.envSky.position.copy(this.sampleCamera.position);
      renderer.setRenderTarget(this.sampleTarget);
      renderer.render(this.envScene, this.sampleCamera);
      renderer.readRenderTargetPixels(this.sampleTarget, 0, 0, 4, 4, this.samplePixels);
      r += this.samplePixels[0];
      g += this.samplePixels[1];
      b += this.samplePixels[2];
    }
    renderer.setRenderTarget(previous);
    renderer.shadowMap.autoUpdate = shadowUpdate;
    this.envSky.position.set(0, 0, 0);
    out.setRGB(r / 4, g / 4, b / 4);
    return 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b;
  }

  applyFog() {
    this.sampleSky(SAMPLE_ELEVATION, this.fog.color.value);
    this.fog.color.value.multiplyScalar(HAZE_FACTOR).multiply(this.hazeTint.copy(WHITE).lerp(HAZE_DAY_TINT, smooth(8 * DEG, 30 * DEG, this.altitude)));
    this.fog.density.value = this.fogEnabled ? FOG_DENSITY : 0;
    this.scene.environmentIntensity = ENV_INTENSITY * (1 - 0.4 * this.low);
  }

  setFogEnabled(on) {
    this.fogEnabled = on;
    this.fog.density.value = on ? FOG_DENSITY : 0;
  }

  regenerateEnvironment() {
    const next = this.pmrem.fromScene(this.envScene, 0, 0.1, 2000);
    if (this.envTarget) {
      this.envTarget.dispose();
    }
    this.envTarget = next;
    this.scene.environment = next.texture;
  }

  label() {
    const total = Math.round(this.hours * 60);
    const hh = String(Math.floor(total / 60) % 24).padStart(2, '0');
    const mm = String(total % 60).padStart(2, '0');
    return `${DEFAULT_DATE.year}-${String(DEFAULT_DATE.month).padStart(2, '0')}-${String(DEFAULT_DATE.day).padStart(2, '0')} ${hh}:${mm}`;
  }

  applyTo(material) {
    patchMaterial(material, this.fog);
  }

  update(camera, seconds) {
    this.sky.position.copy(camera.position);
    this.sky.material.uniforms.time.value = seconds;
    this.updateShadowFrustum(camera);
    renderSkyClouds(this.sky, this.renderer, camera);
  }

  updateShadowFrustum(camera) {
    const forward = this.lightDir.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this.focus.set(camera.position.x + forward.x * FOCUS_AHEAD, camera.position.y - 2, camera.position.z + forward.z * FOCUS_AHEAD);
    const d = this.keyDir;
    this.right.set(0, 1, 0).cross(d);
    if (this.right.lengthSq() < 1e-6) {
      this.right.set(1, 0, 0);
    }
    this.right.normalize();
    this.up.crossVectors(d, this.right).normalize();
    const texel = (2 * SHADOW_HALF) / SHADOW_MAP_SIZE;
    const px = this.focus.dot(this.right);
    const py = this.focus.dot(this.up);
    const sx = Math.round(px / texel) * texel;
    const sy = Math.round(py / texel) * texel;
    this.focus.addScaledVector(this.right, sx - px).addScaledVector(this.up, sy - py);
    this.sun.target.position.copy(this.focus);
    this.sun.position.copy(this.focus).addScaledVector(d, SUN_DISTANCE);
    this.sun.target.updateMatrixWorld();
  }
}
