import { isVehicleWay } from '../graph.js';
import { roadStyle, carriageWidth } from '../roads.js';

const CELL = 20;
const OBSTACLE_SLOTS = 32;
const EPS = 1e-9;
const PIECE = 2.5;
const CORRIDOR_MARGIN = 0.2;
const MIN_AREA = 6;
const KIOSK_AREA = 60;
const MIN_HEIGHT = 3;
const DEFAULT_HEIGHT = 9.6;
const ROOF_CLEARANCE = 0.25;
const UNDER_CLEARANCE = 0.3;

class SegmentGrid {
  constructor(minX, minZ, maxX, maxZ, cell) {
    this.cell = cell;
    this.minX = minX;
    this.minZ = minZ;
    this.nx = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
    this.nz = Math.max(1, Math.ceil((maxZ - minZ) / cell) + 1);
    this.count = 0;
    this.capacity = 1024;
    this.ax = new Float32Array(this.capacity);
    this.az = new Float32Array(this.capacity);
    this.bx = new Float32Array(this.capacity);
    this.bz = new Float32Array(this.capacity);
    this.lo = new Float32Array(this.capacity);
    this.hi = new Float32Array(this.capacity);
    this.start = new Int32Array(1);
    this.items = new Int32Array(0);
    this.stamp = new Uint32Array(0);
    this.query = 0;
  }

  push(ax, az, bx, bz, lo, hi) {
    if (this.count === this.capacity) {
      this.capacity *= 2;
      for (const key of ['ax', 'az', 'bx', 'bz', 'lo', 'hi']) {
        const next = new Float32Array(this.capacity);
        next.set(this[key]);
        this[key] = next;
      }
    }
    const i = this.count++;
    this.ax[i] = ax;
    this.az[i] = az;
    this.bx[i] = bx;
    this.bz[i] = bz;
    this.lo[i] = lo;
    this.hi[i] = hi;
  }

  cellRange(ax, az, bx, bz, pad, out) {
    const c = this.cell;
    out[0] = Math.max(0, Math.floor((Math.min(ax, bx) - pad - this.minX) / c));
    out[1] = Math.max(0, Math.floor((Math.min(az, bz) - pad - this.minZ) / c));
    out[2] = Math.min(this.nx - 1, Math.floor((Math.max(ax, bx) + pad - this.minX) / c));
    out[3] = Math.min(this.nz - 1, Math.floor((Math.max(az, bz) + pad - this.minZ) / c));
    return out[0] <= out[2] && out[1] <= out[3];
  }

  build() {
    const cells = this.nx * this.nz;
    const counts = new Int32Array(cells + 1);
    const range = [0, 0, 0, 0];
    for (let i = 0; i < this.count; i++) {
      if (!this.cellRange(this.ax[i], this.az[i], this.bx[i], this.bz[i], 0, range)) {
        continue;
      }
      for (let j = range[1]; j <= range[3]; j++) {
        for (let k = range[0]; k <= range[2]; k++) {
          counts[j * this.nx + k + 1]++;
        }
      }
    }
    for (let c = 0; c < cells; c++) {
      counts[c + 1] += counts[c];
    }
    const fill = counts.slice(0, cells);
    const items = new Int32Array(counts[cells]);
    for (let i = 0; i < this.count; i++) {
      if (!this.cellRange(this.ax[i], this.az[i], this.bx[i], this.bz[i], 0, range)) {
        continue;
      }
      for (let j = range[1]; j <= range[3]; j++) {
        for (let k = range[0]; k <= range[2]; k++) {
          items[fill[j * this.nx + k]++] = i;
        }
      }
    }
    this.start = counts;
    this.items = items;
    this.stamp = new Uint32Array(this.count);
    for (const key of ['ax', 'az', 'bx', 'bz', 'lo', 'hi']) {
      this[key] = this[key].slice(0, this.count);
    }
    this.capacity = this.count;
  }

  nextQuery() {
    this.query = (this.query + 1) >>> 0;
    if (this.query === 0) {
      this.stamp.fill(0);
      this.query = 1;
    }
    return this.query;
  }
}

