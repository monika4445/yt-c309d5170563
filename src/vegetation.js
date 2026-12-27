import { BufferAttribute, BoxGeometry, CylinderGeometry, Color, IcosahedronGeometry, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cleanRing, dedupePolyline, boundsOf, pointInPolygon, toPoints } from './polygon.js';
import { createRng, hashUnit } from './rng.js';
import { roadStyle, carriageWidth, roadIndex, ROAD_MASK } from './roads.js';
import { isVehicleWay, wayDirection } from './graph.js';

const PARK_TREE_CAP = 30000;
const STREET_TREE_CAP = 6000;
const LAMP_CAP = 12000;
const STREET_TREE_SPACING = 14;
const LAMP_SPACING = 28;
const POOL_LENGTH = 38;
const POOL_SPAN = 18;
const POOL_REACH = 3;
const POOL_RAISE = 0.3;
const END_CLEARANCE = 4;
const LAMP_CLEARANCE = 0.4;
const STREET_TREE_CURB_GAP = 0.4;
const STREET_BUILDING_CLEARANCE = 0.8;
const PARK_ROAD_CLEARANCE = 1;
const PARK_BUILDING_CLEARANCE = 1.5;
const PATH_CLEARANCE = 0.3;
const TRUNK_BASE_RADIUS = 0.04;
const LOD_CELL = 64;
const LOD_STEP = 40;
const BUILDING_CELL = 64;
const MAX_BUILDING_CLEARANCE = 3;
const STOP_SEARCH = 30;
const PROPS_CELL = 1600;
const TREE_DENSITY = {
  wood: 1 / 22,
  forest: 1 / 22,
  park: 1 / 70,
  garden: 1 / 60,
  grass: 1 / 160,
  cemetery: 1 / 90,
  recreation_ground: 1 / 300,
  playground: 1 / 300,
  pitch: 0
};
const LAMP_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
const STREET_TREE_CLASSES = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street']);
const UP = new Vector3(0, 1, 0);
const TINT = new Color();
const SCALE_SCRATCH = new Vector3();
const POSITION_SCRATCH = new Vector3();
const QUAT_SCRATCH = new Quaternion();
const MATRIX_SCRATCH = new Matrix4();
const buildingCache = new WeakMap();
const stopCache = new WeakMap();

function paint(geometry, rgb) {
  const count = geometry.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = rgb[0];
    colors[i * 3 + 1] = rgb[1];
    colors[i * 3 + 2] = rgb[2];
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

function maskUv(geometry, u) {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u, 0.5);
  }
  return geometry;
}

function prepared(geometry, rgb, offsetY) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  if (flat !== geometry) {
    geometry.dispose();
  }
  flat.translate(0, offsetY, 0);
  return paint(flat, rgb);
}

export function buildTreeGeometry() {
  const trunk = prepared(new CylinderGeometry(0.1, 0.14, 0.6, 5, 1, true), [0.33, 0.24, 0.17], 0.3);
  const canopy = prepared(new IcosahedronGeometry(0.5, 0), [0.15, 0.185, 0.085], 0.9);
  return mergeGeometries([trunk, canopy]);
}

export function buildLampGeometry() {
  const pole = maskUv(prepared(new CylinderGeometry(0.06, 0.08, 7.5, 5, 1, true), [0.2, 0.21, 0.22], 3.75), 0.25);
  const arm = new BoxGeometry(1.0, 0.12, 0.2).toNonIndexed();
  arm.translate(0.5, 7.5, 0);
  maskUv(paint(arm, [0.2, 0.21, 0.22]), 0.25);
  const head = new BoxGeometry(0.5, 0.15, 0.35).toNonIndexed();
  head.translate(1.0, 7.42, 0);
  maskUv(paint(head, [0.85, 0.82, 0.7]), 0.75);
  return mergeGeometries([pole, arm, head]);
}

export function buildBusStopGeometry() {
  const pole = prepared(new CylinderGeometry(0.04, 0.04, 2.4, 5, 1, true), [0.55, 0.56, 0.58], 1.2);
  const sign = prepared(new BoxGeometry(0.7, 0.42, 0.04), [0.1, 0.35, 0.75], 2.2);
  return mergeGeometries([pole, sign]);
}

function treeShape(rng) {
  const radius = 2.4 + rng() * 1.6;
  const height = 6 + rng() * 6;
  const value = 0.86 + 0.28 * rng();
  const hue = rng();
  return {
    yaw: rng() * Math.PI * 2,
    sx: radius * 2,
    sy: height / 1.4,
    sz: radius * 2,
    color: [value * (0.95 + 0.1 * hue), value, value * (0.86 + 0.14 * rng())]
  };
}

