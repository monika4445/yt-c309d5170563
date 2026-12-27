import { DataTexture, Vector3, Vector4 } from 'three';
import { HeightField, bilinearUniform } from './heightfield.js';
import { PartBuilder, GeometryBucket, makeMesh } from './buckets.js';
import { resamplePolyline, pointInPolygon, toPoints, cleanRing, boundsOf } from './polygon.js';
import { ARARAT_LOCAL, ARARAT_SUMMIT } from './geo.js';

export const CORE_BLOCK = 40;
export const CHUNK_SIZE = 400;
export const FAR_CHUNK_SIZE = 12000;
export const WATER_BED = 1.2;
export const SKIRT_DEPTH = 60;
export const DETAIL_TILE = 16;

function emptyMap() {
  const texture = new DataTexture(new Uint8Array(4), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

const farNight = { source: null };

const FAR_UNIFORMS = {
  uOuterMap: { value: emptyMap() },
  uOuterLights: { value: emptyMap() },
  uFarNight: {
    get value() {
      return farNight.source ? farNight.source() : 0;
    }
  },
  uOuterBounds: { value: new Vector4(0, 0, 0, 0) },
  uArarat: { value: new Vector3(ARARAT_LOCAL.x, ARARAT_SUMMIT.height, ARARAT_LOCAL.z) }
};

const FAR_VERTEX_HEADER = `#include <common>
varying vec3 vFarWorld;
varying vec3 vFarNormal;`;

const FAR_VERTEX_BODY = `#include <begin_vertex>
vFarWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vFarNormal = normalize( mat3( modelMatrix ) * objectNormal );`;

const FAR_FRAGMENT_HEADER = `#include <common>
uniform sampler2D uOuterMap;
uniform sampler2D uOuterLights;
uniform float uFarNight;
uniform vec4 uOuterBounds;
uniform vec3 uArarat;
varying vec3 vFarWorld;
varying vec3 vFarNormal;
float farHash( vec2 p ) {
  vec3 q = fract( vec3( p.xyx ) * 0.1031 );
  q += dot( q, q.yzx + 33.33 );
  return fract( ( q.x + q.y ) * q.z );
}
float farNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 s = f * f * ( 3.0 - 2.0 * f );
  float a = farHash( i );
  float b = farHash( i + vec2( 1.0, 0.0 ) );
  float c = farHash( i + vec2( 0.0, 1.0 ) );
  float d = farHash( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, s.x ), mix( c, d, s.x ), s.y );
}
float farRing( float a, float r, float period ) {
  float i = floor( a );
  float f = fract( a );
  float j = floor( r );
  float g = fract( r );
  float i0 = mod( i, period );
  float i1 = mod( i + 1.0, period );
  float sx = f * f * ( 3.0 - 2.0 * f );
  float sy = g * g * ( 3.0 - 2.0 * g );
  float v0 = mix( farHash( vec2( i0, j ) ), farHash( vec2( i1, j ) ), sx );
  float v1 = mix( farHash( vec2( i0, j + 1.0 ) ), farHash( vec2( i1, j + 1.0 ) ), sx );
  return mix( v0, v1, sy );
}
vec3 farBump( vec3 pos, vec3 n, float h ) {
  vec3 dpx = dFdx( pos );
  vec3 dpy = dFdy( pos );
  float dhx = dFdx( h );
  float dhy = dFdy( h );
  vec3 r1 = cross( dpy, n );
  vec3 r2 = cross( n, dpx );
  float det = dot( dpx, r1 );
  vec3 grad = sign( det ) * ( dhx * r1 + dhy * r2 );
  return normalize( abs( det ) * n - grad );
}
vec3 farCrop( float h ) {
  if ( h < 0.3 ) return vec3( 0.09, 0.12, 0.05 );
  if ( h < 0.48 ) return vec3( 0.055, 0.085, 0.035 );
  if ( h < 0.68 ) return vec3( 0.3, 0.235, 0.13 );
  if ( h < 0.84 ) return vec3( 0.19, 0.145, 0.1 );
  return vec3( 0.24, 0.2, 0.13 );
}`;

const FAR_FRAGMENT_COLOR = `#include <color_fragment>
float farRelief = 0.0;
vec3 farGlow = vec3( 0.0 );
{
  vec2 fp = vFarWorld.xz;
  vec3 fn = normalize( vFarNormal );
  float alt = vFarWorld.y;
  vec2 fpdx = dFdx( fp );
  vec2 fpdy = dFdy( fp );
  float metres = max( length( abs( fpdx ) + abs( fpdy ) ), 0.01 );
  float valley = ( 1.0 - smoothstep( 960.0, 1120.0, alt ) ) * smoothstep( 0.93, 0.985, fn.y );
  if ( valley > 0.0 ) {
    float ang = 0.38 + 0.9 * ( farNoise( fp / 7000.0 ) - 0.5 );
    vec2 rp = mat2( cos( ang ), sin( ang ), -sin( ang ), cos( ang ) ) * fp;
    vec2 big = vec2( 420.0, 640.0 );
    vec2 bc = floor( rp / big );
    vec2 bl = fract( rp / big );
    float strips = 2.0 + floor( farHash( bc ) * 3.0 );
    float rows = 1.0 + step( 0.5, farHash( bc + 3.1 ) );
    float si = floor( bl.x * strips );
    float sj = floor( bl.y * rows );
    float sx = fract( bl.x * strips );
    float sy = fract( bl.y * rows );
    vec2 fc = bc * 7.0 + vec2( si, sj );
    float region = farNoise( fp / 4000.0 + 7.3 );
    float pick = fract( farHash( fc ) + 0.35 * region );
    vec3 crop = farCrop( pick ) * ( 0.82 + 0.36 * farHash( fc + 17.0 ) );
    float bigEdge = min( min( bl.x, 1.0 - bl.x ) * big.x, min( bl.y, 1.0 - bl.y ) * big.y );
    float stripEdge = min( min( sx, 1.0 - sx ) * big.x / strips, min( sy, 1.0 - sy ) * big.y / rows );
    crop = mix( crop, vec3( 0.04, 0.06, 0.028 ), ( 1.0 - smoothstep( 0.0, 7.0 + metres, bigEdge ) ) * 0.6 * step( 0.35, farHash( bc + 9.7 ) ) );
    crop = mix( crop, vec3( 0.2, 0.18, 0.13 ), ( 1.0 - smoothstep( 0.0, 2.0 + metres, stripEdge ) ) * 0.35 );
    crop = mix( crop, vec3( 0.15, 0.14, 0.085 ), smoothstep( 25.0, 120.0, metres ) );
    float vil = farNoise( fp / 1700.0 + 3.1 ) * 0.72 + farNoise( fp / 520.0 ) * 0.28;
    float village = smoothstep( 0.64, 0.72, vil );
    vec2 lot = floor( fp / 24.0 );
    float lotPick = farHash( lot + 5.0 );
    vec3 roofs = lotPick < 0.35 ? vec3( 0.32, 0.25, 0.2 ) : lotPick < 0.5 ? vec3( 0.25, 0.09, 0.06 ) : lotPick < 0.62 ? vec3( 0.38, 0.38, 0.37 ) : vec3( 0.05, 0.085, 0.035 );
    roofs = mix( roofs, vec3( 0.15, 0.14, 0.1 ), smoothstep( 12.0, 60.0, metres ) );
    vec3 ground = mix( crop, roofs, village );
    diffuseColor.rgb = mix( diffuseColor.rgb, ground, valley * 0.92 );
  }
  float steppe = ( 1.0 - valley ) * ( 1.0 - smoothstep( 2100.0, 2700.0, alt ) );
  if ( steppe > 0.0 ) {
    float sn = farNoise( fp / 430.0 + 1.7 ) * 0.55 + mix( 0.5, farNoise( fp / 140.0 + 2.3 ), 1.0 - smoothstep( 40.0, 110.0, metres ) ) * 0.45;
    float scrub = smoothstep( 0.6, 0.78, farNoise( fp / 260.0 + 5.5 ) ) * ( 1.0 - smoothstep( 60.0, 200.0, metres ) * 0.5 );
    vec3 land = diffuseColor.rgb * ( 0.72 + 0.45 * sn );
    land = mix( land, vec3( 0.1, 0.095, 0.06 ), scrub * 0.45 );
    diffuseColor.rgb = mix( diffuseColor.rgb, land, steppe );
  }
  vec2 ouv = ( fp - uOuterBounds.xy ) * uOuterBounds.zw;
  if ( ouv.x > 0.0 && ouv.x < 1.0 && ouv.y > 0.0 && ouv.y < 1.0 ) {
    vec4 outer = texture2D( uOuterMap, ouv );
    vec2 edgeFade = smoothstep( vec2( 0.0 ), vec2( 0.03 ), ouv ) * smoothstep( vec2( 0.0 ), vec2( 0.03 ), 1.0 - ouv );
    vec3 outerRgb = pow( outer.rgb / max( outer.a, 0.004 ), vec3( 2.2 ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, outerRgb, outer.a * edgeFade.x * edgeFade.y );
    farGlow = vec3( 1.0, 0.6, 0.3 ) * ( texture2D( uOuterLights, ouv ).r * uFarNight * edgeFade.x * edgeFade.y * 0.35 );
  }
  if ( alt > 2000.0 ) {
    vec2 rel = fp - uArarat.xz;
    float rr = length( rel );
    float th = atan( rel.y, rel.x ) / 6.2831853 + 0.5;
    float horiz = length( fn.xz );
    float north = -fn.z / max( horiz, 0.05 ) * smoothstep( 0.03, 0.15, horiz );
    float n300 = farNoise( fp / 300.0 ) * 0.62 + farNoise( fp / 110.0 + 9.1 ) * 0.38;
    float f60 = 1.0 - smoothstep( 18.0, 45.0, metres );
    float n60 = mix( 0.5, farNoise( fp / 55.0 + 4.7 ), f60 );
    float rr2 = max( rr * rr, 1.0 );
    float turn = ( abs( rel.x * fpdx.y - rel.y * fpdx.x ) + abs( rel.x * fpdy.y - rel.y * fpdy.x ) ) / ( rr2 * 6.2831853 );
    float f1 = 1.0 - smoothstep( 0.3, 0.8, turn * 64.0 );
    float f2 = 1.0 - smoothstep( 0.3, 0.8, turn * 150.0 );
    float g1 = mix( 0.5, farRing( th * 64.0, rr / 1500.0, 64.0 ), f1 );
    float g2 = mix( 0.5, farRing( th * 150.0, rr / 650.0 + 3.0, 150.0 ), f2 );
    float gully = mix( 0.5, g1 * 0.62 + g2 * 0.38, smoothstep( 350.0, 1300.0, rr ) );
    float streak = smoothstep( 0.45, 0.72, gully );
    float rib = smoothstep( 0.45, 0.25, gully );
    float line = 4180.0 - 220.0 * north + 320.0 * ( n300 - 0.5 ) + 90.0 * ( n60 - 0.5 ) - 650.0 * streak * ( 0.5 + 0.5 * max( north, 0.0 ) );
    float soft = 15.0 + metres * 0.5;
    float snow = smoothstep( line - soft, line + soft, alt );
    snow *= 1.0 - 0.9 * rib * smoothstep( 0.3, 0.65, n60 * 0.6 + n300 * 0.4 + 0.1 ) * ( 1.0 - smoothstep( 4400.0, 4750.0, alt ) );
    snow *= 1.0 - 0.8 * ( 1.0 - smoothstep( 0.42, 0.62, fn.y ) ) * ( 1.0 - smoothstep( 4550.0, 4850.0, alt ) );
    float rocky = smoothstep( 2200.0, 3000.0, alt );
    vec3 rock = mix( vec3( 0.21, 0.135, 0.09 ), vec3( 0.29, 0.195, 0.13 ), n300 ) * ( 0.75 + 0.45 * ( 1.0 - gully ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, rock, rocky * 0.85 );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.9, 0.875, 0.835 ) * ( 0.9 + 0.1 * n300 ), snow );
    farRelief = ( ( 1.0 - gully ) * 55.0 + n60 * 12.0 ) * smoothstep( 2600.0, 3400.0, alt );
  }
}`;

const FAR_FRAGMENT_NORMAL = `#include <normal_fragment_maps>
normal = farBump( - vViewPosition, normal, farRelief );`;

const FAR_FRAGMENT_EMISSIVE = `#include <emissivemap_fragment>
totalEmissiveRadiance += farGlow;`;

function patchFarMaterial(material) {
  if (material.userData.farLook) {
    return;
  }
  material.userData.farLook = true;
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, FAR_UNIFORMS);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', FAR_VERTEX_HEADER).replace('#include <begin_vertex>', FAR_VERTEX_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', FAR_FRAGMENT_HEADER)
      .replace('#include <color_fragment>', FAR_FRAGMENT_COLOR)
      .replace('#include <normal_fragment_maps>', FAR_FRAGMENT_NORMAL)
      .replace('#include <emissivemap_fragment>', FAR_FRAGMENT_EMISSIVE);
  };
  material.customProgramCacheKey = () => `far-look-v8|${previousKey.call(material)}`;
}