function cityExtent(city) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of city.buildings || []) {
    for (const p of b.rings || []) {
      if (p[0] < box[0]) box[0] = p[0];
      if (p[1] < box[1]) box[1] = p[1];
      if (p[0] > box[2]) box[2] = p[0];
      if (p[1] > box[3]) box[3] = p[1];
    }
  }
  if (!(box[0] < box[2])) {
    return [-1, -1, 1, 1];
  }
  return box;
}

function buildRoadGrid(city, extent, cell) {
  const grid = new SegmentGrid(extent[0], extent[1], extent[2], extent[3], cell);
  let maxHalf = 0;
  for (const way of city.roads || []) {
    if (!isVehicleWay(way)) {
      continue;
    }
    const style = roadStyle(way);
    if (!style) {
      continue;
    }
    const half = carriageWidth(way, style) / 2 + CORRIDOR_MARGIN;
    maxHalf = Math.max(maxHalf, half);
    const pts = way.pts;
    for (let i = 1; i < pts.length; i++) {
      grid.push(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], half, 0);
    }
  }
  grid.build();
  grid.maxHalf = maxHalf;
  return grid;
}

function inCorridor(roads, x, z, range) {
  if (!roads.cellRange(x, z, x, z, roads.maxHalf, range)) {
    return false;
  }
  const q = roads.nextQuery();
  for (let j = range[1]; j <= range[3]; j++) {
    for (let k = range[0]; k <= range[2]; k++) {
      const c = j * roads.nx + k;
      for (let n = roads.start[c]; n < roads.start[c + 1]; n++) {
        const s = roads.items[n];
        if (roads.stamp[s] === q) {
          continue;
        }
        roads.stamp[s] = q;
        const ax = roads.ax[s];
        const az = roads.az[s];
        const dx = roads.bx[s] - ax;
        const dz = roads.bz[s] - az;
        const l2 = dx * dx + dz * dz;
        let t = l2 > EPS ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + dx * t - x;
        const ez = az + dz * t - z;
        const half = roads.lo[s];
        if (ex * ex + ez * ez < half * half) {
          return true;
        }
      }
    }
  }
  return false;
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function touchesRoad(roads, ring, range) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (inCorridor(roads, a[0], a[1], range) || inCorridor(roads, (a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, range)) {
      return true;
    }
  }
  return false;
}

function addRing(grid, roads, ring, lo, hi, range, stats) {
  const n = ring.length;
  if (n < 3) {
    return;
  }
  const closed = ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1];
  const last = closed ? n - 1 : n;
  for (let i = 0; i < last; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) {
      continue;
    }
    const pieces = Math.max(1, Math.ceil(len / PIECE));
    let runStart = -1;
    for (let k = 0; k <= pieces; k++) {
      let keep = false;
      if (k < pieces) {
        const t = (k + 0.5) / pieces;
        keep = !roads || !inCorridor(roads, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, range);
        if (!keep) {
          stats.clipped++;
        }
      }
      if (keep && runStart < 0) {
        runStart = k;
      } else if (!keep && runStart >= 0) {
        const t0 = runStart / pieces;
        const t1 = k / pieces;
        grid.push(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0, a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1, lo, hi);
        runStart = -1;
      }
    }
  }
}

function buildBuildingGrid(city, cell, ground) {
  const extent = cityExtent(city);
  const roads = buildRoadGrid(city, extent, cell);
  const grid = new SegmentGrid(extent[0], extent[1], extent[2], extent[3], cell);
  const range = [0, 0, 0, 0];
  const stats = { clipped: 0, skipped: 0 };
  for (const b of city.buildings || []) {
    const ring = b.rings;
    const area = Array.isArray(ring) && ring.length >= 3 ? Math.abs(ringArea(ring)) : 0;
    if (area < MIN_AREA || (area < KIOSK_AREA && touchesRoad(roads, ring, range))) {
      stats.skipped++;
      continue;
    }
    let base = Infinity;
    if (ground) {
      for (const p of ring) {
        const y = ground(p[0], p[1]);
        if (y === y && y < base) {
          base = y;
        }
      }
    }
    const lo = base === Infinity ? -1e5 : base;
    const hi = base === Infinity ? 1e5 : base + Math.max(MIN_HEIGHT, typeof b.h === 'number' ? b.h : DEFAULT_HEIGHT);
    addRing(grid, roads, ring, lo, hi, range, stats);
    for (const hole of b.holes || []) {
      addRing(grid, roads, hole, lo, hi, range, stats);
    }
  }
  grid.build();
  return { grid, clipped: stats.clipped, skipped: stats.skipped };
}

