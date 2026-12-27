import { resamplePolyline, toPoints, dedupePolyline } from './polygon.js';
import { emitStrip, emitWall, emitFace, emitSkirt, isClosedPolyline } from './strips.js';
import { wayDirection, directionalLanes } from './graph.js';

const SUBDIVIDE = 8;
const DASH_PERIOD = 9;
const DASH_ON = 3;
const RAIL_GAUGE = 0.795;
const RAIL_HALF = 0.035;
const BALLAST_HALF = 2;
const SIDEWALK_LIFT = 0.15;
const MARKING_LIFT = 0.15;
const ASPHALT_LIFT = 0.06;
const PAVED_LIFT = 0.15;
const BALLAST_LIFT = 0.15;
const CLIP_SAMPLE = 3;
const CLIP_BISECT = 7;
const CLIP_MIN_PIECE = 0.05;
const GATHER_RUN = 6;
const INDEX_CELL = 24;
const INDEX_REACH = 2.5;
const CELL_BIAS = 32768;
const CELL_SPAN = 65536;
const ROUND_START = 1;
const ROUND_END = 2;
const HIDDEN_DEPTH = 0.5;
const DECK_DEPTH = 0.8;
const PARAPET_WIDTH = 0.3;
const PARAPET_HEIGHT = 1;
const PIER_SPACING = 32;
const PIER_MIN_HEIGHT = 3;
const PIER_HALF_ALONG = 0.7;
const PIER_MIN_HALF = 0.6;
const PIER_WIDTH_SHARE = 0.6;
const PIER_FOOTING = 1;
const SKIRT_GAP = 0.25;
const SKIRT_DEPTH = 0.3;

export const ROAD_MASK = { carriageway: 1, asphalt: 2, foot: 4, rail: 8 };

const ROAD_STYLE = {
  motorway: { width: 14, sidewalk: 0, surface: 'asphalt' },
  trunk: { width: 12, sidewalk: 2.6, surface: 'asphalt' },
  primary: { width: 11, sidewalk: 3, surface: 'asphalt' },
  secondary: { width: 9, sidewalk: 2.6, surface: 'asphalt' },
  tertiary: { width: 8, sidewalk: 2.2, surface: 'asphalt' },
  residential: { width: 6.5, sidewalk: 1.8, surface: 'asphalt' },
  unclassified: { width: 6, sidewalk: 0, surface: 'asphalt' },
  living_street: { width: 5, sidewalk: 1.5, surface: 'concrete' },
  service: { width: 4.5, sidewalk: 0, surface: 'asphalt' },
  pedestrian: { width: 6, sidewalk: 0, surface: 'concrete' },
  track: { width: 3, sidewalk: 0, surface: 'gravel' },
  path: { width: 1.6, sidewalk: 0, surface: 'gravel' },
  footway: { width: 2.2, sidewalk: 0, surface: 'concrete' },
  steps: { width: 2, sidewalk: 0, surface: 'concrete' }
};

const LINK_STYLE = { width: 6, sidewalk: 0, surface: 'asphalt' };
const EDGE_LINE_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary']);
export const RAIL_CLASSES = new Set(['rail', 'light_rail', 'tram']);
const indexCache = new WeakMap();

export function roadStyle(way) {
  if (ROAD_STYLE[way.cls]) {
    return ROAD_STYLE[way.cls];
  }
  if (typeof way.cls === 'string' && way.cls.endsWith('_link')) {
    return LINK_STYLE;
  }
  return null;
}

export function polylineOf(way, step) {
  return dedupePolyline(resamplePolyline(toPoints(way.pts), step));
}

export function carriageWidth(way, style) {
  if (typeof way.lanes === 'number' && way.lanes > 0) {
    return Math.min(24, Math.max(3.5, way.lanes * 3.3));
  }
  return style.width;
}

export function wayFootprint(way) {
  const style = roadStyle(way);
  if (!style) {
    return null;
  }
  const vehicle = style.surface === 'asphalt';
  return {
    half: (vehicle ? carriageWidth(way, style) : style.width) * 0.5,
    sidewalk: style.sidewalk,
    lift: vehicle ? ASPHALT_LIFT : PAVED_LIFT,
    sidewalkLift: SIDEWALK_LIFT,
    vehicle: vehicle || way.cls === 'living_street'
  };
}