export function setFarNight(source) {
  farNight.source = source;
}

const CORE_LIGHT_HEADER = `#include <common>
uniform sampler2D uCoreLights;
uniform float uFarNight;`;

const CORE_LIGHT_EMISSIVE = `#include <emissivemap_fragment>
#ifdef USE_MAP
totalEmissiveRadiance += vec3( 1.0, 0.6, 0.3 ) * ( texture2D( uCoreLights, vMapUv ).r * uFarNight * 0.5 * smoothstep( 500.0, 1500.0, length( vViewPosition ) ) );
#endif`;

function patchCoreMaterial(material) {
  const lights = material.map && material.map.userData.nightLights;
  if (!lights || material.userData.coreLights) {
    return;
  }
  material.userData.coreLights = true;
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  const uniform = { value: lights };
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uCoreLights = uniform;
    shader.uniforms.uFarNight = FAR_UNIFORMS.uFarNight;
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', CORE_LIGHT_HEADER).replace('#include <emissivemap_fragment>', CORE_LIGHT_EMISSIVE);
  };
  material.customProgramCacheKey = () => `core-lights-v1|${previousKey.call(material)}`;
}

export function setFarLandcover(texture, lights, bounds) {
  FAR_UNIFORMS.uOuterMap.value = texture;
  FAR_UNIFORMS.uOuterLights.value = lights;
  FAR_UNIFORMS.uOuterBounds.value.set(bounds.minX, bounds.minZ, 1 / (bounds.maxX - bounds.minX), 1 / (bounds.maxZ - bounds.minZ));
}

