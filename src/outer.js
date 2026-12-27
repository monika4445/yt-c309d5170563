import { BufferGeometry, Float32BufferAttribute, Group, InstancedBufferAttribute, InstancedMesh, MeshStandardMaterial, Uint16BufferAttribute } from 'three';
import { cleanRing } from './polygon.js';
import { hashUnit } from './rng.js';
import { CHUNK_SIZE, setFarLandcover, setFarNight } from './terrain.js';
import { createOuterLandcover } from './landcover.js';

const MAGIC = 0x31434f59;
const OUTER_CHUNK = 1500;
const LOD_CHUNK = 1200;
const FAR_AWAY = 1e7;
const SINK = 0.8;
const LOD_SINK = 0.6;
const MIN_CORE_HEIGHT = 3;
const DEFAULT_CORE_HEIGHT = 9.6;
const KIND = { block: 0, house: 1, commercial: 2, industrial: 3, small: 4, greenhouse: 5, civic: 6, ruin: 7 };
const TUFF = [
  [22, [222, 164, 150]],
  [13, [230, 170, 136]],
  [11, [222, 176, 118]],
  [16, [230, 210, 178]],
  [12, [206, 203, 196]],
  [8, [172, 124, 110]],
  [9, [196, 148, 142]],
  [9, [112, 106, 104]]
];
const PANEL = [
  [30, [178, 176, 168]],
  [22, [204, 192, 168]],
  [18, [214, 210, 200]],
  [14, [160, 156, 150]],
  [16, [222, 172, 150]]
];
const HOUSE = [
  [24, [222, 166, 148]],
  [16, [228, 178, 134]],
  [14, [226, 206, 172]],
  [12, [236, 228, 212]],
  [10, [206, 200, 190]],
  [10, [196, 150, 140]],
  [8, [214, 186, 150]],
  [6, [120, 112, 108]]
];
const INDUSTRIAL = [
  [40, [186, 182, 172]],
  [30, [160, 158, 152]],
  [30, [206, 196, 176]]
];
const GREENHOUSE = [[1, [160, 166, 162]]];

const VERTEX_HEADER = `#include <common>
attribute float aRidge;
attribute vec4 aInfo;
uniform float uCoreLimit;
varying vec4 vFacade;
varying float vOuterInfo;`;

const VERTEX_BODY = `#include <begin_vertex>
vec3 boxScale = vec3( length( instanceMatrix[ 0 ].xyz ), length( instanceMatrix[ 1 ].xyz ), length( instanceMatrix[ 2 ].xyz ) );
transformed.y += aRidge * aInfo.y / boxScale.y;
float faceAlong = abs( normal.x ) > 0.5 ? position.z * boxScale.z : position.x * boxScale.x;
vFacade = vec4( faceAlong, transformed.y * boxScale.y, normal.y, boxScale.y );
vOuterInfo = aInfo.x;
vec2 coreDelta = cameraPosition.xz - aInfo.zw;
transformed *= step( uCoreLimit * uCoreLimit, dot( coreDelta, coreDelta ) );`;

