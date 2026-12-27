import { AdditiveBlending, Color, DoubleSide, MeshDepthMaterial, MeshStandardMaterial, PlaneGeometry, ShaderMaterial, Vector2, Vector3 } from 'three';
import { createFacadeMaterial } from './facade.js';
import { buildLampGeometry, buildBusStopGeometry } from './vegetation.js';
import { buildTreeGeometry, buildFarTreeGeometry } from './treegeometry.js';

const SHADOW_CASTER = { castShadow: true, receiveShadow: true };
const SHADOW_RECEIVER = { castShadow: false, receiveShadow: true };
const POOL_SIZE = 9.5;
const POOL_REACH = 1.5;
const POOL_LIFT = 0.35;
const TREE_NEAR = 240;
const FOLIAGE_NIGHT = new Color(0.016, 0.017, 0.009);
const GROUND_HEADER = `#include <common>
uniform sampler2D uGroundDetail;`;
const GROUND_DETAIL = `#include <map_fragment>
#ifdef USE_NORMALMAP
float groundFade = 1.0 - smoothstep( 40.0, 320.0, length( vViewPosition ) );
vec3 groundNear = texture2D( uGroundDetail, vNormalMapUv * 4.0 ).rgb * texture2D( uGroundDetail, vNormalMapUv * 0.93 + 0.37 ).rgb * 4.0;
diffuseColor.rgb *= mix( vec3( 0.75 ), groundNear * 0.92, groundFade );
#endif`;
const LOD_HEADER = `#include <common>
uniform vec3 uLodCenter;
uniform float uLodRadius;`;
const NEAR_LOD = `#include <begin_vertex>
#ifdef USE_INSTANCING
transformed *= step( distance( instanceMatrix[3].xyz, uLodCenter ), uLodRadius );
#endif`;
const FAR_LOD = `#include <begin_vertex>
#ifdef USE_INSTANCING
transformed *= step( uLodRadius, distance( instanceMatrix[3].xyz, uLodCenter ) );
#endif`;
const FOLIAGE_NORMAL = `float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
vec3 normal = normalize( vNormal );
vec3 nonPerturbedNormal = normal;`;
const LAMP_HEAD_Y = 7.2;
const LAMP_DEPTH_VERTEX = `#include <begin_vertex>
vLampY = position.y;`;
const POOL_VERTEX = `
varying vec2 vUv;
varying float vDist;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * instanceMatrix * vec4( position, 1.0 );
  vDist = distance( world.xyz, cameraPosition );
  gl_Position = projectionMatrix * viewMatrix * world;
}`;
const POOL_FRAGMENT = `
uniform vec3 uColor;
uniform float uIntensity;
varying vec2 vUv;
varying float vDist;
void main() {
  vec2 d = vUv * 2.0 - 1.0;
  float r2 = dot( d, d );
  float fall = max( 1.0 - r2, 0.0 );
  fall *= fall * ( 0.55 + 0.45 * exp( -4.0 * r2 ) );
  float fade = 1.0 - smoothstep( 450.0, 1400.0, vDist );
  gl_FragColor = vec4( uColor * ( uIntensity * fall * fade ), 1.0 );
}`;

function lampDepthMaterial() {
  const material = new MeshDepthMaterial();
  material.name = 'lampDepth';
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying float vLampY;').replace('#include <begin_vertex>', LAMP_DEPTH_VERTEX);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vLampY;').replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\nif ( vLampY < ${LAMP_HEAD_Y.toFixed(2)} ) discard;`);
  };
  material.customProgramCacheKey = () => 'lamp-depth';
  return material;
}

function groundDetail(material, detail) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGroundDetail = { value: detail };
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', GROUND_HEADER).replace('#include <map_fragment>', GROUND_DETAIL);
  };
  material.customProgramCacheKey = () => 'ground-detail';
  return material;
}

function lodFoliage(material, lod, near) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLodCenter = lod.center;
    shader.uniforms.uLodRadius = lod.radius;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', LOD_HEADER).replace('#include <begin_vertex>', near ? NEAR_LOD : FAR_LOD);
    if (near) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', FOLIAGE_NORMAL);
    }
  };
  material.customProgramCacheKey = () => (near ? 'foliage-near' : 'foliage-far');
  return material;
}

function lampPoolMaterial() {
  const material = new ShaderMaterial({
    uniforms: { uColor: { value: new Color(1.0, 0.72, 0.42) }, uIntensity: { value: 0 } },
    vertexShader: POOL_VERTEX,
    fragmentShader: POOL_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    fog: false
  });
  material.name = 'lampPool';
  material.visible = false;
  return material;
}