export function createCoreField(raw) {
  const xs = new Float64Array(raw.cols);
  const zs = new Float64Array(raw.rows);
  for (let i = 0; i < raw.cols; i++) {
    xs[i] = raw.minX + i * raw.cell;
  }
  for (let j = 0; j < raw.rows; j++) {
    zs[j] = raw.minZ + j * raw.cell;
  }
  return new HeightField(xs, zs, raw.values);
}

function uniqueSorted(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const out = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - out[out.length - 1] > 1e-4) {
      out.push(sorted[i]);
    }
  }
  return Float64Array.from(out);
}

function onCoreBoundary(core, x, z) {
  const onX = Math.abs(x - core.minX) < 1e-3 || Math.abs(x - core.maxX) < 1e-3;
  const onZ = Math.abs(z - core.minZ) < 1e-3 || Math.abs(z - core.maxZ) < 1e-3;
  const inX = x >= core.minX - 1e-3 && x <= core.maxX + 1e-3;
  const inZ = z >= core.minZ - 1e-3 && z <= core.maxZ + 1e-3;
  return (onX && inZ) || (onZ && inX);
}

function farNodeHeight(farRaw, core, x, z) {
  if (onCoreBoundary(core, x, z)) {
    return core.height(x, z);
  }
  return bilinearUniform(farRaw, x, z);
}

