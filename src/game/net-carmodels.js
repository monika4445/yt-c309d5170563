import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const CAR_KINDS = [
  { key: 'car_sedan', weight: 0.4 },
  { key: 'car_hatch', weight: 0.2 },
  { key: 'car_suv', weight: 0.28 },
  { key: 'car_sedan_old', weight: 0.12 }
];

const WHEEL_NAMES = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
const SKIP_PARTS = { low: new Set(['Interior', 'Seat', 'Mirror']), medium: new Set(['Interior', 'Seat']), high: new Set() };
const relative = new THREE.Matrix4();
const rootInverse = new THREE.Matrix4();

export function assetRoot(asset) {
  if (!asset) {
    return null;
  }
  if (asset.scene && asset.scene.isObject3D) {
    return asset.scene;
  }
  if (asset.isObject3D) {
    return asset;
  }
  return null;
}

export function cleanGeometry(source, matrix, keepUv) {
  const g = new THREE.BufferGeometry();
  const pos = source.getAttribute('position');
  if (!pos) {
    return null;
  }
  g.setAttribute('position', pos.clone());
  const normal = source.getAttribute('normal');
  if (normal) {
    g.setAttribute('normal', normal.clone());
  }
  if (keepUv) {
    const uv = source.getAttribute('uv');
    g.setAttribute('uv', uv ? uv.clone() : new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  if (source.index) {
    g.setIndex(source.index.clone());
  } else {
    const idx = new (pos.count > 65535 ? Uint32Array : Uint16Array)(pos.count);
    for (let i = 0; i < pos.count; i++) {
      idx[i] = i;
    }
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  g.applyMatrix4(matrix);
  if (!normal) {
    g.computeVertexNormals();
  }
  return g;
}

export function mergeList(list) {
  if (list.length === 1) {
    return list[0];
  }
  const merged = mergeGeometries(list, false);
  for (const g of list) {
    g.dispose();
  }
  return merged;
}

function sameGeometry(a, b) {
  const pa = a.getAttribute('position');
  const pb = b.getAttribute('position');
  if (!pa || !pb || pa.count !== pb.count || (a.index ? a.index.count : -1) !== (b.index ? b.index.count : -1)) {
    return false;
  }
  const x = pa.array;
  const y = pb.array;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i] - y[i]) > 1e-4) {
      return false;
    }
  }
  return true;
}

function sameParts(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i].material.name !== b[i].material.name || !sameGeometry(a[i].geometry, b[i].geometry)) {
      return false;
    }
  }
  return true;
}

function groupWheels(wheels) {
  const sets = [];
  for (const wheel of wheels) {
    const set = sets.find((s) => sameParts(s.parts, wheel.parts));
    if (set) {
      for (const part of wheel.parts) {
        part.geometry.dispose();
        part.material.dispose();
      }
      wheel.parts = set.parts;
      set.wheels.push(wheel);
    } else {
      sets.push({ parts: wheel.parts, wheels: [wheel] });
    }
  }
  return sets;
}

function namedAncestor(object, root, test) {
  let o = object;
  while (o && o !== root) {
    const hit = test(o.name || '');
    if (hit) {
      return { role: hit, node: o };
    }
    o = o.parent;
  }
  return null;
}

function carRole(name) {
  if (WHEEL_NAMES.includes(name)) {
    return name;
  }
  if (name.startsWith('light_brake')) {
    return 'brake';
  }
  if (name === 'light_ind_FL' || name === 'light_ind_RL') {
    return 'indL';
  }
  if (name === 'light_ind_FR' || name === 'light_ind_RR') {
    return 'indR';
  }
  if (name.startsWith('light_head')) {
    return 'head';
  }
  if (name.startsWith('light_tail')) {
    return 'tail';
  }
  if (name.startsWith('light_rev')) {
    return 'rev';
  }
  return null;
}