export function railFootprint(way) {
  if (!RAIL_CLASSES.has(way.cls)) {
    return null;
  }
  return { half: BALLAST_HALF, sidewalk: 0, lift: BALLAST_LIFT, sidewalkLift: BALLAST_LIFT, vehicle: false };
}

function laneCount(way, width) {
  if (typeof way.lanes === 'number' && way.lanes > 0) {
    return way.lanes;
  }
  const split = directionalLanes(way);
  if (split.total !== null) {
    return split.total;
  }
  return width >= 9 ? 2 : 1;
}

class WayIndex {
  constructor() {
    this.ax = [];
    this.az = [];
    this.ux = [];
    this.uz = [];
    this.len = [];
    this.half = [];
    this.mask = [];
    this.owner = [];
    this.caps = [];
    this.cells = new Map();
    this.stamp = 0;
    this.marks = new Uint32Array(0);
  }

  cell(gx, gz) {
    return this.cells.get((gx + CELL_BIAS) * CELL_SPAN + (gz + CELL_BIAS));
  }

  add(pts, half, mask, owner) {
    const closed = isClosedPolyline(pts);
    const last = pts.length - 1;
    for (let i = 1; i <= last; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-6) {
        continue;
      }
      const id = this.ax.length;
      this.ax.push(a.x);
      this.az.push(a.z);
      this.ux.push(dx / len);
      this.uz.push(dz / len);
      this.len.push(len);
      this.half.push(half);
      this.mask.push(mask);
      this.owner.push(owner);
      this.caps.push((i > 1 || closed ? ROUND_START : 0) | (i < last || closed ? ROUND_END : 0));
      const reach = half + INDEX_REACH;
      const gx0 = Math.floor((Math.min(a.x, b.x) - reach) / INDEX_CELL);
      const gx1 = Math.floor((Math.max(a.x, b.x) + reach) / INDEX_CELL);
      const gz0 = Math.floor((Math.min(a.z, b.z) - reach) / INDEX_CELL);
      const gz1 = Math.floor((Math.max(a.z, b.z) + reach) / INDEX_CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = (gx + CELL_BIAS) * CELL_SPAN + (gz + CELL_BIAS);
          const list = this.cells.get(key);
          if (list) {
            list.push(id);
          } else {
            this.cells.set(key, [id]);
          }
        }
      }
    }
  }

  axisDistance(id, x, z) {
    const px = x - this.ax[id];
    const pz = z - this.az[id];
    const along = px * this.ux[id] + pz * this.uz[id];
    if (along < 0) {
      return this.caps[id] & ROUND_START ? Math.hypot(px, pz) : Infinity;
    }
    const len = this.len[id];
    if (along > len) {
      return this.caps[id] & ROUND_END ? Math.hypot(px - this.ux[id] * len, pz - this.uz[id] * len) : Infinity;
    }
    return Math.abs(px * this.uz[id] - pz * this.ux[id]);
  }

  hit(x, z, mask, clearance = 0, exclude = -1) {
    const list = this.cell(Math.floor(x / INDEX_CELL), Math.floor(z / INDEX_CELL));
    if (!list) {
      return false;
    }
    const extra = Math.min(clearance, INDEX_REACH);
    for (let n = 0; n < list.length; n++) {
      const id = list[n];
      if ((this.mask[id] & mask) === 0 || this.owner[id] === exclude) {
        continue;
      }
      if (this.axisDistance(id, x, z) < this.half[id] + extra) {
        return true;
      }
    }
    return false;
  }

  gather(minX, maxX, minZ, maxZ, mask, exclude, out) {
    out.length = 0;
    if (this.marks.length < this.ax.length) {
      this.marks = new Uint32Array(this.ax.length * 2);
    }
    this.stamp++;
    const gx0 = Math.floor(minX / INDEX_CELL);
    const gx1 = Math.floor(maxX / INDEX_CELL);
    const gz0 = Math.floor(minZ / INDEX_CELL);
    const gz1 = Math.floor(maxZ / INDEX_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = this.cell(gx, gz);
        if (!list) {
          continue;
        }
        for (let n = 0; n < list.length; n++) {
          const id = list[n];
          if (this.marks[id] === this.stamp || (this.mask[id] & mask) === 0 || this.owner[id] === exclude) {
            continue;
          }
          this.marks[id] = this.stamp;
          const half = this.half[id];
          const bx = this.ax[id] + this.ux[id] * this.len[id];
          const bz = this.az[id] + this.uz[id] * this.len[id];
          if (Math.min(this.ax[id], bx) - half > maxX || Math.max(this.ax[id], bx) + half < minX || Math.min(this.az[id], bz) - half > maxZ || Math.max(this.az[id], bz) + half < minZ) {
            continue;
          }
          out.push(id);
        }
      }
    }
    return out;
  }

  hitAmong(ids, x, z) {
    for (let n = 0; n < ids.length; n++) {
      const id = ids[n];
      const px = x - this.ax[id];
      const pz = z - this.az[id];
      const half = this.half[id];
      const along = px * this.ux[id] + pz * this.uz[id];
      if (along >= 0 && along <= this.len[id]) {
        if (Math.abs(px * this.uz[id] - pz * this.ux[id]) < half) {
          return true;
        }
      } else if (this.axisDistance(id, x, z) < half) {
        return true;
      }
    }
    return false;
  }

  pointSegmentDistance(id, x, z) {
    const px = x - this.ax[id];
    const pz = z - this.az[id];
    const along = Math.min(this.len[id], Math.max(0, px * this.ux[id] + pz * this.uz[id]));
    return Math.hypot(px - this.ux[id] * along, pz - this.uz[id] * along);
  }

  near(id, a, b, reach) {
    const r = this.half[id] + reach;
    const ax = this.ax[id];
    const az = this.az[id];
    const bx = ax + this.ux[id] * this.len[id];
    const bz = az + this.uz[id] * this.len[id];
    if (Math.min(ax, bx) - r > Math.max(a.x, b.x) || Math.max(ax, bx) + r < Math.min(a.x, b.x) || Math.min(az, bz) - r > Math.max(a.z, b.z) || Math.max(az, bz) + r < Math.min(a.z, b.z)) {
      return false;
    }
    if (this.pointSegmentDistance(id, a.x, a.z) < r || this.pointSegmentDistance(id, b.x, b.z) < r) {
      return true;
    }
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    for (const [x, z] of [[ax, az], [bx, bz]]) {
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len2)) : 0;
      if (Math.hypot(x - a.x - dx * t, z - a.z - dz * t) < r) {
        return true;
      }
    }
    const ex = ax - a.x;
    const ez = az - a.z;
    const ux = bx - ax;
    const uz = bz - az;
    const denom = dx * uz - dz * ux;
    if (Math.abs(denom) < 1e-12) {
      return false;
    }
    const t = (ex * uz - ez * ux) / denom;
    const u = (ex * dz - ez * dx) / denom;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  }

  nearest(x, z, mask, maxDistance, accept) {
    const gx0 = Math.floor((x - maxDistance) / INDEX_CELL);
    const gx1 = Math.floor((x + maxDistance) / INDEX_CELL);
    const gz0 = Math.floor((z - maxDistance) / INDEX_CELL);
    const gz1 = Math.floor((z + maxDistance) / INDEX_CELL);
    let best = null;
    let bestDistance = maxDistance;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = this.cell(gx, gz);
        if (!list) {
          continue;
        }
        for (const id of list) {
          if ((this.mask[id] & mask) === 0 || (accept && !accept(this.owner[id]))) {
            continue;
          }
          const px = x - this.ax[id];
          const pz = z - this.az[id];
          const along = Math.min(this.len[id], Math.max(0, px * this.ux[id] + pz * this.uz[id]));
          const fx = this.ax[id] + this.ux[id] * along;
          const fz = this.az[id] + this.uz[id] * along;
          const distance = Math.hypot(x - fx, z - fz);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = { owner: this.owner[id], x: fx, z: fz, nx: -this.uz[id], nz: this.ux[id], half: this.half[id], distance };
          }
        }
      }
    }
    return best;
  }
}