export function createFarField(farRaw, core) {
  const xBase = [];
  for (let i = 0; i < farRaw.cols; i++) {
    xBase.push(farRaw.minX + i * farRaw.cell);
  }
  const zBase = [];
  for (let j = 0; j < farRaw.rows; j++) {
    zBase.push(farRaw.minZ + j * farRaw.cell);
  }
  const xs = uniqueSorted([...xBase, core.minX, core.maxX]);
  const zs = uniqueSorted([...zBase, core.minZ, core.maxZ]);
  const values = new Float32Array(xs.length * zs.length);
  for (let j = 0; j < zs.length; j++) {
    for (let i = 0; i < xs.length; i++) {
      values[j * xs.length + i] = farNodeHeight(farRaw, core, xs[i], zs[j]);
    }
  }
  return new HeightField(xs, zs, values);
}

function makeView(core, far) {
  return {
    core,
    far,
    height(x, z) {
      return core.contains(x, z) ? core.height(x, z) : far.height(x, z);
    }
  };
}

export function buildWaterways(city, view) {
  const ways = [];
  for (const way of city.waterways) {
    const pts = resamplePolyline(toPoints(way.pts), 5);
    if (pts.length < 2) {
      continue;
    }
    const width = typeof way.width === 'number' && way.width > 0 ? way.width : 8;
    for (const p of pts) {
      p.level = view.height(p.x, p.z) - 0.5;
    }
    for (let i = 1; i < pts.length; i++) {
      pts[i].level = Math.min(pts[i].level, pts[i - 1].level);
    }
    ways.push({ pts, width });
  }
  return ways;
}