const FRAGMENT_HEADER = `#include <common>
uniform float uNight;
varying vec4 vFacade;
varying float vOuterInfo;
float outerHash( vec2 p ) {
  vec3 q = fract( vec3( p.xyx ) * 0.1031 );
  q += dot( q, q.yzx + 33.33 );
  return fract( ( q.x + q.y ) * q.z );
}
float outerPulseInt( float x, float w ) {
  return floor( x ) * w + clamp( fract( x ) - 0.5 * ( 1.0 - w ), 0.0, w );
}
float outerPulse( float x, float w, float fw ) {
  fw = max( fw, 0.0005 );
  return ( outerPulseInt( x + 0.5 * fw, w ) - outerPulseInt( x - 0.5 * fw, w ) ) / fw;
}
vec3 outerRoof( float kind, float seed ) {
  float r = fract( seed * 13.7 );
  vec3 c = vec3( 0.12, 0.115, 0.11 );
  if ( kind == 1.0 ) {
    c = r < 0.42 ? vec3( 0.2, 0.065, 0.04 ) : r < 0.66 ? vec3( 0.3, 0.305, 0.31 ) : r < 0.8 ? vec3( 0.07, 0.12, 0.085 ) : r < 0.92 ? vec3( 0.12, 0.07, 0.05 ) : vec3( 0.36, 0.33, 0.3 );
  } else if ( kind == 3.0 ) {
    c = r < 0.6 ? vec3( 0.34, 0.34, 0.33 ) : r < 0.8 ? vec3( 0.2, 0.12, 0.08 ) : vec3( 0.18, 0.18, 0.17 );
  } else if ( kind == 4.0 ) {
    c = r < 0.5 ? vec3( 0.16, 0.16, 0.16 ) : vec3( 0.22, 0.1, 0.07 );
  } else if ( kind == 5.0 ) {
    c = vec3( 0.3, 0.32, 0.31 );
  } else {
    c = r < 0.45 ? vec3( 0.1, 0.1, 0.1 ) : r < 0.8 ? vec3( 0.27, 0.26, 0.24 ) : vec3( 0.36, 0.34, 0.31 );
  }
  return c * ( 0.85 + 0.3 * fract( seed * 41.3 ) );
}`;

const FRAGMENT_COLOR = `#include <color_fragment>
float outerKind = floor( vOuterInfo );
float outerSeed = fract( vOuterInfo );
float outerWin = 0.0;
vec3 outerGlow = vec3( 0.0 );
if ( vFacade.z > 0.5 ) {
  diffuseColor.rgb = outerRoof( outerKind, outerSeed );
} else if ( outerKind != 5.0 ) {
  float house = outerKind == 1.0 || outerKind == 4.0 ? 1.0 : 0.0;
  float floorH = mix( 3.0 + 0.45 * fract( outerSeed * 7.13 ), 2.9, house );
  float spacing = mix( 2.6 + 1.9 * fract( outerSeed * 3.71 ), 3.6 + 1.5 * fract( outerSeed * 5.3 ), house );
  float wFrac = mix( 0.34 + 0.26 * fract( outerSeed * 9.1 ), 0.3, house );
  float hFrac = 0.44 + 0.16 * fract( outerSeed * 11.7 );
  float wx = vFacade.x / spacing + fract( outerSeed * 17.3 );
  float wy = ( vFacade.y - ${SINK.toFixed(2)} - 0.25 ) / floorH;
  float fx = fwidth( wx );
  float fy = fwidth( wy );
  float px = outerPulse( wx, wFrac, fx );
  float py = outerPulse( wy, hFrac, fy );
  float inside = step( 0.35, wy ) * ( 1.0 - step( vFacade.w - 0.9, vFacade.y ) );
  outerWin = px * py * inside * ( outerKind == 3.0 ? 0.45 : 1.0 );
  float plinth = 1.0 - house * 0.0 - ( 1.0 - house ) * 0.1 * ( 1.0 - step( floorH + ${SINK.toFixed(2)}, vFacade.y ) );
  float cornice = 1.0 + 0.08 * step( vFacade.w - 0.9, vFacade.y ) * step( vFacade.y, vFacade.w );
  diffuseColor.rgb *= plinth * cornice;
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.03, 0.04, 0.055 ), outerWin * 0.88 );
  float litShare = 0.12 + 0.5 * fract( outerSeed * 31.7 );
  float cellLit = step( 1.0 - litShare, outerHash( vec2( floor( wx ) + outerSeed * 97.0, floor( wy ) + outerSeed * 41.0 ) ) );
  float lit = mix( cellLit, litShare * 0.7, smoothstep( 0.25, 0.9, max( fx, fy ) ) );
  vec3 warm = mix( vec3( 1.0, 0.62, 0.3 ), vec3( 1.0, 0.8, 0.55 ), fract( outerSeed * 23.0 + floor( wy ) * 0.37 ) );
  outerGlow = warm * ( outerWin * lit * uNight * 0.9 );
}`;

