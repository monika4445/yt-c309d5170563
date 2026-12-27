import { wayFootprint, railFootprint } from './roads.js';

const STEP = 5;
const BELOW_RAW = 0.05;
const SMOOTH_ITERATIONS = 2;
const BLEND_ITERATIONS = 2;
const SMOOTH_RATE = 0.5;
const ROAD_GRADE = 0.12;
const RAMP_GRADE = 0.11;
const PORTAL_GRADE = 0.2;
const FOOT_PORTAL_GRADE = 0.35;
const FOOT_GRADE = 0.25;
const STEPS_GRADE = 0.8;
const CLEARANCE = { vehicle: 5.8, rail: 6.3, foot: 3.3 };
const CLEARANCE_SPREAD = 1;
const PARALLEL_DOT = 0.9;
const PAIR_SLACK = 2;
const MAX_SHIFT = 12;
const FILL_LIMIT = 2;
const FILL_EPS = 1e-3;
const ABUTMENT_REACH = 60;
const RIM_GRADE = 0.09;
const APPROACH_DOT = 0.5;
const CONTINUE_DOT = 0.7;
const APPROACH_LEGS = 6;
const CROSS_FULL = 0.5;
const CROSS_NONE = 2;
const SOLVE_ROUNDS = 3;
const FLOAT_SWEEPS = 300;
const CELL = 16;
const KEY_SCALE = 10;
const KEY_BIAS = 1 << 24;
const KEY_SPAN = 1 << 26;
const MARGIN = 0.3;
const DIST_WEIGHT = 0.02;
const SEGMENT_STRIDE = 9;
const STATION_STRIDE = 4;
const WAY_STRIDE = 5;
const SIDE_PENALTY = 0.3;
const GROUND_PENALTY = 0.5;
const CAP_PENALTY = 0.5;
const END_SLACK = 0.5;
const ORDINARY = 0;
const BRIDGE = 1;
const TUNNEL = 2;
const FOOT_CLASSES = new Set(['footway', 'path', 'pedestrian', 'track', 'steps', 'cycleway', 'bridleway']);
const DECK_SHAPE = {
  vehicle: { grade: 0.06, curve: 0.003 },
  foot: { grade: 0.075, curve: 0.008 },
  steps: { grade: STEPS_GRADE, curve: 0.2 }
};
const DECK_MARGIN = 0.15;
const APPROACH_REACH = 150;
const RAISE_SLACK = 0.03;
const ACTIVE_EPS = 1e-3;
const OVERLAP_EPS = 0.02;
const OVERLAP_DOT = 0.8;
const PAIR_SPAN = 1 << 15;
const SHAPE_PASSES = 4;
const KINK_PASSES = 2;
const SAG_REACH = 60;

function toSampler(source) {
  if (typeof source === 'function') {
    return source;
  }
  if (source && typeof source.height === 'function') {
    return (x, z) => source.height(x, z);
  }
  return null;
}

function effectiveLayer(way) {
  if (typeof way.layer === 'number' && Number.isFinite(way.layer)) {
    return way.layer;
  }
  if (way.bridge === true) {
    return 1;
  }
  return way.tunnel === true ? -1 : 0;
}

function gradeOf(cls) {
  if (cls === 'steps') {
    return STEPS_GRADE;
  }
  return FOOT_CLASSES.has(cls) ? FOOT_GRADE : ROAD_GRADE;
}

function rampOf(cls) {
  return FOOT_CLASSES.has(cls) ? gradeOf(cls) : RAMP_GRADE;
}

function portalOf(cls) {
  if (cls === 'steps') {
    return STEPS_GRADE;
  }
  return FOOT_CLASSES.has(cls) ? FOOT_PORTAL_GRADE : PORTAL_GRADE;
}

function describeWays(city) {
  const ways = [];
  const add = (source, foot, clearance) => {
    if (!foot || !Array.isArray(source.pts) || source.pts.length < 2) {
      return;
    }
    const layer = effectiveLayer(source);
    let kind = ORDINARY;
    if (source.bridge === true && layer > 0) {
      kind = BRIDGE;
    } else if (source.tunnel === true && layer < 0) {
      kind = TUNNEL;
    }
    const shape = source.cls === 'steps' ? DECK_SHAPE.steps : FOOT_CLASSES.has(source.cls) ? DECK_SHAPE.foot : DECK_SHAPE.vehicle;
    ways.push({
      id: source.id,
      cls: source.cls,
      pts: source.pts,
      layer,
      kind,
      below: layer < 0,
      grade: gradeOf(source.cls),
      ramp: rampOf(source.cls),
      portal: portalOf(source.cls),
      deckGrade: shape.grade,
      deckCurve: shape.curve,
      clearance: clearance || (foot.vehicle ? CLEARANCE.vehicle : CLEARANCE.foot),
      half: foot.half,
      edge: foot.half + foot.sidewalk,
      outer: foot.half + foot.sidewalk + MARGIN,
      lift: foot.lift,
      sideLift: foot.sidewalkLift,
      vehicle: foot.vehicle
    });
  };
  for (const road of city.roads || []) {
    add(road, wayFootprint(road), 0);
  }
  for (const rail of city.rails || []) {
    add(rail, railFootprint(rail), CLEARANCE.rail);
  }
  return ways;
}

function linkNodes(ways) {
  const index = new Map();
  const uses = [];
  for (const way of ways) {
    const n = way.pts.length;
    way.node = new Int32Array(n);
    way.vs = new Float64Array(n);
    let s = 0;
    for (let i = 0; i < n; i++) {
      const p = way.pts[i];
      if (i > 0) {
        s += Math.hypot(p[0] - way.pts[i - 1][0], p[1] - way.pts[i - 1][1]);
      }
      way.vs[i] = s;
      const key = (Math.round(p[0] * KEY_SCALE) + KEY_BIAS) * KEY_SPAN + Math.round(p[1] * KEY_SCALE) + KEY_BIAS;
      let id = index.get(key);
      if (id === undefined) {
        id = uses.length;
        index.set(key, id);
        uses.push(0);
      }
      way.node[i] = id;
      uses[id]++;
    }
    way.length = s;
  }
  return uses;
}

function isKey(way, uses, i) {
  return i === 0 || i === way.pts.length - 1 || uses[way.node[i]] > 1;
}

function countStations(ways, uses) {
  let total = 0;
  for (const way of ways) {
    total++;
    let last = 0;
    for (let i = 1; i < way.pts.length; i++) {
      if (!isKey(way, uses, i)) {
        continue;
      }
      const length = way.vs[i] - way.vs[last];
      if (length > 1e-6) {
        total += Math.ceil(length / STEP);
      }
      last = i;
    }
  }
  return total;
}