function buildRoadIndex(city) {
  const index = new WayIndex();
  city.roads.forEach((way, owner) => {
    const style = roadStyle(way);
    if (!style || !Array.isArray(way.pts)) {
      return;
    }
    const pts = dedupePolyline(toPoints(way.pts));
    if (pts.length < 2) {
      return;
    }
    if (style.surface === 'asphalt') {
      index.add(pts, carriageWidth(way, style) * 0.5, ROAD_MASK.carriageway | ROAD_MASK.asphalt, owner);
    } else if (way.cls === 'living_street') {
      index.add(pts, style.width * 0.5, ROAD_MASK.carriageway, owner);
    } else {
      index.add(pts, style.width * 0.5, ROAD_MASK.foot, owner);
    }
  });
  (city.rails || []).forEach((way, n) => {
    if (!RAIL_CLASSES.has(way.cls) || !Array.isArray(way.pts)) {
      return;
    }
    const pts = dedupePolyline(toPoints(way.pts));
    if (pts.length >= 2) {
      index.add(pts, BALLAST_HALF, ROAD_MASK.rail, city.roads.length + n);
    }
  });
  return index;
}

export function roadIndex(city) {
  let index = indexCache.get(city.roads);
  if (!index) {
    index = buildRoadIndex(city);
    indexCache.set(city.roads, index);
  }
  return index;
}