export function buildWaterAreas(city, view) {
  const areas = [];
  for (const area of city.waterAreas) {
    const outer = cleanRing(area.rings);
    if (outer.length < 3) {
      continue;
    }
    const holes = (area.holes || []).map(cleanRing).filter((ring) => ring.length >= 3);
    let lowest = Infinity;
    for (const p of outer) {
      lowest = Math.min(lowest, view.height(p.x, p.z));
    }
    areas.push({ outer, holes, level: lowest - 0.3, bounds: boundsOf([outer]) });
  }
  return areas;
}

function nodeRange(field, minX, maxX, minZ, maxZ) {
  const dx = field.xs[1] - field.xs[0];
  const dz = field.zs[1] - field.zs[0];
  return {
    i0: Math.max(0, Math.ceil((minX - field.minX) / dx)),
    i1: Math.min(field.nx - 1, Math.floor((maxX - field.minX) / dx)),
    j0: Math.max(0, Math.ceil((minZ - field.minZ) / dz)),
    j1: Math.min(field.nz - 1, Math.floor((maxZ - field.minZ) / dz))
  };
}

function lowerNode(field, i, j, target) {
  const k = j * field.nx + i;
  if (target < field.values[k]) {
    field.values[k] = target;
  }
}

function carveSegment(field, a, b, la, lb, halfWidth) {
  const reach = halfWidth + 3;
  const r = nodeRange(field, Math.min(a.x, b.x) - reach, Math.max(a.x, b.x) + reach, Math.min(a.z, b.z) - reach, Math.max(a.z, b.z) + reach);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz || 1;
  for (let j = r.j0; j <= r.j1; j++) {
    for (let i = r.i0; i <= r.i1; i++) {
      const px = field.xs[i];
      const pz = field.zs[j];
      const t = Math.min(1, Math.max(0, ((px - a.x) * dx + (pz - a.z) * dz) / len2));
      const d = Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t));
      if (d > reach) {
        continue;
      }
      const level = la + (lb - la) * t;
      const bank = d <= halfWidth ? 0 : (d - halfWidth) * 1.3;
      lowerNode(field, i, j, level - WATER_BED + bank);
    }
  }
}

export function carveWaterways(field, ways) {
  for (const way of ways) {
    for (let k = 1; k < way.pts.length; k++) {
      carveSegment(field, way.pts[k - 1], way.pts[k], way.pts[k - 1].level, way.pts[k].level, way.width * 0.5);
    }
  }
}