function layStations(ways, uses) {
  const total = countStations(ways, uses);
  const net = {
    ways,
    count: total,
    ss: new Float64Array(total),
    sx: new Float64Array(total),
    sz: new Float64Array(total),
    rw: new Float64Array(total),
    hh: new Float64Array(total),
    lb: new Float64Array(total),
    ub: new Float64Array(total),
    acc: new Float64Array(total),
    cnt: new Float64Array(total),
    ff: new Float32Array(total),
    sway: new Int32Array(total),
    snode: new Int32Array(total).fill(-1),
    lowered: new Uint8Array(total)
  };
  let cursor = 0;
  const push = (w, s, x, z) => {
    net.ss[cursor] = s;
    net.sx[cursor] = x;
    net.sz[cursor] = z;
    net.sway[cursor] = w;
    return cursor++;
  };
  ways.forEach((way, w) => {
    const pts = way.pts;
    const n = pts.length;
    way.first = cursor;
    way.keyStation = new Int32Array(n).fill(-1);
    way.keyStation[0] = push(w, 0, pts[0][0], pts[0][1]);
    let previous = way.keyStation[0];
    let last = 0;
    let seg = 0;
    for (let i = 1; i < n; i++) {
      if (!isKey(way, uses, i)) {
        continue;
      }
      const start = way.vs[last];
      const length = way.vs[i] - start;
      if (length <= 1e-6) {
        way.keyStation[i] = previous;
        last = i;
        continue;
      }
      const pieces = Math.ceil(length / STEP);
      for (let k = 1; k < pieces; k++) {
        const s = start + (length * k) / pieces;
        while (seg < n - 2 && way.vs[seg + 1] < s) {
          seg++;
        }
        const span = way.vs[seg + 1] - way.vs[seg];
        const t = span > 1e-9 ? (s - way.vs[seg]) / span : 0;
        const a = pts[seg];
        const b = pts[seg + 1];
        push(w, s, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      }
      previous = push(w, way.vs[i], pts[i][0], pts[i][1]);
      way.keyStation[i] = previous;
      last = i;
    }
    way.count = cursor - way.first;
    way.keys = [];
    for (let i = 0; i < n; i++) {
      const station = way.keyStation[i];
      if (station >= 0 && way.keys[way.keys.length - 1] !== station) {
        way.keys.push(station);
      }
    }
  });
  return net;
}

function linkJunctions(net, uses) {
  const owners = new Map();
  for (const way of net.ways) {
    for (let i = 0; i < way.pts.length; i++) {
      const station = way.keyStation[i];
      const node = way.node[i];
      if (station < 0 || uses[node] < 2 || net.snode[station] === node) {
        continue;
      }
      net.snode[station] = node;
      let list = owners.get(node);
      if (!list) {
        list = [];
        owners.set(node, list);
      }
      list.push(station);
    }
  }
  const junctions = [];
  for (const way of net.ways) {
    way.joins = [];
  }
  for (const [node, list] of owners) {
    if (list.length > 1) {
      junctions.push(node);
      for (const station of list) {
        net.ways[net.sway[station]].joins.push(station);
      }
    } else {
      net.snode[list[0]] = -1;
    }
  }
  const nodeCount = uses.length;
  const nodeStart = new Int32Array(nodeCount + 1);
  for (const node of junctions) {
    nodeStart[node + 1] = owners.get(node).length;
  }
  for (let n = 0; n < nodeCount; n++) {
    nodeStart[n + 1] += nodeStart[n];
  }
  const nodeItems = new Int32Array(nodeStart[nodeCount]);
  for (const node of junctions) {
    nodeItems.set(owners.get(node), nodeStart[node]);
  }
  net.junctions = Int32Array.from(junctions);
  net.nodeStart = nodeStart;
  net.nodeItems = nodeItems;
  net.nodeValue = new Float64Array(nodeCount);
  net.nodeFloating = new Uint8Array(nodeCount);
}

function sampleRaw(net, raw) {
  const { rw, sx, sz, count } = net;
  for (let i = 0; i < count; i++) {
    rw[i] = raw(sx[i], sz[i]);
  }
  syncNodes(net, rw, 0);
  net.hh.set(rw);
}

function syncNodes(net, values, mode, include) {
  const { junctions, nodeStart, nodeItems, sway } = net;
  let changed = false;
  for (let j = 0; j < junctions.length; j++) {
    const n = junctions[j];
    let sum = 0;
    let used = 0;
    let extreme = mode > 0 ? -Infinity : Infinity;
    for (let k = nodeStart[n]; k < nodeStart[n + 1]; k++) {
      const i = nodeItems[k];
      if (include && !include[sway[i]]) {
        continue;
      }
      const v = values[i];
      sum += v;
      used++;
      if (mode > 0 ? v > extreme : v < extreme) {
        extreme = v;
      }
    }
    if (used === 0) {
      continue;
    }
    const target = mode === 0 ? sum / used : extreme;
    for (let k = nodeStart[n]; k < nodeStart[n + 1]; k++) {
      const i = nodeItems[k];
      if (include && !include[sway[i]]) {
        continue;
      }
      if (values[i] !== target) {
        if (Math.abs(values[i] - target) > 1e-7) {
          changed = true;
        }
        values[i] = target;
      }
    }
  }
  return changed;
}

function relax(net, include, iterations, project, fixed) {
  const { ways, hh, acc, cnt, junctions, nodeStart, nodeItems, sway } = net;
  for (let it = 0; it < iterations; it++) {
    for (let w = 0; w < ways.length; w++) {
      if (!include[w]) {
        continue;
      }
      const a = ways[w].first;
      const b = a + ways[w].count - 1;
      for (let i = a; i <= b; i++) {
        let sum = 0;
        let c = 0;
        if (i > a) {
          sum += hh[i - 1];
          c++;
        }
        if (i < b) {
          sum += hh[i + 1];
          c++;
        }
        acc[i] = sum;
        cnt[i] = c;
      }
    }
    for (let j = 0; j < junctions.length; j++) {
      const n = junctions[j];
      let sum = 0;
      let c = 0;
      for (let k = nodeStart[n]; k < nodeStart[n + 1]; k++) {
        const i = nodeItems[k];
        if (include[sway[i]]) {
          sum += acc[i];
          c += cnt[i];
        }
      }
      for (let k = nodeStart[n]; k < nodeStart[n + 1]; k++) {
        const i = nodeItems[k];
        if (include[sway[i]]) {
          acc[i] = sum;
          cnt[i] = c;
        }
      }
    }
    for (let w = 0; w < ways.length; w++) {
      if (!include[w]) {
        continue;
      }
      const a = ways[w].first;
      const b = a + ways[w].count;
      for (let i = a; i < b; i++) {
        if (fixed && fixed[i]) {
          continue;
        }
        if (cnt[i] > 0) {
          hh[i] += SMOOTH_RATE * (acc[i] / cnt[i] - hh[i]);
        }
        project(i);
      }
    }
    syncNodes(net, hh, 1, include);
  }
}

function deckEdges(net) {
  const edges = [];
  for (const way of net.ways) {
    if (way.kind === ORDINARY) {
      continue;
    }
    for (let k = 1; k < way.keys.length; k++) {
      const a = way.keys[k - 1];
      const b = way.keys[k];
      const d = net.ss[b] - net.ss[a];
      if (d > 1e-6) {
        edges.push(a, b, 1 / d);
      }
    }
  }
  return edges;
}

function anchorValue(net, station) {
  const node = net.snode[station];
  return node >= 0 ? net.nodeValue[node] : net.hh[station];
}

function layDecks(net) {
  const { ways, hh, ss, junctions, nodeStart, nodeItems, sway, nodeValue, nodeFloating } = net;
  const floating = [];
  for (let j = 0; j < junctions.length; j++) {
    const n = junctions[j];
    let fixed = NaN;
    let sum = 0;
    let used = 0;
    for (let k = nodeStart[n]; k < nodeStart[n + 1]; k++) {
      const i = nodeItems[k];
      sum += hh[i];
      used++;
      if (ways[sway[i]].kind === ORDINARY) {
        fixed = hh[i];
      }
    }
    nodeFloating[n] = fixed === fixed ? 0 : 1;
    nodeValue[n] = fixed === fixed ? fixed : sum / used;
    if (nodeFloating[n]) {
      floating.push(n);
    }
  }
  if (!net.deckEdges) {
    net.deckEdges = deckEdges(net);
  }
  const edges = net.deckEdges;
  if (floating.length > 0) {
    const num = new Float64Array(nodeValue.length);
    const den = new Float64Array(nodeValue.length);
    for (let sweep = 0; sweep < FLOAT_SWEEPS; sweep++) {
      for (const n of floating) {
        num[n] = 0;
        den[n] = 0;
      }
      for (let e = 0; e < edges.length; e += 3) {
        const a = edges[e];
        const b = edges[e + 1];
        const weight = edges[e + 2];
        const na = net.snode[a];
        const nb = net.snode[b];
        if (na >= 0 && nodeFloating[na]) {
          num[na] += weight * anchorValue(net, b);
          den[na] += weight;
        }
        if (nb >= 0 && nodeFloating[nb]) {
          num[nb] += weight * anchorValue(net, a);
          den[nb] += weight;
        }
      }
      let delta = 0;
      for (const n of floating) {
        if (den[n] > 0) {
          const next = num[n] / den[n];
          delta = Math.max(delta, Math.abs(next - nodeValue[n]));
          nodeValue[n] = next;
        }
      }
      if (delta < 1e-4) {
        break;
      }
    }
  }
  for (const way of ways) {
    if (way.kind === ORDINARY) {
      continue;
    }
    const keys = way.keys;
    for (let k = 1; k < keys.length; k++) {
      const a = keys[k - 1];
      const b = keys[k];
      const va = anchorValue(net, a);
      const vb = anchorValue(net, b);
      const span = ss[b] - ss[a];
      for (let i = a; i <= b; i++) {
        hh[i] = span > 1e-9 ? va + ((vb - va) * (ss[i] - ss[a])) / span : va;
      }
    }
    if (keys.length === 1) {
      hh[keys[0]] = anchorValue(net, keys[0]);
    }
  }
}

function buildGrid(net) {
  const { ways } = net;
  let total = 0;
  for (const way of ways) {
    for (let i = 1; i < way.pts.length; i++) {
      if (way.vs[i] - way.vs[i - 1] > 1e-6) {
        total++;
      }
    }
  }
  const grid = {
    count: total,
    ax: new Float64Array(total),
    az: new Float64Array(total),
    ux: new Float64Array(total),
    uz: new Float64Array(total),
    len: new Float64Array(total),
    s0: new Float64Array(total),
    way: new Int32Array(total),
    j0: new Int32Array(total),
    j1: new Int32Array(total),
    n0: new Int32Array(total),
    n1: new Int32Array(total),
    caps: new Uint8Array(total)
  };
  let g = 0;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  ways.forEach((way, w) => {
    const pts = way.pts;
    const n = pts.length;
    const closed = n > 2 && way.node[0] === way.node[n - 1];
    const end = way.first + way.count - 1;
    let lo = way.first;
    let hi = way.first;
    for (let i = 1; i < n; i++) {
      const s0 = way.vs[i - 1];
      const len = way.vs[i] - s0;
      if (len <= 1e-6) {
        continue;
      }
      const a = pts[i - 1];
      const b = pts[i];
      while (lo < end && net.ss[lo + 1] <= s0 + 1e-9) {
        lo++;
      }
      if (hi < lo) {
        hi = lo;
      }
      while (hi < end && net.ss[hi] < s0 + len - 1e-9) {
        hi++;
      }
      grid.ax[g] = a[0];
      grid.az[g] = a[1];
      grid.ux[g] = (b[0] - a[0]) / len;
      grid.uz[g] = (b[1] - a[1]) / len;
      grid.len[g] = len;
      grid.s0[g] = s0;
      grid.way[g] = w;
      grid.j0[g] = lo;
      grid.j1[g] = Math.max(hi, Math.min(end, lo + 1));
      grid.n0[g] = way.node[i - 1];
      grid.n1[g] = way.node[i];
      grid.caps[g] = (i > 1 || closed ? 1 : 0) | (i < n - 1 || closed ? 2 : 0);
      const reach = way.outer + 0.5;
      minX = Math.min(minX, a[0] - reach, b[0] - reach);
      minZ = Math.min(minZ, a[1] - reach, b[1] - reach);
      maxX = Math.max(maxX, a[0] + reach, b[0] + reach);
      maxZ = Math.max(maxZ, a[1] + reach, b[1] + reach);
      g++;
    }
  });
  if (total === 0) {
    minX = 0;
    minZ = 0;
    maxX = CELL;
    maxZ = CELL;
  }
  grid.minX = minX;
  grid.minZ = minZ;
  grid.nx = Math.max(1, Math.ceil((maxX - minX) / CELL));
  grid.nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL));
  const cells = grid.nx * grid.nz;
  const start = new Int32Array(cells + 1);
  const visit = (seg, emit) => {
    const w = grid.way[seg];
    const reach = ways[w].outer + 0.5;
    const ax = grid.ax[seg];
    const az = grid.az[seg];
    const bx = ax + grid.ux[seg] * grid.len[seg];
    const bz = az + grid.uz[seg] * grid.len[seg];
    const gx0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - minX) / CELL));
    const gx1 = Math.min(grid.nx - 1, Math.floor((Math.max(ax, bx) + reach - minX) / CELL));
    const gz0 = Math.max(0, Math.floor((Math.min(az, bz) - reach - minZ) / CELL));
    const gz1 = Math.min(grid.nz - 1, Math.floor((Math.max(az, bz) + reach - minZ) / CELL));
    const limit = reach + CELL * 0.7072;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = minX + (gx + 0.5) * CELL;
        const cz = minZ + (gz + 0.5) * CELL;
        const px = cx - ax;
        const pz = cz - az;
        const along = Math.min(grid.len[seg], Math.max(0, px * grid.ux[seg] + pz * grid.uz[seg]));
        const ex = px - grid.ux[seg] * along;
        const ez = pz - grid.uz[seg] * along;
        if (ex * ex + ez * ez <= limit * limit) {
          emit(gz * grid.nx + gx);
        }
      }
    }
  };
  for (let seg = 0; seg < total; seg++) {
    visit(seg, (cell) => {
      start[cell + 1]++;
    });
  }
  for (let c = 0; c < cells; c++) {
    start[c + 1] += start[c];
  }
  const fill = start.slice(0, cells);
  const items = new Int32Array(start[cells]);
  for (let seg = 0; seg < total; seg++) {
    visit(seg, (cell) => {
      items[fill[cell]++] = seg;
    });
  }
  grid.start = start;
  grid.items = items;
  return grid;
}

