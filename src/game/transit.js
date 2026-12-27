import * as THREE from 'three';
import { isVehicleWay, wayDirection } from '../graph.js';
import { roadStyle, carriageWidth } from '../roads.js';
import { t, formatAmd, routeEnds, routeMode, stopNameEn } from './i18n.js';

export const FARE_AMD = 150;
export const FINES = {
  redLight: 25000,
  speeding: 20000,
  speedingHigh: 25000,
  collision: 30000,
  doorsOpen: 10000,
  skippedStop: 5000,
  stopSign: 15000,
  offRoute: 15000,
  pedestrian: 20000,
  giveWay: 15000
};
export const TIMETABLE = { speed: 18 / 3.6, dwell: 25 };
export const PUNCTUALITY = { early: -60, late: 120 };
export const ZONE_HALF = 8;
export const OFF_ROUTE_FAIL = 300;

const VIOLATION_SCORE = { redLight: 14, speeding: 6, collision: 14, doorsOpen: 10, skippedStop: 8, stopSign: 10, offRoute: 30, pedestrian: 12, giveWay: 8 };
const CLASS_LIMIT = { living_street: 20, service: 20 };
const ROUNDABOUT = new Set(['roundabout', 'circular', 'mini_roundabout']);
const ZONE_WIDTH = 3.3;
const ZONE_TOLERANCE = 1.2;
const LATERAL_TOLERANCE = 3.2;
const STOP_SPEED = 0.35;
const DEPART_SPEED = 0.8;
const DOOR_SPEED = 5 / 3.6;
const SKIP_MARGIN = 6;
const OFF_ROUTE_DIST = 24;
const ON_ROUTE_DIST = 14;
const SPEED_MARGIN_KMH = 10;
const SPEED_HIGH_KMH = 30;
const SPEED_HOLD = 1.5;
const SPEED_REPEAT = 20;
const COLLISION_COOLDOWN = 3;
const LANE_PERIOD = 0.05;
const LIMIT_PERIOD = 0.25;
const WAITING_PERIOD = 0.25;
const OBSTACLE_PERIOD = 0.1;
const REACQUIRE_PERIOD = 0.25;
const SPAWN_AHEAD = 450;
const REQUEST_AHEAD = 300;
const NEAR_STOP = 45;
const PROMPT_AHEAD = 150;
const STOP_LINE_GRACE = 2;
const ARROW_GAPS = [28, 62];
const TURN_MIN = 35 * Math.PI / 180;
const TURN_MAX = 165 * Math.PI / 180;
const TURN_WINDOW = 15;
const TURN_SHOW = 300;
const FINISH_DELAY_MS = 1800;
const COMFORT_ACCEL = 2;
const COMFORT_JERK = 3;
const COMFORT_RATE = 6;
const DEMAND = [[0, 0.2], [6, 0.35], [7, 1], [9, 0.85], [11, 0.6], [13, 0.7], [16, 0.8], [18, 1], [20, 0.6], [22, 0.35], [24, 0.2]];
const DEFAULT_DOORS = [{ x: 1.3, z: -4.35 }, { x: 1.3, z: -0.5 }, { x: 1.3, z: 4.35 }];
const PED_PERIOD = 0.1;
const PED_AHEAD = 8;
const PED_SIDE = 1;
const PED_YIELD_SPEED = 1.5;
const PED_HIT_SPEED = 1;
const PED_KEEP_L = 0.5;
const PED_KEEP_W = 0.25;
const PED_EDGE = 0.05;
const PED_NOSE = 2;
const PED_LAYER = 3;
const PED_COOLDOWN = 5;
const PED_SAME_CROSSING = 15;
const PED_BUF = 64;
const GIVEWAY_PERIOD = 0.1;
const GIVEWAY_TIME = 3;
const GIVEWAY_MIN_DIST = 6;
const GIVEWAY_DECEL = 2;
const GIVEWAY_RADIUS = 50;
const GIVEWAY_MAX = 8;
const GIVEWAY_IDS = 1024;
const CONFLICT_STRIDE = 7;
const CONFLICT_DIVERGE = 3;

const PENDING = 0;
const SERVING = 1;
const SERVED = 2;
const SKIPPED = 3;
const STATUS_NAMES = ['pending', 'serving', 'served', 'skipped'];
const ZONE_OK = 0;
const ZONE_DOORS = 1;
const ZONE_LATERAL = 2;
const ZONE_FAR = 3;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a) {
  let v = a;
  while (v > Math.PI) {
    v -= Math.PI * 2;
  }
  while (v < -Math.PI) {
    v += Math.PI * 2;
  }
  return v;
}

function vertexKey(x, z) {
  return `${x.toFixed(1)},${z.toFixed(1)}`;
}

function localRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let v = state;
    v = Math.imul(v ^ (v >>> 15), v | 1);
    v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(value) {
  const text = String(value);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function demandFactor(hours) {
  const h = ((hours % 24) + 24) % 24;
  for (let i = 1; i < DEMAND.length; i++) {
    if (h <= DEMAND[i][0]) {
      const a = DEMAND[i - 1];
      const b = DEMAND[i];
      return a[1] + (b[1] - a[1]) * ((h - a[0]) / (b[0] - a[0]));
    }
  }
  return DEMAND[DEMAND.length - 1][1];
}

export function wayLimitKmh(way) {
  if (!way) {
    return 60;
  }
  if (typeof way.maxspeed === 'number' && way.maxspeed > 0) {
    return way.maxspeed;
  }
  return CLASS_LIMIT[way.cls] || 60;
}

export function laneLayout(way) {
  if (!way) {
    return { half: 3.3, laneW: 3.3, oneway: false, lanes: 2 };
  }
  const style = roadStyle(way) || { width: 7 };
  const width = carriageWidth(way, style);
  const oneway = wayDirection(way) !== 0;
  const lanes = typeof way.lanes === 'number' && way.lanes > 0 ? way.lanes : Math.max(oneway ? 1 : 2, Math.round(width / 3.3));
  return { half: width * 0.5, laneW: width / lanes, oneway, lanes };
}

export function rightLaneOffset(way) {
  const lay = laneLayout(way);
  return clamp(lay.half - lay.laneW * 0.5, 1.5, 10);
}

export function leftTurnOffset(way) {
  const lay = laneLayout(way);
  if (lay.oneway) {
    return -clamp(lay.half - lay.laneW * 0.5, 0, 10);
  }
  return clamp(lay.laneW * 0.5, 1.5, 5);
}

export function buildRouteGeometry(route) {
  const raw = route.path;
  const xs = [];
  const zs = [];
  for (const p of raw) {
    const n = xs.length;
    if (n > 0 && Math.abs(xs[n - 1] - p[0]) < 1e-3 && Math.abs(zs[n - 1] - p[1]) < 1e-3) {
      continue;
    }
    xs.push(p[0]);
    zs.push(p[1]);
  }
  const n = xs.length;
  const x = Float64Array.from(xs);
  const z = Float64Array.from(zs);
  const s = new Float64Array(n);
  const heading = new Float64Array(Math.max(1, n - 1));
  for (let i = 1; i < n; i++) {
    const dx = x[i] - x[i - 1];
    const dz = z[i] - z[i - 1];
    s[i] = s[i - 1] + Math.hypot(dx, dz);
    heading[i - 1] = Math.atan2(dx, -dz);
  }
  return { n, x, z, s, heading, length: s[n - 1] };
}

export function segmentAt(geom, s) {
  const arr = geom.s;
  let lo = 0;
  let hi = geom.n - 2;
  if (hi <= 0) {
    return 0;
  }
  if (s <= arr[0]) {
    return 0;
  }
  if (s >= arr[hi]) {
    return hi;
  }
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= s) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

export function pointOnPath(geom, s, out) {
  const i = segmentAt(geom, s);
  const len = geom.s[i + 1] - geom.s[i];
  const f = len > 1e-9 ? clamp((s - geom.s[i]) / len, 0, 1) : 0;
  out.x = geom.x[i] + (geom.x[i + 1] - geom.x[i]) * f;
  out.z = geom.z[i] + (geom.z[i + 1] - geom.z[i]) * f;
  out.heading = geom.heading[i];
  out.seg = i;
  return out;
}

export function smoothHeading(geom, s, span) {
  const i0 = segmentAt(geom, s - span);
  const i1 = segmentAt(geom, s + span);
  const f0 = clamp((s - span - geom.s[i0]) / Math.max(1e-9, geom.s[i0 + 1] - geom.s[i0]), 0, 1);
  const f1 = clamp((s + span - geom.s[i1]) / Math.max(1e-9, geom.s[i1 + 1] - geom.s[i1]), 0, 1);
  const ax = geom.x[i0] + (geom.x[i0 + 1] - geom.x[i0]) * f0;
  const az = geom.z[i0] + (geom.z[i0 + 1] - geom.z[i0]) * f0;
  const bx = geom.x[i1] + (geom.x[i1 + 1] - geom.x[i1]) * f1;
  const bz = geom.z[i1] + (geom.z[i1 + 1] - geom.z[i1]) * f1;
  if (Math.abs(bx - ax) + Math.abs(bz - az) < 1e-6) {
    return geom.heading[segmentAt(geom, s)];
  }
  return Math.atan2(bx - ax, -(bz - az));
}

export function projectOnPath(geom, x, z, s0, s1, out) {
  const i0 = segmentAt(geom, s0);
  const i1 = segmentAt(geom, s1);
  let best = Infinity;
  let bestS = 0;
  let bestLat = 0;
  let bestSeg = i0;
  for (let i = i0; i <= i1; i++) {
    const ax = geom.x[i];
    const az = geom.z[i];
    const dx = geom.x[i + 1] - ax;
    const dz = geom.z[i + 1] - az;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-12) {
      continue;
    }
    const f = clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1);
    const px = ax + dx * f;
    const pz = az + dz * f;
    const ex = x - px;
    const ez = z - pz;
    const d2 = ex * ex + ez * ez;
    if (d2 < best) {
      best = d2;
      const len = Math.sqrt(len2);
      bestS = geom.s[i] + f * len;
      bestLat = (ex * -dz + ez * dx) / len;
      bestSeg = i;
    }
  }
  out.s = bestS;
  out.dist = Math.sqrt(best);
  out.lateral = bestLat;
  out.seg = bestSeg;
  out.heading = geom.heading[bestSeg];
  return out;
}