const FRAGMENT_ROUGHNESS = `#include <roughnessmap_fragment>
roughnessFactor = mix( roughnessFactor, 0.16, outerWin );`;

const FRAGMENT_EMISSIVE = `#include <emissivemap_fragment>
totalEmissiveRadiance += outerGlow;`;

function srgbToLinear(value) {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function palette(list) {
  const total = list.reduce((sum, item) => sum + item[0], 0);
  let acc = 0;
  return list.map(([weight, rgb]) => {
    acc += weight / total;
    return { edge: acc, rgb: rgb.map(srgbToLinear) };
  });
}

const PALETTES = {
  tuff: palette(TUFF),
  panel: palette(PANEL),
  house: palette(HOUSE),
  industrial: palette(INDUSTRIAL),
  greenhouse: palette(GREENHOUSE)
};

function pickColor(list, u) {
  for (const item of list) {
    if (u < item.edge) {
      return item.rgb;
    }
  }
  return list[list.length - 1].rgb;
}

function wallPalette(kind, u) {
  if (kind === KIND.house || kind === KIND.small || kind === KIND.ruin) {
    return PALETTES.house;
  }
  if (kind === KIND.industrial) {
    return PALETTES.industrial;
  }
  if (kind === KIND.greenhouse) {
    return PALETTES.greenhouse;
  }
  if (kind === KIND.block) {
    return u < 0.5 ? PALETTES.panel : PALETTES.tuff;
  }
  return PALETTES.tuff;
}

export function parseOuterCity(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) {
    throw new Error('city-outer.bin has an unknown format');
  }
  const n = view.getUint32(8, true);
  const nRoads = view.getUint32(12, true);
  const nRoadPts = view.getUint32(16, true);
  const nAreas = view.getUint32(20, true);
  const nAreaPts = view.getUint32(24, true);
  const q = view.getUint32(28, true);
  const bounds = { minX: view.getFloat32(32, true), maxX: view.getFloat32(36, true), minZ: view.getFloat32(40, true), maxZ: view.getFloat32(44, true) };
  const pad = (v) => (v + 3) & ~3;
  let o = 48;
  const take = (Type, count, bytes) => {
    const out = new Type(buffer, o, count);
    o += pad(bytes);
    return out;
  };
  const xs = take(Int16Array, n, n * 2);
  const zs = take(Int16Array, n, n * 2);
  const ws = take(Uint16Array, n, n * 2);
  const ds = take(Uint16Array, n, n * 2);
  const angles = take(Uint16Array, n, n * 2);
  const heights = take(Uint16Array, n, n * 2);
  const kinds = take(Uint8Array, n, n);
  const lines = (count, points) => ({
    count,
    starts: take(Uint32Array, count + 1, (count + 1) * 4),
    classes: take(Uint8Array, count, count),
    points: take(Int16Array, points * 2, points * 4)
  });
  const roads = lines(nRoads, nRoadPts);
  const areas = lines(nAreas, nAreaPts);
  return { count: n, scale: 1 / q, xs, zs, ws, ds, angles, heights, kinds, roads, areas, bounds };
}

function unitGeometry(gabled) {
  const positions = [];
  const normals = [];
  const ridge = [];
  const index = [];
  const face = (verts, normal) => {
    const base = positions.length / 3;
    for (const v of verts) {
      positions.push(v[0], v[1], v[2]);
      normals.push(normal[0], normal[1], normal[2]);
      ridge.push(v[3] || 0);
    }
    index.push(base, base + 1, base + 2);
    if (verts.length === 4) {
      index.push(base, base + 2, base + 3);
    }
  };
  face([[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5]], [0, 0, 1]);
  face([[0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5]], [0, 0, -1]);
  face([[0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5]], [1, 0, 0]);
  face([[-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0.5], [-0.5, 1, -0.5]], [-1, 0, 0]);
  if (gabled) {
    face([[0.5, 1, 0.5], [0.5, 1, -0.5], [0.5, 1, 0, 1]], [1, 0, 0]);
    face([[-0.5, 1, -0.5], [-0.5, 1, 0.5], [-0.5, 1, 0, 1]], [-1, 0, 0]);
    face([[-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 1, 0, 1], [-0.5, 1, 0, 1]], [0, 1, 0]);
    face([[0.5, 1, -0.5], [-0.5, 1, -0.5], [-0.5, 1, 0, 1], [0.5, 1, 0, 1]], [0, 1, 0]);
  } else {
    face([[-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5]], [0, 1, 0]);
  }
  return {
    position: new Float32BufferAttribute(positions, 3),
    normal: new Float32BufferAttribute(normals, 3),
    ridge: new Float32BufferAttribute(ridge, 1),
    index: new Uint16BufferAttribute(index, 1)
  };
}