function locate(net, way, s, out) {
  const { ss } = net;
  let lo = way.first;
  let hi = way.first + way.count - 1;
  const hint = out.lo;
  if (hint >= lo && hint < hi && ss[hint] <= s && s <= ss[hint + 1]) {
    const span = ss[hint + 1] - ss[hint];
    out.hi = hint + 1;
    out.t = span > 1e-9 ? (s - ss[hint]) / span : 0;
    return out;
  }
  if (hi <= lo || s <= ss[lo]) {
    out.lo = lo;
    out.hi = lo;
    out.t = 0;
    return out;
  }
  if (s >= ss[hi]) {
    out.lo = hi;
    out.hi = hi;
    out.t = 0;
    return out;
  }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ss[mid] <= s) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const span = ss[hi] - ss[lo];
  out.lo = lo;
  out.hi = hi;
  out.t = span > 1e-9 ? (s - ss[lo]) / span : 0;
  return out;
}

function valueAt(values, spot) {
  return values[spot.lo] + (values[spot.hi] - values[spot.lo]) * spot.t;
}

function findCrossings(net, grid) {
  const { ways } = net;
  const crossings = [];
  const stamp = new Int32Array(grid.count).fill(-1);
  for (let g = 0; g < grid.count; g++) {
    const wa = grid.way[g];
    const A = ways[wa];
    if (A.layer === 0 && A.kind === ORDINARY) {
      continue;
    }
    const ax = grid.ax[g];
    const az = grid.az[g];
    const rx = grid.ux[g] * grid.len[g];
    const rz = grid.uz[g] * grid.len[g];
    const gx0 = Math.max(0, Math.floor((Math.min(ax, ax + rx) - grid.minX) / CELL));
    const gx1 = Math.min(grid.nx - 1, Math.floor((Math.max(ax, ax + rx) - grid.minX) / CELL));
    const gz0 = Math.max(0, Math.floor((Math.min(az, az + rz) - grid.minZ) / CELL));
    const gz1 = Math.min(grid.nz - 1, Math.floor((Math.max(az, az + rz) - grid.minZ) / CELL));
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = gz * grid.nx + gx;
        for (let k = grid.start[cell]; k < grid.start[cell + 1]; k++) {
          const h = grid.items[k];
          const wb = grid.way[h];
          const B = ways[wb];
          if (stamp[h] === g || wb === wa || B.layer === A.layer) {
            continue;
          }
          stamp[h] = g;
          if ((B.layer !== 0 || B.kind !== ORDINARY) && h < g) {
            continue;
          }
          if (grid.n0[g] === grid.n0[h] || grid.n0[g] === grid.n1[h] || grid.n1[g] === grid.n0[h] || grid.n1[g] === grid.n1[h]) {
            continue;
          }
          const sx = grid.ux[h] * grid.len[h];
          const sz = grid.uz[h] * grid.len[h];
          const denom = rx * sz - rz * sx;
          if (Math.abs(denom) < 1e-9) {
            continue;
          }
          const qx = grid.ax[h] - ax;
          const qz = grid.az[h] - az;
          const t = (qx * sz - qz * sx) / denom;
          const u = (qx * rz - qz * rx) / denom;
          if (t < 0 || t > 1 || u < 0 || u > 1) {
            continue;
          }
          const upper = A.layer > B.layer;
          crossings.push({
            up: upper ? wa : wb,
            upS: upper ? grid.s0[g] + t * grid.len[g] : grid.s0[h] + u * grid.len[h],
            lo: upper ? wb : wa,
            loS: upper ? grid.s0[h] + u * grid.len[h] : grid.s0[g] + t * grid.len[g]
          });
        }
      }
    }
  }
  return crossings;
}

function movableUp(way) {
  return way.kind === BRIDGE || (way.kind === ORDINARY && way.layer > 0);
}

function movableDown(way) {
  return way.kind === TUNNEL || (way.kind === ORDINARY && way.layer < 0);
}

function spreadBound(net, way, s, reach, bound, value, sign) {
  const { ss } = net;
  const first = way.first;
  const last = way.first + way.count - 1;
  const spot = locate(net, way, s, { lo: 0, hi: 0, t: 0 });
  const apply = (i) => {
    if (sign > 0 ? value > bound[i] : value < bound[i]) {
      bound[i] = value;
    }
  };
  apply(spot.lo);
  apply(spot.hi);
  for (let i = spot.lo - 1; i >= first && s - ss[i] <= reach; i--) {
    apply(i);
  }
  for (let i = spot.hi + 1; i <= last && ss[i] - s <= reach; i++) {
    apply(i);
  }
}