function trunkRadius(tree) {
  return TRUNK_BASE_RADIUS * tree.sx;
}

function placeTree(tree, terrain, x, z) {
  tree.x = x;
  tree.y = terrain.height(x, z) - 0.2;
  tree.z = z;
  return tree;
}

function buildBuildingIndex(city) {
  const entries = [];
  const cells = new Map();
  for (const building of city.buildings || []) {
    const outer = cleanRing(building.rings);
    if (outer.length < 3) {
      continue;
    }
    const holes = (building.holes || []).map(cleanRing).filter((ring) => ring.length >= 3);
    const b = boundsOf([outer]);
    const id = entries.length;
    entries.push({ outer, holes, ...b });
    const gx0 = Math.floor((b.minX - MAX_BUILDING_CLEARANCE) / BUILDING_CELL);
    const gx1 = Math.floor((b.maxX + MAX_BUILDING_CLEARANCE) / BUILDING_CELL);
    const gz0 = Math.floor((b.minZ - MAX_BUILDING_CLEARANCE) / BUILDING_CELL);
    const gz1 = Math.floor((b.maxZ + MAX_BUILDING_CLEARANCE) / BUILDING_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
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
  return { entries, cells };
}

function buildingIndex(city) {
  let index = buildingCache.get(city);
  if (!index) {
    index = buildBuildingIndex(city);
    buildingCache.set(city, index);
  }
  return index;
}

function ringDistance(ring, x, z) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - a.x - dx * t, z - a.z - dz * t));
  }
  return best;
}

function nearBuilding(index, x, z, clearance) {
  const reach = Math.min(clearance, MAX_BUILDING_CLEARANCE);
  const list = index.cells.get(`${Math.floor(x / BUILDING_CELL)}|${Math.floor(z / BUILDING_CELL)}`);
  if (!list) {
    return false;
  }
  for (const id of list) {
    const e = index.entries[id];
    if (x < e.minX - reach || x > e.maxX + reach || z < e.minZ - reach || z > e.maxZ + reach) {
      continue;
    }
    if (pointInPolygon(e.outer, e.holes, x, z)) {
      return true;
    }
    if (reach > 0 && (ringDistance(e.outer, x, z) < reach || e.holes.some((hole) => ringDistance(hole, x, z) < reach))) {
      return true;
    }
  }
  return false;
}

function blockedSpot(obstacles, x, z, rules, buildingClearance) {
  for (const rule of rules) {
    if (obstacles.roads.hit(x, z, rule.mask, rule.clearance)) {
      return true;
    }
  }
  return nearBuilding(obstacles.buildings, x, z, buildingClearance);
}

function thinEvenly(items, cap, seed) {
  if (items.length <= cap) {
    return items;
  }
  const keys = Float64Array.from(items, (_, i) => hashUnit(i, items.length, seed));
  const order = Array.from(items, (_, i) => i);
  order.sort((a, b) => keys[a] - keys[b]);
  return order.slice(0, cap).sort((a, b) => a - b).map((i) => items[i]);
}

function addParkTrees(city, terrain, obstacles) {
  const items = [];
  for (const area of city.green) {
    const density = TREE_DENSITY[area.kind] || 0;
    const outer = cleanRing(area.rings);
    if (density <= 0 || outer.length < 3) {
      continue;
    }
    const holes = (area.holes || []).map(cleanRing).filter((ring) => ring.length >= 3);
    const b = boundsOf([outer]);
    const spacing = 1 / Math.sqrt(density);
    const rng = createRng(area.id);
    for (let z = b.minZ; z < b.maxZ; z += spacing) {
      for (let x = b.minX; x < b.maxX; x += spacing) {
        const px = x + rng() * spacing;
        const pz = z + rng() * spacing;
        if (rng() > 0.8) {
          continue;
        }
        if (!pointInPolygon(outer, holes, px, pz)) {
          continue;
        }
        const tree = treeShape(rng);
        const trunk = trunkRadius(tree);
        const rules = [
          { mask: ROAD_MASK.carriageway, clearance: trunk + PARK_ROAD_CLEARANCE },
          { mask: ROAD_MASK.foot | ROAD_MASK.rail, clearance: trunk + PATH_CLEARANCE }
        ];
        if (!blockedSpot(obstacles, px, pz, rules, trunk + PARK_BUILDING_CLEARANCE)) {
          items.push(placeTree(tree, terrain, px, pz));
        }
      }
    }
  }
  return items;
}

