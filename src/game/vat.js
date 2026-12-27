import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { patchShader } from '../shaderpatch.js';

export const VAT_FPS = 30;
export const CLIP_IDLE = 0;
export const CLIP_WALK = 1;
export const CLIP_BOARD = 2;
export const PART_NAMES = ['Skin', 'Hair', 'Top', 'Bottom', 'Shoes'];
export const WALK_CLIP_SPEED = 1.4;
export const BOARD_STEP = { up: 0.3, forward: 0.4 };

const CLIP_SPECS = [
  { name: 'Idle', loop: true },
  { name: 'Walk', loop: true },
  { name: 'Board', loop: false }
];
const MAX_TEXTURE_WIDTH = 2048;
const PART_ROUGHNESS = { Skin: 0.62, Hair: 0.7, Top: 0.86, Bottom: 0.84, Shoes: 0.55 };

const PALETTES = {
  skin: [['#f0cdb0', 1], ['#e8c1a0', 3], ['#deb08f', 4], ['#d4a382', 4], ['#c99474', 3], ['#bd8a6b', 2], ['#a87452', 1], ['#7d5136', 0.3]],
  hair: [['#16110e', 5], ['#21180f', 5], ['#2e2119', 4], ['#3b2a1f', 3], ['#4f3826', 2], ['#6a4c32', 1], ['#8b8782', 1.2], ['#c4c0ba', 0.6], ['#5e2a1d', 0.7], ['#a8834f', 0.5]],
  top: [['#141414', 6], ['#f1f0ec', 6], ['#e6dfcf', 2], ['#9fb7d3', 2], ['#273550', 2], ['#6f7d5c', 1], ['#c8b598', 2], ['#cf6a64', 1], ['#e3c463', 0.8], ['#6a6d72', 2], ['#a4c9b6', 0.8], ['#8f3442', 1], ['#5a7da6', 1.5], ['#ecb3bd', 1], ['#3d6e55', 0.7]],
  bottom: [['#1b222f', 5], ['#2b3d5b', 4], ['#4b6787', 2], ['#141414', 5], ['#2b2b2b', 2], ['#5d5e60', 2], ['#c3b394', 2], ['#e6e0d2', 1], ['#6a5843', 1], ['#3b4839', 1]],
  shoes: [['#121212', 5], ['#ececec', 4], ['#563a29', 2], ['#2a2a2a', 2], ['#87888a', 1], ['#c4a982', 1], ['#1e2943', 1]]
};

const VAT_HEADER = `
uniform highp sampler2D uVat;
uniform int uVatWidth;
uniform int uVatVerts;
uniform int uVatOffset;
uniform float uVatTime;
uniform float uVatFps;
uniform vec4 uVatClips[3];
attribute vec4 aVat;
vec4 vatTexel(int frame, int k) {
  int index = (frame * uVatVerts + uVatOffset + gl_VertexID) * 2 + k;
  return texelFetch(uVat, ivec2(index % uVatWidth, index / uVatWidth), 0);
}
void vatSample(out vec3 vatP, out vec3 vatN) {
  int clipIndex = clamp(int(aVat.x + 0.5), 0, 2);
  vec4 clip = uVatClips[clipIndex];
  float t = clip.w > 0.5 ? mod(uVatTime * aVat.z + aVat.y, clip.z) : clamp((uVatTime - aVat.y) * aVat.z, 0.0, clip.z);
  float f = t * uVatFps;
  float f0 = floor(f);
  float blend = f - f0;
  int count = max(int(clip.y + 0.5), 1);
  int i0 = int(f0);
  int i1 = i0 + 1;
  if (clip.w > 0.5) {
    i0 = i0 % count;
    i1 = i1 % count;
  } else {
    i0 = min(i0, count - 1);
    i1 = min(i1, count - 1);
  }
  int base = int(clip.x + 0.5);
  vatP = mix(vatTexel(base + i0, 0).xyz, vatTexel(base + i1, 0).xyz, blend);
  vatN = normalize(mix(vatTexel(base + i0, 1).xyz, vatTexel(base + i1, 1).xyz, blend));
}
`;

function weightedPick(list, rng) {
  let total = 0;
  for (const entry of list) {
    total += entry[1];
  }
  let r = rng() * total;
  for (const entry of list) {
    r -= entry[1];
    if (r <= 0) {
      return entry[0];
    }
  }
  return list[list.length - 1][0];
}