function clearanceBounds(net, crossings, sign) {
  const { ways, hh } = net;
  const bound = sign > 0 ? net.lb : net.ub;
  const spot = { lo: 0, hi: 0, t: 0 };
  let active = 0;
  for (const c of crossings) {
    const up = ways[c.up];
    const lo = ways[c.lo];
    const raise = movableUp(up);
    if (sign > 0 ? !raise : raise || !movableDown(lo)) {
      continue;
    }
    const hUp = valueAt(hh, locate(net, up, c.upS, spot));
    const hLo = valueAt(hh, locate(net, lo, c.loS, spot));
    const need = hLo + lo.clearance - hUp;
    if (need > MAX_SHIFT) {
      continue;
    }
    if (sign > 0) {
      spreadBound(net, up, c.upS, lo.outer + CLEARANCE_SPREAD, bound, hLo + lo.clearance, 1);
    } else {
      spreadBound(net, lo, c.loS, up.outer + CLEARANCE_SPREAD, bound, hUp - lo.clearance, -1);
    }
    if (need > 0) {
      active++;
    }
  }
  return active;
}

function crossFactors(net) {
  const { ways, hh, rw, ff, acc } = net;
  for (const way of ways) {
    const a = way.first;
    const b = a + way.count;
    for (let i = a; i < b; i++) {
      if (way.kind !== ORDINARY) {
        ff[i] = 0;
        continue;
      }
      const dev = Math.abs(hh[i] - rw[i]);
      ff[i] = Math.min(1, Math.max(0, (CROSS_NONE - dev) / (CROSS_NONE - CROSS_FULL)));
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let i = a; i < b; i++) {
        const prev = i > a ? ff[i - 1] : ff[i];
        const next = i < b - 1 ? ff[i + 1] : ff[i];
        acc[i] = Math.min(ff[i], (prev + ff[i] * 2 + next) * 0.25);
      }
      for (let i = a; i < b; i++) {
        ff[i] = acc[i];
      }
    }
  }
}

function continuation(net, station, dirX, dirZ, minDot, out, vehicle) {
  const { ways, sway, sx, sz, snode, nodeStart, nodeItems } = net;
  const node = snode[station];
  const from = node >= 0 ? nodeStart[node] : 0;
  const to = node >= 0 ? nodeStart[node + 1] : 1;
  let best = minDot;
  out.station = -1;
  for (let k = from; k < to; k++) {
    const i = node >= 0 ? nodeItems[k] : station;
    const way = ways[sway[i]];
    if (way.kind !== ORDINARY || way.vehicle !== vehicle) {
      continue;
    }
    const a = way.first;
    const b = a + way.count - 1;
    for (let step = -1; step <= 1; step += 2) {
      const j = i + step;
      if (j < a || j > b) {
        continue;
      }
      const vx = sx[j] - sx[i];
      const vz = sz[j] - sz[i];
      const len = Math.hypot(vx, vz);
      if (len < 1e-6) {
        continue;
      }
      const dot = (vx * dirX + vz * dirZ) / len;
      if (dot > best) {
        best = dot;
        out.station = i;
        out.step = step;
      }
    }
  }
  return out.station >= 0;
}

function walkApproach(net, start, dirX, dirZ, limit, visit) {
  const vehicle = net.ways[net.sway[start]].vehicle;
  const { ways, sway, ss, sx, sz } = net;
  const pick = { station: -1, step: 0 };
  let station = start;
  let distance = 0;
  let minDot = APPROACH_DOT;
  for (let leg = 0; leg < APPROACH_LEGS && distance < limit; leg++) {
    if (!continuation(net, station, dirX, dirZ, minDot, pick, vehicle)) {
      break;
    }
    const way = ways[sway[pick.station]];
    const a = way.first;
    const b = a + way.count - 1;
    let i = pick.station;
    while (distance < limit) {
      const j = i + pick.step;
      if (j < a || j > b) {
        break;
      }
      distance += Math.abs(ss[j] - ss[i]);
      const len = Math.hypot(sx[j] - sx[i], sz[j] - sz[i]);
      if (len > 1e-6) {
        dirX = (sx[j] - sx[i]) / len;
        dirZ = (sz[j] - sz[i]) / len;
      }
      visit(j, distance);
      i = j;
    }
    station = i;
    minDot = CONTINUE_DOT;
  }
}

function extendAbutments(net) {
  const { ways, hh, sx, sz, snode, nodeStart, nodeItems } = net;
  const stations = [];
  const distances = [];
  let raised = 0;
  for (const way of ways) {
    if (way.kind !== BRIDGE || way.count < 2 || !way.vehicle) {
      continue;
    }
    for (let end = 0; end < 2; end++) {
      const station = end === 0 ? way.first : way.first + way.count - 1;
      const inner = end === 0 ? station + 1 : station - 1;
      const node = snode[station];
      if (node < 0) {
        continue;
      }
      const len = Math.hypot(sx[station] - sx[inner], sz[station] - sz[inner]);
      if (len < 1e-6) {
        continue;
      }
      stations.length = 0;
      distances.length = 0;
      walkApproach(net, station, (sx[station] - sx[inner]) / len, (sz[station] - sz[inner]) / len, ABUTMENT_REACH, (j, d) => {
        stations.push(j);
        distances.push(d);
      });
      let rim = hh[station];
      let rimAt = 0;
      for (let k = 0; k < stations.length; k++) {
        const candidate = hh[stations[k]] - RIM_GRADE * distances[k];
        if (candidate > rim + 1e-6) {
          rim = candidate;
          rimAt = distances[k];
        }
      }
      if (rimAt <= 0) {
        continue;
      }
      for (let k = 0; k < stations.length && distances[k] <= rimAt; k++) {
        const target = rim + RIM_GRADE * distances[k];
        if (target > hh[stations[k]]) {
          hh[stations[k]] = target;
        }
      }
      for (let k = nodeStart[node]; k < nodeStart[node + 1]; k++) {
        if (hh[nodeItems[k]] < rim) {
          hh[nodeItems[k]] = rim;
        }
      }
      raised++;
    }
  }
  syncNodes(net, hh, 1);
  return raised;
}

function deckHeightNear(net, grid, w, x, z, dirX, dirZ) {
  const { ways, ss, hh } = net;
  const way = ways[w];
  const cx = Math.floor((x - grid.minX) / CELL);
  const cz = Math.floor((z - grid.minZ) / CELL);
  let best = -Infinity;
  for (let gz = Math.max(0, cz - 1); gz <= Math.min(grid.nz - 1, cz + 1); gz++) {
    for (let gx = Math.max(0, cx - 1); gx <= Math.min(grid.nx - 1, cx + 1); gx++) {
      const cell = gz * grid.nx + gx;
      for (let k = grid.start[cell]; k < grid.start[cell + 1]; k++) {
        const g = grid.items[k];
        const other = ways[grid.way[g]];
        if (grid.way[g] === w || other.kind !== BRIDGE || other.layer !== way.layer) {
          continue;
        }
        if (Math.abs(grid.ux[g] * dirX + grid.uz[g] * dirZ) < PARALLEL_DOT) {
          continue;
        }
        const px = x - grid.ax[g];
        const pz = z - grid.az[g];
        const along = px * grid.ux[g] + pz * grid.uz[g];
        if (along < 0 || along > grid.len[g]) {
          continue;
        }
        if (Math.abs(px * grid.uz[g] - pz * grid.ux[g]) > way.outer + other.outer + PAIR_SLACK) {
          continue;
        }
        const s = grid.s0[g] + along;
        let lo = grid.j0[g];
        let hi = grid.j1[g];
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (ss[mid] <= s) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const span = ss[hi] - ss[lo];
        const t = span > 1e-9 ? Math.min(1, Math.max(0, (s - ss[lo]) / span)) : 0;
        const y = hh[lo] + (hh[hi] - hh[lo]) * t;
        if (y > best) {
          best = y;
        }
      }
    }
  }
  return best;
}

function coupleDecks(net, grid) {
  const { ways, sx, sz, lb } = net;
  ways.forEach((way, w) => {
    if (way.kind !== BRIDGE || way.count < 2) {
      return;
    }
    const last = way.first + way.count - 1;
    for (let i = way.first; i <= last; i++) {
      const a = i > way.first ? i - 1 : i;
      const b = i < last ? i + 1 : i;
      const len = Math.hypot(sx[b] - sx[a], sz[b] - sz[a]);
      if (len < 1e-6) {
        continue;
      }
      const y = deckHeightNear(net, grid, w, sx[i], sz[i], (sx[b] - sx[a]) / len, (sz[b] - sz[a]) / len);
      if (y > lb[i]) {
        lb[i] = y;
      }
    }
  });
}