function createMaterial(atmosphere, coreLimit) {
  const material = new MeshStandardMaterial({ roughness: 0.92, metalness: 0, flatShading: true });
  material.name = 'outerCity';
  material.userData = { castShadow: false, receiveShadow: false };
  const night = {
    get value() {
      return 1 - atmosphere.dayFactor;
    }
  };
  const limit = { value: coreLimit };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = night;
    shader.uniforms.uCoreLimit = limit;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', VERTEX_HEADER).replace('#include <begin_vertex>', VERTEX_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', FRAGMENT_HEADER)
      .replace('#include <color_fragment>', FRAGMENT_COLOR)
      .replace('#include <roughnessmap_fragment>', FRAGMENT_ROUGHNESS)
      .replace('#include <emissivemap_fragment>', FRAGMENT_EMISSIVE);
  };
  material.customProgramCacheKey = () => 'outer-city-v1';
  atmosphere.applyTo(material);
  return material;
}

class ChunkSet {
  constructor(size, originX, originZ) {
    this.size = size;
    this.originX = originX;
    this.originZ = originZ;
    this.chunks = new Map();
  }

  add(record) {
    const cx = Math.floor((record.x - this.originX) / this.size);
    const cz = Math.floor((record.z - this.originZ) / this.size);
    const key = `${cx}|${cz}`;
    let list = this.chunks.get(key);
    if (!list) {
      list = [];
      this.chunks.set(key, list);
    }
    list.push(record);
  }
}

function footprintBase(terrain, x, z, hw, hd, c, s) {
  let low = Infinity;
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    const a = k & 1 ? hw : -hw;
    const b = k & 2 ? hd : -hd;
    const h = terrain.height(x + a * c - b * s, z + a * s + b * c);
    low = Math.min(low, h);
    sum += h;
  }
  return { low, mean: sum / 4 };
}

function ridgeHeight(kind, depth, u) {
  if (kind === KIND.house && u < 0.82) {
    return Math.min(4.5, depth * (0.22 + 0.12 * u));
  }
  if (kind === KIND.small && u < 0.3) {
    return Math.min(2, depth * 0.2);
  }
  if (kind === KIND.greenhouse) {
    return Math.min(2.5, depth * 0.3);
  }
  return 0;
}

function outerRecords(parsed, terrain) {
  const out = [];
  const s = parsed.scale;
  for (let i = 0; i < parsed.count; i++) {
    let w = parsed.ws[i] / 10;
    let d = parsed.ds[i] / 10;
    let angle = (parsed.angles[i] / 65535) * Math.PI;
    if (d > w) {
      const t = w;
      w = d;
      d = t;
      angle += Math.PI / 2;
    }
    const x = parsed.xs[i] * s;
    const z = parsed.zs[i] * s;
    const kind = parsed.kinds[i];
    const seed = hashUnit(parsed.xs[i], parsed.zs[i], 71);
    const c = Math.cos(angle);
    const sn = Math.sin(angle);
    const ground = footprintBase(terrain, x, z, w / 2, d / 2, c, sn);
    const height = parsed.heights[i] / 10;
    const ridge = ridgeHeight(kind, d, hashUnit(parsed.xs[i], parsed.zs[i], 73));
    const wall = ridge > 0 ? Math.max(2.4, height - ridge * 0.6) : height;
    const bottom = ground.low - SINK;
    out.push({ x, z, w, d, angle, bottom, top: ground.mean + wall, ridge, kind, seed, lodX: FAR_AWAY, lodZ: FAR_AWAY });
  }
  return out;
}