export function createOutfitPicker() {
  const colors = {};
  for (const key of Object.keys(PALETTES)) {
    colors[key] = PALETTES[key].map(([hex, weight]) => [new THREE.Color(hex), weight]);
  }
  return function pick(rng, out) {
    out[0] = weightedPick(colors.skin, rng);
    out[1] = weightedPick(colors.hair, rng);
    out[2] = weightedPick(colors.top, rng);
    out[3] = weightedPick(colors.bottom, rng);
    out[4] = weightedPick(colors.shoes, rng);
    return out;
  };
}

function findClip(clips, name) {
  const lower = name.toLowerCase();
  return clips.find((clip) => clip.name.toLowerCase() === lower) || clips.find((clip) => clip.name.toLowerCase().includes(lower)) || null;
}

function partIndexFor(name, used) {
  const index = PART_NAMES.findIndex((part) => part.toLowerCase() === String(name || '').toLowerCase());
  if (index >= 0 && !used.has(index)) {
    return index;
  }
  return -1;
}

function collectMeshes(root) {
  const meshes = [];
  root.traverse((object) => {
    if (object.isMesh && object.geometry && object.geometry.attributes.position) {
      meshes.push(object);
    }
  });
  return meshes;
}

function orderParts(meshes) {
  const used = new Set();
  const slots = new Array(PART_NAMES.length).fill(null);
  const extra = [];
  for (const mesh of meshes) {
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const index = partIndexFor(material && material.name, used);
    if (index >= 0) {
      used.add(index);
      slots[index] = mesh;
    } else {
      extra.push(mesh);
    }
  }
  const ordered = [];
  slots.forEach((mesh, index) => {
    if (mesh) {
      ordered.push({ mesh, name: PART_NAMES[index], palette: index });
    }
  });
  for (const mesh of extra) {
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    ordered.push({ mesh, name: (material && material.name) || `Part${ordered.length}`, palette: 2 });
  }
  return ordered;
}

function staticGeometry(source) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', source.attributes.position.clone());
  if (source.attributes.normal) {
    geometry.setAttribute('normal', source.attributes.normal.clone());
  } else {
    const temp = source.clone();
    temp.computeVertexNormals();
    geometry.setAttribute('normal', temp.attributes.normal.clone());
    temp.dispose();
  }
  if (source.index) {
    geometry.setIndex(source.index.clone());
  }
  geometry.computeBoundingBox();
  geometry.boundingBox.expandByScalar(0.6);
  geometry.computeBoundingSphere();
  geometry.boundingSphere.radius += 0.6;
  return geometry;
}

function frameCount(duration, loop) {
  if (loop) {
    return Math.max(1, Math.round(duration * VAT_FPS));
  }
  return Math.max(1, Math.floor(duration * VAT_FPS + 1e-6) + 1);
}

