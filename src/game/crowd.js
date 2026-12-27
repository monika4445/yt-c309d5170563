import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { roadIndex, roadStyle, ROAD_MASK } from '../roads.js';
import { cleanRing, pointInPolygon } from '../polygon.js';
import { createRng } from '../rng.js';
import { bakeHumanVat, createCrowdMeshes, CLIP_BOARD, VAT_FPS } from './vat.js';
import { buildSidewalkGraph, createPedestrians, clearanceAt } from './pedestrians.js';

const SHELTER_POLE = { x: 2.518, z: -0.77 };
const SHELTER_FRONT = -1.1;
const SHELTER_BACK = 0.99;
const SHELTER_HALF = 2.4;
const SHELTER_MIN_SETBACK = 2.1;
const SHELTER_VISIBLE = 72;
const SHELTER_RANGE = 750;
const SHELTER_REFRESH = 0.5;
const STOP_SEARCH = 25;
const BOARD_DURATION = 1.25;
const BOARD_STAND = 0.5;
const QUEUE_GAP = 0.62;
const BOARD_SPEED = 1.35;
const ALIGHT_GAP = 1.05;
const ALIGHT_STEP_HEIGHT = 0.3;
const BUS_MOVED = 1.5;
const BUS_MOVING_SPEED = 0.8;
const JOB_TIMEOUT = 120;
const ROUTED_SPAWN_RANGE = 150;
const QUALITY_SHADOWS = { low: false, medium: true, high: true };
const BUILDING_REACH = 40;
const BUILDING_CELL = 32;

function routeList(routes) {
  if (Array.isArray(routes)) {
    return routes;
  }
  if (routes && Array.isArray(routes.routes)) {
    return routes.routes;
  }
  return [];
}

function pathMetrics(route) {
  if (route.__crowdMetrics) {
    return route.__crowdMetrics;
  }
  const pts = route.path || [];
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  Object.defineProperty(route, '__crowdMetrics', { value: cum, enumerable: false });
  return cum;
}

function pathFrame(route, s) {
  const pts = route.path || [];
  if (pts.length < 2) {
    return null;
  }
  const cum = pathMetrics(route);
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const seg = cum[hi] - cum[lo];
  const t = seg > 1e-9 ? Math.min(1, Math.max(0, (s - cum[lo]) / seg)) : 0;
  const dx = pts[hi][0] - pts[lo][0];
  const dz = pts[hi][1] - pts[lo][1];
  const len = Math.hypot(dx, dz) || 1;
  return { x: pts[lo][0] + dx * t, z: pts[lo][1] + dz * t, tx: dx / len, tz: dz / len };
}

function canvasOf(width, height) {
  if (typeof document !== 'undefined' && document.createElement) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  return null;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function signTexture() {
  const canvas = canvasOf(256, 256);
  if (!canvas) {
    return null;
  }
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#1f5fae';
  roundRect(ctx, 8, 8, 240, 240, 18);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, 52, 58, 152, 118, 16);
  ctx.fill();
  ctx.fillStyle = '#1f5fae';
  ctx.fillRect(66, 72, 56, 46);
  ctx.fillRect(134, 72, 56, 46);
  ctx.fillRect(66, 136, 124, 10);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(62, 172, 30, 26);
  ctx.fillRect(164, 172, 30, 26);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  texture.anisotropy = 4;
  return texture;
}

function infoTexture() {
  const canvas = canvasOf(256, 384);
  if (!canvas) {
    return null;
  }
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f4f3ee';
  ctx.fillRect(0, 0, 256, 384);
  ctx.fillStyle = '#1f5fae';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Կանգառ', 128, 33);
  ctx.fillStyle = '#20242a';
  for (let row = 0; row < 9; row++) {
    const y = 88 + row * 32;
    ctx.fillRect(18, y, 44, 16);
    ctx.fillRect(76, y + 4, 140 - (row % 3) * 22, 8);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  return texture;
}

function standardPart(name, color, params) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0, ...params });
  material.name = name;
  return material;
}

function fallbackShelterParts() {
  const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
  const steel = [
    box(0.08, 2.6, 0.08, -2.0, 1.3, -0.85),
    box(0.08, 2.6, 0.08, 2.0, 1.3, -0.85),
    box(0.08, 2.5, 0.08, -2.0, 1.25, 0.85),
    box(0.08, 2.5, 0.08, 2.0, 1.25, 0.85),
    box(4.1, 0.1, 0.08, 0, 2.55, 0.85),
    box(4.1, 0.1, 0.08, 0, 2.6, -0.85),
    new THREE.CylinderGeometry(0.04, 0.04, 3.0, 8).translate(SHELTER_POLE.x, 1.5, SHELTER_POLE.z)
  ];
  const roof = [box(4.5, 0.08, 2.1, 0, 2.66, 0)];
  const glass = [box(3.9, 2.0, 0.02, 0, 1.3, 0.86), box(0.02, 2.0, 1.6, -2.0, 1.3, 0.05), box(0.02, 2.0, 1.6, 2.0, 1.3, 0.05)];
  const bench = [box(2.4, 0.06, 0.42, 0, 0.46, 0.55), box(0.06, 0.44, 0.36, -1.0, 0.22, 0.55), box(0.06, 0.44, 0.36, 1.0, 0.22, 0.55)];
  const pad = [box(4.7, 0.06, 2.1, 0, 0, 0)];
  const sign = [new THREE.PlaneGeometry(0.62, 0.62).rotateY(-Math.PI / 2).translate(SHELTER_POLE.x - 0.05, 2.58, SHELTER_POLE.z)];
  const merge = (list) => {
    const merged = mergeGeometries(list, false);
    for (const g of list) {
      g.dispose();
    }
    return merged;
  };
  const parts = [
    { geometry: merge(steel), material: standardPart('Steel', 0x3b4044, { metalness: 0.6, roughness: 0.45 }) },
    { geometry: merge(roof), material: standardPart('Roof', 0x55595c, { roughness: 0.7 }) },
    { geometry: merge(glass), material: standardPart('Glass', 0xc4ced1, { transparent: true, opacity: 0.28, roughness: 0.08, depthWrite: false }) },
    { geometry: merge(bench), material: standardPart('Bench', 0xb3906c, { roughness: 0.75 }) },
    { geometry: merge(pad), material: standardPart('Concrete', 0xb8b6b3, { roughness: 0.9 }) },
    { geometry: merge(sign), material: standardPart('Stop_Sign', 0xffffff, { roughness: 0.5, side: THREE.DoubleSide }) }
  ];
  for (const part of parts) {
    part.matrix = new THREE.Matrix4();
    part.ownGeometry = true;
  }
  return parts;
}