function hull(points) {
  const p = points.slice().sort((a, b) => a.x - b.x || a.z - b.z);
  const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lower = [];
  const upper = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) {
      lower.pop();
    }
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) {
      upper.pop();
    }
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) / 2;
}

function minRect(ring) {
  const h = hull(ring);
  if (h.length < 3) {
    return null;
  }
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const p = h[i];
    const q = h[(i + 1) % h.length];
    const angle = Math.atan2(q.z - p.z, q.x - p.x);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    let a0 = Infinity;
    let a1 = -Infinity;
    let b0 = Infinity;
    let b1 = -Infinity;
    for (const v of h) {
      const a = v.x * c + v.z * s;
      const b = -v.x * s + v.z * c;
      a0 = Math.min(a0, a);
      a1 = Math.max(a1, a);
      b0 = Math.min(b0, b);
      b1 = Math.max(b1, b);
    }
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best.area) {
      const ca = (a0 + a1) / 2;
      const cb = (b0 + b1) / 2;
      best = { area, w: a1 - a0, d: b1 - b0, angle, x: ca * c - cb * s, z: ca * s + cb * c };
    }
  }
  return best;
}

function coreRecords(city, terrain) {
  const out = [];
  const core = terrain.core;
  for (const b of city.buildings) {
    const ring = cleanRing(b.rings);
    if (ring.length < 3) {
      continue;
    }
    const area = ringArea(ring);
    if (area < 6) {
      continue;
    }
    const rect = minRect(ring);
    if (!rect) {
      continue;
    }
    const fill = area / Math.max(rect.area, 1e-3);
    if (fill < 0.8) {
      const k = Math.sqrt(Math.max(fill, 0.35) / 0.8);
      rect.w *= k;
      rect.d *= k;
    }
    let w = rect.w;
    let d = rect.d;
    let angle = rect.angle;
    if (d > w) {
      w = rect.d;
      d = rect.w;
      angle += Math.PI / 2;
    }
    let base = Infinity;
    let cx = 0;
    let cz = 0;
    for (const p of ring) {
      base = Math.min(base, terrain.height(p.x, p.z));
      cx += p.x;
      cz += p.z;
    }
    cx /= ring.length;
    cz /= ring.length;
    const height = Math.max(MIN_CORE_HEIGHT, typeof b.h === 'number' ? b.h : DEFAULT_CORE_HEIGHT);
    const kind = height > 13 ? KIND.block : area < 220 ? KIND.house : KIND.block;
    const lodX = core.minX + (Math.floor((cx - core.minX) / CHUNK_SIZE) + 0.5) * CHUNK_SIZE;
    const lodZ = core.minZ + (Math.floor((cz - core.minZ) / CHUNK_SIZE) + 0.5) * CHUNK_SIZE;
    const seed = hashUnit(b.id, 5, 71);
    out.push({ x: rect.x, z: rect.z, w: Math.max(2, w), d: Math.max(2, d), angle, bottom: base - LOD_SINK, top: base + height, ridge: 0, kind, seed, lodX, lodZ, id: b.id });
  }
  return out;
}

