import { DepthTexture, HalfFloatType, Matrix4, ShaderMaterial, Vector2, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const BLOOM_DAY = { strength: 0.05, radius: 0.12, threshold: 1.8 };
const BLOOM_NIGHT = { strength: 0.1, radius: 0.0, threshold: 2.2 };

const VERTEX = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const MOTION_FRAGMENT = `
precision highp float;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
uniform vec2 uResolution;
uniform float uMaxBlur;
varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  float depth = texture2D(tDepth, vUv).r;
  vec4 clip = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 world = uInvViewProj * clip;
  world /= world.w;
  vec4 prev = uPrevViewProj * world;
  vec2 prevNdc = prev.xy / prev.w;
  vec2 velocity = (clip.xy - prevNdc) * 0.5;
  vec2 pixels = velocity * uResolution;
  float maxPixels = uMaxBlur * uResolution.y;
  float len = length(pixels);
  if (len > maxPixels) {
    velocity *= maxPixels / len;
  }
  float jitter = hash12(gl_FragCoord.xy) - 0.5;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 16; i++) {
    float t = (float(i) + jitter * 0.8) / 15.0 - 0.5;
    vec2 uv = clamp(vUv + velocity * t, vec2(0.0), vec2(1.0));
    acc += texture2D(tColor, uv).rgb;
  }
  gl_FragColor = vec4(acc / 16.0, 1.0);
}`;

const COPY_FRAGMENT = `
precision highp float;
uniform sampler2D tColor;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(tColor, vUv).rgb, 1.0);
}`;

const GRADE_SHADER = {
  name: 'GradeShader',
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 }
  },
  vertexShader: VERTEX,
  fragmentShader: `
precision highp float;
uniform sampler2D tDiffuse;
uniform float uTime;
varying vec2 vUv;
float hash12(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}
void main() {
  vec4 texel = texture2D(tDiffuse, vUv);
  vec3 gain = vec3(1.025, 1.0, 0.975);
  vec3 c = texel.rgb * gain;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, 1.04);
  vec2 d = vUv - 0.5;
  c *= 1.0 - 0.22 * pow(dot(d, d) * 2.0, 1.4);
  c *= 1.0 + (hash12(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) * 0.02;
  gl_FragColor = vec4(max(c, vec3(0.0)), texel.a);
}`
};

class ScenePass extends Pass {
  constructor(renderer, scene, camera, target, stats) {
    super();
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.target = target;
    this.stats = stats;
    this.needsSwap = false;
  }

  render(renderer) {
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    this.stats.drawCalls = renderer.info.render.calls;
    this.stats.triangles = renderer.info.render.triangles;
  }
}

class ResolvePass extends Pass {
  constructor(texture) {
    super();
    this.material = new ShaderMaterial({
      uniforms: { tColor: { value: texture } },
      vertexShader: VERTEX,
      fragmentShader: COPY_FRAGMENT,
      depthTest: false,
      depthWrite: false
    });
    this.quad = new FullScreenQuad(this.material);
    this.needsSwap = true;
  }

  render(renderer, writeBuffer) {
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

class MotionBlurPass extends Pass {
  constructor(colorTexture, depthTexture) {
    super();
    this.uniforms = {
      tColor: { value: colorTexture },
      tDepth: { value: depthTexture },
      uInvViewProj: { value: new Matrix4() },
      uPrevViewProj: { value: new Matrix4() },
      uResolution: { value: new Vector2(1, 1) },
      uMaxBlur: { value: 0.02 }
    };
    this.material = new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: MOTION_FRAGMENT,
      depthTest: false,
      depthWrite: false
    });
    this.quad = new FullScreenQuad(this.material);
    this.needsSwap = true;
  }

  render(renderer, writeBuffer) {
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  setFrame(invViewProj, prevViewProj) {
    this.uniforms.uInvViewProj.value.copy(invViewProj);
    this.uniforms.uPrevViewProj.value.copy(prevViewProj);
  }

  setSize(width, height) {
    this.uniforms.uResolution.value.set(width, height);
  }
}

export class PostPipeline {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.stats = { drawCalls: 0, triangles: 0 };
    this.sceneTarget = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    this.sceneTarget.depthTexture = new DepthTexture(1, 1);
    this.composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: HalfFloatType }));
    this.scenePass = new ScenePass(renderer, scene, camera, this.sceneTarget, this.stats);
    this.resolvePass = new ResolvePass(this.sceneTarget.texture);
    this.motionPass = new MotionBlurPass(this.sceneTarget.texture, this.sceneTarget.depthTexture);
    this.bloomPass = new UnrealBloomPass(new Vector2(1, 1), BLOOM_DAY.strength, BLOOM_DAY.radius, BLOOM_DAY.threshold);
    this.gradePass = new ShaderPass(GRADE_SHADER);
    this.outputPass = new OutputPass();
    for (const pass of [this.scenePass, this.resolvePass, this.motionPass, this.bloomPass, this.gradePass, this.outputPass]) {
      this.composer.addPass(pass);
    }
    this.toggles = { motionBlur: true, bloom: true, grade: true };
    this.applyToggles();
  }

  applyToggles() {
    this.motionPass.enabled = this.toggles.motionBlur;
    this.resolvePass.enabled = !this.toggles.motionBlur;
    this.bloomPass.enabled = this.toggles.bloom;
    this.gradePass.enabled = this.toggles.grade;
  }

  setNight(night) {
    const bloom = this.bloomPass;
    bloom.strength = BLOOM_DAY.strength + (BLOOM_NIGHT.strength - BLOOM_DAY.strength) * night;
    bloom.radius = BLOOM_DAY.radius + (BLOOM_NIGHT.radius - BLOOM_DAY.radius) * night;
    bloom.threshold = BLOOM_DAY.threshold + (BLOOM_NIGHT.threshold - BLOOM_DAY.threshold) * night;
  }

  setToggle(name, on) {
    this.toggles[name] = on === true;
    this.applyToggles();
  }

  toggle(name) {
    this.toggles[name] = !this.toggles[name];
    this.applyToggles();
    return this.toggles[name];
  }

  setSize(width, height) {
    const ratio = this.renderer.getPixelRatio();
    const w = Math.max(1, Math.floor(width * ratio));
    const h = Math.max(1, Math.floor(height * ratio));
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(width, height);
    this.sceneTarget.setSize(w, h);
    this.motionPass.setSize(w, h);
    this.bloomPass.setSize(w, h);
  }

  render(frame, deltaTime) {
    this.motionPass.setFrame(frame.invViewProj, frame.prevViewProj);
    this.gradePass.uniforms.uTime.value = frame.time;
    this.composer.render(deltaTime);
  }

  dispose() {
    this.sceneTarget.dispose();
    this.composer.dispose();
  }
}