export function carveWaterAreas(field, areas) {
  for (const area of areas) {
    const b = area.bounds;
    const r = nodeRange(field, b.minX, b.maxX, b.minZ, b.maxZ);
    for (let j = r.j0; j <= r.j1; j++) {
      for (let i = r.i0; i <= r.i1; i++) {
        if (pointInPolygon(area.outer, area.holes, field.xs[i], field.zs[j])) {
          lowerNode(field, i, j, area.level - WATER_BED - 0.3);
        }
      }
    }
  }
}

export function createTerrain(city, coreRaw, farRaw) {
  const coreProbe = createCoreField(coreRaw);
  const farProbe = createFarField(farRaw, coreProbe);
  const probe = makeView(coreProbe, farProbe);
  const waterways = buildWaterways(city, probe);
  const waterAreas = buildWaterAreas(city, probe);
  const core = createCoreField(coreRaw);
  carveWaterways(core, waterways);
  carveWaterAreas(core, waterAreas);
  const far = createFarField(farRaw, core);
  return Object.assign(makeView(core, far), { waterways, waterAreas });
}

function getBlock(blocks, core, bi, bj) {
  const key = `${bi}|${bj}`;
  let block = blocks.get(key);
  if (!block) {
    const i0 = bi * CORE_BLOCK;
    const j0 = bj * CORE_BLOCK;
    const i1 = Math.min(i0 + CORE_BLOCK, core.nx - 1);
    const j1 = Math.min(j0 + CORE_BLOCK, core.nz - 1);
    const w = i1 - i0 + 1;
    const h = j1 - j0 + 1;
    block = { bi, bj, i0, j0, w, builder: new PartBuilder({ uv1: true }), ids: new Int32Array(w * h).fill(-1) };
    blocks.set(key, block);
  }
  return block;
}

function coreVertex(block, core, gi, gj) {
  const k = (gj - block.j0) * block.w + (gi - block.i0);
  if (block.ids[k] < 0) {
    const n = core.normalAt(gi, gj);
    const x = core.xs[gi];
    const z = core.zs[gj];
    const u = (x - core.minX) / (core.maxX - core.minX);
    const v = (z - core.minZ) / (core.maxZ - core.minZ);
    block.ids[k] = block.builder.vertex(x, core.node(gi, gj), z, n.x, n.y, n.z, u, v, x / DETAIL_TILE, z / DETAIL_TILE);
  }
  return block.ids[k];
}

function edgeSpan(core, gi0, gj0, gi1, gj1, nx, nz) {
  return {
    x0: core.xs[gi0],
    z0: core.zs[gj0],
    y0: core.node(gi0, gj0),
    x1: core.xs[gi1],
    z1: core.zs[gj1],
    y1: core.node(gi1, gj1),
    nx,
    nz,
    gi: Math.min(gi0, core.nx - 2),
    gj: Math.min(gj0, core.nz - 2)
  };
}

function skirtSpans(core) {
  const spans = [];
  for (let j = 0; j < core.nz - 1; j++) {
    spans.push(edgeSpan(core, 0, j, 0, j + 1, -1, 0));
    spans.push(edgeSpan(core, core.nx - 1, j, core.nx - 1, j + 1, 1, 0));
  }
  for (let i = 0; i < core.nx - 1; i++) {
    spans.push(edgeSpan(core, i, 0, i + 1, 0, 0, -1));
    spans.push(edgeSpan(core, i, core.nz - 1, i + 1, core.nz - 1, 0, 1));
  }
  return spans;
}

function skirtVertex(builder, x, y, z, normal, u, v) {
  return builder.vertex(x, y, z, normal.x, normal.y, normal.z, u, v, x / DETAIL_TILE, z / DETAIL_TILE);
}

function addSkirt(builder, span) {
  const normal = { x: span.nx, y: 0, z: span.nz };
  const a = skirtVertex(builder, span.x0, span.y0, span.z0, normal, 0, 0);
  const b = skirtVertex(builder, span.x1, span.y1, span.z1, normal, 1, 0);
  const c = skirtVertex(builder, span.x1, span.y1 - SKIRT_DEPTH, span.z1, normal, 1, 1);
  const d = skirtVertex(builder, span.x0, span.y0 - SKIRT_DEPTH, span.z0, normal, 0, 1);
  builder.quad(a, b, c, d);
}