function buildChunkMesh(records, shared, material) {
  const count = records.length;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', shared.position);
  geometry.setAttribute('normal', shared.normal);
  geometry.setAttribute('aRidge', shared.ridge);
  geometry.setIndex(shared.index);
  const info = new Float32Array(count * 4);
  const mesh = new InstancedMesh(geometry, material, count);
  const m = mesh.instanceMatrix.array;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const r = records[i];
    const c = Math.cos(r.angle);
    const s = Math.sin(r.angle);
    const h = Math.max(1, r.top - r.bottom);
    const o = i * 16;
    m[o] = c * r.w;
    m[o + 1] = 0;
    m[o + 2] = s * r.w;
    m[o + 3] = 0;
    m[o + 4] = 0;
    m[o + 5] = h;
    m[o + 6] = 0;
    m[o + 7] = 0;
    m[o + 8] = -s * r.d;
    m[o + 9] = 0;
    m[o + 10] = c * r.d;
    m[o + 11] = 0;
    m[o + 12] = r.x;
    m[o + 13] = r.bottom;
    m[o + 14] = r.z;
    m[o + 15] = 1;
    const fromCore = r.id !== undefined;
    const u = fromCore ? hashUnit(r.id, 7, 29) : r.seed;
    const shade = fromCore ? 0.9 + 0.2 * hashUnit(r.id, 8, 29) : 0.88 + 0.24 * hashUnit(Math.round(r.x * 2), Math.round(r.z * 2), 79);
    const rgb = pickColor(fromCore ? PALETTES.tuff : wallPalette(r.kind, hashUnit(Math.round(r.x), Math.round(r.z), 83)), u);
    colors[i * 3] = rgb[0] * shade;
    colors[i * 3 + 1] = rgb[1] * shade;
    colors[i * 3 + 2] = rgb[2] * shade;
    info[i * 4] = r.kind + Math.min(0.999, r.seed);
    info[i * 4 + 1] = r.ridge;
    info[i * 4 + 2] = r.lodX;
    info[i * 4 + 3] = r.lodZ;
  }
  geometry.setAttribute('aInfo', new InstancedBufferAttribute(info, 4));
  mesh.instanceColor = new InstancedBufferAttribute(colors, 3);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.boundingSphere.radius += 12;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrixWorld(true);
  mesh.name = 'outerCity';
  return mesh;
}

function lodGate(mesh, centres, limit) {
  const full = mesh.count;
  const limit2 = limit * limit;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    const px = camera.position.x;
    const pz = camera.position.z;
    let show = 0;
    for (let k = 0; k < centres.length; k += 2) {
      const dx = centres[k] - px;
      const dz = centres[k + 1] - pz;
      if (dx * dx + dz * dz > limit2) {
        show = full;
        break;
      }
    }
    mesh.count = show;
  };
}

function lodCentres(records) {
  const seen = new Set();
  const out = [];
  for (const r of records) {
    const key = `${r.lodX}|${r.lodZ}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r.lodX, r.lodZ);
    }
  }
  return Float64Array.from(out);
}

export function addOuterCity(scene, outerBuffer, city, terrain, atmosphere, renderer, options = {}) {
  const coreLimit = options.coreLimit || 4200;
  const group = new Group();
  group.name = 'outerCity';
  group.matrixAutoUpdate = false;
  const material = createMaterial(atmosphere, coreLimit);
  setFarNight(() => 1 - atmosphere.dayFactor);
  const shared = unitGeometry(true);
  const flat = unitGeometry(false);
  const core = terrain.core;
  let outerCount = 0;
  let meshes = 0;
  if (outerBuffer) {
    const parsed = parseOuterCity(outerBuffer);
    const outer = new ChunkSet(OUTER_CHUNK, core.minX, core.minZ);
    for (const r of outerRecords(parsed, terrain)) {
      outer.add(r);
      outerCount++;
    }
    for (const list of outer.chunks.values()) {
      group.add(buildChunkMesh(list, shared, material));
      meshes++;
    }
    const cover = createOuterLandcover(parsed, renderer);
    setFarLandcover(cover.map, cover.lights, parsed.bounds);
  }
  const lod = new ChunkSet(LOD_CHUNK, core.minX, core.minZ);
  let lodCount = 0;
  for (const r of coreRecords(city, terrain)) {
    lod.add(r);
    lodCount++;
  }
  for (const list of lod.chunks.values()) {
    const mesh = buildChunkMesh(list, flat, material);
    lodGate(mesh, lodCentres(list), coreLimit);
    group.add(mesh);
    meshes++;
  }
  scene.add(group);
  group.updateMatrixWorld(true);
  return { outerBuildings: outerCount, coreLod: lodCount, meshes };
}