function deckFloors(net, raw) {
  const { ways, sx, sz, rw, count } = net;
  const floor = new Float64Array(count).fill(-Infinity);
  for (const way of ways) {
    if (way.kind !== BRIDGE) {
      continue;
    }
    const a = way.first;
    const b = a + way.count - 1;
    for (let i = a; i <= b; i++) {
      const p = i > a ? i - 1 : i;
      const q = i < b ? i + 1 : i;
      const len = Math.hypot(sx[q] - sx[p], sz[q] - sz[p]);
      let top = rw[i];
      if (len > 1e-6) {
        const nx = (-(sz[q] - sz[p]) / len) * way.edge;
        const nz = ((sx[q] - sx[p]) / len) * way.edge;
        top = Math.max(top, raw(sx[i] + nx, sz[i] + nz), raw(sx[i] - nx, sz[i] - nz));
      }
      floor[i] = top + DECK_MARGIN;
    }
  }
  return floor;
}

function bridgeBounds(net, crossings, grid, floors) {
  net.lb.set(floors);
  coupleDecks(net, grid);
  return clearanceBounds(net, crossings, 1);
}

function wayGrades(net, key) {
  const grades = new Float32Array(net.count);
  for (const way of net.ways) {
    grades.fill(way[key], way.first, way.first + way.count);
  }
  return grades;
}

function markApproaches(net) {
  const { ways, sx, sz } = net;
  const gentle = new Float32Array(net.count);
  for (const way of ways) {
    if (way.kind !== BRIDGE || way.count < 2 || !way.vehicle) {
      continue;
    }
    for (let end = 0; end < 2; end++) {
      const station = end === 0 ? way.first : way.first + way.count - 1;
      const inner = end === 0 ? station + 1 : station - 1;
      const len = Math.hypot(sx[station] - sx[inner], sz[station] - sz[inner]);
      if (len < 1e-6 || net.snode[station] < 0) {
        continue;
      }
      walkApproach(net, station, (sx[station] - sx[inner]) / len, (sz[station] - sz[inner]) / len, APPROACH_REACH, (j) => {
        if (gentle[j] === 0 || way.deckGrade < gentle[j]) {
          gentle[j] = way.deckGrade;
        }
      });
    }
  }
  return gentle;
}

function riseGrades(net, base, gentle) {
  const { ways, ss } = net;
  const grades = new Float32Array(net.count);
  for (const way of ways) {
    const a = way.first;
    const b = a + way.count - 1;
    for (let i = a; i < b; i++) {
      if (way.kind === BRIDGE) {
        grades[i] = way.deckGrade;
        continue;
      }
      const ds = ss[i + 1] - ss[i];
      const slope = ds > 1e-6 ? Math.abs(base[i + 1] - base[i]) / ds : 0;
      let g = way.ramp;
      if (gentle[i] > 0 || gentle[i + 1] > 0) {
        g = Math.min(g, Math.max(gentle[i], gentle[i + 1]));
      }
      grades[i] = Math.max(g, slope + RAISE_SLACK);
    }
  }
  return grades;
}

function spread(net, values, sign, grades, limit) {
  const { ways, ss, snode, sway, nodeStart, nodeItems } = net;
  syncNodes(net, values, sign);
  const n = ways.length;
  const queue = new Int32Array(n + 1);
  const queued = new Uint8Array(n);
  let head = 0;
  let tail = 0;
  const push = (w) => {
    if (!queued[w]) {
      queued[w] = 1;
      queue[tail] = w;
      tail = tail === n ? 0 : tail + 1;
    }
  };
  for (let w = 0; w < n; w++) {
    push(w);
  }
  while (head !== tail) {
    const w = queue[head];
    head = head === n ? 0 : head + 1;
    queued[w] = 0;
    const way = ways[w];
    const a = way.first;
    const b = a + way.count - 1;
    for (let i = a + 1; i <= b; i++) {
      let v = values[i - 1] - sign * grades[i - 1] * (ss[i] - ss[i - 1]);
      if (limit) {
        v = sign > 0 ? Math.min(v, limit[i]) : Math.max(v, limit[i]);
      }
      if (sign > 0 ? v > values[i] + 1e-9 : v < values[i] - 1e-9) {
        values[i] = v;
      }
    }
    for (let i = b - 1; i >= a; i--) {
      let v = values[i + 1] - sign * grades[i] * (ss[i + 1] - ss[i]);
      if (limit) {
        v = sign > 0 ? Math.min(v, limit[i]) : Math.max(v, limit[i]);
      }
      if (sign > 0 ? v > values[i] + 1e-9 : v < values[i] - 1e-9) {
        values[i] = v;
      }
    }
    const joins = way.joins;
    for (let k = 0; k < joins.length; k++) {
      const j = joins[k];
      const v = values[j];
      const node = snode[j];
      for (let m = nodeStart[node]; m < nodeStart[node + 1]; m++) {
        const i = nodeItems[m];
        if (i !== j && (sign > 0 ? v > values[i] + 1e-9 : v < values[i] - 1e-9)) {
          values[i] = v;
          push(sway[i]);
        }
      }
    }
  }
}

function linkedWays(net) {
  const { junctions, nodeStart, nodeItems, sway } = net;
  const linked = new Set();
  for (let j = 0; j < junctions.length; j++) {
    const n = junctions[j];
    for (let a = nodeStart[n]; a < nodeStart[n + 1]; a++) {
      for (let b = nodeStart[n]; b < nodeStart[n + 1]; b++) {
        if (sway[nodeItems[a]] !== sway[nodeItems[b]]) {
          linked.add(sway[nodeItems[a]] * PAIR_SPAN + sway[nodeItems[b]]);
        }
      }
    }
  }
  return linked;
}

function findOverlaps(net, grid) {
  const { ways, sx, sz, snode, sway, count } = net;
  const linked = linkedWays(net);
  const stations = [];
  const segments = [];
  const offsets = [];
  const mutual = [];
  for (let i = 0; i < count; i++) {
    const A = ways[sway[i]];
    if (A.below || !A.vehicle) {
      continue;
    }
    const first = A.first;
    const last = first + A.count - 1;
    const p = i > first ? i - 1 : i;
    const q = i < last ? i + 1 : i;
    const run = Math.hypot(sx[q] - sx[p], sz[q] - sz[p]);
    if (run < 1e-6) {
      continue;
    }
    const tx = (sx[q] - sx[p]) / run;
    const tz = (sz[q] - sz[p]) / run;
    const x = sx[i];
    const z = sz[i];
    const gx = Math.floor((x - grid.minX) / CELL);
    const gz = Math.floor((z - grid.minZ) / CELL);
    if (gx < 0 || gz < 0 || gx >= grid.nx || gz >= grid.nz) {
      continue;
    }
    const cell = gz * grid.nx + gx;
    const node = snode[i];
    for (let k = grid.start[cell]; k < grid.start[cell + 1]; k++) {
      const g = grid.items[k];
      const wb = grid.way[g];
      const B = ways[wb];
      if (wb === sway[i] || B.below || !B.vehicle || B.layer !== A.layer) {
        continue;
      }
      const parallel = Math.abs(tx * grid.ux[g] + tz * grid.uz[g]) >= OVERLAP_DOT;
      if (!parallel && !linked.has(sway[i] * PAIR_SPAN + wb)) {
        continue;
      }
      if (node >= 0 && (grid.n0[g] === node || grid.n1[g] === node)) {
        continue;
      }
      const px = x - grid.ax[g];
      const pz = z - grid.az[g];
      const along = px * grid.ux[g] + pz * grid.uz[g];
      if (along < 0 || along > grid.len[g] || Math.abs(px * grid.uz[g] - pz * grid.ux[g]) > B.half) {
        continue;
      }
      stations.push(i);
      segments.push(g);
      offsets.push(along);
      mutual.push(parallel ? 1 : 0);
    }
  }
  return { stations: Int32Array.from(stations), segments: Int32Array.from(segments), offsets: Float64Array.from(offsets), mutual: Uint8Array.from(mutual) };
}

function overlapBounds(net, grid, overlaps, values, bound, base) {
  const { ss } = net;
  const { stations, segments, offsets, mutual } = overlaps;
  let active = 0;
  for (let k = 0; k < stations.length; k++) {
    const i = stations[k];
    const g = segments[k];
    const s = grid.s0[g] + offsets[k];
    let lo = grid.j0[g];
    let hi = grid.j1[g];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ss[mid] <= s) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const span = ss[hi] - ss[lo];
    const t = span > 1e-9 ? Math.min(1, Math.max(0, (s - ss[lo]) / span)) : 0;
    const centre = values[lo] + (values[hi] - values[lo]) * t;
    const under = base[lo] + (base[hi] - base[lo]) * t;
    const other = centre + base[i] - under;
    const gap = other - values[i];
    if (gap > OVERLAP_EPS) {
      if (other > bound[i]) {
        bound[i] = other;
      }
      active++;
    } else if (gap < -OVERLAP_EPS && mutual[k]) {
      if (values[lo] - gap > bound[lo]) {
        bound[lo] = values[lo] - gap;
      }
      if (values[hi] - gap > bound[hi]) {
        bound[hi] = values[hi] - gap;
      }
      active++;
    }
  }
  return active;
}