function segmentCandidates(index, pts, mask, owner, reach, accept) {
  const lists = [];
  let found = false;
  for (let first = 0; first < pts.length - 1; first += GATHER_RUN) {
    const last = Math.min(pts.length - 1, first + GATHER_RUN);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = first; i <= last; i++) {
      minX = Math.min(minX, pts[i].x);
      maxX = Math.max(maxX, pts[i].x);
      minZ = Math.min(minZ, pts[i].z);
      maxZ = Math.max(maxZ, pts[i].z);
    }
    const gathered = index.gather(minX - reach, maxX + reach, minZ - reach, maxZ + reach, mask, owner, []);
    const ids = accept ? gathered.filter((id) => accept(index.owner[id])) : gathered;
    for (let i = first; i < last; i++) {
      const list = ids.length === 0 ? ids : ids.filter((id) => index.near(id, pts[i], pts[i + 1], reach));
      found = found || list.length > 0;
      lists.push(list);
    }
  }
  return found ? lists : null;
}

function wayClip(index, owner, mask, reach, pts, accept) {
  const near = segmentCandidates(index, pts, mask, owner, reach, accept);
  return near ? { index, near } : null;
}

function bandBlocked(index, ids, offsets, x, z, nx, nz) {
  for (let n = 0; n < offsets.length; n++) {
    if (index.hitAmong(ids, x + nx * offsets[n], z + nz * offsets[n])) {
      return true;
    }
  }
  return false;
}

function dashStations(a, b, period, cuts) {
  if (period <= 0 || b.s <= a.s) {
    return;
  }
  for (let k = Math.ceil(a.s / period); k * period < b.s; k++) {
    for (const station of [k * period, k * period + DASH_ON]) {
      if (station > a.s && station < b.s) {
        cuts.push((station - a.s) / (b.s - a.s));
      }
    }
  }
}

function splitBands(pts, clip, bands, period = 0) {
  if (!clip && period <= 0) {
    return { pts, filters: bands.map(() => null) };
  }
  const out = [pts[0]];
  const keeps = bands.map(() => []);
  const cuts = [];
  const previous = new Array(bands.length);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      out.push(b);
      keeps.forEach((keep) => keep.push(0));
      continue;
    }
    const ids = clip ? clip.near[i] : [];
    const nx = -dz / len;
    const nz = dx / len;
    const blockedAt = (band, t) => bandBlocked(clip.index, ids, bands[band], a.x + dx * t, a.z + dz * t, nx, nz);
    cuts.length = 0;
    dashStations(a, b, period, cuts);
    if (ids.length > 0) {
      const steps = Math.max(1, Math.ceil(len / CLIP_SAMPLE));
      for (let band = 0; band < bands.length; band++) {
        previous[band] = blockedAt(band, 0);
      }
      for (let j = 1; j <= steps; j++) {
        const t = j / steps;
        for (let band = 0; band < bands.length; band++) {
          const state = blockedAt(band, t);
          if (state !== previous[band]) {
            let lo = (j - 1) / steps;
            let hi = t;
            for (let n = 0; n < CLIP_BISECT; n++) {
              const mid = (lo + hi) * 0.5;
              if (blockedAt(band, mid) === previous[band]) {
                lo = mid;
              } else {
                hi = mid;
              }
            }
            cuts.push((lo + hi) * 0.5);
            previous[band] = state;
          }
        }
      }
    }
    cuts.sort((p, q) => p - q);
    cuts.push(1);
    let start = 0;
    for (const t of cuts) {
      if (t < 1 && ((t - start) * len < CLIP_MIN_PIECE || (1 - t) * len < CLIP_MIN_PIECE)) {
        continue;
      }
      const mid = (start + t) * 0.5;
      const dash = period <= 0 || (a.s + (b.s - a.s) * mid) % period < DASH_ON;
      out.push(t < 1 ? { x: a.x + dx * t, z: a.z + dz * t, s: a.s + (b.s - a.s) * t } : b);
      for (let band = 0; band < bands.length; band++) {
        keeps[band].push(dash && !(ids.length > 0 && blockedAt(band, mid)) ? 1 : 0);
      }
      start = t;
    }
  }
  const unchanged = out.length === pts.length;
  return {
    pts: unchanged ? pts : out,
    filters: keeps.map((keep) => (unchanged && keep.every((flag) => flag === 1) ? null : (k) => keep[k] === 1))
  };
}