function axisPush(smin, smax, radius, centre, out) {
  if (smin >= radius || smax <= -radius) {
    return false;
  }
  if (centre > 0) {
    out.depth = radius - smin;
    out.sign = -1;
  } else {
    out.depth = smax + radius;
    out.sign = 1;
  }
  return true;
}

export function makeBox() {
  return { cx: 0, cz: 0, rx: 1, rz: 0, fx: 0, fz: -1, hw: 1, hl: 1 };
}

export function setBox(box, cx, cz, heading, hw, hl) {
  const s = Math.sin(heading);
  const c = Math.cos(heading);
  box.cx = cx;
  box.cz = cz;
  box.fx = s;
  box.fz = -c;
  box.rx = c;
  box.rz = s;
  box.hw = hw;
  box.hl = hl;
  return box;
}

function groundSampler(world) {
  if (world && typeof world.heightAt === 'function') {
    return world.heightAt;
  }
  return null;
}

export function createCollider(world, options = {}) {
  const cell = options.cell || CELL;
  const city = world && world.city ? world.city : { buildings: [], roads: [] };
  const built = buildBuildingGrid(city, cell, groundSampler(world));
  const grid = built.grid;
  const range = [0, 0, 0, 0];
  const axis = { depth: 0, sign: 0 };
  const contact = { x: 0, z: 0, nx: 0, nz: 0, depth: 0, count: 0, kind: '' };
  const obstacleBox = makeBox();
  const obstacles = [];
  for (let i = 0; i < OBSTACLE_SLOTS; i++) {
    obstacles.push({ x: 0, z: 0, heading: 0, length: 0, width: 0, speed: 0 });
  }
  let obstacleCount = 0;

  function resetContact() {
    contact.x = 0;
    contact.z = 0;
    contact.nx = 0;
    contact.nz = 0;
    contact.depth = 0;
    contact.count = 0;
    contact.kind = '';
  }

  function applyPush(box, px, pz, depth) {
    box.cx += px;
    box.cz += pz;
    contact.x += px;
    contact.z += pz;
    if (depth > contact.depth) {
      contact.depth = depth;
    }
    contact.count++;
  }

  function segmentPush(box, ax, az, bx, bz) {
    const dx0 = ax - box.cx;
    const dz0 = az - box.cz;
    const dx1 = bx - box.cx;
    const dz1 = bz - box.cz;
    const u0 = dx0 * box.rx + dz0 * box.rz;
    const w0 = dx0 * box.fx + dz0 * box.fz;
    const u1 = dx1 * box.rx + dz1 * box.rz;
    const w1 = dx1 * box.fx + dz1 * box.fz;
    const hw = box.hw;
    const hl = box.hl;
    if (!axisPush(Math.min(u0, u1), Math.max(u0, u1), hw, (u0 + u1) * 0.5, axis)) {
      return false;
    }
    let best = axis.depth;
    let pu = axis.sign;
    let pw = 0;
    if (!axisPush(Math.min(w0, w1), Math.max(w0, w1), hl, (w0 + w1) * 0.5, axis)) {
      return false;
    }
    if (axis.depth < best) {
      best = axis.depth;
      pu = 0;
      pw = axis.sign;
    }
    let nu = -(w1 - w0);
    let nw = u1 - u0;
    const len = Math.sqrt(nu * nu + nw * nw);
    if (len > EPS) {
      nu /= len;
      nw /= len;
      const s = nu * u0 + nw * w0;
      const radius = hw * Math.abs(nu) + hl * Math.abs(nw);
      const depth = radius - Math.abs(s);
      if (depth <= 0) {
        return false;
      }
      if (depth < best) {
        best = depth;
        const sign = s > 0 ? -1 : 1;
        pu = nu * sign;
        pw = nw * sign;
      }
    }
    applyPush(box, (pu * box.rx + pw * box.fx) * best, (pu * box.rz + pw * box.fz) * best, best);
    return true;
  }

  function finishContact(kind) {
    if (contact.count > 0) {
      const len = Math.sqrt(contact.x * contact.x + contact.z * contact.z);
      contact.nx = len > EPS ? contact.x / len : 0;
      contact.nz = len > EPS ? contact.z / len : 0;
      contact.kind = kind;
    }
    return contact;
  }

  function resolveBuildings(box, bottom, top) {
    resetContact();
    if (grid.count === 0) {
      return contact;
    }
    const yLo = typeof bottom === 'number' && bottom === bottom ? bottom : -1e9;
    const yHi = typeof top === 'number' && top === top ? top : 1e9;
    const reach = Math.sqrt(box.hw * box.hw + box.hl * box.hl) + 0.5;
    if (!grid.cellRange(box.cx - reach, box.cz - reach, box.cx + reach, box.cz + reach, 0, range)) {
      return contact;
    }
    const q = grid.nextQuery();
    for (let j = range[1]; j <= range[3]; j++) {
      for (let k = range[0]; k <= range[2]; k++) {
        const c = j * grid.nx + k;
        for (let n = grid.start[c]; n < grid.start[c + 1]; n++) {
          const e = grid.items[n];
          if (grid.stamp[e] === q) {
            continue;
          }
          grid.stamp[e] = q;
          if (yLo > grid.hi[e] - ROOF_CLEARANCE || yHi < grid.lo[e] + UNDER_CLEARANCE) {
            continue;
          }
          segmentPush(box, grid.ax[e], grid.az[e], grid.bx[e], grid.bz[e]);
        }
      }
    }
    return finishContact('building');
  }

  function boxPush(box, other) {
    let best = Infinity;
    let lx = 0;
    let lz = 0;
    const dx = other.cx - box.cx;
    const dz = other.cz - box.cz;
    for (let a = 0; a < 4; a++) {
      const ax = a === 0 ? box.rx : a === 1 ? box.fx : a === 2 ? other.rx : other.fx;
      const az = a === 0 ? box.rz : a === 1 ? box.fz : a === 2 ? other.rz : other.fz;
      const ra = box.hw * Math.abs(box.rx * ax + box.rz * az) + box.hl * Math.abs(box.fx * ax + box.fz * az);
      const rb = other.hw * Math.abs(other.rx * ax + other.rz * az) + other.hl * Math.abs(other.fx * ax + other.fz * az);
      const d = dx * ax + dz * az;
      const overlap = ra + rb - Math.abs(d);
      if (overlap <= 0) {
        return false;
      }
      if (overlap < best) {
        best = overlap;
        const sign = d > 0 ? -1 : 1;
        lx = ax * sign;
        lz = az * sign;
      }
    }
    applyPush(box, lx * best, lz * best, best);
    return true;
  }

  function gatherObstacles(traffic, x, z, radius) {
    obstacleCount = 0;
    if (!traffic || typeof traffic.obstacles !== 'function') {
      return 0;
    }
    const n = traffic.obstacles(x, z, radius, obstacles);
    obstacleCount = Math.max(0, Math.min(obstacles.length, n | 0));
    return obstacleCount;
  }

  function resolveObstacles(box) {
    resetContact();
    for (let i = 0; i < obstacleCount; i++) {
      const o = obstacles[i];
      if (!(o.length > 0) || !(o.width > 0)) {
        continue;
      }
      setBox(obstacleBox, o.x, o.z, o.heading, o.width * 0.5, o.length * 0.5);
      boxPush(box, obstacleBox);
    }
    return finishContact('vehicle');
  }

  return {
    edgeCount: grid.count,
    clippedPieces: built.clipped,
    skippedBuildings: built.skipped,
    cell,
    resolveBuildings,
    gatherObstacles,
    resolveObstacles,
    obstacleList: obstacles,
    obstacleCount: () => obstacleCount,
    dispose() {
      obstacleCount = 0;
    }
  };
}