function prepareMaterial(source, world) {
  const material = source.clone();
  if (world && world.atmosphere && typeof world.atmosphere.applyTo === 'function') {
    world.atmosphere.applyTo(material);
  }
  return material;
}

function lampPair(material, world, litIntensity, unlitScale) {
  const lit = prepareMaterial(material, world);
  lit.emissiveIntensity = litIntensity;
  const unlit = prepareMaterial(material, world);
  unlit.emissiveIntensity = 0;
  if (unlit.color) {
    unlit.color.multiplyScalar(unlitScale);
  }
  return { lit, unlit };
}

function manifestEntry(world, key) {
  const list = world && world.assetsManifest && Array.isArray(world.assetsManifest.assets) ? world.assetsManifest.assets : [];
  return list.find((a) => a.file === `${key}.glb`) || null;
}

function extractCar(root, key, world, quality) {
  root.updateMatrixWorld(true);
  rootInverse.copy(root.matrixWorld).invert();
  const body = new Map();
  const lamps = { brake: [], indL: [], indR: [] };
  const lampMats = {};
  const wheels = new Map();
  const statics = { head: [], tail: [], rev: [] };
  const staticMats = {};
  root.traverse((object) => {
    if (!object.isMesh || !object.geometry) {
      return;
    }
    const hit = namedAncestor(object, root, carRole);
    const role = hit ? hit.role : 'body';
    if (WHEEL_NAMES.includes(role)) {
      const pivot = hit.node;
      let entry = wheels.get(role);
      if (!entry) {
        const pm = new THREE.Matrix4().multiplyMatrices(rootInverse, pivot.matrixWorld);
        const p = new THREE.Vector3().setFromMatrixPosition(pm);
        entry = { name: role, x: p.x, y: p.y, z: p.z, front: role[6] === 'F', parts: new Map() };
        wheels.set(role, entry);
      }
      relative.copy(pivot.matrixWorld).invert().multiply(object.matrixWorld);
      const g = cleanGeometry(object.geometry, relative, false);
      if (!g) {
        return;
      }
      const name = object.material.name || 'wheel';
      let part = entry.parts.get(name);
      if (!part) {
        part = { list: [], material: object.material };
        entry.parts.set(name, part);
      }
      part.list.push(g);
      return;
    }
    relative.multiplyMatrices(rootInverse, object.matrixWorld);
    const g = cleanGeometry(object.geometry, relative, false);
    if (!g) {
      return;
    }
    if (role === 'brake' || role === 'indL' || role === 'indR') {
      lamps[role].push(g);
      lampMats[role] = lampMats[role] || object.material;
      return;
    }
    if (role === 'head' || role === 'tail' || role === 'rev') {
      statics[role].push(g);
      staticMats[role] = staticMats[role] || object.material;
      return;
    }
    const name = object.material.name || 'Body';
    if ((SKIP_PARTS[quality] || SKIP_PARTS.medium).has(name)) {
      g.dispose();
      return;
    }
    let group = body.get(name);
    if (!group) {
      group = { list: [], material: object.material };
      body.set(name, group);
    }
    group.list.push(g);
  });
  const kind = { key, body: [], wheels: [], wheelSets: [], lamps: {}, headMaterials: [], tailMaterials: [], dims: null };
  const box = new THREE.Box3();
  let paintBox = null;
  for (const [name, group] of body) {
    const geometry = mergeList(group.list);
    const material = prepareMaterial(group.material, world);
    const paint = name === 'Paint';
    if (paint && material.color) {
      material.color.setRGB(1, 1, 1);
    }
    geometry.computeBoundingBox();
    box.union(geometry.boundingBox);
    if (paint) {
      paintBox = geometry.boundingBox.clone();
    }
    kind.body.push({ geometry, material, paint, name });
  }
  for (const role of ['head', 'tail', 'rev']) {
    if (statics[role].length === 0) {
      continue;
    }
    const geometry = mergeList(statics[role]);
    const material = prepareMaterial(staticMats[role], world);
    material.emissiveIntensity = 0;
    kind.body.push({ geometry, material, paint: false, name: role });
    if (role === 'head') {
      kind.headMaterials.push(material);
    } else if (role === 'tail') {
      kind.tailMaterials.push(material);
    }
  }
  for (const role of ['brake', 'indL', 'indR']) {
    if (lamps[role].length === 0) {
      continue;
    }
    const geometry = mergeList(lamps[role]);
    const pair = lampPair(lampMats[role], world, role === 'brake' ? 3.2 : 3.6, 0.55);
    kind.lamps[role] = { geometry, lit: pair.lit, unlit: pair.unlit };
  }
  let measured = 0;
  for (const name of WHEEL_NAMES) {
    const entry = wheels.get(name);
    if (!entry) {
      continue;
    }
    const parts = [];
    for (const [, part] of entry.parts) {
      const geometry = mergeList(part.list);
      geometry.computeBoundingBox();
      measured = Math.max(measured, (geometry.boundingBox.max.y - geometry.boundingBox.min.y) * 0.5);
      parts.push({ geometry, material: prepareMaterial(part.material, world) });
    }
    kind.wheels.push({ name, x: entry.x, y: entry.y, z: entry.z, front: entry.front, parts });
  }
  kind.wheelSets = groupWheels(kind.wheels);
  const meta = manifestEntry(world, key);
  const front = kind.wheels.filter((w) => w.front);
  const rearW = kind.wheels.filter((w) => !w.front);
  const wheelbase = meta && meta.wheelbase ? meta.wheelbase : front.length && rearW.length ? Math.abs(rearW[0].z - front[0].z) : 2.6;
  const width = meta && Array.isArray(meta.bodyDims) ? meta.bodyDims[0] : paintBox ? Math.min(paintBox.max.x - paintBox.min.x, (box.max.x - box.min.x) * 0.86) : 1.8;
  const axleF = front.length ? -front[0].z : wheelbase * 0.5;
  const axleR = rearW.length ? rearW[0].z : wheelbase * 0.5;
  kind.dims = {
    length: box.max.z - box.min.z,
    front: -box.min.z,
    rear: box.max.z,
    width,
    height: box.max.y,
    wheelbase,
    axleF,
    axleR,
    wheelR: meta && meta.wheelRadius ? meta.wheelRadius : measured || 0.32
  };
  return kind;
}