function exposure(pts, drape) {
  if (!drape || drape.bridge) {
    return null;
  }
  let open = null;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    if (drape.centre(p.s) < drape.ground(p.x, p.z) - HIDDEN_DEPTH) {
      if (!open) {
        open = new Uint8Array(pts.length).fill(1);
      }
      open[k] = 0;
    }
  }
  return open;
}

function combine(open, filter) {
  if (!open) {
    return filter || null;
  }
  return (k) => open[k] === 1 && open[k + 1] === 1 && (!filter || filter(k));
}

function addSidewalks(bucket, terrain, pts, width, sidewalk, near, drape) {
  const half = width * 0.5;
  const walk = { surface: terrain, drape, lift: SIDEWALK_LIFT, tile: 3 };
  const sides = [1, -1];
  const split = splitBands(pts, near, sides.map((side) => [side * (half + 0.05), side * (half + sidewalk * 0.5), side * (half + sidewalk - 0.05)]));
  const open = exposure(split.pts, drape);
  sides.forEach((side, n) => {
    const a = side > 0 ? half : -half - sidewalk;
    const b = side > 0 ? half + sidewalk : -half;
    const filter = combine(open, split.filters[n]);
    emitStrip(bucket, 'concrete', split.pts, a, b, { ...walk, filter });
    emitWall(bucket, 'concrete', split.pts, side * half, 0, SIDEWALK_LIFT, -side, terrain, filter, drape);
  });
}

function addCarriageway(bucket, terrain, way, owner, pts, width, style, index, near, drape, accept) {
  const material = style.surface;
  const strip = { surface: terrain, drape, lift: style.surface === 'asphalt' ? ASPHALT_LIFT : PAVED_LIFT, tile: 4 };
  const half = width * 0.5;
  if (style.surface === 'asphalt') {
    emitStrip(bucket, material, pts, -half, half, { ...strip, filter: combine(exposure(pts, drape), null) });
  } else {
    const mask = way.cls === 'living_street' ? ROAD_MASK.asphalt : ROAD_MASK.carriageway;
    const edge = Math.max(0, half - 0.05);
    const split = splitBands(pts, wayClip(index, owner, mask, half + 0.1, pts, accept), [[-edge, 0, edge]]);
    emitStrip(bucket, material, split.pts, -half, half, { ...strip, filter: combine(exposure(split.pts, drape), split.filters[0]) });
  }
  if (style.sidewalk > 0) {
    addSidewalks(bucket, terrain, pts, width, style.sidewalk, near, drape);
  }
}

function emitLines(bucket, material, pts, near, lines, options, period = 0) {
  if (lines.length === 0) {
    return;
  }
  const split = splitBands(pts, near, lines.map(([a, b]) => [(a + b) * 0.5]), period);
  const open = exposure(split.pts, options.drape);
  lines.forEach(([a, b], n) => emitStrip(bucket, material, split.pts, a, b, { ...options, filter: combine(open, split.filters[n]) }));
}