function gltfShelterParts(gltf) {
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const rootInverse = root.matrixWorld.clone().invert();
  const groups = new Map();
  root.traverse((object) => {
    if (!object.isMesh || !object.geometry) {
      return;
    }
    const source = Array.isArray(object.material) ? object.material[0] : object.material;
    const key = source || object;
    let group = groups.get(key);
    if (!group) {
      group = { source, items: [] };
      groups.set(key, group);
    }
    group.items.push({ geometry: object.geometry, matrix: rootInverse.clone().multiply(object.matrixWorld) });
  });
  const parts = [];
  for (const group of groups.values()) {
    const material = group.source ? group.source.clone() : standardPart('Shelter', 0x888888);
    let merged = null;
    if (group.items.length > 1) {
      const baked = group.items.map((item) => item.geometry.clone().applyMatrix4(item.matrix));
      merged = mergeGeometries(baked, false);
      for (const geometry of baked) {
        geometry.dispose();
      }
    }
    if (merged) {
      parts.push({ geometry: merged, material, matrix: new THREE.Matrix4(), ownGeometry: true });
    } else {
      for (const item of group.items) {
        parts.push({ geometry: item.geometry, material: parts.some((part) => part.material === material) ? material.clone() : material, matrix: item.matrix, ownGeometry: false });
      }
    }
  }
  return parts;
}

function buildingLookup(buildings, points) {
  const stopCells = new Set();
  for (const p of points) {
    stopCells.add(`${Math.floor(p.x / 64)}|${Math.floor(p.z / 64)}`);
  }
  const entries = [];
  const cells = new Map();
  for (const building of buildings || []) {
    const ring = building.rings;
    if (!Array.isArray(ring) || ring.length < 3) {
      continue;
    }
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const q of ring) {
      minX = Math.min(minX, q[0]);
      maxX = Math.max(maxX, q[0]);
      minZ = Math.min(minZ, q[1]);
      maxZ = Math.max(maxZ, q[1]);
    }
    let near = false;
    for (let gx = Math.floor((minX - BUILDING_REACH) / 64); gx <= Math.floor((maxX + BUILDING_REACH) / 64) && !near; gx++) {
      for (let gz = Math.floor((minZ - BUILDING_REACH) / 64); gz <= Math.floor((maxZ + BUILDING_REACH) / 64); gz++) {
        if (stopCells.has(`${gx}|${gz}`)) {
          near = true;
          break;
        }
      }
    }
    if (!near) {
      continue;
    }
    const id = entries.length;
    entries.push({ outer: cleanRing(ring), holes: (building.holes || []).map(cleanRing), minX, minZ, maxX, maxZ });
    for (let gx = Math.floor(minX / BUILDING_CELL); gx <= Math.floor(maxX / BUILDING_CELL); gx++) {
      for (let gz = Math.floor(minZ / BUILDING_CELL); gz <= Math.floor(maxZ / BUILDING_CELL); gz++) {
        const key = `${gx}|${gz}`;
        const list = cells.get(key);
        if (list) {
          list.push(id);
        } else {
          cells.set(key, [id]);
        }
      }
    }
  }
  return (x, z) => {
    const list = cells.get(`${Math.floor(x / BUILDING_CELL)}|${Math.floor(z / BUILDING_CELL)}`);
    if (!list) {
      return false;
    }
    for (const id of list) {
      const e = entries[id];
      if (x >= e.minX && x <= e.maxX && z >= e.minZ && z <= e.maxZ && pointInPolygon(e.outer, e.holes, x, z)) {
        return true;
      }
    }
    return false;
  };
}

function buildShelterMeshes(world, capacity) {
  let parts = null;
  let fallback = false;
  try {
    parts = world.assets && world.assets.shelter && world.assets.shelter.scene ? gltfShelterParts(world.assets.shelter) : null;
  } catch (error) {
    parts = null;
  }
  if (!parts || parts.length === 0) {
    parts = fallbackShelterParts();
    fallback = true;
  }
  const textures = [];
  const sign = signTexture();
  const info = infoTexture();
  for (const part of parts) {
    const name = part.material.name || '';
    if (name === 'Stop_Sign' && sign) {
      part.material.map = sign;
      part.material.color.set(0xffffff);
    } else if (name === 'Stop_Info' && info) {
      part.material.map = info;
      part.material.color.set(0xffffff);
    }
  }
  if (sign) {
    textures.push(sign);
  }
  if (info) {
    textures.push(info);
  }
  const group = new THREE.Group();
  group.name = 'shelters';
  const meshes = parts.map((part) => {
    if (part.material.transparent && part.material.side === THREE.DoubleSide) {
      part.material.forceSinglePass = true;
    }
    const mesh = new THREE.InstancedMesh(part.geometry, part.material, capacity);
    mesh.count = 0;
    mesh.castShadow = !part.material.transparent;
    mesh.receiveShadow = true;
    mesh.name = `shelter-${part.material.name || 'part'}`;
    group.add(mesh);
    return mesh;
  });
  if (world.atmosphere && typeof world.atmosphere.applyTo === 'function') {
    for (const part of parts) {
      world.atmosphere.applyTo(part.material);
    }
  }
  return {
    group,
    parts,
    meshes,
    fallback,
    dispose() {
      if (group.parent) {
        group.parent.remove(group);
      }
      for (const mesh of meshes) {
        mesh.dispose();
      }
      for (const part of parts) {
        part.material.dispose();
        if (part.ownGeometry) {
          part.geometry.dispose();
        }
      }
      for (const texture of textures) {
        texture.dispose();
      }
    }
  };
}