function writeFrame(parts, data, frame, vertexCount, bounds) {
  const boneScratch = new THREE.Matrix4();
  const meshScratch = new THREE.Matrix4();
  for (const part of parts) {
    const mesh = part.mesh;
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const count = position.count;
    let table = part.boneTable;
    const skinned = mesh.isSkinnedMesh && geometry.attributes.skinIndex && geometry.attributes.skinWeight;
    if (skinned) {
      const bones = mesh.skeleton.bones.length;
      if (!table || table.length !== bones * 16) {
        table = new Float32Array(bones * 16);
        part.boneTable = table;
      }
      meshScratch.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
      const boneMatrices = mesh.skeleton.boneMatrices;
      for (let b = 0; b < bones; b++) {
        boneScratch.fromArray(boneMatrices, b * 16);
        boneScratch.premultiply(meshScratch).multiply(mesh.bindMatrix);
        boneScratch.toArray(table, b * 16);
      }
    } else {
      if (!table || table.length !== 16) {
        table = new Float32Array(16);
        part.boneTable = table;
      }
      mesh.matrixWorld.toArray(table, 0);
    }
    const skinIndex = skinned ? geometry.attributes.skinIndex : null;
    const skinWeight = skinned ? geometry.attributes.skinWeight : null;
    for (let v = 0; v < count; v++) {
      let m0 = 0;
      let m1 = 0;
      let m2 = 0;
      let m4 = 0;
      let m5 = 0;
      let m6 = 0;
      let m8 = 0;
      let m9 = 0;
      let m10 = 0;
      let m12 = 0;
      let m13 = 0;
      let m14 = 0;
      if (skinned) {
        for (let k = 0; k < 4; k++) {
          const w = skinWeight.getComponent(v, k);
          if (w === 0) {
            continue;
          }
          const o = skinIndex.getComponent(v, k) * 16;
          m0 += w * table[o];
          m1 += w * table[o + 1];
          m2 += w * table[o + 2];
          m4 += w * table[o + 4];
          m5 += w * table[o + 5];
          m6 += w * table[o + 6];
          m8 += w * table[o + 8];
          m9 += w * table[o + 9];
          m10 += w * table[o + 10];
          m12 += w * table[o + 12];
          m13 += w * table[o + 13];
          m14 += w * table[o + 14];
        }
      } else {
        m0 = table[0];
        m1 = table[1];
        m2 = table[2];
        m4 = table[4];
        m5 = table[5];
        m6 = table[6];
        m8 = table[8];
        m9 = table[9];
        m10 = table[10];
        m12 = table[12];
        m13 = table[13];
        m14 = table[14];
      }
      const x = position.getX(v);
      const y = position.getY(v);
      const z = position.getZ(v);
      const px = m0 * x + m4 * y + m8 * z + m12;
      const py = m1 * x + m5 * y + m9 * z + m13;
      const pz = m2 * x + m6 * y + m10 * z + m14;
      let nx = 0;
      let ny = 1;
      let nz = 0;
      if (normal) {
        const ax = normal.getX(v);
        const ay = normal.getY(v);
        const az = normal.getZ(v);
        nx = m0 * ax + m4 * ay + m8 * az;
        ny = m1 * ax + m5 * ay + m9 * az;
        nz = m2 * ax + m6 * ay + m10 * az;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
      }
      const texel = ((frame * vertexCount + part.offset + v) * 2) * 4;
      data[texel] = px;
      data[texel + 1] = py;
      data[texel + 2] = pz;
      data[texel + 3] = 1;
      data[texel + 4] = nx;
      data[texel + 5] = ny;
      data[texel + 6] = nz;
      data[texel + 7] = 0;
      if (py < bounds.minY) {
        bounds.minY = py;
      }
      if (py > bounds.maxY) {
        bounds.maxY = py;
      }
      bounds.sumX += px;
      bounds.sumY += py;
      bounds.sumZ += pz;
      bounds.n++;
    }
  }
}