function proceduralCar(key) {
  const spec = {
    car_sedan: { l: 4.75, w: 1.82, h: 1.45, wb: 2.8, r: 0.33 },
    car_hatch: { l: 4.05, w: 1.75, h: 1.48, wb: 2.55, r: 0.31 },
    car_suv: { l: 4.6, w: 1.86, h: 1.72, wb: 2.7, r: 0.37 },
    car_sedan_old: { l: 4.2, w: 1.62, h: 1.42, wb: 2.42, r: 0.29 }
  }[key] || { l: 4.5, w: 1.8, h: 1.45, wb: 2.7, r: 0.32 };
  const mat = (name, color, extra = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.1, ...extra });
    m.name = name;
    return m;
  };
  const paint = mat('Paint', 0xffffff, { metalness: 0.35, roughness: 0.35 });
  const glass = mat('Glass', 0x15181c, { roughness: 0.08, metalness: 0.2 });
  const trim = mat('Trim', 0x1d1f22, { roughness: 0.7 });
  const rubber = mat('Rubber', 0x101010, { roughness: 0.9 });
  const rim = mat('Rim', 0x9aa0a6, { metalness: 0.7, roughness: 0.35 });
  const root = new THREE.Group();
  const add = (name, geometry, material, x, y, z, parent = root) => {
    const m = new THREE.Mesh(geometry, material);
    m.name = name;
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const half = spec.l * 0.5;
  add('body', new THREE.BoxGeometry(spec.w, spec.h * 0.48, spec.l), paint, 0, spec.r + spec.h * 0.2, 0);
  add('cabin', new THREE.BoxGeometry(spec.w * 0.86, spec.h * 0.38, spec.l * 0.5), glass, 0, spec.r + spec.h * 0.62, spec.l * 0.04);
  add('trim', new THREE.BoxGeometry(spec.w * 1.01, 0.16, spec.l * 1.01), trim, 0, spec.r * 0.75, 0);
  const lamp = (name, color, x, z) => {
    const m = mat(name, color, { emissive: color, emissiveIntensity: 1 });
    add(name, new THREE.BoxGeometry(0.32, 0.12, 0.06), m, x, spec.r + spec.h * 0.3, z);
  };
  const lx = spec.w * 0.36;
  lamp('light_head_L', 0xfff4dd, -lx, -half - 0.01);
  lamp('light_head_R', 0xfff4dd, lx, -half - 0.01);
  lamp('light_tail_L', 0xaa1010, -lx, half + 0.01);
  lamp('light_tail_R', 0xaa1010, lx, half + 0.01);
  lamp('light_brake_L', 0xff2020, -lx * 0.7, half + 0.02);
  lamp('light_brake_R', 0xff2020, lx * 0.7, half + 0.02);
  lamp('light_ind_FL', 0xff9a20, -spec.w * 0.47, -half + 0.02);
  lamp('light_ind_FR', 0xff9a20, spec.w * 0.47, -half + 0.02);
  lamp('light_ind_RL', 0xff9a20, -spec.w * 0.47, half - 0.02);
  lamp('light_ind_RR', 0xff9a20, spec.w * 0.47, half - 0.02);
  const tyre = new THREE.CylinderGeometry(spec.r, spec.r, 0.22, 18).rotateZ(Math.PI / 2);
  const hub = new THREE.CylinderGeometry(spec.r * 0.62, spec.r * 0.62, 0.24, 12).rotateZ(Math.PI / 2);
  for (const name of WHEEL_NAMES) {
    const g = new THREE.Group();
    g.name = name;
    g.position.set((name[7] === 'L' ? -1 : 1) * (spec.w * 0.5 - 0.12), spec.r, (name[6] === 'F' ? -1 : 1) * spec.wb * 0.5);
    root.add(g);
    add(`${name}_tyre`, tyre, rubber, 0, 0, 0, g);
    add(`${name}_rim`, hub, rim, 0, 0, 0, g);
  }
  return root;
}