export function buildTimetable(stopS, speed, dwell) {
  const n = stopS.length;
  const arr = new Float64Array(n);
  const dep = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    arr[i] = i === 0 ? 0 : dep[i - 1] + Math.max(0, stopS[i] - stopS[i - 1]) / speed;
    dep[i] = arr[i] + dwell;
  }
  return { arr, dep };
}

export function rateDelta(delta) {
  if (delta < PUNCTUALITY.early) {
    return 'early';
  }
  if (delta > PUNCTUALITY.late) {
    return 'late';
  }
  return 'onTime';
}

export function deltaScore(delta) {
  if (delta < PUNCTUALITY.early) {
    return Math.max(0, 1 - (PUNCTUALITY.early - delta) / 180);
  }
  if (delta > PUNCTUALITY.late) {
    return Math.max(0, 1 - (delta - PUNCTUALITY.late) / 300);
  }
  return 1;
}

export function scoreTrip({ okStops, totalStops, punctuality, comfort, violations, result }) {
  const served = totalStops > 0 ? (100 * okStops) / totalStops : 100;
  let penalty = 0;
  for (const v of violations) {
    penalty += VIOLATION_SCORE[v.kind] || 5;
  }
  const share = result === 'failed' ? served / 100 : 1;
  const score = Math.round(clamp(0.4 * served + (0.3 * punctuality + 0.3 * comfort) * share - penalty, 0, 100));
  let stars = 0;
  if (result !== 'failed') {
    stars = score >= 90 ? 5 : score >= 78 ? 4 : score >= 62 ? 3 : score >= 45 ? 2 : score >= 25 ? 1 : 0;
  }
  return { score, stars };
}

export function routeRoadInfo(city, geom) {
  const n = geom.n;
  const segWay = new Array(Math.max(1, n - 1)).fill(null);
  const degree = new Int16Array(n);
  const segIndex = new Map();
  const vertexIndex = new Map();
  for (let i = 0; i < n; i++) {
    const key = vertexKey(geom.x[i], geom.z[i]);
    const list = vertexIndex.get(key);
    if (list) {
      list.push(i);
    } else {
      vertexIndex.set(key, [i]);
    }
    if (i > 0) {
      const prev = vertexKey(geom.x[i - 1], geom.z[i - 1]);
      segIndex.set(`${prev}|${key}`, i - 1);
      segIndex.set(`${key}|${prev}`, i - 1);
    }
  }
  const roads = city && Array.isArray(city.roads) ? city.roads : [];
  for (const way of roads) {
    if (!isVehicleWay(way)) {
      continue;
    }
    const pts = way.pts;
    const last = pts.length - 1;
    let prevKey = null;
    for (let j = 0; j <= last; j++) {
      const key = vertexKey(pts[j][0], pts[j][1]);
      const list = vertexIndex.get(key);
      if (list) {
        const add = j === 0 || j === last ? 1 : 2;
        for (const idx of list) {
          degree[idx] += add;
        }
        if (prevKey !== null) {
          const seg = segIndex.get(`${prevKey}|${key}`);
          if (seg !== undefined && segWay[seg] === null) {
            segWay[seg] = way;
          }
        }
        prevKey = key;
      } else {
        prevKey = null;
      }
    }
  }
  for (let i = 0; i < segWay.length; i++) {
    if (segWay[i] === null) {
      segWay[i] = i > 0 ? segWay[i - 1] : null;
    }
  }
  for (let i = segWay.length - 2; i >= 0; i--) {
    if (segWay[i] === null) {
      segWay[i] = segWay[i + 1];
    }
  }
  return { segWay, degree };
}

export function findTurns(geom, info) {
  const turns = [];
  const n = geom.n;
  for (let i = 1; i < n - 1; i++) {
    if (!info || info.degree[i] < 3) {
      continue;
    }
    const before = info ? info.segWay[i - 1] : null;
    const after = info ? info.segWay[i] : null;
    if ((before && ROUNDABOUT.has(before.junction)) || (after && ROUNDABOUT.has(after.junction))) {
      continue;
    }
    const si = geom.s[i];
    const h0 = smoothHeading(geom, si - TURN_WINDOW * 0.5, TURN_WINDOW * 0.5);
    const h1 = smoothHeading(geom, si + TURN_WINDOW * 0.5, TURN_WINDOW * 0.5);
    const delta = wrapAngle(h1 - h0);
    const mag = Math.abs(delta);
    if (mag < TURN_MIN || mag > TURN_MAX) {
      continue;
    }
    const dir = delta > 0 ? 1 : -1;
    const prev = turns[turns.length - 1];
    if (prev && si - prev.s < 20) {
      if (mag > prev.angle) {
        prev.s = si;
        prev.dir = dir;
        prev.angle = mag;
        prev.vertex = i;
      }
      continue;
    }
    turns.push({ s: si, dir, angle: mag, vertex: i });
  }
  return turns;
}

function resolveRoute(world, route) {
  if (route && Array.isArray(route.path)) {
    return route;
  }
  const source = world && world.routes ? (Array.isArray(world.routes) ? world.routes : world.routes.routes) : null;
  if (!Array.isArray(source)) {
    return null;
  }
  return source.find((r) => r.id === route || String(r.id) === String(route)) || source.find((r) => r.ref === route) || null;
}

function makeHeightSampler(world) {
  const surface = world && world.surface && typeof world.surface.heightAt === 'function' ? world.surface : null;
  const ground = world && typeof world.heightAt === 'function' ? world.heightAt : null;
  return {
    ground(x, z) {
      return ground ? ground(x, z) : 0;
    },
    drive(x, z, hint) {
      if (surface) {
        const y = surface.heightAt(x, z, hint);
        if (Number.isFinite(y)) {
          return y;
        }
      }
      return ground ? ground(x, z) + 0.06 : 0;
    }
  };
}

const AXES = new Float64Array(8);

export function obbOverlap(ax, az, ah, al, aw, bx, bz, bh, bl, bw) {
  const afx = Math.sin(ah);
  const afz = -Math.cos(ah);
  const bfx = Math.sin(bh);
  const bfz = -Math.cos(bh);
  const dx = bx - ax;
  const dz = bz - az;
  const axes = AXES;
  axes[0] = afx;
  axes[1] = afz;
  axes[2] = -afz;
  axes[3] = afx;
  axes[4] = bfx;
  axes[5] = bfz;
  axes[6] = -bfz;
  axes[7] = bfx;
  for (let k = 0; k < 8; k += 2) {
    const ux = axes[k];
    const uz = axes[k + 1];
    const ra = Math.abs(afx * ux + afz * uz) * al + Math.abs(-afz * ux + afx * uz) * aw;
    const rb = Math.abs(bfx * ux + bfz * uz) * bl + Math.abs(-bfz * ux + bfx * uz) * bw;
    if (Math.abs(dx * ux + dz * uz) > ra + rb) {
      return false;
    }
  }
  return true;
}

const ZONE_VERTEX = `
attribute float aStop;
varying vec2 vUv;
varying float vStop;
void main() {
  vUv = uv;
  vStop = aStop;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const ZONE_FRAGMENT = `