export function bakeHumanVat(gltf) {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let source = null;
  let clips = null;
  let fallback = false;
  if (gltf && gltf.scene && Array.isArray(gltf.animations) && gltf.animations.length > 0) {
    source = SkeletonUtils.clone(gltf.scene);
    clips = gltf.animations;
  } else {
    const built = buildFallbackHuman();
    source = built.scene;
    clips = built.animations;
    fallback = true;
  }
  source.position.set(0, 0, 0);
  source.quaternion.identity();
  source.scale.set(1, 1, 1);
  source.updateMatrixWorld(true);
  const parts = orderParts(collectMeshes(source));
  if (parts.length === 0) {
    throw new Error('human model has no meshes');
  }
  let vertexCount = 0;
  for (const part of parts) {
    part.offset = vertexCount;
    part.count = part.mesh.geometry.attributes.position.count;
    vertexCount += part.count;
  }
  const specs = CLIP_SPECS.map((spec) => {
    const clip = findClip(clips, spec.name) || findClip(clips, 'Idle') || clips[0];
    return { ...spec, clip, duration: Math.max(1 / VAT_FPS, clip.duration), frames: frameCount(clip.duration, spec.loop) };
  });
  let totalFrames = 0;
  for (const spec of specs) {
    spec.start = totalFrames;
    totalFrames += spec.frames;
  }
  const texels = totalFrames * vertexCount * 2;
  const width = Math.min(MAX_TEXTURE_WIDTH, texels);
  const height = Math.ceil(texels / width);
  const data = new Float32Array(width * height * 4);
  const mixer = new THREE.AnimationMixer(source);
  const clipStats = [];
  for (const spec of specs) {
    mixer.stopAllAction();
    const action = mixer.clipAction(spec.clip);
    action.reset();
    action.setLoop(spec.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = true;
    action.play();
    const bounds = { minY: Infinity, maxY: -Infinity, sumX: 0, sumY: 0, sumZ: 0, n: 0 };
    let endCentroid = null;
    for (let f = 0; f < spec.frames; f++) {
      const t = spec.loop ? f / VAT_FPS : Math.min(f / VAT_FPS, spec.duration - 1e-4);
      mixer.setTime(t);
      source.updateMatrixWorld(true);
      for (const part of parts) {
        if (part.mesh.isSkinnedMesh) {
          part.mesh.skeleton.update();
        }
      }
      if (f === spec.frames - 1) {
        bounds.sumX = 0;
        bounds.sumY = 0;
        bounds.sumZ = 0;
        bounds.n = 0;
      }
      writeFrame(parts, data, spec.start + f, vertexCount, bounds);
      if (f === 0) {
        bounds.startCentroid = { x: bounds.sumX / bounds.n, y: bounds.sumY / bounds.n, z: bounds.sumZ / bounds.n };
      }
    }
    endCentroid = { x: bounds.sumX / bounds.n, y: bounds.sumY / bounds.n, z: bounds.sumZ / bounds.n };
    clipStats.push({ name: spec.name, source: spec.clip.name, frames: spec.frames, duration: spec.duration, minY: bounds.minY, maxY: bounds.maxY, start: bounds.startCentroid, end: endCentroid });
    action.stop();
    mixer.uncacheAction(spec.clip);
  }
  mixer.stopAllAction();
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  const partList = parts.map((part) => {
    const material = Array.isArray(part.mesh.material) ? part.mesh.material[0] : part.mesh.material;
    return {
      name: part.name,
      palette: part.palette,
      offset: part.offset,
      count: part.count,
      geometry: staticGeometry(part.mesh.geometry),
      baseColor: material && material.color ? material.color.clone() : new THREE.Color(1, 1, 1)
    };
  });
  const finished = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    texture,
    data,
    width,
    height,
    vertexCount,
    totalFrames,
    parts: partList,
    clips: specs.map((spec) => ({ name: spec.name, start: spec.start, frames: spec.frames, duration: spec.duration, loop: spec.loop })),
    stats: { fallback, bakeMs: Math.round(finished - started), bytes: data.byteLength, clips: clipStats },
    dispose() {
      texture.dispose();
      for (const part of partList) {
        part.geometry.dispose();
      }
    }
  };
}

function patchVatMaterial(material, uniforms, offset, withNormals, key) {
  const offsetUniform = { value: offset };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uVat = uniforms.uVat;
    shader.uniforms.uVatWidth = uniforms.uVatWidth;
    shader.uniforms.uVatVerts = uniforms.uVatVerts;
    shader.uniforms.uVatTime = uniforms.uVatTime;
    shader.uniforms.uVatFps = uniforms.uVatFps;
    shader.uniforms.uVatClips = uniforms.uVatClips;
    shader.uniforms.uVatOffset = offsetUniform;
    const patches = [['#include <common>', `#include <common>\n${VAT_HEADER}`]];
    if (withNormals) {
      patches.push(['#include <beginnormal_vertex>', 'vec3 vatP;\nvec3 vatN;\nvatSample(vatP, vatN);\nvec3 objectNormal = vatN;\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(1.0, 0.0, 0.0);\n#endif']);
      patches.push(['#include <begin_vertex>', 'vec3 transformed = vatP;']);
    } else {
      patches.push(['#include <begin_vertex>', 'vec3 vatP;\nvec3 vatN;\nvatSample(vatP, vatN);\nvec3 transformed = vatP;']);
    }
    shader.vertexShader = patchShader(shader.vertexShader, patches, key);
  };
  material.customProgramCacheKey = () => key;
  return offsetUniform;
}

function ownRange(attribute, range) {
  const ranges = attribute.updateRanges;
  if (ranges.length === 1 && ranges[0] === range) {
    return true;
  }
  ranges.length = 0;
  ranges.push(range);
  return false;
}