export function buildCoreTerrain(terrain, registry, material) {
  const core = terrain.core;
  patchCoreMaterial(material);
  const blocks = new Map();
  for (let j = 0; j < core.nz - 1; j++) {
    for (let i = 0; i < core.nx - 1; i++) {
      const block = getBlock(blocks, core, Math.floor(i / CORE_BLOCK), Math.floor(j / CORE_BLOCK));
      const a = coreVertex(block, core, i, j);
      const b = coreVertex(block, core, i + 1, j);
      const c = coreVertex(block, core, i + 1, j + 1);
      const d = coreVertex(block, core, i, j + 1);
      block.builder.quad(a, b, c, d);
    }
  }
  for (const span of skirtSpans(core)) {
    addSkirt(getBlock(blocks, core, Math.floor(span.gi / CORE_BLOCK), Math.floor(span.gj / CORE_BLOCK)).builder, span);
  }
  let triangles = 0;
  for (const block of blocks.values()) {
    triangles += block.builder.indexCount / 3;
    registry.add('core', block.bi, block.bj, makeMesh(block.builder, material));
  }
  return { blocks: blocks.size, triangles };
}

function smooth(a, b, v) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function mix3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function hash2(ix, iz) {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function valueNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

function farColor(h, ny, x, z) {
  const olive = [0.25, 0.235, 0.165];
  const ochre = [0.32, 0.25, 0.165];
  const field = [0.2, 0.21, 0.12];
  const village = [0.3, 0.285, 0.26];
  const rock = [0.2, 0.16, 0.13];
  const region = valueNoise(x / 3000, z / 3000);
  const grit = valueNoise(x / 1100, z / 1100);
  const patch = valueNoise(x / 700 + 31.7, z / 700 + 12.3);
  const plain = 1 - smooth(1100, 1500, h);
  const soil = mix3(olive, ochre, smooth(0.3, 0.7, region * 0.6 + smooth(900, 1600, h) * 0.5));
  const farmed = mix3(soil, field, plain * smooth(0.62, 0.8, patch) * 0.8);
  const base = mix3(farmed, village, plain * smooth(0.7, 0.9, valueNoise(x / 450 + 7.1, z / 450 + 3.9)) * 0.7);
  const c = mix3(base, rock, Math.max(0.6 * smooth(1600, 2600, h), 1 - smooth(0.7, 0.86, ny)));
  const tint = 0.9 + 0.2 * grit;
  return [c[0] * tint, c[1] * tint, c[2] * tint];
}

function farVertex(builder, far, i, j) {
  const x = far.xs[i];
  const z = far.zs[j];
  const y = far.node(i, j);
  const n = far.normalAt(i, j);
  const c = farColor(y, n.y, x, z);
  return builder.vertex(x, y, z, n.x, n.y, n.z, 0, 0, 0, 0, c[0], c[1], c[2]);
}

export function buildFarTerrain(terrain, registry, materials) {
  const far = terrain.far;
  const core = terrain.core;
  patchFarMaterial(materials.terrainFar);
  const bucket = new GeometryBucket({
    chunkSize: FAR_CHUNK_SIZE,
    originX: core.minX,
    originZ: core.minZ,
    layouts: { terrainFar: { color: true } }
  });
  let cells = 0;
  for (let j = 0; j < far.nz - 1; j++) {
    for (let i = 0; i < far.nx - 1; i++) {
      const cx = (far.xs[i] + far.xs[i + 1]) * 0.5;
      const cz = (far.zs[j] + far.zs[j + 1]) * 0.5;
      if (cx > core.minX && cx < core.maxX && cz > core.minZ && cz < core.maxZ) {
        continue;
      }
      const builder = bucket.part('terrainFar', cx, cz);
      const a = farVertex(builder, far, i, j);
      const b = farVertex(builder, far, i + 1, j);
      const c = farVertex(builder, far, i + 1, j + 1);
      const d = farVertex(builder, far, i, j + 1);
      builder.quad(a, b, c, d);
      cells++;
    }
  }
  const stats = bucket.flush(registry, 'far', materials);
  return { cells, meshes: stats.meshes, triangles: stats.triangles };
}