export function createCrowd(world, net) {
  const quality = world.quality || 'medium';
  const city = world.city || { roads: [] };
  const routes = routeList(world.routes);
  const rng = typeof world.rng === 'function' ? world.rng(0xb05) : createRng(0xb05);
  const notes = [];
  let bake;
  try {
    bake = bakeHumanVat(world.assets && world.assets.human ? world.assets.human : null);
  } catch (error) {
    notes.push(`human bake failed (${error && error.message}); using procedural figure`);
    bake = bakeHumanVat(null);
  }
  if (bake.stats.fallback) {
    notes.push('human.glb missing: procedural capsule figure');
  }
  const graph = buildSidewalkGraph(world, net);
  const sim = createPedestrians(world, graph, net, { quality });
  const crowdMeshes = createCrowdMeshes(bake, sim.capacity, { castShadow: QUALITY_SHADOWS[quality] !== false, atmosphere: world.atmosphere });
  sim.attachMeshes(crowdMeshes);
  const shelters = buildShelterMeshes(world, SHELTER_VISIBLE);
  if (shelters.fallback) {
    notes.push('shelter.glb missing: procedural shelter');
  }
  const root = new THREE.Group();
  root.name = 'crowd-root';
  root.add(crowdMeshes.group);
  root.add(shelters.group);
  if (world.scene) {
    world.scene.add(root);
  }
  const index = city.roads && city.roads.length ? roadIndex(city) : null;
  const groundAt = typeof world.heightAt === 'function' ? world.heightAt : () => 0;
  const stopRoute = new Map();
  for (const route of routes) {
    for (const stop of route.stops || []) {
      if (!stopRoute.has(stop.id)) {
        stopRoute.set(stop.id, { route, stop });
      }
    }
  }
  const inBuilding = buildingLookup(city.buildings, Array.from(stopRoute.values(), (entry) => entry.stop));
  const crossingByNetId = new Map();
  graph.crossings.forEach((rec) => {
    for (const id of rec.ids) {
      crossingByNetId.set(id, rec.index);
    }
  });
  const stops = new Map();
  const stopList = [];
  const agents = new Map();
  const jobs = [];
  const lastPlayer = { valid: false, x: 0, z: 0, heading: 0, speed: 0, doorsOpen: undefined, length: 12, width: 2.55 };
  const scratchPos = { x: 0, z: 0, y: 0, heading: 0 };
  const scratchFront = { x: 0, z: 0 };
  const shelterMatrix = new THREE.Matrix4();
  const partMatrix = new THREE.Matrix4();
  const shelterQuat = new THREE.Quaternion();
  const shelterPos = new THREE.Vector3();
  const shelterScale = new THREE.Vector3(1, 1, 1);
  const yAxis = new THREE.Vector3(0, 1, 0);
  const nearIds = new Int32Array(SHELTER_VISIBLE);
  const nearDist = new Float32Array(SHELTER_VISIBLE);
  const drawnIds = new Int32Array(SHELTER_VISIBLE).fill(-1);
  let shelterTimer = 0;
  let shelterCount = 0;
  let disposed = false;

  function servesBuses(owner) {
    const way = city.roads[owner];
    return Boolean(way) && way.cls !== 'service' && roadStyle(way) && roadStyle(way).surface === 'asphalt';
  }

  function surfaceY(x, z) {
    const g = groundAt(x, z);
    if (world.surface && typeof world.surface.heightAt === 'function') {
      const y = world.surface.heightAt(x, z, g + 0.1);
      if (y === y) {
        return y;
      }
    }
    return g + 0.15;
  }

  function onCarriageway(x, z) {
    return clearanceAt(graph.blockers, x, z, 0) < 0.25;
  }

  function computePose(stop) {
    const entry = stopRoute.get(stop.id);
    let px = stop.x;
    let pz = stop.z;
    let tx = 0;
    let tz = -1;
    let haveTangent = false;
    if (entry && Number.isFinite(entry.stop.s)) {
      const frame = pathFrame(entry.route, entry.stop.s);
      if (frame) {
        px = frame.x;
        pz = frame.z;
        tx = frame.tx;
        tz = frame.tz;
        haveTangent = true;
      }
    }
    const hit = index ? index.nearest(px, pz, ROAD_MASK.carriageway, STOP_SEARCH, servesBuses) || index.nearest(px, pz, ROAD_MASK.carriageway, STOP_SEARCH) : null;
    let ax = px;
    let az = pz;
    let half = 3;
    let sidewalk = 0;
    let owner = -1;
    if (hit) {
      const way = city.roads[hit.owner];
      const style = roadStyle(way);
      ax = hit.x;
      az = hit.z;
      half = hit.half;
      sidewalk = style ? style.sidewalk : 0;
      owner = hit.owner;
      const ux = hit.nz;
      const uz = -hit.nx;
      if (haveTangent) {
        const sign = tx * ux + tz * uz >= 0 ? 1 : -1;
        tx = ux * sign;
        tz = uz * sign;
      } else {
        const lateral = (stop.x - hit.x) * hit.nx + (stop.z - hit.z) * hit.nz;
        const sign = lateral >= 0 ? 1 : -1;
        tx = ux * sign;
        tz = uz * sign;
      }
    }
    const rx = -tz;
    const rz = tx;
    const pole = half + Math.max(0.6, sidewalk * 0.5);
    const setback = Math.max(pole - SHELTER_POLE.z, half + SHELTER_MIN_SETBACK);
    const footprint = [[-SHELTER_HALF, SHELTER_FRONT], [SHELTER_HALF, SHELTER_FRONT], [-SHELTER_HALF, SHELTER_BACK], [SHELTER_HALF, SHELTER_BACK], [0, SHELTER_FRONT], [0, SHELTER_BACK], [0, 0], [SHELTER_POLE.x, SHELTER_POLE.z]];
    const footprintClear = (cx, cz) => {
      for (const [lx, lz] of footprint) {
        const x = cx + tx * lx + rx * lz;
        const z = cz + tz * lx + rz * lz;
        if (index && index.hit(x, z, ROAD_MASK.carriageway, 0.05, owner)) {
          return false;
        }
        if (owner >= 0 && Math.abs((x - ax) * rx + (z - az) * rz) < half + 0.1) {
          return false;
        }
        if (inBuilding(x, z)) {
          return false;
        }
      }
      return true;
    };
    let cx = ax + rx * setback - tx * SHELTER_POLE.x;
    let cz = az + rz * setback - tz * SHELTER_POLE.x;
    let placed = false;
    for (const pull of [0, 0.5, 1]) {
      const depth = Math.max(half + 1.25, setback - pull);
      for (const slide of [0, -3, 3, -6, 6, -9, 9, -12]) {
        const sx = ax + rx * depth - tx * (SHELTER_POLE.x - slide);
        const sz = az + rz * depth - tz * (SHELTER_POLE.x - slide);
        if (footprintClear(sx, sz)) {
          cx = sx;
          cz = sz;
          placed = true;
          break;
        }
      }
      if (placed) {
        break;
      }
    }
    return {
      x: cx,
      z: cz,
      y: surfaceY(cx, cz),
      theta: Math.atan2(-tz, tx),
      tx,
      tz,
      rx,
      rz,
      roadX: ax,
      roadZ: az,
      half,
      clear: placed
    };
  }

  function localToWorld(pose, lx, lz, out) {
    out.x = pose.x + pose.tx * lx + pose.rx * lz;
    out.z = pose.z + pose.tz * lx + pose.rz * lz;
    return out;
  }

  function buildSpots(pose) {
    const spots = [];
    const kerb = -((pose.x - pose.roadX) * pose.rx + (pose.z - pose.roadZ) * pose.rz) + pose.half;
    const tmp = { x: 0, z: 0 };
    const add = (lx, lz, priority) => {
      const jx = lx + (rng() - 0.5) * 0.24;
      const jz = lz + (rng() - 0.5) * 0.24;
      localToWorld(pose, jx, jz, tmp);
      if (onCarriageway(tmp.x, tmp.z)) {
        return;
      }
      const look = 0.25 + rng() * 1.1;
      const fx = -pose.tx * look - pose.rx;
      const fz = -pose.tz * look - pose.rz;
      spots.push({ x: tmp.x, z: tmp.z, lx: jx, lz: jz, priority: priority + rng() * 0.8, occupant: -1, heading: Math.atan2(fx, -fz), inside: lz > SHELTER_FRONT && Math.abs(lx) < SHELTER_HALF - 0.1 });
    };
    const frontNear = kerb + 0.45;
    const frontFar = SHELTER_FRONT - 0.2;
    if (frontFar - frontNear > 0.2) {
      for (let lz = frontNear; lz <= frontFar; lz += 0.7) {
        for (let lx = -2.0; lx <= 2.2; lx += 0.72) {
          add(lx, lz, 0);
        }
      }
    }
    for (let lx = -1.7; lx <= 1.7; lx += 0.68) {
      add(lx, -0.55, 1);
      add(lx, 0.25, 1.5);
    }
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const lx = side * (SHELTER_HALF + 0.55 + k * 0.7) + (side > 0 ? 0.35 : 0);
        for (let lz = Math.max(kerb + 0.45, -1.8); lz <= 0.6; lz += 0.7) {
          add(lx, lz, 2 + k * 0.5);
        }
      }
    }
    for (const side of [-1, 1]) {
      for (let k = 0; k < 6; k++) {
        const lx = side * (SHELTER_HALF + 2.8 + k * 0.75);
        for (let lz = Math.max(kerb + 0.45, -1.6); lz <= 0.4; lz += 0.75) {
          add(lx, lz, 4 + k * 0.4);
        }
      }
    }
    spots.sort((a, b) => a.priority - b.priority);
    return spots;
  }

  function stopRecord(stop) {
    if (!stop || stop.id === undefined) {
      return null;
    }
    let rec = stops.get(stop.id);
    if (!rec) {
      const pose = computePose(stop);
      rec = { id: stop.id, stop, pose, spots: null, waiting: [], index: stopList.length };
      stops.set(stop.id, rec);
      stopList.push(rec);
    }
    if (!rec.spots) {
      rec.spots = buildSpots(rec.pose);
    }
    return rec;
  }

  for (const [, entry] of stopRoute) {
    const rec = { id: entry.stop.id, stop: entry.stop, pose: computePose(entry.stop), spots: null, waiting: [], index: stopList.length };
    stops.set(rec.id, rec);
    stopList.push(rec);
  }

  function freeSpot(rec) {
    let fallback = null;
    for (let k = 0; k < rec.spots.length; k++) {
      const spot = rec.spots[k];
      if (spot.occupant >= 0 && !sim.isAlive(spot.occupant)) {
        spot.occupant = -1;
      }
      if (spot.occupant < 0) {
        if (!fallback) {
          fallback = spot;
        }
        if (rng() < 0.55) {
          return spot;
        }
      }
    }
    if (fallback) {
      return fallback;
    }
    const tmp = { x: 0, z: 0 };
    for (let attempt = 0; attempt < 12; attempt++) {
      const lx = (rng() - 0.5) * 22;
      const lz = -1.4 + rng() * 1.8;
      localToWorld(rec.pose, lx, lz, tmp);
      if (!onCarriageway(tmp.x, tmp.z)) {
        const fx = -rec.pose.tx * 0.6 - rec.pose.rx;
        const fz = -rec.pose.tz * 0.6 - rec.pose.rz;
        const spot = { x: tmp.x, z: tmp.z, lx, lz, priority: 9, occupant: -1, heading: Math.atan2(fx, -fz), inside: false, overflow: true };
        rec.spots.push(spot);
        return spot;
      }
    }
    return null;
  }

  function cameraDistance(x, z) {
    const camera = world.camera;
    if (!camera) {
      return Infinity;
    }
    return Math.hypot(camera.position.x - x, camera.position.z - z);
  }

  function hiddenStartNode(rec, spot) {
    const goal = sim.nearestNode(spot.x, spot.z, 20, -2);
    if (goal < 0) {
      return { start: -1, goal: -1 };
    }
    for (let attempt = 0; attempt < 10; attempt++) {
      const along = (attempt % 2 === 0 ? 1 : -1) * (28 + attempt * 6);
      const x = rec.pose.x + rec.pose.tx * along + rec.pose.rx * (0.5 + rng() * 3);
      const z = rec.pose.z + rec.pose.tz * along + rec.pose.rz * (0.5 + rng() * 3);
      const node = sim.nearestNode(x, z, 15, graph.component[goal]);
      if (node < 0 || node === goal) {
        continue;
      }
      if (!sim.isVisible(graph.nodeX[node], sim.nodeHeight(node), graph.nodeZ[node])) {
        return { start: node, goal };
      }
    }
    return { start: -1, goal };
  }

  function spawnWaiting(stop, n) {
    const rec = stopRecord(stop);
    if (!rec || !(n > 0)) {
      return 0;
    }
    let made = 0;
    for (let k = 0; k < n; k++) {
      const spot = freeSpot(rec);
      if (!spot) {
        break;
      }
      const y = surfaceY(spot.x, spot.z);
      let id = -1;
      if (sim.isVisible(spot.x, y, spot.z) && cameraDistance(spot.x, spot.z) < ROUTED_SPAWN_RANGE) {
        const plan = hiddenStartNode(rec, spot);
        if (plan.start >= 0) {
          id = sim.spawnRouted(plan.start, plan.goal, spot.x, spot.z, spot.heading);
        }
      }
      if (id < 0) {
        id = sim.spawnScripted(spot.x, spot.z, spot.heading, y);
      }
      if (id < 0) {
        break;
      }
      spot.occupant = id;
      rec.waiting.push(id);
      agents.set(id, { stop: rec, spot, state: 'waiting', door: -1, until: 0, jitter: (rng() - 0.5) * 0.5, via: false });
      made++;
    }
    return made;
  }

  function pruneWaiting(rec) {
    let w = 0;
    for (let k = 0; k < rec.waiting.length; k++) {
      const id = rec.waiting[k];
      const info = agents.get(id);
      if (sim.isAlive(id) && info && info.state === 'waiting' && info.stop === rec) {
        rec.waiting[w++] = id;
      } else if (info && info.state === 'waiting' && !sim.isAlive(id)) {
        agents.delete(id);
      }
    }
    rec.waiting.length = w;
  }

  function waitingAt(stopId) {
    const rec = stops.get(stopId);
    if (!rec) {
      return 0;
    }
    pruneWaiting(rec);
    return rec.waiting.length;
  }

  function busFrame(out) {
    out.fx = Math.sin(lastPlayer.heading);
    out.fz = -Math.cos(lastPlayer.heading);
    out.rx = Math.cos(lastPlayer.heading);
    out.rz = Math.sin(lastPlayer.heading);
    return out;
  }

  function captureDoors(doorWorldPositions, fallbackX, fallbackZ) {
    const doors = [];
    const frame = busFrame({});
    for (const door of doorWorldPositions || []) {
      if (!door || !Number.isFinite(door.x) || !Number.isFinite(door.z)) {
        continue;
      }
      const entry = { x: door.x, z: door.z, lr: 0, lf: 0, ox: 0, oz: 0, side: 1 };
      if (lastPlayer.valid) {
        const dx = door.x - lastPlayer.x;
        const dz = door.z - lastPlayer.z;
        entry.lr = dx * frame.rx + dz * frame.rz;
        entry.lf = dx * frame.fx + dz * frame.fz;
        entry.side = entry.lr >= 0 ? 1 : -1;
        entry.ox = frame.rx * entry.side;
        entry.oz = frame.rz * entry.side;
      } else {
        const dx = fallbackX - door.x;
        const dz = fallbackZ - door.z;
        const len = Math.hypot(dx, dz) || 1;
        entry.ox = dx / len;
        entry.oz = dz / len;
      }
      doors.push(entry);
    }
    return doors;
  }

  function refreshDoors(job) {
    if (!lastPlayer.valid || !job.tracked) {
      return;
    }
    const frame = busFrame(job.frame);
    for (const door of job.doors) {
      door.x = lastPlayer.x + frame.rx * door.lr + frame.fx * door.lf;
      door.z = lastPlayer.z + frame.rz * door.lr + frame.fz * door.lf;
      door.ox = frame.rx * door.side;
      door.oz = frame.rz * door.side;
    }
  }

  function busLeft(job) {
    if (!job.tracked || !lastPlayer.valid) {
      return false;
    }
    if (Math.abs(lastPlayer.speed) > BUS_MOVING_SPEED) {
      return true;
    }
    const dx = lastPlayer.x - job.x0;
    const dz = lastPlayer.z - job.z0;
    if (dx * dx + dz * dz > BUS_MOVED * BUS_MOVED) {
      return true;
    }
    if (lastPlayer.doorsOpen === true) {
      job.sawOpen = true;
      return false;
    }
    return lastPlayer.doorsOpen === false && job.sawOpen === true;
  }

  function doorBusy(door) {
    for (const job of jobs) {
      if (job.type !== 'alight' || job.done) {
        continue;
      }
      if (job.remaining > 0 && job.stopped !== true) {
        for (const d of job.doors) {
          const dx = d.x - door.x;
          const dz = d.z - door.z;
          if (dx * dx + dz * dz < 0.25) {
            return true;
          }
        }
      }
      for (const entry of job.people) {
        if (entry.state !== 'exit' || !sim.isAlive(entry.id)) {
          continue;
        }
        sim.position(entry.id, scratchPos);
        const dx = scratchPos.x - door.x;
        const dz = scratchPos.z - door.z;
        if (dx * dx + dz * dz < 1.21) {
          return true;
        }
      }
    }
    return false;
  }

  function sendBack(id, info) {
    const rec = info.stop;
    const spot = freeSpot(rec);
    info.state = 'waiting';
    info.door = -1;
    info.spot = spot;
    if (spot) {
      spot.occupant = id;
      sim.scriptGo(id, spot.x, spot.z, 1.2, spot.heading);
    }
    rec.waiting.push(id);
  }

  function assignBoarders(job) {
    const rec = job.rec;
    pruneWaiting(rec);
    let room = job.max - job.boarded - job.inFlight;
    if (room <= 0 || job.doors.length === 0) {
      return;
    }
    const ready = [];
    for (const id of rec.waiting) {
      if (sim.isScripted(id)) {
        sim.position(id, scratchPos);
        let best = Infinity;
        for (const door of job.doors) {
          best = Math.min(best, Math.hypot(door.x - scratchPos.x, door.z - scratchPos.z));
        }
        ready.push([best, id]);
      }
    }
    ready.sort((a, b) => a[0] - b[0]);
    for (const [, id] of ready) {
      if (room <= 0) {
        break;
      }
      const info = agents.get(id);
      sim.position(id, scratchPos);
      let bestDoor = 0;
      let bestCost = Infinity;
      job.doors.forEach((door, d) => {
        const cost = Math.hypot(door.x - scratchPos.x, door.z - scratchPos.z) + job.queues[d].length * 1.6;
        if (cost < bestCost) {
          bestCost = cost;
          bestDoor = d;
        }
      });
      const index = rec.waiting.indexOf(id);
      if (index >= 0) {
        rec.waiting.splice(index, 1);
      }
      if (info.spot) {
        info.spot.occupant = -1;
      }
      info.via = Boolean(info.spot && info.spot.inside);
      info.state = 'queue';
      info.door = bestDoor;
      job.queues[bestDoor].push(id);
      job.inFlight++;
      room--;
    }
  }

  function finishJob(job, value) {
    if (job.done) {
      return;
    }
    job.done = true;
    job.resolve(value);
  }

  function updateBoard(job) {
    refreshDoors(job);
    const age = sim.clock - job.started;
    if (!job.cancelled && (busLeft(job) || age > JOB_TIMEOUT)) {
      job.cancelled = true;
    }
    if (!job.cancelled) {
      job.assignTimer -= job.dt;
      if (job.assignTimer <= 0) {
        job.assignTimer = 0.5;
        assignBoarders(job);
      }
    }
    for (let d = 0; d < job.doors.length; d++) {
      const door = job.doors[d];
      const queue = job.queues[d];
      const standX = door.x + door.ox * BOARD_STAND;
      const standZ = door.z + door.oz * BOARD_STAND;
      const inward = Math.atan2(-door.ox, door.oz);
      for (let k = 0; k < queue.length; k++) {
        const id = queue[k];
        const info = agents.get(id);
        if (!info || !sim.isAlive(id)) {
          queue.splice(k, 1);
          job.inFlight--;
          agents.delete(id);
          k--;
          continue;
        }
        if (info.state === 'boarding') {
          if (sim.clock >= info.until) {
            sim.free(id);
            agents.delete(id);
            queue.splice(k, 1);
            k--;
            job.inFlight--;
            job.boarded++;
            if (typeof job.onEach === 'function') {
              try {
                job.onEach(job.boarded);
              } catch (error) {
                console.error(error);
              }
            }
          }
          continue;
        }
        if (job.cancelled) {
          queue.splice(k, 1);
          k--;
          job.inFlight--;
          sendBack(id, info);
          continue;
        }
        if (info.via) {
          const front = localToWorld(info.stop.pose, info.spot ? info.spot.lx : 0, SHELTER_FRONT - 0.45, scratchFront);
          sim.scriptGo(id, front.x, front.z, BOARD_SPEED, NaN);
          if (sim.isArrived(id)) {
            info.via = false;
          }
          continue;
        }
        const along = k === 0 ? 0 : info.jitter;
        const qx = standX + door.ox * QUEUE_GAP * k - door.oz * along;
        const qz = standZ + door.oz * QUEUE_GAP * k + door.ox * along;
        sim.scriptGo(id, qx, qz, BOARD_SPEED, inward);
        if (k === 0 && sim.isArrived(id) && !doorBusy(door)) {
          info.state = 'boarding';
          info.until = sim.clock + BOARD_DURATION + 0.05;
          sim.scriptFace(id, inward);
          sim.playOnce(id, CLIP_BOARD, 1, BOARD_DURATION);
        }
      }
    }
    if (job.inFlight <= 0) {
      pruneWaiting(job.rec);
      let ready = 0;
      for (const id of job.rec.waiting) {
        if (sim.isScripted(id)) {
          ready++;
        }
      }
      if (job.cancelled || ready === 0 || job.boarded >= job.max) {
        finishJob(job, job.boarded);
      }
    }
  }

  function updateAlight(job) {
    refreshDoors(job);
    if (!job.stopped && (busLeft(job) || sim.clock - job.started > JOB_TIMEOUT)) {
      job.stopped = true;
      job.remaining = 0;
    }
    if (job.remaining > 0) {
      for (let n = 0; n < job.doors.length && job.remaining > 0; n++) {
        const d = job.order[(job.cursor + n) % job.order.length];
        if (sim.clock < job.next[d]) {
          continue;
        }
        const door = job.doors[d];
        const heading = Math.atan2(door.ox, -door.oz);
        const sx = door.x + door.ox * 0.05;
        const sz = door.z + door.oz * 0.05;
        const id = sim.spawnScripted(sx, sz, heading, surfaceY(sx, sz));
        if (id < 0) {
          job.remaining = 0;
          break;
        }
        sim.setYOffset(id, ALIGHT_STEP_HEIGHT);
        const lateral = (rng() - 0.5) * 1.2;
        const reach = 1.5 + rng() * 0.7;
        const ex = door.x + door.ox * reach - door.oz * lateral;
        const ez = door.z + door.oz * reach + door.ox * lateral;
        sim.scriptGo(id, ex, ez, 1.2, NaN);
        job.people.push({ id, state: 'exit', door: d, hintX: door.x + door.ox * 5, hintZ: door.z + door.oz * 5 });
        job.remaining--;
        job.next[d] = sim.clock + ALIGHT_GAP + rng() * 0.5;
        job.cursor = (job.cursor + n + 1) % job.order.length;
        break;
      }
    }
    let pending = 0;
    for (const entry of job.people) {
      if (entry.state !== 'exit') {
        continue;
      }
      if (!sim.isAlive(entry.id)) {
        entry.state = 'gone';
        continue;
      }
      if (sim.isArrived(entry.id)) {
        sim.release(entry.id, entry.hintX, entry.hintZ);
        entry.state = 'gone';
        job.alighted++;
        continue;
      }
      pending++;
    }
    if (job.remaining <= 0 && pending === 0) {
      finishJob(job, job.alighted);
    }
  }

  function board(stop, doorWorldPositions, maxCount, onEach) {
    const rec = stopRecord(stop);
    const max = Math.max(0, Math.floor(maxCount || 0));
    if (!rec || max === 0 || !doorWorldPositions || doorWorldPositions.length === 0 || disposed) {
      return Promise.resolve(0);
    }
    pruneWaiting(rec);
    if (rec.waiting.length === 0) {
      return Promise.resolve(0);
    }
    const doors = captureDoors(doorWorldPositions, rec.pose.x, rec.pose.z);
    if (doors.length === 0) {
      return Promise.resolve(0);
    }
    return new Promise((resolve) => {
      const job = {
        type: 'board',
        rec,
        doors,
        queues: doors.map(() => []),
        max,
        onEach,
        boarded: 0,
        inFlight: 0,
        started: sim.clock,
        tracked: lastPlayer.valid,
        x0: lastPlayer.x,
        z0: lastPlayer.z,
        frame: {},
        sawOpen: lastPlayer.doorsOpen === true,
        cancelled: false,
        done: false,
        assignTimer: 0,
        dt: 0,
        resolve
      };
      assignBoarders(job);
      jobs.push(job);
    });
  }

  function alight(doorWorldPositions, count) {
    const n = Math.max(0, Math.floor(count || 0));
    if (n === 0 || !doorWorldPositions || doorWorldPositions.length === 0 || disposed) {
      return Promise.resolve(0);
    }
    let fx = 0;
    let fz = 0;
    for (const door of doorWorldPositions) {
      fx += door.x / doorWorldPositions.length;
      fz += door.z / doorWorldPositions.length;
    }
    const nodeNear = sim.nearestNode(fx, fz, 30, -2);
    const doors = captureDoors(doorWorldPositions, nodeNear >= 0 ? graph.nodeX[nodeNear] : fx + 1, nodeNear >= 0 ? graph.nodeZ[nodeNear] : fz);
    if (doors.length === 0) {
      return Promise.resolve(0);
    }
    const order = doors.map((door, d) => d).sort((a, b) => doors[a].lf - doors[b].lf);
    return new Promise((resolve) => {
      jobs.push({
        type: 'alight',
        doors,
        order,
        cursor: 0,
        next: doors.map((door, d) => sim.clock + d * 0.35),
        remaining: n,
        people: [],
        alighted: 0,
        started: sim.clock,
        tracked: lastPlayer.valid,
        x0: lastPlayer.x,
        z0: lastPlayer.z,
        frame: {},
        sawOpen: lastPlayer.doorsOpen === true,
        stopped: false,
        done: false,
        resolve
      });
    });
  }

  function updateShelters(dt, force) {
    shelterTimer -= dt;
    if (shelterTimer > 0 && !force) {
      return;
    }
    shelterTimer = SHELTER_REFRESH;
    const cx = lastPlayer.valid ? lastPlayer.x : world.camera ? world.camera.position.x : 0;
    const cz = lastPlayer.valid ? lastPlayer.z : world.camera ? world.camera.position.z : 0;
    let count = 0;
    for (let k = 0; k < stopList.length; k++) {
      const rec = stopList[k];
      const dx = rec.pose.x - cx;
      const dz = rec.pose.z - cz;
      const d = dx * dx + dz * dz;
      if (d > SHELTER_RANGE * SHELTER_RANGE) {
        continue;
      }
      if (count < SHELTER_VISIBLE) {
        let p = count++;
        while (p > 0 && nearDist[p - 1] > d) {
          nearDist[p] = nearDist[p - 1];
          nearIds[p] = nearIds[p - 1];
          p--;
        }
        nearDist[p] = d;
        nearIds[p] = k;
      } else if (d < nearDist[SHELTER_VISIBLE - 1]) {
        let p = SHELTER_VISIBLE - 1;
        while (p > 0 && nearDist[p - 1] > d) {
          nearDist[p] = nearDist[p - 1];
          nearIds[p] = nearIds[p - 1];
          p--;
        }
        nearDist[p] = d;
        nearIds[p] = k;
      }
    }
    for (let n = 1; n < count; n++) {
      const id = nearIds[n];
      let p = n;
      while (p > 0 && nearIds[p - 1] > id) {
        nearIds[p] = nearIds[p - 1];
        p--;
      }
      nearIds[p] = id;
    }
    let same = !force && count === shelterCount;
    for (let n = 0; same && n < count; n++) {
      same = drawnIds[n] === nearIds[n];
    }
    if (same) {
      return;
    }
    for (let n = 0; n < count; n++) {
      drawnIds[n] = nearIds[n];
      const pose = stopList[nearIds[n]].pose;
      shelterPos.set(pose.x, pose.y, pose.z);
      shelterQuat.setFromAxisAngle(yAxis, pose.theta);
      shelterMatrix.compose(shelterPos, shelterQuat, shelterScale);
      for (let m = 0; m < shelters.meshes.length; m++) {
        partMatrix.multiplyMatrices(shelterMatrix, shelters.parts[m].matrix);
        shelters.meshes[m].setMatrixAt(n, partMatrix);
      }
    }
    for (const mesh of shelters.meshes) {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (count > 0) {
        mesh.computeBoundingSphere();
      }
    }
    shelterCount = count;
  }

  function update(dt, player, traffic) {
    if (disposed) {
      return;
    }
    if (player && Number.isFinite(player.x) && Number.isFinite(player.z)) {
      lastPlayer.valid = true;
      lastPlayer.x = player.x;
      lastPlayer.z = player.z;
      lastPlayer.heading = Number.isFinite(player.heading) ? player.heading : 0;
      lastPlayer.speed = Number.isFinite(player.speed) ? player.speed : 0;
      lastPlayer.doorsOpen = player.doorsOpen;
      lastPlayer.length = player.length || 12;
      lastPlayer.width = player.width || 2.55;
    }
    sim.update(dt, player, traffic);
    for (let k = 0; k < jobs.length; k++) {
      const job = jobs[k];
      job.dt = dt;
      if (job.type === 'board') {
        updateBoard(job);
      } else {
        updateAlight(job);
      }
      if (job.done) {
        jobs.splice(k, 1);
        k--;
      }
    }
    updateShelters(dt, false);
    sim.writeInstances();
  }

  function obstacles(x, z, r, out) {
    return sim.obstacles(x, z, r, out);
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const job of jobs) {
      finishJob(job, job.type === 'board' ? job.boarded : job.alighted);
    }
    jobs.length = 0;
    if (root.parent) {
      root.parent.remove(root);
    }
    crowdMeshes.dispose();
    shelters.dispose();
    bake.dispose();
    agents.clear();
  }

  updateShelters(0, true);

  return {
    object3d: root,
    graph,
    sim,
    notes,
    update,
    setDensity(n) {
      sim.setDensity(n);
    },
    waitingAt,
    spawnWaiting,
    board,
    alight,
    obstacles,
    cancelBoarding() {
      for (const job of jobs) {
        if (job.type === 'board') {
          job.cancelled = true;
        } else {
          job.stopped = true;
          job.remaining = 0;
        }
      }
    },
    crossingBusy(crossingId) {
      const r = crossingByNetId.get(crossingId);
      return r !== undefined && sim.crossingBusy(r);
    },
    pedestriansOnCrossing(crossingId) {
      const r = crossingByNetId.get(crossingId);
      return r === undefined ? 0 : sim.crossingOccupancy(r);
    },
    shelterPose(stopId) {
      const rec = stops.get(stopId);
      return rec ? rec.pose : null;
    },
    setShadows(on) {
      crowdMeshes.setShadows(on);
    },
    stats() {
      return {
        walkers: sim.ambientAlive,
        target: sim.targetWalkers(),
        agents: sim.highWater,
        capacity: sim.capacity,
        shelters: stopList.length,
        sheltersDrawn: shelterCount,
        jobs: jobs.length,
        graph: graph.stats,
        bake: { ...bake.stats, width: bake.width, height: bake.height, vertices: bake.vertexCount, fps: VAT_FPS },
        sim: { ...sim.stats }
      };
    },
    dispose
  };
}