function sideItems(way, step, rng, emit) {
  const style = roadStyle(way);
  const width = style.surface === 'asphalt' ? carriageWidth(way, style) : style.width;
  const pts = dedupePolyline(toPoints(way.pts));
  if (pts.length < 2) {
    return;
  }
  const cumulative = [0];
  for (let i = 1; i < pts.length; i++) {
    cumulative.push(cumulative[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  const total = cumulative[cumulative.length - 1];
  const verge = width * 0.5 + Math.max(0.6, style.sidewalk * 0.5);
  let seg = 0;
  for (let s = step * 0.5; s <= total - END_CLEARANCE; s += step) {
    if (s < END_CLEARANCE) {
      continue;
    }
    while (seg < pts.length - 2 && cumulative[seg + 1] < s) {
      seg++;
    }
    const a = pts[seg];
    const b = pts[seg + 1];
    const len = cumulative[seg + 1] - cumulative[seg];
    const t = (s - cumulative[seg]) / len;
    const side = rng() < 0.5 ? 1 : -1;
    const nx = (-(b.z - a.z) / len) * side;
    const nz = ((b.x - a.x) / len) * side;
    emit({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }, nx, nz, verge, width * 0.5, rng);
  }
}

function addStreetTrees(city, terrain, obstacles) {
  const items = [];
  for (const way of city.roads) {
    if (!STREET_TREE_CLASSES.has(way.cls)) {
      continue;
    }
    sideItems(way, STREET_TREE_SPACING, createRng(way.id + 7), (p, nx, nz, verge, half, r) => {
      if (r() >= 0.7) {
        return;
      }
      const tree = treeShape(r);
      const trunk = trunkRadius(tree);
      const offset = Math.max(verge, half + trunk + STREET_TREE_CURB_GAP);
      const x = p.x + nx * offset;
      const z = p.z + nz * offset;
      const rules = [
        { mask: ROAD_MASK.carriageway, clearance: trunk + STREET_TREE_CURB_GAP * 0.5 },
        { mask: ROAD_MASK.rail, clearance: trunk + PATH_CLEARANCE }
      ];
      if (!blockedSpot(obstacles, x, z, rules, trunk + STREET_BUILDING_CLEARANCE)) {
        items.push(placeTree(tree, terrain, x, z));
      }
    });
  }
  return items;
}

function addLamps(city, terrain, obstacles) {
  const items = [];
  const rules = [
    { mask: ROAD_MASK.carriageway, clearance: LAMP_CLEARANCE },
    { mask: ROAD_MASK.rail, clearance: LAMP_CLEARANCE }
  ];
  for (const way of city.roads) {
    if (!LAMP_CLASSES.has(way.cls)) {
      continue;
    }
    sideItems(way, LAMP_SPACING, createRng(way.id + 3), (p, nx, nz, verge) => {
      const x = p.x + nx * verge;
      const z = p.z + nz * verge;
      if (!blockedSpot(obstacles, x, z, rules, LAMP_CLEARANCE)) {
        items.push({ x, y: terrain.height(x, z), z, yaw: Math.PI - Math.atan2(nz, nx), sx: 1, sy: 1, sz: 1, color: null });
      }
    });
  }
  return items;
}

function servesBuses(city, owner) {
  const way = city.roads[owner];
  return Boolean(way) && way.cls !== 'service' && isVehicleWay(way);
}

export function snapStop(city, x, z) {
  const index = roadIndex(city);
  const hit = index.nearest(x, z, ROAD_MASK.carriageway, STOP_SEARCH, (owner) => servesBuses(city, owner))
    || index.nearest(x, z, ROAD_MASK.carriageway, STOP_SEARCH);
  if (!hit) {
    return { x, z, yaw: 0, heading: 0, side: 0, roadX: x, roadZ: z, wayId: null, snapped: false };
  }
  const way = city.roads[hit.owner];
  const buildings = buildingIndex(city);
  const lateral = (x - hit.x) * hit.nx + (z - hit.z) * hit.nz;
  const direction = wayDirection(way);
  const preferred = Math.abs(lateral) > 0.3 ? Math.sign(lateral) : direction === -1 ? -1 : 1;
  const offsets = [hit.half + Math.max(0.6, roadStyle(way).sidewalk * 0.5), hit.half + 0.6];
  const spots = [preferred, -preferred].flatMap((side) => offsets.map((distance) => ({ side, distance })));
  const isFree = ({ side, distance }) => {
    const cx = hit.x + hit.nx * side * distance;
    const cz = hit.z + hit.nz * side * distance;
    return !index.hit(cx, cz, ROAD_MASK.carriageway, 0.3) && !nearBuilding(buildings, cx, cz, 0.3);
  };
  const { side, distance } = spots.find(isFree) || spots[0];
  const ox = hit.nx * side;
  const oz = hit.nz * side;
  const travel = direction !== 0 ? direction : side;
  const tx = hit.nz * travel;
  const tz = -hit.nx * travel;
  return {
    x: hit.x + ox * distance,
    z: hit.z + oz * distance,
    yaw: Math.PI - Math.atan2(oz, ox),
    heading: Math.atan2(tx, -tz),
    side,
    roadX: hit.x,
    roadZ: hit.z,
    wayId: way.id,
    snapped: true
  };
}

export function busStopPoses(city) {
  let poses = stopCache.get(city);
  if (!poses) {
    poses = city.busStops.map((stop) => ({ id: stop.id, name: stop.name, ...snapStop(city, stop.x, stop.z) }));
    stopCache.set(city, poses);
  }
  return poses;
}

function busStopItems(city, terrain) {
  return busStopPoses(city).map((pose) => ({
    x: pose.x,
    y: terrain.height(pose.x, pose.z),
    z: pose.z,
    yaw: pose.yaw,
    sx: 1,
    sy: 1,
    sz: 1,
    color: null
  }));
}

function propsLayer(bucket, registry) {
  const city = registry.layers && registry.layers.city;
  if (!city || typeof registry.defineLayer !== 'function') {
    return { name: 'city', originX: bucket.originX, originZ: bucket.originZ, size: bucket.chunkSize };
  }
  const config = registry.defineLayer('props', { originX: city.originX, originZ: city.originZ, size: PROPS_CELL, limit: city.limit + PROPS_CELL * 0.5 });
  return { name: 'props', ...config };
}

function groupByCell(layer, items) {
  const groups = new Map();
  for (const item of items) {
    const cx = Math.floor((item.x - layer.originX) / layer.size);
    const cz = Math.floor((item.z - layer.originZ) / layer.size);
    const key = `${cx}|${cz}`;
    let group = groups.get(key);
    if (!group) {
      group = { cx, cz, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return groups.values();
}

function fillInstances(mesh, items) {
  items.forEach((item, i) => {
    POSITION_SCRATCH.set(item.x, item.y, item.z);
    QUAT_SCRATCH.setFromAxisAngle(UP, item.yaw);
    SCALE_SCRATCH.set(item.sx, item.sy, item.sz);
    MATRIX_SCRATCH.compose(POSITION_SCRATCH, QUAT_SCRATCH, SCALE_SCRATCH);
    mesh.setMatrixAt(i, MATRIX_SCRATCH);
    if (item.color) {
      TINT.setRGB(item.color[0], item.color[1], item.color[2]);
      mesh.setColorAt(i, TINT);
    }
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }
}

function flushInstances(layer, registry, geometry, material, items, castShadow) {
  let instances = 0;
  for (const group of groupByCell(layer, items)) {
    const mesh = new InstancedMesh(geometry, material, group.items.length);
    fillInstances(mesh, group.items);
    mesh.computeBoundingSphere();
    mesh.castShadow = castShadow;
    mesh.receiveShadow = false;
    registry.add(layer.name, group.cx, group.cz, mesh);
    instances += group.items.length;
  }
  return instances;
}

class TreeLod {
  constructor(items, geometry, material, lod) {
    this.lod = lod;
    this.reach = lod.radius.value + LOD_STEP + 8;
    const count = items.length;
    this.x = new Float32Array(count);
    this.z = new Float32Array(count);
    this.matrices = new Float32Array(count * 16);
    this.colors = new Float32Array(count * 3);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    items.forEach((item, i) => {
      this.x[i] = item.x;
      this.z[i] = item.z;
      POSITION_SCRATCH.set(item.x, item.y, item.z);
      QUAT_SCRATCH.setFromAxisAngle(UP, item.yaw);
      SCALE_SCRATCH.set(item.sx, item.sy, item.sz);
      MATRIX_SCRATCH.compose(POSITION_SCRATCH, QUAT_SCRATCH, SCALE_SCRATCH).toArray(this.matrices, i * 16);
      this.colors.set(item.color, i * 3);
      minX = Math.min(minX, item.x);
      minZ = Math.min(minZ, item.z);
      maxX = Math.max(maxX, item.x);
      maxZ = Math.max(maxZ, item.z);
    });
    this.originX = count ? minX : 0;
    this.originZ = count ? minZ : 0;
    this.cols = count ? Math.floor((maxX - minX) / LOD_CELL) + 1 : 1;
    this.rows = count ? Math.floor((maxZ - minZ) / LOD_CELL) + 1 : 1;
    const cellOf = (i) => Math.floor((this.z[i] - this.originZ) / LOD_CELL) * this.cols + Math.floor((this.x[i] - this.originX) / LOD_CELL);
    this.start = new Int32Array(this.cols * this.rows + 1);
    for (let i = 0; i < count; i++) {
      this.start[cellOf(i) + 1]++;
    }
    for (let c = 0; c < this.cols * this.rows; c++) {
      this.start[c + 1] += this.start[c];
    }
    const fill = this.start.slice(0, this.cols * this.rows);
    this.order = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      this.order[fill[cellOf(i)]++] = i;
    }
    const span = Math.ceil(this.reach / LOD_CELL);
    let capacity = 1;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        let n = 0;
        for (let rr = Math.max(0, r - span); rr <= Math.min(this.rows - 1, r + span); rr++) {
          n += this.start[rr * this.cols + Math.min(this.cols - 1, c + span) + 1] - this.start[rr * this.cols + Math.max(0, c - span)];
        }
        capacity = Math.max(capacity, n);
      }
    }
    this.mesh = new InstancedMesh(geometry, material, capacity);
    this.mesh.setColorAt(0, TINT.setRGB(1, 1, 1));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.matrixAutoUpdate = false;
    this.capacity = capacity;
    this.lastX = Infinity;
    this.lastZ = Infinity;
  }

  update(position) {
    this.lod.center.value.copy(position);
    const dx = position.x - this.lastX;
    const dz = position.z - this.lastZ;
    if (dx * dx + dz * dz < LOD_STEP * LOD_STEP) {
      return;
    }
    this.lastX = position.x;
    this.lastZ = position.z;
    const reach2 = this.reach * this.reach;
    const c0 = Math.max(0, Math.floor((position.x - this.reach - this.originX) / LOD_CELL));
    const c1 = Math.min(this.cols - 1, Math.floor((position.x + this.reach - this.originX) / LOD_CELL));
    const r0 = Math.max(0, Math.floor((position.z - this.reach - this.originZ) / LOD_CELL));
    const r1 = Math.min(this.rows - 1, Math.floor((position.z + this.reach - this.originZ) / LOD_CELL));
    const matrices = this.mesh.instanceMatrix.array;
    const colors = this.mesh.instanceColor.array;
    let n = 0;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = r * this.cols + c;
        for (let k = this.start[cell]; k < this.start[cell + 1] && n < this.capacity; k++) {
          const i = this.order[k];
          const ex = this.x[i] - position.x;
          const ez = this.z[i] - position.z;
          if (ex * ex + ez * ez > reach2) {
            continue;
          }
          for (let m = 0; m < 16; m++) {
            matrices[n * 16 + m] = this.matrices[i * 16 + m];
          }
          colors[n * 3] = this.colors[i * 3];
          colors[n * 3 + 1] = this.colors[i * 3 + 1];
          colors[n * 3 + 2] = this.colors[i * 3 + 2];
          n++;
        }
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }
}

function widenLampPools(geometry) {
  if (!geometry || geometry.userData.widened) {
    return;
  }
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  geometry.translate(-(box.min.x + box.max.x) / 2, 0, -(box.min.z + box.max.z) / 2);
  geometry.scale(POOL_SPAN / (box.max.x - box.min.x), 1, POOL_LENGTH / (box.max.z - box.min.z));
  geometry.translate(POOL_REACH, POOL_RAISE, 0);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.widened = true;
}

export function addVegetation(city, terrain, bucket, registry, materials) {
  widenLampPools(materials.lampPoolGeometry);
  const obstacles = { roads: roadIndex(city), buildings: buildingIndex(city) };
  const parks = thinEvenly(addParkTrees(city, terrain, obstacles), PARK_TREE_CAP, 11);
  const streets = thinEvenly(addStreetTrees(city, terrain, obstacles), STREET_TREE_CAP, 13);
  const lamps = thinEvenly(addLamps(city, terrain, obstacles), LAMP_CAP, 17);
  const layer = propsLayer(bucket, registry);
  const allTrees = parks.concat(streets);
  const trees = flushInstances(layer, registry, materials.treeFarGeometry, materials.foliageFar, allTrees, false);
  const treeLod = new TreeLod(allTrees, materials.treeGeometry, materials.foliage, materials.treeLod);
  const lampCount = flushInstances(layer, registry, materials.lampGeometry, materials.lamp, lamps, false);
  const stopCount = flushInstances(layer, registry, materials.busStopGeometry, materials.busStop, busStopItems(city, terrain), false);
  return { trees, lamps: lampCount, busStops: stopCount, nearTreeCapacity: treeLod.capacity, treeLod };
}