uniform float uNext;
uniform float uTime;
uniform vec3 uColor;
uniform vec3 uNextColor;
varying vec2 vUv;
varying float vStop;
void main() {
  if (vStop < uNext - 0.5) {
    discard;
  }
  float isNext = 1.0 - step(0.5, abs(vStop - uNext));
  float edge = max(max(step(vUv.y, 0.07), step(0.93, vUv.y)), max(step(vUv.x, 0.012), step(0.988, vUv.x)));
  float stripe = step(0.55, fract(vUv.x * 9.0 + vUv.y * 1.6));
  float pulse = 0.72 + 0.28 * sin(uTime * 4.0);
  float alpha = edge * 0.95 + (1.0 - edge) * (0.12 + 0.3 * stripe);
  alpha *= mix(0.42, pulse, isNext);
  vec3 color = mix(uColor, uNextColor, isNext) * mix(1.0, 1.35, isNext * pulse);
  gl_FragColor = vec4(color, alpha);
}
`;

const BEACON_VERTEX = `
varying float vH;
void main() {
  vH = uv.y;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const BEACON_FRAGMENT = `
uniform vec3 uColor;
uniform float uTime;
uniform float uOpacity;
varying float vH;
void main() {
  float fade = (1.0 - vH) * (1.0 - vH);
  float band = 0.75 + 0.25 * sin(vH * 18.0 - uTime * 3.0);
  gl_FragColor = vec4(uColor * band, fade * uOpacity);
}
`;

function arrowGeometry() {
  const outline = [[-0.32, 0], [0.32, 0], [0.32, 4.2], [1.35, 4.2], [1.35, 3.3], [2.75, 4.75], [1.35, 6.2], [1.35, 5.3], [-0.32, 5.3]];
  const contour = outline.map((p) => new THREE.Vector2(p[0], p[1]));
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  const positions = new Float32Array(outline.length * 3);
  outline.forEach((p, i) => {
    positions[i * 3] = p[0];
    positions[i * 3 + 1] = 0;
    positions[i * 3 + 2] = -p[1];
  });
  const index = [];
  for (const f of faces) {
    index.push(f[0], f[2], f[1]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

export function createSession(world, options = {}) {
  const route = resolveRoute(world, options.route);
  if (!route || !Array.isArray(route.path) || route.path.length < 2) {
    throw new Error('createSession needs a route with a path');
  }
  const { bus, crowd, net, traffic, hud, audio } = options;
  const geom = buildRouteGeometry(route);
  const ends = routeEnds(route);
  const info = routeRoadInfo(world && world.city, geom);
  const heights = makeHeightSampler(world);
  const rng = world && typeof world.rng === 'function' ? world.rng(seedOf(route.id)) : localRng(seedOf(route.id));
  const startHour = Number.isFinite(options.hour) ? options.hour : world && world.clock && Number.isFinite(world.clock.hours) ? world.clock.hours : 13;
  const demand = demandFactor(startHour);
  const spec = (bus && bus.spec) || {};
  const capacity = spec.capacity > 0 ? spec.capacity : 105;
  const busLength = spec.length > 0 ? spec.length : 12;
  const busWidth = spec.width > 0 ? spec.width : 2.55;
  const bodyShift = Number.isFinite(spec.bodyCentreZ) ? spec.bodyCentreZ : 0;
  const doorLocal = Array.isArray(spec.doorLocal) && spec.doorLocal.length > 0 ? spec.doorLocal : DEFAULT_DOORS;
  let doorMid = 0;
  for (const d of doorLocal) {
    doorMid += d.z;
  }
  doorMid /= doorLocal.length;
  let rearDoor = -Infinity;
  for (const d of doorLocal) {
    rearDoor = Math.max(rearDoor, d.z);
  }
  const skipLine = ZONE_HALF + ZONE_TOLERANCE + 1 + rearDoor;
  const frontOffset = busLength * 0.5 - 0.35;

  const stops = route.stops
    .filter((stop) => Number.isFinite(stop.s))
    .map((stop) => ({ stop, s: clamp(stop.s, 0, geom.length) }))
    .sort((a, b) => a.s - b.s);
  const stopCount = stops.length;
  const last = stopCount - 1;
  const stopS = Float64Array.from(stops, (st) => st.s);
  const timetable = buildTimetable(stopS, TIMETABLE.speed, TIMETABLE.dwell);
  const status = new Uint8Array(stopCount);
  const alightAt = new Int32Array(stopCount + 1);
  const waitingVirtual = new Int32Array(stopCount);
  const spawned = new Uint8Array(stopCount);
  const requested = new Uint8Array(stopCount);
  const zoneOffset = new Float32Array(stopCount);
  const records = stops.map((st, i) => ({
    index: i,
    id: st.stop.id,
    name: st.stop.name || '',
    nameEn: stopNameEn(st.stop),
    s: st.s,
    status: 'pending',
    scheduled: timetable.arr[i],
    arrival: -1,
    departure: -1,
    delta: null,
    rating: '',
    boarded: 0,
    alighted: 0
  }));

  const pathY = new Float32Array(geom.n);
  for (let i = 0; i < geom.n; i++) {
    const hint = i === 0 ? heights.ground(geom.x[0], geom.z[0]) : pathY[i - 1];
    pathY[i] = heights.drive(geom.x[i], geom.z[i], hint);
  }

  function pathYAt(s) {
    const i = segmentAt(geom, s);
    const len = geom.s[i + 1] - geom.s[i];
    const f = len > 1e-9 ? clamp((s - geom.s[i]) / len, 0, 1) : 0;
    return pathY[i] + (pathY[i + 1] - pathY[i]) * f;
  }

  function wayAtS(s) {
    return info.segWay[segmentAt(geom, s)] || null;
  }

  for (let i = 0; i < stopCount; i++) {
    zoneOffset[i] = rightLaneOffset(wayAtS(stopS[i]));
  }

  const turns = findTurns(geom, info);

  const state = {
    nextStop: stopCount > 0 ? 0 : -1,
    onBoard: 0,
    money: 0,
    fines: 0,
    punctuality: 100,
    comfort: 100,
    violations: [],
    finished: false,
    result: '',
    failReason: '',
    earnings: 0,
    fare: FARE_AMD,
    capacity,
    stopCount,
    servedCount: 0,
    skippedCount: 0,
    carried: 0,
    time: 0,
    clock: startHour,
    startHour,
    progress: 0,
    routeLength: geom.length,
    lateral: 0,
    distance: 0,
    distanceToNext: 0,
    etaNext: 0,
    schedNext: startHour,
    departAt: 0,
    scheduleDelta: 0,
    delayStatus: 'onTime',
    limit: 60,
    speedKmh: 0,
    speeding: false,
    offRoute: false,
    wrongWay: false,
    offRouteDistance: 0,
    offRouteLeft: OFF_ROUTE_FAIL,
    phase: 'drive',
    atStop: false,
    zone: ZONE_FAR,
    prompt: '',
    promptValue: 0,
    stopRequested: false,
    waitingNext: 0,
    turnDir: 0,
    turnDist: 0,
    comfortNow: 0,
    doorsOpen: false,
    signal: null,
    records
  };

  const proj = { s: 0, dist: 0, lateral: 0, seg: 0, heading: 0 };
  const doorProj = { s: 0, dist: 0, lateral: 0, seg: 0, heading: 0 };
  const point = { x: 0, z: 0, heading: 0, seg: 0 };
  const doorBuf = doorLocal.map(() => ({ x: 0, z: 0 }));
  const obstacleBuf = [];
  for (let i = 0; i < 32; i++) {
    obstacleBuf.push({ x: 0, z: 0, heading: 0, length: 0, width: 0, speed: 0 });
  }
  const pedBuf = [];
  for (let i = 0; i < PED_BUF; i++) {
    pedBuf.push({ x: 0, z: 0, heading: 0, speed: 0, radius: 0.3, length: 0.5, width: 0.5, crossing: -1 });
  }
  const gwOther = new Int32Array(GIVEWAY_MAX);
  const gwEntry = new Float32Array(GIVEWAY_MAX);
  const gwMyEntry = new Float32Array(GIVEWAY_MAX);
  const gwMyExit = new Float32Array(GIVEWAY_MAX);
  const gwX = new Float32Array(GIVEWAY_MAX);
  const gwZ = new Float32Array(GIVEWAY_MAX);
  const gwPrevV = new Float32Array(GIVEWAY_IDS);
  const gwPrevT = new Float64Array(GIVEWAY_IDS).fill(-1);
  const gwRefV = new Float32Array(GIVEWAY_IDS);
  const gwDecel = new Float32Array(GIVEWAY_IDS);
  const gwPoint = { x: 0, z: 0, heading: 0 };
  const carHit = { lane: null, laneId: -1, s: 0, offset: 0, dist: 0 };
  let gwConn = null;
  let gwCount = 0;
  const gw = { seen: 0.5, s: 0.5, timer: 0.5 };
  let gwFined = false;
  let wayById = null;
  const roadProbe = { wayId: 0, cls: '', bridge: false, tunnel: false, y: 0 };

  let disposed = false;
  let time = 0;
  let clockBase = startHour;
  let skippedTime = 0;
  let px = 0;
  let pz = 0;
  let py = 0;
  let ph = 0;
  let speed = 0;
  let doorsOpen = false;
  let prevDoorsOpen = false;
  let progress = 0;
  let reacquireTimer = 0;
  let laneTimer = 0;
  let limitTimer = LIMIT_PERIOD;
  let waitingTimer = 0;
  let obstacleTimer = 0;
  const ped = { timer: 0.5, cooldown: 0.5, crossing: -1, crossingTime: -1e9 };
  let laneRef = null;
  let laneS = 0;
  let minApproach = Infinity;
  let overTime = 0;
  let speedingTimer = 0;
  let speedingActive = false;
  let speedWarnTimer = 0;
  let collisionCooldown = 0;
  let prevCollided = false;
  let doorViolationActive = false;
  let aSmooth = 0;
  let latSmooth = 0;
  let jerkSmooth = 0;
  let comfortPenalty = 0;
  let movingTime = 0;
  let movingDistance = 0;
  let spawnCursor = 0;
  let wrongWayTime = 0;
  let exchangeToken = 0;
  let exchangeDone = false;
  let exchangePhase = '';
  let virtualTimer = 0;
  let virtualAlightLeft = 0;
  let serviceStop = -1;
  let boardedHere = 0;
  let finishTimer = null;
  let turnCursor = 0;
  let arrowCursor = 0;
  let punctualitySum = 0;
  let punctualityCount = 0;
  let initialOnBoard = 0;
  let okStops = 0;

  const group = new THREE.Group();
  group.name = 'transit-guidance';
  const zoneUniforms = {
    uNext: { value: 0 },
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(0xe8c21a) },
    uNextColor: { value: new THREE.Color(0xffd84d) }
  };
  const zoneMaterial = new THREE.ShaderMaterial({
    uniforms: zoneUniforms,
    vertexShader: ZONE_VERTEX,
    fragmentShader: ZONE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
  zoneMaterial.forceSinglePass = true;
  const zoneGeometry = buildZoneGeometry();
  const zoneMesh = new THREE.Mesh(zoneGeometry, zoneMaterial);
  zoneMesh.name = 'stop-zones';
  zoneMesh.renderOrder = 3;
  group.add(zoneMesh);

  const beaconUniforms = { uColor: { value: new THREE.Color(0xffb347) }, uTime: { value: 0 }, uOpacity: { value: 0.55 } };
  const beaconGeometry = new THREE.CylinderGeometry(1.15, 1.15, 18, 24, 1, true);
  beaconGeometry.translate(0, 9, 0);
  const beaconMaterial = new THREE.ShaderMaterial({
    uniforms: beaconUniforms,
    vertexShader: BEACON_VERTEX,
    fragmentShader: BEACON_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide
  });
  beaconMaterial.forceSinglePass = true;
  const beacon = new THREE.Mesh(beaconGeometry, beaconMaterial);
  beacon.name = 'next-stop-beacon';
  beacon.renderOrder = 4;
  beacon.frustumCulled = false;
  group.add(beacon);

  const arrows = buildArrowPlacements();
  const arrowGeo = arrowGeometry();
  const arrowMaterial = new THREE.MeshBasicMaterial({
    color: 0x1e9bff,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
  arrowMaterial.forceSinglePass = true;
  const arrowMesh = new THREE.InstancedMesh(arrowGeo, arrowMaterial, Math.max(1, arrows.length));
  arrowMesh.name = 'turn-arrows';
  arrowMesh.renderOrder = 3;
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const scaleV = new THREE.Vector3();
  const posV = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);
  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < arrows.length; i++) {
    const a = arrows[i];
    posV.set(a.x, a.y, a.z);
    quat.setFromAxisAngle(upAxis, -a.heading);
    scaleV.set(a.dir < 0 ? -1.2 : 1.2, 1, 1.2);
    matrix.compose(posV, quat, scaleV);
    arrowMesh.setMatrixAt(i, matrix);
  }
  if (arrows.length === 0) {
    arrowMesh.setMatrixAt(0, zeroMatrix);
  }
  arrowMesh.instanceMatrix.needsUpdate = true;
  arrowMesh.computeBoundingSphere();
  group.add(arrowMesh);
  if (world && world.scene) {
    world.scene.add(group);
  }

  function buildZoneGeometry() {
    const samples = Math.round(ZONE_HALF * 2) + 1;
    const count = stopCount * samples * 2;
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    const ids = new Float32Array(count);
    const index = [];
    let v = 0;
    for (let i = 0; i < stopCount; i++) {
      const base = v;
      for (let k = 0; k < samples; k++) {
        const s = stopS[i] - ZONE_HALF + (k * ZONE_HALF * 2) / (samples - 1);
        pointOnPath(geom, s, point);
        const h = smoothHeading(geom, s, 1.5);
        const rx = Math.cos(h);
        const rz = Math.sin(h);
        const hint = pathYAt(s);
        for (let side = 0; side < 2; side++) {
          const off = zoneOffset[i] + (side === 0 ? -ZONE_WIDTH * 0.5 : ZONE_WIDTH * 0.5);
          const x = point.x + rx * off;
          const z = point.z + rz * off;
          const y = heights.drive(x, z, hint) + 0.05;
          positions[v * 3] = x;
          positions[v * 3 + 1] = y;
          positions[v * 3 + 2] = z;
          uvs[v * 2] = k / (samples - 1);
          uvs[v * 2 + 1] = side;
          ids[v] = i;
          v++;
        }
      }
      for (let k = 0; k < samples - 1; k++) {
        const a = base + k * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aStop', new THREE.BufferAttribute(ids, 1));
    geometry.setIndex(index);
    geometry.computeBoundingSphere();
    return geometry;
  }

  function buildArrowPlacements() {
    const out = [];
    let prevTurnS = -Infinity;
    for (const turn of turns) {
      for (const gap of ARROW_GAPS) {
        const s = turn.s - gap;
        if (s < 2 || s <= prevTurnS + 10) {
          continue;
        }
        const way = wayAtS(s);
        const offset = turn.dir > 0 ? rightLaneOffset(way) : leftTurnOffset(way);
        pointOnPath(geom, s, point);
        const h = smoothHeading(geom, s, 3);
        const x = point.x + Math.cos(h) * offset;
        const z = point.z + Math.sin(h) * offset;
        const y = heights.drive(x, z, pathYAt(s)) + 0.07;
        out.push({ s, x, y, z, heading: h, dir: turn.dir });
      }
      prevTurnS = turn.s;
    }
    out.sort((a, b) => a.s - b.s);
    return out;
  }

  function placeBeacon() {
    const k = state.nextStop;
    if (k < 0 || k >= stopCount) {
      beacon.visible = false;
      return;
    }
    pointOnPath(geom, stopS[k], point);
    const h = smoothHeading(geom, stopS[k], 2);
    const off = zoneOffset[k];
    const x = point.x + Math.cos(h) * off;
    const z = point.z + Math.sin(h) * off;
    beacon.position.set(x, heights.drive(x, z, pathYAt(stopS[k])), z);
    beacon.updateMatrixWorld();
  }

  function stopPose(i, out) {
    const target = out || { x: 0, z: 0, heading: 0, s: 0 };
    const k = clamp(i | 0, 0, Math.max(0, last));
    const s = clamp(stopS[k] + doorMid, 0, geom.length);
    pointOnPath(geom, s, point);
    const h = smoothHeading(geom, s, 4);
    const off = zoneOffset[k];
    target.x = point.x + Math.cos(h) * off;
    target.z = point.z + Math.sin(h) * off;
    target.heading = h;
    target.s = s;
    return target;
  }

  function stopZone(i, out) {
    const target = out || {};
    const k = clamp(i | 0, 0, Math.max(0, last));
    pointOnPath(geom, stopS[k], point);
    const h = smoothHeading(geom, stopS[k], 2);
    target.index = k;
    target.s = stopS[k];
    target.start = stopS[k] - ZONE_HALF;
    target.end = stopS[k] + ZONE_HALF;
    target.offset = zoneOffset[k];
    target.heading = h;
    target.x = point.x + Math.cos(h) * zoneOffset[k];
    target.z = point.z + Math.sin(h) * zoneOffset[k];
    return target;
  }

  function stopRef(i) {
    return stops[i].stop;
  }

  function readBus() {
    const bs = bus && bus.state ? bus.state : null;
    if (!bs) {
      return null;
    }
    px = Number.isFinite(bs.x) ? bs.x : px;
    pz = Number.isFinite(bs.z) ? bs.z : pz;
    py = Number.isFinite(bs.y) ? bs.y : py;
    ph = Number.isFinite(bs.heading) ? bs.heading : ph;
    speed = Number.isFinite(bs.speed) ? bs.speed : 0;
    doorsOpen = bs.doorsOpen === true || (Number.isFinite(bs.doorProgress) && bs.doorProgress > 0.15);
    return bs;
  }

  function doorPositions() {
    if (bus && typeof bus.doorWorldPositions === 'function') {
      const res = bus.doorWorldPositions(doorBuf);
      if (Array.isArray(res) && res.length > 0) {
        return res;
      }
    }
    const fx = Math.sin(ph);
    const fz = -Math.cos(ph);
    for (let i = 0; i < doorLocal.length; i++) {
      const d = doorLocal[i];
      doorBuf[i].x = px + -fz * d.x + fx * -d.z;
      doorBuf[i].z = pz + fx * d.x + fz * -d.z;
    }
    return doorBuf;
  }

  function doorCopy() {
    return doorPositions().map((d) => ({ x: d.x, z: d.z }));
  }

  function waitingAt(i) {
    if (i < 0 || i >= stopCount) {
      return 0;
    }
    if (crowd && typeof crowd.waitingAt === 'function') {
      const n = crowd.waitingAt(stopRef(i).id);
      return Number.isFinite(n) ? n : 0;
    }
    return waitingVirtual[i];
  }

  function toast(key, params, kind) {
    if (hud && typeof hud.toast === 'function') {
      hud.toast(t(key, params), kind || 'info');
    }
  }

  function addViolation(kind, amount) {
    const fine = Number.isFinite(amount) ? amount : FINES[kind] || 0;
    const record = { kind, fine, time, clock: state.clock, x: px, z: pz, s: progress, stop: state.nextStop };
    state.violations.push(record);
    state.fines += fine;
    state.money = state.earnings - state.fines;
    if (hud && typeof hud.toast === 'function') {
      hud.toast(t('toast.fine', { what: t(`v.${kind}`), amount: formatAmd(fine) }), 'fine');
    }
    if (typeof options.onViolation === 'function') {
      options.onViolation(record);
    }
    return record;
  }

  function assignDestination(from) {
    if (from >= last) {
      return;
    }
    const span = last - from;
    const r = rng();
    const step = 1 + Math.floor(Math.pow(r, 1.6) * span);
    alightAt[Math.min(last, from + step)]++;
  }

  function spawnStop(i) {
    if (spawned[i]) {
      return;
    }
    spawned[i] = 1;
    if (i === last) {
      return;
    }
    const roll = rng();
    let n = Math.floor(demand * (1 + rng() * 8));
    if (roll < 0.12 / Math.max(0.3, demand)) {
      n = 0;
    }
    if (i === 0 && n < 2) {
      n = 2 + Math.floor(rng() * 3);
    }
    if (crowd && typeof crowd.spawnWaiting === 'function') {
      if (n > 0) {
        crowd.spawnWaiting(stopRef(i), n);
      }
    } else {
      waitingVirtual[i] = n;
    }
  }

  function setPassengers() {
    if (bus && typeof bus.setPassengers === 'function') {
      bus.setPassengers(state.onBoard);
    }
  }

  function setStopRequest(on) {
    const was = state.stopRequested;
    state.stopRequested = on;
    if (bus && typeof bus.setStopRequest === 'function') {
      bus.setStopRequest(on);
    } else if (on && !was && audio && typeof audio.bell === 'function') {
      audio.bell();
    }
  }

  function rebook(from, n) {
    let j = from + 1;
    while (j < last && status[j] !== PENDING) {
      j++;
    }
    alightAt[Math.min(j, last)] += n;
  }

  function recordPunctuality(i, delta) {
    const rec = records[i];
    rec.delta = delta;
    rec.rating = rateDelta(delta);
    punctualitySum += deltaScore(delta);
    punctualityCount++;
    state.punctuality = Math.round((100 * punctualitySum) / punctualityCount);
  }

  function zoneCheck(i) {
    if (Math.abs(progress - stopS[i]) > NEAR_STOP) {
      return ZONE_FAR;
    }
    const doors = doorPositions();
    const lo = stopS[i] - ZONE_HALF - ZONE_TOLERANCE;
    const hi = stopS[i] + ZONE_HALF + ZONE_TOLERANCE;
    for (let k = 0; k < doors.length; k++) {
      projectOnPath(geom, doors[k].x, doors[k].z, stopS[i] - 40, stopS[i] + 40, doorProj);
      if (doorProj.s < lo || doorProj.s > hi) {
        return ZONE_DOORS;
      }
    }
    if (Math.abs(state.lateral - zoneOffset[i]) > LATERAL_TOLERANCE) {
      return ZONE_LATERAL;
    }
    return ZONE_OK;
  }

  function beginService(i) {
    status[i] = SERVING;
    records[i].status = STATUS_NAMES[SERVING];
    records[i].arrival = time;
    serviceStop = i;
    exchangeDone = false;
    exchangeToken++;
    boardedHere = 0;
    if (i > 0) {
      recordPunctuality(i, time - timetable.arr[i]);
    }
    let alight = Math.min(state.onBoard, alightAt[i]);
    if (i === last) {
      alight = state.onBoard;
      alightAt.fill(0);
      toast('toast.terminus', null, 'info');
    }
    alightAt[i] = 0;
    state.onBoard -= alight;
    records[i].alighted = alight;
    requested[i] = 1;
    setStopRequest(false);
    setPassengers();
    exchangePhase = alight > 0 ? 'alighting' : i === last ? 'done' : 'boarding';
    if (crowd && typeof crowd.board === 'function') {
      runCrowdExchange(i, alight, exchangeToken);
    } else {
      virtualAlightLeft = alight;
      virtualTimer = 0;
      if (exchangePhase === 'done') {
        finishExchange(i, exchangeToken);
      }
    }
  }

  function onBoardOne(i, token) {
    if (disposed || token !== exchangeToken) {
      return;
    }
    if (state.onBoard >= capacity) {
      return;
    }
    state.onBoard++;
    state.carried++;
    boardedHere++;
    records[i].boarded++;
    state.earnings += FARE_AMD;
    state.money = state.earnings - state.fines;
    assignDestination(i);
    setPassengers();
    if (audio && typeof audio.tick === 'function') {
      audio.tick();
    }
  }

  async function runCrowdExchange(i, alight, token) {
    try {
      if (alight > 0 && typeof crowd.alight === 'function') {
        const off = await crowd.alight(doorCopy(), alight);
        if (!disposed && i !== last && Number.isFinite(off) && off < alight) {
          const kept = alight - Math.max(0, Math.floor(off));
          records[i].alighted -= kept;
          state.onBoard += kept;
          rebook(i, kept);
          setPassengers();
        }
      }
      if (disposed || token !== exchangeToken) {
        return;
      }
      if (i !== last && serviceStop === i && status[i] === SERVING) {
        exchangePhase = 'boarding';
        const room = capacity - state.onBoard;
        if (room > 0) {
          await crowd.board(stopRef(i), doorCopy(), room, () => onBoardOne(i, token));
        }
      }
    } catch (error) {
      if (!disposed) {
        console.warn('transit: passenger exchange failed', error);
      }
    }
    if (!disposed && token === exchangeToken) {
      finishExchange(i, token);
    }
  }

  function finishExchange(i, token) {
    if (token !== exchangeToken || exchangeDone) {
      return;
    }
    exchangeDone = true;
    exchangePhase = 'done';
    if (records[i].alighted > 0 || boardedHere > 0) {
      if (boardedHere > 0) {
        toast('toast.boarded', { n: boardedHere }, 'good');
      } else {
        toast('toast.alighted', { n: records[i].alighted }, 'info');
      }
    }
    if (i === last) {
      completeService(i);
    }
  }

  function updateVirtualExchange(dt) {
    if (crowd && typeof crowd.board === 'function') {
      return;
    }
    if (serviceStop < 0 || exchangeDone || status[serviceStop] !== SERVING) {
      return;
    }
    const i = serviceStop;
    const doors = Math.max(1, doorLocal.length);
    virtualTimer += dt;
    if (exchangePhase === 'alighting') {
      const step = 0.9 / doors;
      while (virtualAlightLeft > 0 && virtualTimer >= step) {
        virtualTimer -= step;
        virtualAlightLeft--;
      }
      if (virtualAlightLeft <= 0) {
        exchangePhase = i === last ? 'done' : 'boarding';
        virtualTimer = 0;
        if (exchangePhase === 'done') {
          finishExchange(i, exchangeToken);
        }
      }
      return;
    }
    if (exchangePhase === 'boarding') {
      const step = 1.4 / doors;
      while (virtualTimer >= step && waitingVirtual[i] > 0 && state.onBoard < capacity && doorsOpen) {
        virtualTimer -= step;
        waitingVirtual[i]--;
        onBoardOne(i, exchangeToken);
      }
      if (waitingVirtual[i] <= 0 || state.onBoard >= capacity) {
        finishExchange(i, exchangeToken);
      }
    }
  }

  function completeService(i) {
    if (status[i] !== SERVING) {
      return;
    }
    status[i] = SERVED;
    records[i].status = STATUS_NAMES[SERVED];
    records[i].departure = time;
    if (i === 0) {
      recordPunctuality(0, time - timetable.dep[0]);
    }
    state.servedCount++;
    okStops++;
    if (i !== last) {
      const left = waitingAt(i);
      if (left > 0 && !exchangeDone) {
        toast('toast.leftBehind', { n: left }, 'warn');
      }
    }
    serviceStop = -1;
    exchangePhase = '';
    advanceStop(i + 1);
    if (i === last) {
      finish('completed', '');
    }
  }

  function skipStop(i) {
    if (status[i] !== PENDING) {
      return;
    }
    status[i] = SKIPPED;
    records[i].status = STATUS_NAMES[SKIPPED];
    state.skippedCount++;
    const waiting = waitingAt(i);
    const leaving = i === last ? state.onBoard : alightAt[i];
    if (waiting > 0 || leaving > 0) {
      addViolation('skippedStop');
    } else {
      okStops++;
      toast('toast.stopPassed', null, 'info');
    }
    if (i < last && alightAt[i] > 0) {
      alightAt[i + 1] += alightAt[i];
    }
    alightAt[i] = 0;
    advanceStop(i + 1);
    if (i === last) {
      finish('completed', '');
    }
  }

  function advanceStop(next) {
    state.nextStop = next < stopCount ? next : -1;
    setStopRequest(false);
    zoneUniforms.uNext.value = next;
    placeBeacon();
  }

  function finish(result, reason) {
    if (state.finished) {
      return;
    }
    state.finished = true;
    state.result = result;
    state.failReason = reason || '';
    state.phase = 'finished';
    state.prompt = '';
    beacon.visible = false;
    setStopRequest(false);
    toast(result === 'completed' ? 'toast.routeDone' : 'toast.routeFailed', null, result === 'completed' ? 'good' : 'fine');
    const deliver = () => {
      finishTimer = null;
      if (disposed) {
        return;
      }
      const data = summary();
      if (typeof options.onFinish === 'function') {
        options.onFinish(data);
      } else if (hud && typeof hud.showSummary === 'function') {
        hud.showSummary(data, typeof options.onClose === 'function' ? options.onClose : () => {});
      }
    };
    if (typeof setTimeout === 'function' && options.summaryDelay !== 0) {
      finishTimer = setTimeout(deliver, Number.isFinite(options.summaryDelay) ? options.summaryDelay : FINISH_DELAY_MS);
    } else {
      deliver();
    }
  }

  function currentLimit() {
    if (!state.offRoute) {
      return wayLimitKmh(wayAtS(progress));
    }
    const surface = world && world.surface;
    if (surface && typeof surface.roadAt === 'function') {
      const hit = surface.roadAt(px, pz, py, roadProbe);
      if (hit) {
        if (!wayById) {
          wayById = new Map();
          for (const way of world.city && Array.isArray(world.city.roads) ? world.city.roads : []) {
            if (isVehicleWay(way) && !wayById.has(way.id)) {
              wayById.set(way.id, way);
            }
          }
        }
        const way = wayById.get(hit.wayId);
        if (way) {
          return wayLimitKmh(way);
        }
        return CLASS_LIMIT[hit.cls] || 60;
      }
    }
    if (laneRef && Number.isFinite(laneRef.limit) && laneRef.limit > 0) {
      return Math.round(laneRef.limit * 3.6);
    }
    return 60;
  }

  function trackProgress(dt) {
    const reach = 60 + Math.abs(speed) * dt * 2;
    projectOnPath(geom, px, pz, progress - 30, progress + reach, proj);
    let onPath = proj.dist <= (state.offRoute ? ON_ROUTE_DIST : OFF_ROUTE_DIST);
    if (!onPath) {
      reacquireTimer -= dt;
      if (reacquireTimer <= 0) {
        reacquireTimer = REACQUIRE_PERIOD;
        projectOnPath(geom, px, pz, 0, geom.length, doorProj);
        const align = Math.cos(wrapAngle(ph - doorProj.heading));
        if (doorProj.dist <= ON_ROUTE_DIST && align > 0.3) {
          proj.s = doorProj.s;
          proj.dist = doorProj.dist;
          proj.lateral = doorProj.lateral;
          proj.heading = doorProj.heading;
          proj.seg = doorProj.seg;
          onPath = true;
        }
      }
    }
    if (onPath) {
      progress = proj.s;
      state.lateral = proj.lateral;
      const align = Math.cos(wrapAngle(ph - proj.heading));
      if (speed > 2 && align < -0.4) {
        wrongWayTime += dt;
      } else if (align > 0) {
        wrongWayTime = 0;
      }
    }
    state.wrongWay = wrongWayTime > 2.5;
    const away = !onPath || state.wrongWay;
    if (away) {
      if (!state.offRoute) {
        state.offRoute = true;
        toast('toast.offRoute', { d: `${OFF_ROUTE_FAIL} ${t('unit.m')}` }, 'warn');
      }
      state.offRouteDistance += Math.abs(speed) * dt;
      if (state.offRouteDistance >= OFF_ROUTE_FAIL) {
        addViolation('offRoute');
        finish('failed', 'offRoute');
      }
    } else if (state.offRoute) {
      state.offRoute = false;
      state.offRouteDistance = 0;
      toast('toast.backOnRoute', null, 'good');
    }
    state.offRouteLeft = Math.max(0, OFF_ROUTE_FAIL - state.offRouteDistance);
    state.progress = progress;
  }

  function trackComfort(dt, bs) {
    const k = 1 - Math.exp(-dt / 0.15);
    const kj = 1 - Math.exp(-dt / 0.3);
    const a = Number.isFinite(bs.accel) ? bs.accel : 0;
    const lat = Number.isFinite(bs.latAccel) ? bs.latAccel : 0;
    const jerk = Number.isFinite(bs.jerk) ? bs.jerk : 0;
    aSmooth += (a - aSmooth) * k;
    latSmooth += (lat - latSmooth) * k;
    jerkSmooth += (jerk - jerkSmooth) * kj;
    const excess = Math.max(0, Math.abs(aSmooth) - COMFORT_ACCEL) / 2 + Math.max(0, Math.abs(latSmooth) - COMFORT_ACCEL) / 2 + Math.max(0, Math.abs(jerkSmooth) - COMFORT_JERK) / 6;
    const bounded = Math.min(3, excess);
    state.comfortNow = Math.min(1, bounded);
    comfortPenalty += bounded * dt * COMFORT_RATE * (state.onBoard > 0 ? 1 : 0.4);
    state.comfort = Math.round(clamp(100 - comfortPenalty, 0, 100));
  }

  function isSuccessor(from, to) {
    if (to.isConnector) {
      return true;
    }
    return Array.isArray(from.next) && from.next.indexOf(to.id) >= 0;
  }

  function crossedStopLine(lane) {
    if (speed < -0.1) {
      return;
    }
    if (lane.control === 'signal' && typeof net.signalState === 'function') {
      if (net.signalState(lane.id) === 'red') {
        addViolation('redLight');
      }
    } else if (lane.control === 'stop' && minApproach > 0.8) {
      addViolation('stopSign');
    }
  }

  function checkLane() {
    if (!net || typeof net.nearestLane !== 'function') {
      return;
    }
    const fx = px + Math.sin(ph) * frontOffset;
    const fz = pz - Math.cos(ph) * frontOffset;
    const hit = net.nearestLane(fx, fz, ph);
    if (!hit || !hit.lane || Math.abs(hit.offset) > Math.max(2.5, hit.lane.width || 3.25)) {
      laneRef = null;
      state.signal = null;
      return;
    }
    const lane = hit.lane;
    const s = hit.s;
    const line = Number.isFinite(lane.stopS) ? lane.stopS + STOP_LINE_GRACE : null;
    if (lane === laneRef) {
      if (line !== null && laneS < line && s >= line) {
        crossedStopLine(lane);
      }
    } else if (laneRef && Number.isFinite(laneRef.stopS)) {
      const prevLine = laneRef.stopS + STOP_LINE_GRACE;
      if (laneS < prevLine && laneS > prevLine - 25 && isSuccessor(laneRef, lane)) {
        crossedStopLine(laneRef);
      }
    }
    if (lane !== laneRef) {
      minApproach = Infinity;
    }
    if (lane.control === 'stop' && Number.isFinite(lane.stopS) && s > lane.stopS - 25 && s <= lane.stopS + STOP_LINE_GRACE) {
      minApproach = Math.min(minApproach, Math.abs(speed));
    }
    state.signal = lane.control === 'signal' && typeof net.signalState === 'function' ? net.signalState(lane.id) : null;
    trackGiveWay(lane, s);
    laneRef = lane;
    laneS = s;
  }

  function checkSpeed(dt) {
    limitTimer += dt;
    if (limitTimer >= LIMIT_PERIOD) {
      limitTimer = 0;
      state.limit = currentLimit();
    }
    const kmh = speed * 3.6;
    state.speedKmh = kmh;
    const over = kmh - state.limit;
    state.speeding = over > 0.5;
    speedWarnTimer = Math.max(0, speedWarnTimer - dt);
    if (over > 3 && speedWarnTimer <= 0 && !speedingActive) {
      speedWarnTimer = 15;
      toast('toast.speedWarn', { limit: state.limit }, 'warn');
    }
    if (over > SPEED_MARGIN_KMH) {
      overTime += dt;
      if (speedingActive) {
        speedingTimer += dt;
      }
      if ((!speedingActive && overTime >= SPEED_HOLD) || (speedingActive && speedingTimer >= SPEED_REPEAT)) {
        speedingActive = true;
        speedingTimer = 0;
        addViolation('speeding', over > SPEED_HIGH_KMH ? FINES.speedingHigh : FINES.speeding);
      }
    } else {
      overTime = 0;
      if (over < 5) {
        speedingActive = false;
        speedingTimer = 0;
      }
    }
  }

  function checkCollisions(dt, bs) {
    collisionCooldown = Math.max(0, collisionCooldown - dt);
    const collided = bs.collided === true;
    let hit = collided && !prevCollided;
    prevCollided = collided;
    obstacleTimer += dt;
    if (!hit && traffic && typeof traffic.obstacles === 'function' && Math.abs(speed) > 1 && obstacleTimer >= OBSTACLE_PERIOD) {
      obstacleTimer = 0;
      const count = Math.min(obstacleBuf.length, traffic.obstacles(px, pz, busLength + 8, obstacleBuf) | 0);
      const bx = px - Math.sin(ph) * bodyShift;
      const bz = pz + Math.cos(ph) * bodyShift;
      for (let i = 0; i < count; i++) {
        const o = obstacleBuf[i];
        if (!o || !(o.length > 0)) {
          continue;
        }
        const dx = o.x - px;
        const dz = o.z - pz;
        if (dx * dx + dz * dz < 0.09) {
          continue;
        }
        if (obbOverlap(bx, bz, ph, busLength * 0.5 - 0.2, busWidth * 0.5 - 0.15, o.x, o.z, o.heading, o.length * 0.5 - 0.15, o.width * 0.5 - 0.1)) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      registerCollision();
    }
  }

  function registerCollision() {
    if (collisionCooldown > 0) {
      return;
    }
    collisionCooldown = COLLISION_COOLDOWN;
    comfortPenalty += 12;
    addViolation('collision');
  }

  function otherLayer(x, z) {
    if (!world || typeof world.heightAt !== 'function') {
      return false;
    }
    const y = world.heightAt(x, z);
    return Number.isFinite(y) && Math.abs(y - py) > PED_LAYER;
  }

  function checkPedestrians(dt) {
    ped.cooldown = Math.max(0, ped.cooldown - dt);
    ped.timer += dt;
    if (ped.timer < PED_PERIOD || !crowd || typeof crowd.obstacles !== 'function') {
      return;
    }
    ped.timer = 0;
    const v = Math.abs(speed);
    if (v <= PED_HIT_SPEED) {
      return;
    }
    const fx = Math.sin(ph);
    const fz = -Math.cos(ph);
    const dir = speed < 0 ? -1 : 1;
    const halfLen = busLength * 0.5;
    const halfW = busWidth * 0.5;
    const keepL = halfLen + PED_KEEP_L + PED_EDGE;
    const keepW = halfW + PED_KEEP_W + PED_EDGE;
    const pathW = halfW + PED_SIDE;
    const noseLen = Math.max(PED_NOSE, v * PED_PERIOD * 1.5 + 0.6);
    const yielding = speed > PED_YIELD_SPEED && ped.cooldown <= 0;
    const count = Math.min(pedBuf.length, crowd.obstacles(px + fx * frontOffset, pz + fz * frontOffset, busLength + PED_AHEAD * 0.5, pedBuf) | 0);
    let hit = false;
    let blocked = -1;
    for (let i = 0; i < count; i++) {
      const o = pedBuf[i];
      if (!o) {
        continue;
      }
      const dx = o.x - px + fx * bodyShift;
      const dz = o.z - pz + fz * bodyShift;
      const lon = (dx * fx + dz * fz) * dir;
      const lat = Math.abs(dx * -fz + dz * fx);
      if (lon > -halfLen && lon < keepL && lat < (lon > halfLen - noseLen ? keepW : halfW)) {
        if (!otherLayer(o.x, o.z)) {
          hit = true;
        }
        continue;
      }
      if (yielding && blocked < 0 && o.crossing >= 0 && lat < pathW) {
        const ahead = lon - halfLen;
        if (ahead >= 0 && ahead <= PED_AHEAD && !otherLayer(o.x, o.z)) {
          blocked = o.crossing;
        }
      }
    }
    if (hit) {
      registerCollision();
    }
    if (blocked >= 0 && !(blocked === ped.crossing && time - ped.crossingTime < PED_SAME_CROSSING)) {
      ped.cooldown = PED_COOLDOWN;
      ped.crossing = blocked;
      ped.crossingTime = time;
      addViolation('pedestrian');
    }
  }

  function startGiveWay(lane) {
    gwConn = null;
    gwCount = 0;
    gwFined = false;
    if (!lane || !lane.isConnector || typeof net.conflictsOf !== 'function' || typeof net.pointAt !== 'function' || !Array.isArray(net.lanes)) {
      return;
    }
    const inLane = net.lanes[lane.inLane];
    if (!inLane || inLane.rule === 'internal' || !(inLane.control === 'yield' || inLane.control === 'stop' || inLane.rule === 'right')) {
      return;
    }
    const conf = net.conflictsOf(lane);
    if (!conf || conf.length === 0) {
      return;
    }
    for (let k = 0; k + CONFLICT_STRIDE <= conf.length && gwCount < GIVEWAY_MAX; k += CONFLICT_STRIDE) {
      if (conf[k + 4] !== 1 || conf[k + 1] === CONFLICT_DIVERGE) {
        continue;
      }
      const other = net.lanes[conf[k]];
      if (!other) {
        continue;
      }
      const j = gwCount++;
      gwOther[j] = conf[k];
      gwMyEntry[j] = conf[k + 2];
      gwEntry[j] = conf[k + 3];
      gwMyExit[j] = conf[k + 6];
      net.pointAt(other, conf[k + 3], gwPoint);
      gwX[j] = gwPoint.x;
      gwZ[j] = gwPoint.z;
    }
    if (gwCount > 0) {
      gwConn = lane;
      gw.timer = 0;
    }
  }

  function trackGiveWay(lane, s) {
    if (gwConn && lane === gwConn) {
      gw.s = s;
      gw.seen = time;
      return;
    }
    if (gwConn && lane.id === gwConn.outLane) {
      gw.s = gwConn.length + s;
      gw.seen = time;
      if (gw.s - busLength > gwConn.length + 1) {
        gwConn = null;
      }
      return;
    }
    if (lane !== laneRef) {
      startGiveWay(lane);
      gw.s = s;
      gw.seen = time;
    }
  }

  function carDistance(j, o) {
    const hit = net.nearestLane(o.x, o.z, o.heading, carHit, 6);
    if (!hit || !hit.lane) {
      return Infinity;
    }
    const other = net.lanes[gwOther[j]];
    const half = (o.length > 0 ? o.length : 4.5) * 0.5;
    if (hit.lane.id === other.id) {
      return gwEntry[j] - hit.s - half;
    }
    if (hit.lane.id === other.inLane) {
      return hit.lane.length - hit.s + gwEntry[j] - half;
    }
    return Infinity;
  }

  function checkGiveWay(dt) {
    if (!gwConn || gwFined) {
      return;
    }
    if (time - gw.seen > 0.5) {
      gwConn = null;
      return;
    }
    gw.timer += dt;
    if (gw.timer < GIVEWAY_PERIOD) {
      return;
    }
    const step = gw.timer;
    gw.timer = 0;
    if (!traffic || typeof traffic.obstacles !== 'function' || typeof net.nearestLane !== 'function') {
      return;
    }
    const reach = gw.s + Math.max(0, speed) * 1.2;
    for (let j = 0; j < gwCount; j++) {
      if (reach < gwMyEntry[j] || gw.s - busLength - 0.5 > gwMyExit[j]) {
        continue;
      }
      const count = Math.min(obstacleBuf.length, traffic.obstacles(gwX[j], gwZ[j], GIVEWAY_RADIUS, obstacleBuf, py) | 0);
      for (let i = 0; i < count; i++) {
        const o = obstacleBuf[i];
        if (!o || !(o.length > 0)) {
          continue;
        }
        const id = Number.isInteger(o.id) ? o.id : -1;
        if (id < 0 || id >= GIVEWAY_IDS) {
          continue;
        }
        if (gwPrevT[id] !== time) {
          const v = Number.isFinite(o.speed) ? o.speed : 0;
          const fresh = gwPrevT[id] >= 0 && time - gwPrevT[id] <= step + 0.15;
          gwRefV[id] = fresh ? gwPrevV[id] : v;
          gwDecel[id] = fresh ? (gwPrevV[id] - v) / Math.max(step, 1e-3) : 0;
          gwPrevV[id] = v;
          gwPrevT[id] = time;
        }
        const prevV = gwRefV[id];
        if (gwDecel[id] < GIVEWAY_DECEL || prevV < 2) {
          continue;
        }
        const d = carDistance(j, o);
        if (d < -0.5 || d > Math.max(GIVEWAY_MIN_DIST, prevV * GIVEWAY_TIME)) {
          continue;
        }
        gwFined = true;
        addViolation('giveWay');
        return;
      }
    }
  }

  function checkDoors() {
    state.doorsOpen = doorsOpen;
    if (doorsOpen && Math.abs(speed) > DOOR_SPEED) {
      if (!doorViolationActive) {
        doorViolationActive = true;
        addViolation('doorsOpen');
      }
    } else if (!doorsOpen) {
      doorViolationActive = false;
    }
    if (doorsOpen && !prevDoorsOpen && Math.abs(speed) < STOP_SPEED) {
      const k = state.nextStop;
      const near = k >= 0 && Math.abs(progress - stopS[k]) < 60;
      const serving = serviceStop >= 0;
      if (!near && !serving) {
        toast('toast.notAtStop', null, 'warn');
      }
    }
    if (!doorsOpen && prevDoorsOpen && serviceStop >= 0 && !exchangeDone && exchangePhase === 'boarding') {
      toast('toast.stillBoarding', null, 'warn');
    }
    prevDoorsOpen = doorsOpen;
  }

  function stopLogic(dt) {
    while (spawnCursor < stopCount && stopS[spawnCursor] < progress + SPAWN_AHEAD) {
      spawnStop(spawnCursor);
      spawnCursor++;
    }
    const k = state.nextStop;
    state.prompt = '';
    state.promptValue = 0;
    state.atStop = false;
    if (k < 0 || state.finished) {
      state.phase = state.finished ? 'finished' : 'drive';
      return;
    }
    if (!requested[k] && alightAt[k] > 0 && stopS[k] - progress < REQUEST_AHEAD && stopS[k] - progress > 0) {
      requested[k] = 1;
      setStopRequest(true);
    }
    waitingTimer -= dt;
    if (waitingTimer <= 0) {
      waitingTimer = WAITING_PERIOD;
      state.waitingNext = waitingAt(k);
    }
    if (status[k] === PENDING && state.offRoute) {
      state.phase = 'drive';
      state.zone = ZONE_FAR;
      return;
    }
    if (status[k] === PENDING) {
      const code = zoneCheck(k);
      state.zone = code;
      const stationary = Math.abs(speed) < STOP_SPEED;
      if (code === ZONE_OK && stationary && doorsOpen && !state.offRoute) {
        beginService(k);
      } else {
        if (progress > stopS[k] + skipLine) {
          skipStop(k);
          return;
        }
        state.phase = 'drive';
        if (code === ZONE_OK) {
          state.atStop = true;
          state.prompt = stationary ? 'prompt.openDoors' : 'prompt.stopInZone';
        } else if (code === ZONE_DOORS && stationary && Math.abs(progress - stopS[k]) < 25) {
          state.prompt = 'prompt.doorsInZone';
        } else if (code === ZONE_LATERAL && stationary) {
          state.prompt = 'prompt.closerKerb';
        } else {
          const ahead = stopS[k] - progress;
          if (ahead > 5 && ahead < PROMPT_AHEAD && (state.waitingNext > 0 || alightAt[k] > 0 || k === last)) {
            state.prompt = 'prompt.stopAhead';
            state.promptValue = ahead;
          }
        }
      }
    }
    if (status[k] === SERVING) {
      state.atStop = true;
      const leftZone = progress > stopS[k] + skipLine + SKIP_MARGIN || progress < stopS[k] - skipLine - SKIP_MARGIN;
      if (!exchangeDone) {
        state.phase = exchangePhase === 'alighting' ? 'alighting' : 'boarding';
        state.prompt = exchangePhase === 'alighting' ? 'prompt.alighting' : 'prompt.boarding';
        if (leftZone || (!doorsOpen && exchangePhase === 'boarding' && Math.abs(speed) > DEPART_SPEED)) {
          completeService(k);
        }
        return;
      }
      state.phase = 'ready';
      if (doorsOpen) {
        state.prompt = 'prompt.closeDoors';
      } else if (time < timetable.dep[k] - 3) {
        state.prompt = 'prompt.waitDeparture';
        state.promptValue = clockBase + timetable.dep[k] / 3600;
      } else {
        state.prompt = 'prompt.depart';
      }
      if (leftZone || (!doorsOpen && Math.abs(speed) > DEPART_SPEED)) {
        completeService(k);
      }
    }
  }

  function updateDerived() {
    const k = state.nextStop;
    if (k >= 0) {
      const dist = Math.max(0, stopS[k] - progress);
      state.distanceToNext = dist;
      const avg = movingTime > 5 ? movingDistance / movingTime : TIMETABLE.speed;
      state.etaNext = dist / clamp(avg, 4, 12);
      state.schedNext = clockBase + timetable.arr[k] / 3600;
      state.departAt = timetable.dep[k];
      let sched;
      if (status[k] === SERVING) {
        sched = timetable.dep[k];
      } else {
        const prevDep = k > 0 ? timetable.dep[k - 1] : 0;
        sched = Math.max(prevDep, timetable.arr[k] - dist / TIMETABLE.speed);
        if (k === 0) {
          sched = timetable.arr[0];
        }
      }
      state.scheduleDelta = time - sched;
      state.delayStatus = rateDelta(state.scheduleDelta);
    } else {
      state.distanceToNext = 0;
      state.etaNext = 0;
    }
    while (turnCursor < turns.length && turns[turnCursor].s < progress - 5) {
      turnCursor++;
    }
    const turn = turns[turnCursor];
    if (turn && turn.s - progress < TURN_SHOW && !state.offRoute) {
      state.turnDir = turn.dir;
      state.turnDist = Math.max(0, turn.s - progress);
    } else {
      state.turnDir = 0;
      state.turnDist = 0;
    }
    let dirty = false;
    while (arrowCursor < arrows.length && arrows[arrowCursor].s < progress - 4) {
      arrowMesh.setMatrixAt(arrowCursor, zeroMatrix);
      arrowCursor++;
      dirty = true;
    }
    if (dirty) {
      arrowMesh.instanceMatrix.needsUpdate = true;
    }
    if (k >= 0) {
      const d = Math.abs(stopS[k] - progress);
      beacon.visible = d > 18 && d < 900 && !state.finished;
    }
  }

  function update(dt) {
    if (disposed || !(dt > 0)) {
      return;
    }
    const step = Math.min(dt, 0.1);
    zoneUniforms.uTime.value += step;
    beaconUniforms.uTime.value = zoneUniforms.uTime.value;
    if (state.finished) {
      return;
    }
    const bs = readBus();
    if (!bs) {
      return;
    }
    time += step;
    state.time = time;
    state.clock = clockBase + time / 3600;
    const travelled = Math.abs(speed) * step;
    state.distance += travelled;
    if (Math.abs(speed) > 0.5) {
      movingTime += step;
      movingDistance += travelled;
    }
    trackProgress(step);
    if (state.finished) {
      return;
    }
    trackComfort(step, bs);
    laneTimer += step;
    if (laneTimer >= LANE_PERIOD) {
      laneTimer = 0;
      checkLane();
    }
    checkSpeed(step);
    checkCollisions(step, bs);
    checkPedestrians(step);
    checkGiveWay(step);
    checkDoors();
    stopLogic(step);
    updateVirtualExchange(step);
    updateDerived();
  }

  function summary() {
    const byKind = new Map();
    for (const v of state.violations) {
      let entry = byKind.get(v.kind);
      if (!entry) {
        entry = { kind: v.kind, count: 0, fines: 0 };
        byKind.set(v.kind, entry);
      }
      entry.count++;
      entry.fines += v.fine;
    }
    const result = state.result || 'inProgress';
    const { score, stars } = scoreTrip({
      okStops,
      totalStops: stopCount,
      punctuality: state.punctuality,
      comfort: state.comfort,
      violations: state.violations,
      result
    });
    return {
      routeId: route.id,
      ref: route.ref,
      name: route.name || '',
      nameEn: route.nameEn || '',
      mode: routeMode(route),
      from: ends.from,
      to: ends.to,
      fromEn: ends.fromEn,
      toEn: ends.toEn,
      result,
      failReason: state.failReason,
      score,
      stars,
      fare: FARE_AMD,
      earnings: state.earnings,
      fines: state.fines,
      net: state.earnings - state.fines,
      passengersCarried: state.carried + initialOnBoard,
      boarded: state.carried,
      onBoard: state.onBoard,
      stopsServed: state.servedCount,
      stopsSkipped: state.skippedCount,
      stopsTotal: stopCount,
      punctuality: state.punctuality,
      comfort: state.comfort,
      duration: time - skippedTime,
      distance: state.distance,
      startClock: startHour,
      endClock: state.clock,
      violations: Array.from(byKind.values()),
      events: state.violations.map((v) => ({ kind: v.kind, fine: v.fine, time: v.time, clock: v.clock })),
      stops: records.map((r) => ({
        index: r.index,
        id: r.id,
        name: r.name,
        nameEn: r.nameEn,
        status: r.status,
        scheduled: clockBase + r.scheduled / 3600,
        delta: r.delta,
        rating: r.rating,
        boarded: r.boarded,
        alighted: r.alighted
      }))
    };
  }

  function placeAt(i) {
    const pose = stopPose(i);
    if (bus && typeof bus.place === 'function') {
      bus.place(pose.x, pose.z, pose.heading);
    }
    px = pose.x;
    pz = pose.z;
    ph = pose.heading;
    progress = pose.s;
    state.progress = progress;
    state.lateral = zoneOffset[clamp(i, 0, Math.max(0, last))];
    return pose;
  }

  function jumpToStop(index) {
    if (stopCount === 0 || state.finished) {
      return null;
    }
    const target = clamp(index | 0, 0, last);
    exchangeToken++;
    exchangeDone = false;
    exchangePhase = '';
    serviceStop = -1;
    for (let i = 0; i < target; i++) {
      if (status[i] === PENDING || status[i] === SERVING) {
        status[i] = SKIPPED;
        records[i].status = STATUS_NAMES[SKIPPED];
        if (i < last) {
          alightAt[i + 1] += alightAt[i];
        }
        alightAt[i] = 0;
      }
    }
    for (let i = target; i < stopCount; i++) {
      if (status[i] !== PENDING) {
        status[i] = PENDING;
        records[i].status = STATUS_NAMES[PENDING];
        requested[i] = 0;
      }
    }
    state.offRoute = false;
    state.offRouteDistance = 0;
    wrongWayTime = 0;
    laneRef = null;
    gwConn = null;
    const clockNow = state.clock;
    skippedTime += timetable.arr[target] - time;
    time = timetable.arr[target];
    state.time = time;
    clockBase = clockNow - time / 3600;
    state.clock = clockNow;
    collisionCooldown = COLLISION_COOLDOWN;
    prevCollided = true;
    const target0 = stopPose(target);
    if (traffic && typeof traffic.clearArea === 'function') {
      traffic.clearArea(target0.x, target0.z, 12);
    }
    const pose = placeAt(target);
    advanceStop(target);
    turnCursor = 0;
    while (spawnCursor < stopCount && stopS[spawnCursor] < progress + SPAWN_AHEAD) {
      spawnStop(spawnCursor);
      spawnCursor++;
    }
    if (!spawned[target]) {
      spawnStop(target);
    }
    for (let i = 0; i < arrows.length; i++) {
      const a = arrows[i];
      if (a.s < progress - 4) {
        arrowMesh.setMatrixAt(i, zeroMatrix);
      } else {
        posV.set(a.x, a.y, a.z);
        quat.setFromAxisAngle(upAxis, -a.heading);
        scaleV.set(a.dir < 0 ? -1.2 : 1.2, 1, 1.2);
        matrix.compose(posV, quat, scaleV);
        arrowMesh.setMatrixAt(i, matrix);
      }
    }
    arrowCursor = 0;
    while (arrowCursor < arrows.length && arrows[arrowCursor].s < progress - 4) {
      arrowCursor++;
    }
    arrowMesh.instanceMatrix.needsUpdate = true;
    return pose;
  }

  function abort(reason) {
    if (!state.finished) {
      state.finished = true;
      state.result = 'failed';
      state.failReason = reason || 'quit';
      state.phase = 'finished';
      beacon.visible = false;
    }
    return summary();
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    exchangeToken++;
    if (finishTimer !== null && typeof clearTimeout === 'function') {
      clearTimeout(finishTimer);
      finishTimer = null;
    }
    if (group.parent) {
      group.parent.remove(group);
    }
    zoneGeometry.dispose();
    zoneMaterial.dispose();
    beaconGeometry.dispose();
    beaconMaterial.dispose();
    arrowGeo.dispose();
    arrowMaterial.dispose();
    arrowMesh.dispose();
  }

  if (stopCount > 0) {
    const pose0 = stopPose(0);
    if (traffic && typeof traffic.clearArea === 'function') {
      traffic.clearArea(pose0.x, pose0.z, 12);
    }
    collisionCooldown = COLLISION_COOLDOWN;
    prevCollided = true;
    placeAt(0);
    if (stopS[0] > 150 && last > 1) {
      const n = Math.round(demand * (4 + rng() * 14));
      for (let i = 0; i < n; i++) {
        assignDestination(0);
      }
      state.onBoard = n;
      initialOnBoard = n;
    }
    spawnStop(0);
    spawnCursor = 1;
    while (spawnCursor < stopCount && stopS[spawnCursor] < progress + SPAWN_AHEAD) {
      spawnStop(spawnCursor);
      spawnCursor++;
    }
  } else {
    pointOnPath(geom, 0, point);
    if (bus && typeof bus.place === 'function') {
      bus.place(point.x, point.z, point.heading);
    }
  }
  advanceStop(0);
  if (bus && typeof bus.setDestination === 'function') {
    bus.setDestination(route.ref, ends.to, ends.toEn);
  }
  setPassengers();
  state.money = 0;
  if (stopCount > 0) {
    toast('toast.welcome', { ref: route.ref, to: ends.to }, 'info');
  }

  return {
    route,
    geometry: geom,
    turns,
    arrows,
    timetable,
    state,
    update,
    summary,
    stopPose,
    stopZone,
    jumpToStop,
    abort,
    dispose
  };
}