export function buildCarKinds(world, quality) {
  const kinds = [];
  const assets = (world && world.assets) || {};
  const notes = [];
  for (const spec of CAR_KINDS) {
    let root = assetRoot(assets[spec.key]);
    let procedural = false;
    if (!root) {
      root = proceduralCar(spec.key);
      procedural = true;
      notes.push(`${spec.key}: procedural fallback`);
    }
    try {
      const kind = extractCar(root, spec.key, world, quality);
      if (kind.body.length === 0 || kind.wheels.length === 0) {
        throw new Error('no meshes');
      }
      kind.weight = spec.weight;
      kind.procedural = procedural;
      kinds.push(kind);
    } catch (error) {
      const kind = extractCar(proceduralCar(spec.key), spec.key, world, quality);
      kind.weight = spec.weight;
      kind.procedural = true;
      kinds.push(kind);
      notes.push(`${spec.key}: ${error.message}, procedural fallback`);
    }
  }
  return { kinds, notes };
}

export function disposeKinds(kinds) {
  for (const kind of kinds) {
    for (const part of kind.body) {
      part.geometry.dispose();
      part.material.dispose();
    }
    for (const set of kind.wheelSets) {
      for (const part of set.parts) {
        part.geometry.dispose();
        part.material.dispose();
      }
    }
    for (const lamp of Object.values(kind.lamps)) {
      lamp.geometry.dispose();
      lamp.lit.dispose();
      lamp.unlit.dispose();
    }
  }
}