function deckPaths(net) {
  const { ways, snode, sway, nodeStart, nodeItems, ss } = net;
  const isEnd = (i) => {
    const way = ways[sway[i]];
    return i === way.first || i === way.first + way.count - 1;
  };
  const partner = (station) => {
    const node = snode[station];
    if (node < 0 || nodeStart[node + 1] - nodeStart[node] !== 2) {
      return -1;
    }
    const way = ways[sway[station]];
    for (let k = nodeStart[node]; k < nodeStart[node + 1]; k++) {
      const other = nodeItems[k];
      const next = ways[sway[other]];
      if (other !== station && next !== way && next.kind === BRIDGE && isEnd(other) && next.layer === way.layer && next.deckGrade === way.deckGrade) {
        return other;
      }
    }
    return -1;
  };
  const used = new Uint8Array(ways.length);
  const paths = [];
  ways.forEach((way, w) => {
    if (way.kind !== BRIDGE || way.count < 2 || used[w]) {
      return;
    }
    used[w] = 1;
    const chain = [[w, false]];
    const extend = (from, append) => {
      let station = from;
      for (;;) {
        const other = partner(station);
        if (other < 0 || used[sway[other]]) {
          return;
        }
        const ow = sway[other];
        const next = ways[ow];
        used[ow] = 1;
        const startsHere = other === next.first;
        if (append) {
          chain.push([ow, !startsHere]);
        } else {
          chain.unshift([ow, startsHere]);
        }
        station = startsHere ? next.first + next.count - 1 : next.first;
      }
    };
    extend(way.first + way.count - 1, true);
    extend(way.first, false);
    const stations = [];
    const along = [];
    let total = 0;
    let previous = -1;
    for (const [cw, reversed] of chain) {
      const cway = ways[cw];
      const a = cway.first;
      const b = a + cway.count - 1;
      for (let k = 0; k < cway.count; k++) {
        const i = reversed ? b - k : a + k;
        if (k === 0 && previous >= 0) {
          previous = i;
          continue;
        }
        if (previous >= 0) {
          total += Math.abs(ss[i] - ss[previous]);
        }
        stations.push(i);
        along.push(total);
        previous = i;
      }
    }
    paths.push({ stations: Int32Array.from(stations), along: Float64Array.from(along), grade: way.deckGrade, curve: way.deckCurve });
  });
  return paths;
}

function upperHull(xs, ys, n, hull) {
  let m = 0;
  for (let k = 0; k < n; k++) {
    while (m >= 2) {
      const a = hull[m - 2];
      const b = hull[m - 1];
      if ((ys[b] - ys[a]) * (xs[k] - xs[a]) <= (ys[k] - ys[a]) * (xs[b] - xs[a])) {
        m--;
      } else {
        break;
      }
    }
    hull[m++] = k;
  }
  return m;
}

function shapeDeck(net, path, scratch) {
  const { hh, lb } = net;
  const { stations, along, grade, curve } = path;
  const n = stations.length;
  if (n < 2) {
    return;
  }
  const length = along[n - 1];
  const { line, high, hull } = scratch;
  const chord = length > 1e-9 ? (hh[stations[n - 1]] - hh[stations[0]]) / length : 0;
  const tilt = Math.max(-grade, Math.min(grade, chord));
  const fall = grade + tilt;
  const rise = grade - tilt;
  for (let k = 0; k < n; k++) {
    line[k] = hh[stations[k]] - tilt * along[k];
  }
  for (let k = 0; k < n; k++) {
    high[k] = Math.max(line[k], line[0] - fall * along[k], line[n - 1] - rise * (length - along[k]));
  }
  for (let m = 0; m < n; m++) {
    const top = lb[stations[m]] - tilt * along[m];
    if (!(top > line[m] + ACTIVE_EPS)) {
      continue;
    }
    for (let k = 0; k < n; k++) {
      const d = Math.abs(along[k] - along[m]);
      const slope = k > m ? fall : rise;
      const reach = slope / curve;
      const v = top - (d <= reach ? 0.5 * curve * d * d : slope * (d - 0.5 * reach));
      if (v > high[k]) {
        high[k] = v;
      }
    }
  }
  const count = upperHull(along, high, n, hull);
  let h = 0;
  for (let k = 0; k < n; k++) {
    while (h < count - 2 && along[hull[h + 1]] < along[k]) {
      h++;
    }
    const a = hull[h];
    const b = hull[Math.min(h + 1, count - 1)];
    const span = along[b] - along[a];
    const y = span > 1e-9 ? high[a] + ((high[b] - high[a]) * (along[k] - along[a])) / span : Math.max(high[a], high[b]);
    hh[stations[k]] = Math.max(y, high[k]) + tilt * along[k];
  }
}

function shapeDecks(net, paths, scratch) {
  for (let pass = 0; pass < SHAPE_PASSES; pass++) {
    for (const path of paths) {
      shapeDeck(net, path, scratch);
    }
    if (!syncNodes(net, net.hh, 1)) {
      return;
    }
  }
}

function smoothSag(net, chain, along, curve, caps, scratch) {
  const { hh } = net;
  const n = chain.length;
  const { line, hull } = scratch;
  for (let k = 0; k < n; k++) {
    line[k] = hh[chain[k]] - 0.5 * curve * along[k] * along[k];
  }
  const count = upperHull(along, line, n, hull);
  let h = 0;
  for (let k = 0; k < n; k++) {
    while (h < count - 2 && along[hull[h + 1]] < along[k]) {
      h++;
    }
    const a = hull[h];
    const b = hull[Math.min(h + 1, count - 1)];
    const span = along[b] - along[a];
    const y = (span > 1e-9 ? line[a] + ((line[b] - line[a]) * (along[k] - along[a])) / span : line[k]) + 0.5 * curve * along[k] * along[k];
    const i = chain[k];
    if (y > hh[i]) {
      hh[i] = Math.min(y, Math.max(hh[i], caps[i]));
    }
  }
}

function smoothSags(net, paths, caps) {
  const { ways, sway, sx, sz, snode } = net;
  const chain = [];
  const along = [];
  const scratch = { line: [], hull: [] };
  let smoothed = 0;
  for (const path of paths) {
    const { stations } = path;
    const n = stations.length;
    const way = ways[sway[stations[0]]];
    if (!way.vehicle || n < 2) {
      continue;
    }
    for (let end = 0; end < 2; end++) {
      const e = end === 0 ? stations[0] : stations[n - 1];
      const inner = end === 0 ? stations[1] : stations[n - 2];
      const len = Math.hypot(sx[e] - sx[inner], sz[e] - sz[inner]);
      if (snode[e] < 0 || len < 1e-6) {
        continue;
      }
      chain.length = 0;
      along.length = 0;
      walkApproach(net, e, (sx[e] - sx[inner]) / len, (sz[e] - sz[inner]) / len, SAG_REACH, (j, d) => {
        chain.push(j);
        along.push(-d);
      });
      if (chain.length === 0) {
        continue;
      }
      chain.reverse();
      along.reverse();
      chain.push(e);
      along.push(0);
      for (let k = 1; k < n; k++) {
        const m = end === 0 ? k : n - 1 - k;
        const d = end === 0 ? path.along[m] : path.along[n - 1] - path.along[m];
        if (d > SAG_REACH) {
          break;
        }
        chain.push(stations[m]);
        along.push(d);
      }
      smoothSag(net, chain, along, path.curve, caps, scratch);
      smoothed++;
    }
  }
  syncNodes(net, net.hh, 1);
  return smoothed;
}

function deckCaps(net, all) {
  const { ways, hh, sway, snode, nodeStart, nodeItems, count } = net;
  const caps = new Float64Array(count).fill(Infinity);
  for (let i = 0; i < count; i++) {
    const way = ways[sway[i]];
    if (way.kind !== BRIDGE && !(all && way.below)) {
      continue;
    }
    let free = !all && way.kind === BRIDGE;
    if (free) {
      const node = snode[i];
      free = false;
      if (node >= 0) {
        for (let k = nodeStart[node]; k < nodeStart[node + 1]; k++) {
          if (ways[sway[nodeItems[k]]].kind === ORDINARY) {
            free = true;
          }
        }
      }
    }
    if (!free) {
      caps[i] = hh[i];
    }
  }
  syncNodes(net, caps, -1);
  return caps;
}