function addMarkings(bucket, terrain, way, pts, width, near, drape) {
  const lanes = laneCount(way, width);
  const half = width * 0.5;
  const line = { surface: terrain, drape, lift: MARKING_LIFT, tile: 4 };
  const white = [];
  const yellow = [];
  const dashes = [];
  if (EDGE_LINE_CLASSES.has(way.cls)) {
    white.push([half - 0.5, half - 0.35], [-half + 0.35, -half + 0.5]);
  }
  if (lanes >= 2) {
    const laneWidth = width / lanes;
    let backward = 0;
    if (wayDirection(way) === 0) {
      const split = directionalLanes(way);
      backward = split.total === null ? Math.max(1, Math.floor(lanes / 2)) : split.backward;
      const centre = -half + backward * laneWidth;
      yellow.push([centre + 0.1, centre + 0.25], [centre - 0.25, centre - 0.1]);
    }
    for (let k = 1; k < lanes; k++) {
      if (k !== backward) {
        const offset = -half + k * laneWidth;
        dashes.push([offset - 0.08, offset + 0.08]);
      }
    }
  }
  emitLines(bucket, 'markingsWhite', pts, near, white, line);
  emitLines(bucket, 'markingsYellow', pts, near, yellow, line);
  emitLines(bucket, 'markingsWhite', pts, near, dashes, line, DASH_PERIOD);
}

function addDeck(bucket, pts, edge, lift, drape) {
  const outer = edge + PARAPET_WIDTH;
  const deck = (p, x, z) => drape.height(p.s, x, z);
  emitStrip(bucket, 'concrete', pts, -outer, outer, { drape, lift: -DECK_DEPTH, tile: 4, facing: -1 });
  for (const side of [1, -1]) {
    emitFace(bucket, 'concrete', pts, side * outer, side, (p, x, z) => deck(p, x, z) - DECK_DEPTH, (p, x, z) => deck(p, x, z) + PARAPET_HEIGHT);
    emitFace(bucket, 'concrete', pts, side * edge, -side, (p, x, z) => deck(p, x, z) + lift, (p, x, z) => deck(p, x, z) + PARAPET_HEIGHT);
    emitStrip(bucket, 'concrete', pts, side > 0 ? edge : -outer, side > 0 ? outer : -edge, { drape, lift: PARAPET_HEIGHT, tile: 2 });
  }
}

function emitPier(bucket, x, z, tx, tz, along, across, bottom, top) {
  const builder = bucket.part('concrete', x, z);
  const nx = -tz;
  const nz = tx;
  const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  const normals = [[nx, nz], [-tx, -tz], [-nx, -nz], [tx, tz]];
  for (let f = 0; f < 4; f++) {
    const [a0, c0] = corners[f];
    const [a1, c1] = corners[(f + 1) % 4];
    const [fx, fz] = normals[f];
    const x0 = x + tx * a0 * along + nx * c0 * across;
    const z0 = z + tz * a0 * along + nz * c0 * across;
    const x1 = x + tx * a1 * along + nx * c1 * across;
    const z1 = z + tz * a1 * along + nz * c1 * across;
    const width = Math.hypot(x1 - x0, z1 - z0) / 4;
    const height = (top - bottom) / 4;
    const b0 = builder.vertex(x0, bottom, z0, fx, 0, fz, 0, 0);
    const b1 = builder.vertex(x1, bottom, z1, fx, 0, fz, width, 0);
    const t1 = builder.vertex(x1, top, z1, fx, 0, fz, width, height);
    const t0 = builder.vertex(x0, top, z0, fx, 0, fz, 0, height);
    builder.quad(b0, b1, t1, t0);
  }
}

function addPiers(bucket, pts, edge, drape) {
  const length = pts[pts.length - 1].s;
  const spans = Math.max(1, Math.round(length / PIER_SPACING));
  const across = Math.max(PIER_MIN_HALF, edge * PIER_WIDTH_SHARE);
  let placed = 0;
  let seg = 1;
  for (let k = 1; k < spans; k++) {
    const s = (length * k) / spans;
    while (seg < pts.length - 1 && pts[seg].s < s) {
      seg++;
    }
    const a = pts[seg - 1];
    const b = pts[seg];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-6) {
      continue;
    }
    const t = Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s || 1)));
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const tx = (b.x - a.x) / len;
    const tz = (b.z - a.z) / len;
    const top = drape.centre(s) - DECK_DEPTH;
    const ground = Math.min(drape.ground(x, z), drape.ground(x - tz * across, z + tx * across), drape.ground(x + tz * across, z - tx * across));
    if (top - ground < PIER_MIN_HEIGHT) {
      continue;
    }
    emitPier(bucket, x, z, tx, tz, PIER_HALF_ALONG, across, ground - PIER_FOOTING, top + 0.05);
    placed++;
  }
  return placed;
}