function lampPoolGeometry() {
  const geometry = new PlaneGeometry(POOL_SIZE, POOL_SIZE);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(POOL_REACH, POOL_LIFT, 0);
  return geometry;
}

function standard(name, params, flags) {
  const material = new MeshStandardMaterial(params);
  material.name = name;
  material.userData = { ...flags };
  return material;
}

function tiled(set, options) {
  return {
    map: set.map,
    normalMap: set.normalMap,
    roughnessMap: set.roughnessMap,
    roughness: 1,
    metalness: 0,
    normalScale: new Vector2(options.normal || 0.9, options.normal || 0.9),
    polygonOffset: options.polygonOffset === true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    color: options.color || 0xffffff
  };
}

export function createMaterials(textures, landcover, anisotropy) {
  const ground = textures.ground;
  ground.normalMap.channel = 1;
  ground.roughnessMap.channel = 1;
  const materials = {};
  materials.facade = createFacadeMaterial(textures.facade);
  materials.roof = standard('roof', { ...tiled(textures.roof, { normal: 0.5 }), vertexColors: true }, SHADOW_CASTER);
  materials.asphalt = standard('asphalt', tiled(textures.asphalt, { normal: 0.25, polygonOffset: true }), SHADOW_RECEIVER);
  materials.concrete = standard('concrete', tiled(textures.concrete, { normal: 0.35, polygonOffset: true, color: 0xf0eeea }), SHADOW_RECEIVER);
  materials.ballast = standard('ballast', tiled(textures.ballast, { normal: 0.8, color: 0xffffff, polygonOffset: true }), SHADOW_RECEIVER);
  materials.gravel = standard('gravel', tiled(textures.ballast, { normal: 0.8, color: 0xd9cdbb, polygonOffset: true }), SHADOW_RECEIVER);
  materials.markingsWhite = standard('markingsWhite', { color: 0xd9d6cd, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }, SHADOW_RECEIVER);
  materials.markingsYellow = standard('markingsYellow', { color: 0xe2b93b, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }, SHADOW_RECEIVER);
  materials.steel = standard('steel', { color: 0x9aa1a8, metalness: 1, roughness: 0.38, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, SHADOW_RECEIVER);
  materials.water = standard('water', { color: 0x1d4650, roughness: 0.04, metalness: 0, envMapIntensity: 1.4 }, SHADOW_RECEIVER);
  materials.terrainCore = groundDetail(standard('terrainCore', {
    map: landcover,
    normalMap: ground.normalMap,
    roughnessMap: ground.roughnessMap,
    normalScale: new Vector2(0.45, 0.45),
    roughness: 1,
    metalness: 0
  }, SHADOW_RECEIVER), ground.map);
  materials.terrainFar = standard('terrainFar', { vertexColors: true, roughness: 0.95, metalness: 0 }, SHADOW_RECEIVER);
  materials.treeLod = { center: { value: new Vector3() }, radius: { value: TREE_NEAR } };
  materials.foliage = lodFoliage(standard('foliage', { map: textures.leaves, vertexColors: true, roughness: 0.88, metalness: 0, alphaTest: 0.42, alphaToCoverage: true, side: DoubleSide, emissive: FOLIAGE_NIGHT, emissiveIntensity: 0 }, SHADOW_CASTER), materials.treeLod, true);
  materials.foliageFar = lodFoliage(standard('foliageFar', { map: textures.leaves, vertexColors: true, roughness: 0.9, metalness: 0, emissive: FOLIAGE_NIGHT, emissiveIntensity: 0 }, SHADOW_RECEIVER), materials.treeLod, false);
  materials.lamp = standard('lamp', { vertexColors: true, roughness: 0.5, metalness: 0.4, emissive: new Color(1, 0.72, 0.4), emissiveMap: textures.lampMask, emissiveIntensity: 0 }, SHADOW_RECEIVER);
  materials.busStop = standard('busStop', { vertexColors: true, roughness: 0.6, metalness: 0 }, SHADOW_RECEIVER);
  materials.lampPool = lampPoolMaterial();
  materials.lampDepth = lampDepthMaterial();
  materials.lampPoolGeometry = lampPoolGeometry();
  materials.treeGeometry = buildTreeGeometry();
  materials.treeFarGeometry = buildFarTreeGeometry();
  materials.lampGeometry = buildLampGeometry();
  materials.busStopGeometry = buildBusStopGeometry();
  return materials;
}