function crossingCaps(net, crossings) {
  const { ways, hh, count } = net;
  const caps = new Float64Array(count).fill(Infinity);
  for (const c of crossings) {
    const up = ways[c.up];
    const lo = ways[c.lo];
    if (!movableUp(up) || lo.kind !== ORDINARY || lo.below) {
      continue;
    }
    const spot = locate(net, lo, c.loS, { lo: 0, hi: 0, t: 0 });
    spreadBound(net, lo, c.loS, up.outer + CLEARANCE_SPREAD, caps, valueAt(hh, spot), -1);
  }
  syncNodes(net, caps, -1);
  return caps;
}

function combineCaps(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (b[i] < a[i]) {
      a[i] = b[i];
    }
  }
  return a;
}

function lowerBelow(net, crossings, grades, portals) {
  const { ways, hh, ub, lowered, sway, count } = net;
  ub.fill(Infinity);
  const active = clearanceBounds(net, crossings, -1);
  const floor = new Float64Array(count);
  const caps = new Float64Array(count);
  const work = new Float64Array(count);
  const cone = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const below = ways[sway[i]].below;
    floor[i] = below ? -Infinity : hh[i];
    caps[i] = below ? Infinity : hh[i];
  }
  syncNodes(net, floor, 1);
  syncNodes(net, caps, -1);
  for (let i = 0; i < count; i++) {
    work[i] = Math.max(floor[i], Math.min(hh[i], ub[i]));
    cone[i] = floor[i];
  }
  spread(net, work, -1, grades, floor);
  spread(net, cone, 1, portals, caps);
  for (let i = 0; i < count; i++) {
    const v = Math.max(work[i], cone[i]);
    if (v < hh[i] - 1e-3) {
      hh[i] = v;
      lowered[i] = 1;
    }
    if (ub[i] < hh[i]) {
      ub[i] = hh[i];
    }
  }
  return active;
}

function raiseTo(net, values) {
  const { hh, count } = net;
  for (let i = 0; i < count; i++) {
    if (values[i] > hh[i]) {
      hh[i] = values[i];
    }
  }
  syncNodes(net, hh, 1);
}

function fillDips(net, values, limit) {
  const { ways, hh, sway, snode, nodeStart, nodeItems, count } = net;
  const region = new Int32Array(count).fill(-1);
  const stack = [];
  const members = [];
  let filled = 0;
  for (let seed = 0; seed < count; seed++) {
    if (region[seed] >= 0 || values[seed] - hh[seed] <= FILL_EPS) {
      continue;
    }
    region[seed] = seed;
    stack.push(seed);
    members.length = 0;
    let worst = 0;
    while (stack.length > 0) {
      const i = stack.pop();
      members.push(i);
      worst = Math.max(worst, values[i] - hh[i]);
      const way = ways[sway[i]];
      const visit = (j) => {
        if (region[j] < 0 && values[j] - hh[j] > FILL_EPS) {
          region[j] = seed;
          stack.push(j);
        }
      };
      if (i > way.first) {
        visit(i - 1);
      }
      if (i < way.first + way.count - 1) {
        visit(i + 1);
      }
      const node = snode[i];
      if (node >= 0) {
        for (let k = nodeStart[node]; k < nodeStart[node + 1]; k++) {
          visit(nodeItems[k]);
        }
      }
    }
    if (worst <= limit) {
      for (const i of members) {
        hh[i] = values[i];
      }
      filled++;
    }
  }
  syncNodes(net, hh, 1);
  return filled;
}

function solveProfiles(net, grid, raw) {
  const { ways, hh, rw, lb, ub, lowered, count, sway, snode, nodeStart, nodeItems } = net;
  const ordinary = new Uint8Array(ways.length);
  const open = new Uint8Array(ways.length);
  ways.forEach((way, w) => {
    ordinary[w] = way.kind === ORDINARY ? 1 : 0;
    open[w] = way.kind === BRIDGE ? 0 : 1;
  });
  relax(net, ordinary, SMOOTH_ITERATIONS, (i) => {
    const floor = rw[i] - BELOW_RAW;
    if (hh[i] < floor) {
      hh[i] = floor;
    }
  });
  const base = Float64Array.from(hh);
  const crossings = findCrossings(net, grid);
  const pinned = crossingCaps(net, crossings);
  const abutments = extendAbutments(net);
  for (let i = 0; i < count; i++) {
    if (hh[i] > pinned[i]) {
      hh[i] = pinned[i];
    }
  }
  const floors = deckFloors(net, raw);
  const plain = wayGrades(net, 'grade');
  const ramps = wayGrades(net, 'ramp');
  const rise = riseGrades(net, base, markApproaches(net));
  const overlaps = findOverlaps(net, grid);
  const paths = deckPaths(net);
  let longest = 2;
  for (const path of paths) {
    longest = Math.max(longest, path.stations.length);
  }
  const scratch = { line: new Float64Array(longest), high: new Float64Array(longest), hull: new Int32Array(longest) };
  const work = new Float64Array(count);
  let fills = 0;
  let raisedCrossings = 0;
  let coupled = 0;
  for (let round = 0; round < SOLVE_ROUNDS; round++) {
    layDecks(net);
    raisedCrossings = bridgeBounds(net, crossings, grid, floors);
    coupled = overlapBounds(net, grid, overlaps, hh, lb, base);
    shapeDecks(net, paths, scratch);
    const caps = combineCaps(deckCaps(net, false), pinned);
    for (let i = 0; i < count; i++) {
      work[i] = Math.min(caps[i], Math.max(hh[i], lb[i]));
    }
    spread(net, work, 1, rise, caps);
    raiseTo(net, work);
    work.set(hh);
    spread(net, work, 1, ramps, caps);
    fills = fillDips(net, work, FILL_LIMIT);
  }
  const sags = smoothSags(net, paths, pinned);
  const portals = wayGrades(net, 'portal');
  const loweredCrossings = lowerBelow(net, crossings, plain, portals);
  for (const way of ways) {
    if (way.below) {
      for (let i = way.first; i < way.first + way.count; i++) {
        rise[i] = Math.max(rise[i], portals[i]);
      }
    }
  }
  const fixed = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const node = snode[i];
    if (node < 0) {
      continue;
    }
    for (let k = nodeStart[node]; k < nodeStart[node + 1]; k++) {
      if (ways[sway[nodeItems[k]]].kind === BRIDGE) {
        fixed[i] = 1;
      }
    }
  }
  relax(
    net,
    open,
    BLEND_ITERATIONS,
    (i) => {
      const way = ways[sway[i]];
      if (way.kind === ORDINARY && !lowered[i] && hh[i] < rw[i] - BELOW_RAW) {
        hh[i] = rw[i] - BELOW_RAW;
      }
      if (hh[i] < lb[i]) {
        hh[i] = lb[i];
      }
      if (hh[i] > ub[i]) {
        hh[i] = ub[i];
      }
    },
    fixed
  );
  for (let pass = 0; pass < KINK_PASSES; pass++) {
    const caps = combineCaps(deckCaps(net, true), pinned);
    work.set(hh);
    coupled = overlapBounds(net, grid, overlaps, hh, work, base);
    for (let i = 0; i < count; i++) {
      work[i] = Math.min(caps[i], work[i]);
    }
    spread(net, work, 1, rise, caps);
    raiseTo(net, work);
  }
  crossFactors(net);
  return { crossings: crossings.length, raisedCrossings, loweredCrossings, abutments, fills, decks: paths.length, sags, overlaps: overlaps.stations.length, coupled };
}

function packStations(net) {
  const { ss, hh, ff, rw, count } = net;
  const packed = new Float32Array(count * STATION_STRIDE);
  for (let i = 0; i < count; i++) {
    const o = i * STATION_STRIDE;
    packed[o] = ss[i];
    packed[o + 1] = hh[i];
    packed[o + 2] = ff[i];
    packed[o + 3] = rw[i];
  }
  return packed;
}

function packSegments(grid) {
  const packed = new Float32Array(grid.count * SEGMENT_STRIDE);
  for (let g = 0; g < grid.count; g++) {
    const o = g * SEGMENT_STRIDE;
    packed[o] = grid.ax[g];
    packed[o + 1] = grid.az[g];
    packed[o + 2] = grid.ux[g];
    packed[o + 3] = grid.uz[g];
    packed[o + 4] = grid.len[g];
    packed[o + 5] = grid.s0[g];
    packed[o + 6] = grid.j0[g];
    packed[o + 7] = grid.j1[g];
    packed[o + 8] = grid.way[g] * 4 + grid.caps[g];
  }
  return packed;
}