export function createCrowdMeshes(bake, capacity, options = {}) {
  const castShadow = options.castShadow !== false;
  const group = new THREE.Group();
  group.name = 'crowd';
  const matrix = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16);
  matrix.setUsage(THREE.DynamicDrawUsage);
  const anim = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  anim.setUsage(THREE.DynamicDrawUsage);
  const uniforms = {
    uVat: { value: bake.texture },
    uVatWidth: { value: bake.width },
    uVatVerts: { value: bake.vertexCount },
    uVatTime: { value: 0 },
    uVatFps: { value: VAT_FPS },
    uVatClips: { value: bake.clips.map((clip) => new THREE.Vector4(clip.start, clip.frames, clip.duration, clip.loop ? 1 : 0)) }
  };
  const meshes = [];
  const colors = [];
  const materials = [];
  const counts = new Int32Array(4);
  counts[2] = capacity;
  counts[3] = -1;
  const slotAgent = new Int32Array(capacity).fill(-1);
  const slotStamp = new Uint32Array(capacity);
  const agentStamp = new Uint32Array(capacity);
  const matrixRange = { start: 0, count: 0 };
  const animRange = { start: 0, count: 0 };
  const beforeShadow = (renderer, object) => {
    object.count = counts[1];
  };
  const afterShadow = (renderer, object) => {
    object.count = counts[0];
  };
  for (const part of bake.parts) {
    const geometry = part.geometry.clone();
    geometry.setAttribute('aVat', anim);
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: PART_ROUGHNESS[part.name] ?? 0.8, metalness: 0 });
    material.name = `crowd${part.name}`;
    patchVatMaterial(material, uniforms, part.offset, true, 'yerevan-vat-standard');
    const depth = new THREE.MeshDepthMaterial();
    depth.name = `crowdDepth${part.name}`;
    patchVatMaterial(depth, uniforms, part.offset, false, 'yerevan-vat-depth');
    if (options.atmosphere && typeof options.atmosphere.applyTo === 'function') {
      options.atmosphere.applyTo(material);
    }
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix = matrix;
    const color = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
    color.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = color;
    mesh.customDepthMaterial = depth;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.onBeforeShadow = beforeShadow;
    mesh.onAfterShadow = afterShadow;
    mesh.name = `crowd-${part.name}`;
    group.add(mesh);
    meshes.push(mesh);
    colors.push({ attribute: color, palette: part.palette, source: new Float32Array(capacity * 3).fill(1), range: { start: 0, count: 0 } });
    materials.push(material, depth);
  }
  return {
    group,
    meshes,
    capacity,
    uniforms,
    matrixArray: matrix.array,
    animArray: anim.array,
    colors,
    get drawCount() {
      return counts[0];
    },
    get shadowCount() {
      return counts[1];
    },
    setCount(count, shadowCount) {
      const n = Math.max(0, Math.min(capacity, count));
      const s = shadowCount === undefined ? n : Math.max(0, Math.min(n, shadowCount));
      counts[0] = n;
      counts[1] = s;
      for (let k = 0; k < meshes.length; k++) {
        meshes[k].count = n;
      }
      if (n > 0) {
        ownRange(matrix, matrixRange);
        matrixRange.start = 0;
        matrixRange.count = n * 16;
        ownRange(anim, animRange);
        animRange.start = 0;
        animRange.count = n * 4;
        matrix.needsUpdate = true;
        anim.needsUpdate = true;
      }
      const lo = counts[2];
      const hi = Math.min(counts[3], n - 1);
      if (hi >= lo) {
        for (let k = 0; k < colors.length; k++) {
          const attribute = colors[k].attribute;
          const range = colors[k].range;
          if (ownRange(attribute, range)) {
            const start = Math.min(range.start, lo * 3);
            const end = Math.max(range.start + range.count, (hi + 1) * 3);
            range.start = start;
            range.count = end - start;
          } else {
            range.start = lo * 3;
            range.count = (hi - lo + 1) * 3;
          }
          attribute.needsUpdate = true;
        }
      }
      counts[2] = capacity;
      counts[3] = -1;
    },
    place(slot, agent) {
      if (slotAgent[slot] === agent && slotStamp[slot] === agentStamp[agent]) {
        return;
      }
      slotAgent[slot] = agent;
      slotStamp[slot] = agentStamp[agent];
      const s = agent * 3;
      const d = slot * 3;
      for (let k = 0; k < colors.length; k++) {
        const src = colors[k].source;
        const dst = colors[k].attribute.array;
        dst[d] = src[s];
        dst[d + 1] = src[s + 1];
        dst[d + 2] = src[s + 2];
      }
      if (slot < counts[2]) {
        counts[2] = slot;
      }
      if (slot > counts[3]) {
        counts[3] = slot;
      }
    },
    setColor(index, outfit) {
      const o = index * 3;
      for (const entry of colors) {
        const c = outfit[entry.palette] || outfit[2];
        entry.source[o] = c.r;
        entry.source[o + 1] = c.g;
        entry.source[o + 2] = c.b;
      }
      agentStamp[index]++;
    },
    setTime(seconds) {
      uniforms.uVatTime.value = seconds;
    },
    setShadows(on) {
      for (const mesh of meshes) {
        mesh.castShadow = on;
      }
    },
    dispose() {
      if (group.parent) {
        group.parent.remove(group);
      }
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
      for (const material of materials) {
        material.dispose();
      }
    }
  };
}