function addSkirts(bucket, pts, edge, lift, drape, near) {
  const split = splitBands(pts, near, [[edge], [-edge]]);
  let count = 0;
  [1, -1].forEach((side, n) => {
    count += emitSkirt(bucket, 'concrete', split.pts, side * edge, side, drape, lift, SKIRT_GAP, SKIRT_DEPTH, split.filters[n]);
  });
  return count;
}

function addStructures(bucket, pts, edge, lift, drape, near, stats) {
  if (drape.bridge) {
    addDeck(bucket, pts, edge, lift, drape);
    stats.bridges++;
    stats.piers += addPiers(bucket, pts, edge, drape);
  } else if (!drape.tunnel) {
    stats.skirts += addSkirts(bucket, pts, edge, lift, drape, near);
  }
}

function addRail(bucket, terrain, way, owner, index, drape, accept, stats) {
  const pts = polylineOf(way, SUBDIVIDE);
  if (pts.length < 2) {
    return;
  }
  const edge = BALLAST_HALF - 0.1;
  const ballast = { surface: terrain, drape, lift: BALLAST_LIFT, tile: 2 };
  const near = wayClip(index, owner, ROAD_MASK.carriageway, BALLAST_HALF + 0.1, pts, accept);
  const split = splitBands(pts, near, [[-edge, 0, edge]]);
  emitStrip(bucket, 'ballast', split.pts, -BALLAST_HALF, BALLAST_HALF, { ...ballast, filter: combine(exposure(split.pts, drape), split.filters[0]) });
  const rail = { surface: terrain, drape, lift: 0.3, tile: 2, filter: combine(exposure(pts, drape), null) };
  emitStrip(bucket, 'steel', pts, -RAIL_GAUGE - RAIL_HALF, -RAIL_GAUGE + RAIL_HALF, rail);
  emitStrip(bucket, 'steel', pts, RAIL_GAUGE - RAIL_HALF, RAIL_GAUGE + RAIL_HALF, rail);
  if (drape) {
    addStructures(bucket, pts, BALLAST_HALF, BALLAST_LIFT, drape, near, stats);
  }
}

function levelMatcher(city, surface) {
  const levels = new Int32Array(city.roads.length + city.rails.length);
  city.roads.forEach((way, owner) => {
    levels[owner] = surface.layerOf(way.id);
  });
  city.rails.forEach((way, n) => {
    levels[city.roads.length + n] = surface.layerOf(way.id);
  });
  return (owner) => {
    const level = levels[owner];
    return (other) => levels[other] === level;
  };
}

export function addRoads(city, terrain, bucket, surface = null) {
  const stats = { roads: 0, markings: 0, rails: 0, bridges: 0, piers: 0, skirts: 0 };
  const index = roadIndex(city);
  const sameLevel = surface ? levelMatcher(city, surface) : null;
  for (let owner = 0; owner < city.roads.length; owner++) {
    const way = city.roads[owner];
    const style = roadStyle(way);
    if (!style) {
      continue;
    }
    const pts = polylineOf(way, SUBDIVIDE);
    if (pts.length < 2) {
      continue;
    }
    const drape = surface ? surface.drape(way.id) : null;
    const accept = sameLevel ? sameLevel(owner) : null;
    const vehicle = style.surface === 'asphalt';
    const width = vehicle ? carriageWidth(way, style) : style.width;
    const marked = vehicle && style !== LINK_STYLE;
    const near = style.sidewalk > 0 || marked ? wayClip(index, owner, ROAD_MASK.carriageway, width * 0.5 + style.sidewalk + 0.1, pts, accept) : null;
    addCarriageway(bucket, terrain, way, owner, pts, width, style, index, near, drape, accept);
    stats.roads++;
    if (marked) {
      addMarkings(bucket, terrain, way, pts, width, near, drape);
      stats.markings++;
    }
    if (drape) {
      const lift = style.sidewalk > 0 ? SIDEWALK_LIFT : vehicle ? ASPHALT_LIFT : PAVED_LIFT;
      addStructures(bucket, pts, width * 0.5 + style.sidewalk, lift, drape, near, stats);
    }
  }
  city.rails.forEach((way, n) => {
    if (RAIL_CLASSES.has(way.cls)) {
      const owner = city.roads.length + n;
      addRail(bucket, terrain, way, owner, index, surface ? surface.drape(way.id) : null, sameLevel ? sameLevel(owner) : null, stats);
      stats.rails++;
    }
  });
  return stats;
}