function packWays(ways) {
  const packed = new Float32Array(ways.length * WAY_STRIDE);
  ways.forEach((way, w) => {
    const o = w * WAY_STRIDE;
    packed[o] = way.half + MARGIN;
    packed[o + 1] = way.outer;
    packed[o + 2] = way.lift;
    packed[o + 3] = way.sideLift;
    packed[o + 4] = way.kind;
  });
  return packed;
}

function stationSpot(st, way, s, out) {
  let lo = way.first;
  let hi = way.first + way.count - 1;
  const hint = out.lo;
  if (hint >= lo && hint < hi && st[hint * STATION_STRIDE] <= s && s <= st[(hint + 1) * STATION_STRIDE]) {
    lo = hint;
    hi = hint + 1;
  } else if (hi <= lo || s <= st[lo * STATION_STRIDE]) {
    hi = lo;
  } else if (s >= st[hi * STATION_STRIDE]) {
    lo = hi;
  } else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (st[mid * STATION_STRIDE] <= s) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
  }
  const span = st[hi * STATION_STRIDE] - st[lo * STATION_STRIDE];
  out.lo = lo;
  out.hi = hi;
  out.t = span > 1e-6 ? Math.min(1, Math.max(0, (s - st[lo * STATION_STRIDE]) / span)) : 0;
  return out;
}

function stationValue(st, spot, field) {
  const a = st[spot.lo * STATION_STRIDE + field];
  return a + (st[spot.hi * STATION_STRIDE + field] - a) * spot.t;
}

export function createDriveSurface({ city, groundHeight, rawHeight }) {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const ground = toSampler(groundHeight);
  if (!ground) {
    throw new Error('createDriveSurface needs a groundHeight sampler');
  }
  const raw = toSampler(rawHeight) || ground;
  const ways = describeWays(city);
  const uses = linkNodes(ways);
  const net = layStations(ways, uses);
  linkJunctions(net, uses);
  sampleRaw(net, raw);
  const grid = buildGrid(net);
  const solveStats = solveProfiles(net, grid, raw);
  const byId = new Map();
  ways.forEach((way, w) => {
    if (!byId.has(way.id)) {
      byId.set(way.id, w);
    }
  });
  const st = packStations(net);
  const seg = packSegments(grid);
  const wayData = packWays(ways);
  const cellStart = grid.start;
  const cellItems = grid.items;
  const gridX = grid.minX;
  const gridZ = grid.minZ;
  const gridNx = grid.nx;
  const gridNz = grid.nz;
  const picked = new Float64Array(2);
  const spot = { lo: 0, hi: 0, t: 0 };
  const profiles = new Map();

  function pick(x, z, hintY) {
    let pickWay = -1;
    let pickY = NaN;
    let bestScore = Infinity;
    let covered = false;
    let rawHere = NaN;
    const hinted = typeof hintY === 'number' && hintY === hintY;
    const gx = Math.floor((x - gridX) / CELL);
    const gz = Math.floor((z - gridZ) / CELL);
    if (gx >= 0 && gz >= 0 && gx < gridNx && gz < gridNz) {
      const cell = gz * gridNx + gx;
      const end = cellStart[cell + 1];
      for (let k = cellStart[cell]; k < end; k++) {
        const o = cellItems[k] * SEGMENT_STRIDE;
        const px = x - seg[o];
        const pz = z - seg[o + 1];
        const ux = seg[o + 2];
        const uz = seg[o + 3];
        const len = seg[o + 4];
        const code = seg[o + 8] | 0;
        let along = px * ux + pz * uz;
        let dist = Math.abs(px * uz - pz * ux);
        let capped = false;
        if (along < 0) {
          if ((code & 1) !== 0) {
            dist = Math.sqrt(px * px + pz * pz);
            capped = true;
          } else if (along < -END_SLACK) {
            continue;
          }
          along = 0;
        } else if (along > len) {
          if ((code & 2) !== 0) {
            const ex = px - ux * len;
            const ez = pz - uz * len;
            dist = Math.sqrt(ex * ex + ez * ez);
            capped = true;
          } else if (along > len + END_SLACK) {
            continue;
          }
          along = len;
        }
        const wo = (code >> 2) * WAY_STRIDE;
        if (dist > wayData[wo + 1]) {
          continue;
        }
        const s = seg[o + 5] + along;
        let lo = seg[o + 6];
        let hi = seg[o + 7];
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (st[mid * STATION_STRIDE] <= s) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const a = lo * STATION_STRIDE;
        const b = hi * STATION_STRIDE;
        const span = st[b] - st[a];
        let t = span > 1e-6 ? (s - st[a]) / span : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        let y = st[a + 1] + (st[b + 1] - st[a + 1]) * t;
        const f = st[a + 2] + (st[b + 2] - st[a + 2]) * t;
        if (f > 0) {
          if (rawHere !== rawHere) {
            rawHere = raw(x, z);
          }
          y += f * (rawHere - (st[a + 3] + (st[b + 3] - st[a + 3]) * t));
        }
        const kerb = dist > wayData[wo];
        y += kerb ? wayData[wo + 3] : wayData[wo + 2];
        const kind = wayData[wo + 4];
        if (kind === ORDINARY) {
          covered = true;
        }
        let score = hinted ? Math.abs(y - hintY) : kind === TUNNEL ? Infinity : -y;
        score += dist * DIST_WEIGHT + (kerb ? SIDE_PENALTY : 0) + (capped ? CAP_PENALTY : 0);
        if (score < bestScore || pickWay < 0) {
          if (score < bestScore) {
            bestScore = score;
          }
          pickWay = code >> 2;
          pickY = y;
        }
      }
    }
    if (!covered) {
      const y = ground(x, z);
      const score = hinted ? Math.abs(y - hintY) + GROUND_PENALTY : -y;
      if (pickWay < 0 || score < bestScore) {
        pickWay = -1;
        pickY = y;
      }
    }
    picked[0] = pickY;
    picked[1] = pickWay;
    return pickY;
  }

  function heightAt(x, z, hintY) {
    return pick(x, z, hintY);
  }

  const shared = { wayId: 0, cls: '', bridge: false, tunnel: false, y: 0 };

  function roadAt(x, z, hintY, out) {
    pick(x, z, hintY);
    const w = picked[1];
    if (w < 0) {
      return null;
    }
    const way = ways[w];
    const target = out || shared;
    target.wayId = way.id;
    target.cls = way.cls;
    target.bridge = way.kind === BRIDGE;
    target.tunnel = way.kind === TUNNEL;
    target.y = picked[0];
    return target;
  }

  function centreAt(w, s) {
    return stationValue(st, stationSpot(st, ways[w], s, spot), 1);
  }

  function heightOn(w, s, x, z) {
    stationSpot(st, ways[w], s, spot);
    const base = stationValue(st, spot, 1);
    const f = stationValue(st, spot, 2);
    if (f <= 0) {
      return base;
    }
    return base + f * (raw(x, z) - stationValue(st, spot, 3));
  }

  function profile(wayId) {
    const w = byId.get(wayId);
    if (w === undefined) {
      return null;
    }
    let heights = profiles.get(w);
    if (!heights) {
      const way = ways[w];
      heights = new Float32Array(way.pts.length);
      for (let i = 0; i < way.pts.length; i++) {
        heights[i] = centreAt(w, way.vs[i]);
      }
      profiles.set(w, heights);
    }
    return heights;
  }

  function isBridge(wayId) {
    const w = byId.get(wayId);
    return w !== undefined && ways[w].kind === BRIDGE;
  }

  function isTunnel(wayId) {
    const w = byId.get(wayId);
    return w !== undefined && ways[w].kind === TUNNEL;
  }

  function layerOf(wayId) {
    const w = byId.get(wayId);
    return w === undefined ? 0 : ways[w].layer;
  }

  function drape(wayId) {
    const w = byId.get(wayId);
    if (w === undefined) {
      return null;
    }
    const way = ways[w];
    return {
      wayId: way.id,
      bridge: way.kind === BRIDGE,
      tunnel: way.kind === TUNNEL,
      layer: way.layer,
      length: way.length,
      centre: (s) => centreAt(w, s),
      height: (s, x, z) => heightOn(w, s, x, z),
      ground
    };
  }

  for (const way of ways) {
    way.node = null;
    way.keyStation = null;
    way.keys = null;
    way.joins = null;
  }
  const finished = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    heightAt,
    roadAt,
    profile,
    isBridge,
    isTunnel,
    layerOf,
    drape,
    groundAt: ground,
    rawAt: raw,
    stats: {
      ways: ways.length,
      stations: net.count,
      segments: grid.count,
      junctions: net.junctions.length,
      ...solveStats,
      buildMs: Math.round(finished - started)
    }
  };
}