function skinPiece(piece, bone, x, y, z) {
  piece.translate(x, y, z);
  const count = piece.attributes.position.count;
  const index = new Uint16Array(count * 4);
  const weight = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    index[i * 4] = bone;
    weight[i * 4] = 1;
  }
  piece.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
  piece.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
  if (piece.attributes.uv) {
    piece.deleteAttribute('uv');
  }
  return piece;
}

function quatTrack(name, times, angleAt, axis) {
  const q = new THREE.Quaternion();
  const values = [];
  for (const t of times) {
    q.setFromAxisAngle(axis, angleAt(t));
    values.push(q.x, q.y, q.z, q.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, values);
}

function vecTrack(name, times, at) {
  const values = [];
  for (const t of times) {
    const v = at(t);
    values.push(v[0], v[1], v[2]);
  }
  return new THREE.VectorKeyframeTrack(`${name}.position`, times, values);
}

function sampleTimes(duration, steps) {
  const times = [];
  for (let i = 0; i <= steps; i++) {
    times.push((duration * i) / steps);
  }
  return times;
}

export function buildFallbackHuman() {
  const bones = [];
  const byName = {};
  const make = (name, parent, x, y, z) => {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.set(x, y, z);
    if (parent) {
      parent.add(bone);
    }
    byName[name] = bones.length;
    bones.push(bone);
    return bone;
  };
  const hips = make('hips', null, 0, 0.95, 0);
  const spine = make('spine', hips, 0, 0.17, 0);
  make('head', spine, 0, 0.42, 0);
  make('upper_arm_L', spine, -0.2, 0.32, 0);
  make('upper_arm_R', spine, 0.2, 0.32, 0);
  const legL = make('upper_leg_L', hips, -0.1, -0.03, 0);
  make('lower_leg_L', legL, 0, -0.42, 0);
  const legR = make('upper_leg_R', hips, 0.1, -0.03, 0);
  make('lower_leg_R', legR, 0, -0.42, 0);
  const scene = new THREE.Group();
  scene.name = 'fallback-human';
  scene.add(hips);
  scene.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const b = byName;
  const capsule = (r, l) => new THREE.CapsuleGeometry(r, l, 3, 8);
  const pieces = {
    Skin: [
      skinPiece(new THREE.SphereGeometry(0.105, 12, 9), b.head, 0, 1.63, 0),
      skinPiece(new THREE.CylinderGeometry(0.05, 0.055, 0.12, 8), b.head, 0, 1.5, 0),
      skinPiece(capsule(0.042, 0.26), b.upper_arm_L, -0.215, 1.0, 0),
      skinPiece(capsule(0.042, 0.26), b.upper_arm_R, 0.215, 1.0, 0)
    ],
    Hair: [skinPiece(new THREE.SphereGeometry(0.113, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.5), b.head, 0, 1.645, 0.01)],
    Top: [
      skinPiece(capsule(0.16, 0.34).scale(1, 1, 0.66), b.spine, 0, 1.22, 0),
      skinPiece(capsule(0.056, 0.2), b.upper_arm_L, -0.21, 1.29, 0),
      skinPiece(capsule(0.056, 0.2), b.upper_arm_R, 0.21, 1.29, 0)
    ],
    Bottom: [
      skinPiece(new THREE.BoxGeometry(0.32, 0.16, 0.2), b.hips, 0, 0.93, 0),
      skinPiece(capsule(0.072, 0.3), b.upper_leg_L, -0.1, 0.7, 0),
      skinPiece(capsule(0.072, 0.3), b.upper_leg_R, 0.1, 0.7, 0),
      skinPiece(capsule(0.058, 0.32), b.lower_leg_L, -0.1, 0.29, 0),
      skinPiece(capsule(0.058, 0.32), b.lower_leg_R, 0.1, 0.29, 0)
    ],
    Shoes: [
      skinPiece(new THREE.BoxGeometry(0.1, 0.07, 0.26), b.lower_leg_L, -0.1, 0.035, -0.04),
      skinPiece(new THREE.BoxGeometry(0.1, 0.07, 0.26), b.lower_leg_R, 0.1, 0.035, -0.04)
    ]
  };
  const tones = { Skin: 0xd4a382, Hair: 0x21180f, Top: 0xf1f0ec, Bottom: 0x2b3d5b, Shoes: 0x121212 };
  for (const name of PART_NAMES) {
    const geometry = mergeGeometries(pieces[name], false);
    for (const piece of pieces[name]) {
      piece.dispose();
    }
    const material = new THREE.MeshStandardMaterial({ color: tones[name] });
    material.name = name;
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.name = `fallback_${name}`;
    scene.add(mesh);
    mesh.bind(skeleton);
  }
  const X = new THREE.Vector3(1, 0, 0);
  const walkTimes = sampleTimes(1, 16);
  const swing = (t) => Math.sin(2 * Math.PI * t);
  const walk = new THREE.AnimationClip('Walk', 1, [
    quatTrack('upper_leg_L', walkTimes, (t) => 0.42 * swing(t), X),
    quatTrack('upper_leg_R', walkTimes, (t) => -0.42 * swing(t), X),
    quatTrack('lower_leg_L', walkTimes, (t) => -0.6 * Math.max(0, Math.sin(2 * Math.PI * t - 1.2)), X),
    quatTrack('lower_leg_R', walkTimes, (t) => -0.6 * Math.max(0, -Math.sin(2 * Math.PI * t - 1.2)), X),
    quatTrack('upper_arm_L', walkTimes, (t) => -0.32 * swing(t), X),
    quatTrack('upper_arm_R', walkTimes, (t) => 0.32 * swing(t), X),
    vecTrack('hips', walkTimes, (t) => [0, 0.95 + 0.018 * Math.cos(4 * Math.PI * t), 0])
  ]);
  const idleTimes = sampleTimes(2, 16);
  const idle = new THREE.AnimationClip('Idle', 2, [
    quatTrack('spine', idleTimes, (t) => 0.025 * Math.sin(Math.PI * t), X),
    quatTrack('upper_arm_L', idleTimes, (t) => 0.03 * Math.sin(Math.PI * t + 0.5), X),
    quatTrack('upper_arm_R', idleTimes, (t) => -0.03 * Math.sin(Math.PI * t + 0.5), X),
    vecTrack('hips', idleTimes, (t) => [0, 0.95 + 0.006 * Math.sin(Math.PI * t), 0])
  ]);
  const boardTimes = sampleTimes(1.25, 15);
  const ease = (t) => {
    const u = Math.min(1, Math.max(0, t / 1.25));
    return u * u * (3 - 2 * u);
  };
  const board = new THREE.AnimationClip('Board', 1.25, [
    quatTrack('upper_leg_L', boardTimes, (t) => 0.95 * Math.sin(Math.PI * Math.min(1, t / 0.7)), X),
    quatTrack('lower_leg_L', boardTimes, (t) => -0.9 * Math.sin(Math.PI * Math.min(1, t / 0.7)), X),
    quatTrack('upper_leg_R', boardTimes, (t) => 0.7 * Math.max(0, Math.sin(Math.PI * (t - 0.55) / 0.7)), X),
    quatTrack('lower_leg_R', boardTimes, (t) => -0.8 * Math.max(0, Math.sin(Math.PI * (t - 0.55) / 0.7)), X),
    vecTrack('hips', boardTimes, (t) => [0, 0.95 + BOARD_STEP.up * ease(t), -BOARD_STEP.forward * ease(t)])
  ]);
  return { scene, animations: [board, idle, walk], skeleton };
}
