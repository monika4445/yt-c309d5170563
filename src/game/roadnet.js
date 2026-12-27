import * as graphModule from '../graph.js';
import * as roadsModule from '../roads.js';
import { createRng } from '../rng.js';
import {
  wrapAngle,
  headingOf,
  nodeKey,
  cumulative,
  roundCorners,
  clipPolyline,
  resample,
  offsetPolyline,
  arcLengths,
  bezierConnector,
  minRadius,
  circumRadius,
  segmentIntersect,
  pointSegment,
  firstCrossing,
  closestApproach,
  separationProfile,
  crossZone,
  distanceToPolyline,
  bbox,
  createFloatPool,
  offsetKept
} from './net-geom.js';
import { createSignalEngine, signalStateName, SIGNAL_RED } from './net-signals.js';

export const CONFLICT_CROSS = 1;
export const CONFLICT_MERGE = 2;
export const CONFLICT_DIVERGE = 3;
export const CONFLICT_STRIDE = 7;

const DRIVABLE = new Set([
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'residential', 'unclassified', 'living_street', 'service'
]);
const CLASS_RANK = { motorway: 7, trunk: 6, primary: 5, secondary: 4, tertiary: 3, unclassified: 2, residential: 2, living_street: 1, service: 0 };
const CLASS_WEIGHT = { motorway: 1, trunk: 1, primary: 1, secondary: 0.95, tertiary: 0.75, unclassified: 0.4, residential: 0.3, living_street: 0.06, service: 0.05 };
const STYLE_WIDTH = { motorway: 14, trunk: 12, primary: 11, secondary: 9, tertiary: 8, residential: 6.5, unclassified: 6, living_street: 5, service: 4.5 };
const LIMIT_KMH = { living_street: 20, service: 20, residential: 40 };
const ROUNDABOUT_TAGS = new Set(['roundabout', 'circular', 'mini_roundabout']);
const SPUR_CLASSES = new Set(['service']);
const KMH = 1 / 3.6;
const URBAN_KMH = 60;
const LINK_WIDTH = 6;
const CORNER_RADIUS = 9;
const RESAMPLE_STEP = 8;
const MIN_LANE = 0.6;
const MIN_CENTRE_OFFSET = 1.2;
const STOP_MARGIN = 1.0;
const SETBACK_MAX = 25;
const SIGNAL_SNAP = 25;
const SIGNAL_NEAR = 12;
const MIDBLOCK_CLEAR = 40;
const MIDBLOCK_MERGE = 20;
const MIDBLOCK_SETBACK = 2.6;
const CROSS_BAND = 4;
const LAT_ACCEL = 2.2;
const MIN_TURN_SPEED = 2.5;
const SEPARATION = 2.3;
const NEAR_MISS = 2.3;
const GRID_CELL = 32;
const POINT_CELL = 32;
const POINT_REACH = 14;
const NODE_CELL = 32;
const SIGN_REACH = 60;
const INTERNAL_MAX = 90;
const UTURN = 2.97;
const STRAIGHT_LIMIT = 0.61;
const TURN_FLAG = { left: 1, straight: 2, right: 4 };
const TURN_WEIGHT = { straight: 1, right: 0.38, left: 0.3 };
const GROUP_LANE = 9;
const MICRO_APPROACH = 3;
const STOP_CLEARANCE = 2.6;
const stopPoint = { x: 0, z: 0 };
const stopDist = { d: 0, s: 0 };
const GROUP_SPAN = 24;
const TWIN_CELL = 32;
const TWIN_DOT = -0.7;
const TWIN_MIN_BAND = 2.35;
const twinHit = { t: 0, d2: 0, side: 0 };

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function directionOf(way) {
  if (typeof graphModule.wayDirection === 'function') {
    return graphModule.wayDirection(way);
  }
  if (way.oneway === true) {
    return 1;
  }
  if (way.oneway === -1) {
    return -1;
  }
  return ROUNDABOUT_TAGS.has(way.junction) ? 1 : 0;
}

function wayWidth(way) {
  const style = typeof roadsModule.roadStyle === 'function' ? roadsModule.roadStyle(way) : null;
  if (style) {
    if (style.surface !== 'asphalt') {
      return style.width;
    }
    if (typeof roadsModule.carriageWidth === 'function') {
      return roadsModule.carriageWidth(way, style);
    }
  }
  if (typeof way.lanes === 'number' && way.lanes > 0) {
    return Math.min(24, Math.max(3.5, way.lanes * 3.3));
  }
  if (way.cls.endsWith('_link')) {
    return LINK_WIDTH;
  }
  return STYLE_WIDTH[way.cls] || 6;
}

function baseClass(cls) {
  return cls.endsWith('_link') ? cls.slice(0, -5) : cls;
}

function rankOf(cls) {
  const base = CLASS_RANK[baseClass(cls)] ?? 1;
  return cls.endsWith('_link') ? base - 0.5 : base;
}

function weightOf(cls) {
  const base = CLASS_WEIGHT[baseClass(cls)] ?? 0.3;
  return cls.endsWith('_link') ? base * 0.85 : base;
}

function limitOf(way) {
  if (typeof way.maxspeed === 'number' && way.maxspeed > 0) {
    return way.maxspeed * KMH;
  }
  return (LIMIT_KMH[baseClass(way.cls)] ?? URBAN_KMH) * KMH;
}

function layerOf(way) {
  if (typeof way.layer === 'number' && Number.isFinite(way.layer)) {
    return way.layer;
  }
  if (way.bridge === true) {
    return 1;
  }
  return way.tunnel === true ? -1 : 0;
}

function laneLayout(way, width, oneway) {
  const tag = typeof way.lanes === 'number' && way.lanes > 0 ? Math.round(way.lanes) : 0;
  if (oneway) {
    const nF = tag || (width >= 9 ? 2 : 1);
    return { nF, nB: 0, band: width / nF };
  }
  if (tag) {
    let f = way.lanesFwd > 0 ? Math.round(way.lanesFwd) : 0;
    let b = way.lanesBwd > 0 ? Math.round(way.lanesBwd) : 0;
    if (!f && !b) {
      f = Math.max(1, Math.ceil(tag / 2));
      b = Math.max(1, Math.floor(tag / 2));
    } else if (!f) {
      f = Math.max(1, tag - b);
    } else if (!b) {
      b = Math.max(1, tag - f);
    }
    return { nF: f, nB: b, band: width / Math.max(tag, f + b) };
  }
  return { nF: 1, nB: 1, band: width / 2 };
}

function parseTurnLanes(value, count) {
  if (typeof value !== 'string' || count < 1) {
    return null;
  }
  const parts = value.split('|');
  if (parts.length !== count) {
    return null;
  }
  const out = new Uint8Array(count);
  for (let q = 0; q < count; q++) {
    let flags = 0;
    for (const token of parts[count - 1 - q].split(';')) {
      const t = token.trim();
      if (t === 'left' || t === 'slight_left' || t === 'sharp_left') {
        flags |= TURN_FLAG.left;
      } else if (t === 'right' || t === 'slight_right' || t === 'sharp_right') {
        flags |= TURN_FLAG.right;
      } else if (t !== 'reverse') {
        flags |= TURN_FLAG.straight;
      }
    }
    out[q] = flags || TURN_FLAG.straight;
  }
  return out;
}

function collectWays(roads) {
  const ways = [];
  const byOsm = new Map();
  for (const src of roads) {
    if (!src || !DRIVABLE.has(src.cls) || !Array.isArray(src.pts) || src.pts.length < 2) {
      continue;
    }
    const dirRaw = directionOf(src);
    const reversed = dirRaw === -1;
    const oneway = dirRaw !== 0;
    const n = src.pts.length;
    const xs = new Float64Array(n);
    const zs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = src.pts[reversed ? n - 1 - i : i];
      xs[i] = p[0];
      zs[i] = p[1];
    }
    const width = wayWidth(src);
    const layout = laneLayout(src, width, oneway);
    const way = {
      index: ways.length,
      src,
      id: src.id,
      cls: src.cls,
      name: src.name || null,
      rank: rankOf(src.cls),
      weight: weightOf(src.cls),
      limit: limitOf(src),
      xs,
      zs,
      vs: cumulative(xs, zs),
      n,
      reversed,
      oneway,
      roundabout: ROUNDABOUT_TAGS.has(src.junction) || (dirRaw === 1 && src.oneway !== true && src.oneway !== -1),
      layer: layerOf(src),
      width,
      nF: layout.nF,
      nB: layout.nB,
      band: layout.band,
      turnLanes: oneway && !reversed ? parseTurnLanes(src.turnLanes, layout.nF) : null,
      inc0: 0,
      links: []
    };
    ways.push(way);
    if (!byOsm.has(src.id)) {
      byOsm.set(src.id, way);
    }
  }
  return { ways, byOsm };
}

function makeNode(nodes, x, z, layer) {
  const id = nodes.length;
  nodes.push({ id, x, z, layer, deg: 0, ends: [], ctrl: -1, junction: -1, connectors: [], conflictPairs: -1, group: null });
  return id;
}

function buildNodes(ways) {
  let total = 0;
  for (const w of ways) {
    w.inc0 = total;
    total += w.n;
  }
  const incWay = new Int32Array(total);
  const incIdx = new Int32Array(total);
  const incNode = new Int32Array(total).fill(-1);
  const chain = new Int32Array(total).fill(-1);
  const heads = new Map();
  for (const w of ways) {
    for (let i = 0; i < w.n; i++) {
      const inc = w.inc0 + i;
      incWay[inc] = w.index;
      incIdx[inc] = i;
      const key = nodeKey(w.xs[i], w.zs[i]);
      const head = heads.get(key);
      if (head !== undefined) {
        chain[inc] = head;
      }
      heads.set(key, inc);
    }
  }
  const nodes = [];
  const members = [];
  const parent = [];
  const roots = new Map();
  const isEnd = (inc) => incIdx[inc] === 0 || incIdx[inc] === ways[incWay[inc]].n - 1;
  const find = (q) => {
    while (parent[q] !== q) {
      parent[q] = parent[parent[q]];
      q = parent[q];
    }
    return q;
  };
  for (const head of heads.values()) {
    members.length = 0;
    for (let k = head; k >= 0; k = chain[k]) {
      members.push(k);
    }
    if (members.length === 1) {
      const inc = members[0];
      if (isEnd(inc)) {
        const w = ways[incWay[inc]];
        const i = incIdx[inc];
        incNode[inc] = makeNode(nodes, w.xs[i], w.zs[i], w.layer);
      }
      continue;
    }
    parent.length = members.length;
    for (let q = 0; q < members.length; q++) {
      parent[q] = q;
    }
    for (let p = 0; p < members.length; p++) {
      for (let q = p + 1; q < members.length; q++) {
        const a = members[p];
        const b = members[q];
        if (ways[incWay[a]].layer === ways[incWay[b]].layer || isEnd(a) || isEnd(b)) {
          const ra = find(p);
          const rb = find(q);
          if (ra !== rb) {
            parent[rb] = ra;
          }
        }
      }
    }
    roots.clear();
    const counts = new Map();
    for (let q = 0; q < members.length; q++) {
      const r = find(q);
      counts.set(r, (counts.get(r) || 0) + 1);
    }
    for (let q = 0; q < members.length; q++) {
      const r = find(q);
      const inc = members[q];
      if (counts.get(r) < 2 && !isEnd(inc)) {
        continue;
      }
      let id = roots.get(r);
      if (id === undefined) {
        const w = ways[incWay[inc]];
        const i = incIdx[inc];
        id = makeNode(nodes, w.xs[i], w.zs[i], w.layer);
        roots.set(r, id);
      }
      incNode[inc] = id;
    }
  }
  for (let inc = 0; inc < total; inc++) {
    const node = incNode[inc];
    if (node >= 0) {
      nodes[node].deg += isEnd(inc) ? 1 : 2;
    }
  }
  return { nodes, incWay, incIdx, incNode };
}

function createNodeGrid(nodes) {
  const cells = new Map();
  const add = (node) => {
    const key = Math.floor(node.x / NODE_CELL) * 100000 + Math.floor(node.z / NODE_CELL);
    let list = cells.get(key);
    if (!list) {
      list = [];
      cells.set(key, list);
    }
    list.push(node.id);
  };
  nodes.forEach(add);
  const near = (x, z, r, visit) => {
    const x0 = Math.floor((x - r) / NODE_CELL);
    const x1 = Math.floor((x + r) / NODE_CELL);
    const z0 = Math.floor((z - r) / NODE_CELL);
    const z1 = Math.floor((z + r) / NODE_CELL);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const list = cells.get(gx * 100000 + gz);
        if (list) {
          for (const id of list) {
            const node = nodes[id];
            const d = Math.hypot(node.x - x, node.z - z);
            if (d <= r) {
              visit(node, d);
            }
          }
        }
      }
    }
  };
  return { add, near };
}

function mappedIndex(way, idx) {
  if (typeof idx !== 'number' || idx < 0 || idx >= way.n) {
    return -1;
  }
  return way.reversed ? way.n - 1 - idx : idx;
}

function mapSignals(W, G, sig) {
  const { nodes, incNode } = G;
  const grid = createNodeGrid(nodes);
  const controllers = [];
  const claims = [];
  const clusters = Array.isArray(sig.junctions) ? sig.junctions : [];
  const clusterCtrl = new Map();
  for (const cluster of clusters) {
    if (!(cluster.signals > 0)) {
      continue;
    }
    const pts = Array.isArray(cluster.nodes) && cluster.nodes.length ? cluster.nodes : [[cluster.x, cluster.z]];
    const ctrl = { id: -1, kind: 'junction', cluster: cluster.id, x: cluster.x, z: cluster.z, nodes: [], approaches: [], crossings: [], lights: [] };
    const picks = [];
    for (const p of pts) {
      let best = null;
      let bestD = Infinity;
      grid.near(p[0], p[1], SIGNAL_SNAP, (node, d) => {
        if (node.deg >= 3) {
          if (d < bestD) {
            bestD = d;
            best = node;
          }
          if (d <= SIGNAL_NEAR) {
            picks.push({ node, d });
          }
        }
      });
      if (best) {
        picks.push({ node: best, d: bestD });
      }
    }
    if (picks.length === 0) {
      continue;
    }
    ctrl.id = controllers.length;
    controllers.push(ctrl);
    clusterCtrl.set(cluster.id, ctrl);
    for (const pick of picks) {
      claims.push({ ctrl: ctrl.id, node: pick.node.id, d: pick.d });
    }
  }
  claims.sort((a, b) => a.d - b.d);
  for (const claim of claims) {
    const node = nodes[claim.node];
    if (node.ctrl < 0) {
      node.ctrl = claim.ctrl;
      controllers[claim.ctrl].nodes.push(node.id);
    }
  }
  const live = controllers.filter((c) => c.nodes.length > 0);
  live.forEach((c, i) => {
    c.id = i;
    for (const id of c.nodes) {
      nodes[id].ctrl = i;
    }
  });
  controllers.length = 0;
  controllers.push(...live);
  const ctrlNear = (x, z, r) => {
    let best = -1;
    let bestD = Infinity;
    grid.near(x, z, r, (node, d) => {
      if (node.ctrl >= 0 && d < bestD) {
        bestD = d;
        best = node.ctrl;
      }
    });
    return best;
  };
  const midblocks = [];
  const orphan = (item, isCrossing) => {
    const way = W.byOsm.get(item.wayId);
    if (!way) {
      return;
    }
    if (ctrlNear(item.x, item.z, MIDBLOCK_CLEAR) >= 0) {
      return;
    }
    const idx = mappedIndex(way, item.idx);
    if (idx < 0) {
      return;
    }
    const inc = way.inc0 + idx;
    const nodeId = incNode[inc];
    if (nodeId >= 0 && nodes[nodeId].deg >= 3) {
      const ctrl = { id: controllers.length, kind: 'junction', cluster: -1, x: nodes[nodeId].x, z: nodes[nodeId].z, nodes: [nodeId], approaches: [], crossings: [], lights: [] };
      controllers.push(ctrl);
      nodes[nodeId].ctrl = ctrl.id;
      grid.add(nodes[nodeId]);
      return;
    }
    if (idx === 0 || idx === way.n - 1) {
      return;
    }
    for (const m of midblocks) {
      if (Math.hypot(m.x - item.x, m.z - item.z) < MIDBLOCK_MERGE) {
        return;
      }
    }
    let id = nodeId;
    if (id < 0) {
      id = makeNode(nodes, way.xs[idx], way.zs[idx], way.layer);
      nodes[id].deg = 2;
      incNode[inc] = id;
    }
    const ctrl = { id: controllers.length, kind: 'midblock', cluster: -1, x: nodes[id].x, z: nodes[id].z, nodes: [id], approaches: [], crossings: [], lights: [], isCrossing };
    controllers.push(ctrl);
    nodes[id].ctrl = ctrl.id;
    grid.add(nodes[id]);
    midblocks.push(ctrl);
  };
  for (const s of Array.isArray(sig.signals) ? sig.signals : []) {
    const ctrl = s.junctionId !== null && s.junctionId !== undefined ? clusterCtrl.get(s.junctionId) : null;
    if (!ctrl || ctrl.nodes.length === 0 || ctrl.id < 0 || controllers[ctrl.id] !== ctrl) {
      orphan(s, false);
    }
  }
  for (const c of Array.isArray(sig.crossings) ? sig.crossings : []) {
    if (c.priority === 'signals' || c.kind === 'traffic_signals') {
      orphan(c, true);
    }
  }
  return { controllers, grid };
}

function buildLinks(W, G) {
  const { nodes, incNode } = G;
  const links = [];
  const idxs = [];
  for (const way of W.ways) {
    idxs.length = 0;
    for (let i = 0; i < way.n; i++) {
      if (incNode[way.inc0 + i] >= 0) {
        idxs.push(i);
      }
    }
    for (let k = 1; k < idxs.length; k++) {
      let i0 = idxs[k - 1];
      const i1 = idxs[k];
      let a = incNode[way.inc0 + i0];
      const b = incNode[way.inc0 + i1];
      if (a === b) {
        if (i1 - i0 < 2) {
          continue;
        }
        const mid = (i0 + i1) >> 1;
        const id = makeNode(nodes, way.xs[mid], way.zs[mid], way.layer);
        incNode[way.inc0 + mid] = id;
        pushLink(links, way, i0, mid, a, id);
        i0 = mid;
        a = id;
      }
      pushLink(links, way, i0, i1, a, b);
    }
  }
  for (const node of nodes) {
    node.ends.length = 0;
  }
  for (const link of links) {
    nodes[link.a].ends.push({ link, atStart: true, ux: 0, uz: 0, sb: 0 });
    nodes[link.b].ends.push({ link, atStart: false, ux: 0, uz: 0, sb: 0 });
  }
  for (const node of nodes) {
    node.deg = node.ends.length;
    for (const end of node.ends) {
      endDirection(end);
    }
  }
  return links;
}

function pruneSpurs(G, links, classes) {
  const { nodes } = G;
  const dead = new Uint8Array(links.length);
  const queue = [];
  for (const node of nodes) {
    if (node.ends.length === 1) {
      queue.push(node.id);
    }
  }
  let removed = 0;
  while (queue.length) {
    const node = nodes[queue.pop()];
    if (node.ends.length !== 1 || node.ctrl >= 0) {
      continue;
    }
    const end = node.ends[0];
    const link = end.link;
    if (dead[link.id] || !classes.has(link.way.cls)) {
      continue;
    }
    dead[link.id] = 1;
    removed++;
    node.ends.length = 0;
    const other = nodes[end.atStart ? link.b : link.a];
    other.ends = other.ends.filter((e) => e.link !== link);
    if (other.ends.length === 1) {
      queue.push(other.id);
    }
  }
  if (removed === 0) {
    return links;
  }
  const gone = new Set(links.filter((link) => dead[link.id]));
  const kept = links.filter((link) => !dead[link.id]);
  for (const link of gone) {
    link.way.links = link.way.links.filter((l) => !gone.has(l));
  }
  kept.forEach((link, i) => {
    link.id = i;
  });
  for (const node of nodes) {
    node.deg = node.ends.length;
  }
  return kept;
}

function pushLink(links, way, i0, i1, a, b) {
  const length = way.vs[i1] - way.vs[i0];
  if (length < 0.05) {
    return;
  }
  const link = { id: links.length, way, i0, i1, a, b, length, sb0: 0, sb1: 0, fwd: [], bwd: [], cx: null, cz: null };
  links.push(link);
  way.links.push(link);
}

function endDirection(end) {
  const link = end.link;
  const w = link.way;
  const start = end.atStart ? link.i0 : link.i1;
  const stop = end.atStart ? link.i1 : link.i0;
  const step = end.atStart ? 1 : -1;
  const x0 = w.xs[start];
  const z0 = w.zs[start];
  const want = Math.min(6, link.length * 0.5);
  let j = start;
  while (j !== stop) {
    j += step;
    if (Math.hypot(w.xs[j] - x0, w.zs[j] - z0) >= want) {
      break;
    }
  }
  let dx = w.xs[j] - x0;
  let dz = w.zs[j] - z0;
  const len = Math.hypot(dx, dz) || 1;
  dx /= len;
  dz /= len;
  end.ux = dx;
  end.uz = dz;
}

function computeSetbacks(G, controllers) {
  for (const node of G.nodes) {
    const ends = node.ends;
    const deg = ends.length;
    if (deg <= 1) {
      continue;
    }
    if (node.ctrl >= 0 && controllers[node.ctrl].kind === 'midblock') {
      for (const e of ends) {
        e.sb = MIDBLOCK_SETBACK;
      }
      continue;
    }
    if (deg === 2) {
      const [e0, e1] = ends;
      const cos = e0.ux * e1.ux + e0.uz * e1.uz;
      const defl = Math.PI - Math.acos(Math.max(-1, Math.min(1, cos)));
      const hw = Math.max(e0.link.way.width, e1.link.way.width) * 0.5;
      const shift = Math.abs(e0.link.way.width - e1.link.way.width);
      const sb = Math.max(0.8, Math.min(12, 1 + hw * Math.tan(Math.min(defl, 1.2) * 0.5) + 0.8 * shift));
      e0.sb = sb;
      e1.sb = sb;
      continue;
    }
    for (const e of ends) {
      const hwe = e.link.way.width * 0.5;
      let sb = 1;
      for (const f of ends) {
        if (f === e) {
          continue;
        }
        const cos = Math.max(-1, Math.min(1, e.ux * f.ux + e.uz * f.uz));
        const theta = Math.acos(cos);
        if (theta > 2.97) {
          continue;
        }
        const hwf = f.link.way.width * 0.5;
        const need = theta < Math.PI / 2 ? (hwf + STOP_MARGIN + hwe * Math.cos(theta)) / Math.max(Math.sin(theta), 0.25) : hwf + STOP_MARGIN;
        if (need > sb) {
          sb = need;
        }
      }
      e.sb = Math.min(SETBACK_MAX, sb);
    }
  }
  for (const node of G.nodes) {
    for (const e of node.ends) {
      if (e.atStart) {
        e.link.sb0 = e.sb;
      } else {
        e.link.sb1 = e.sb;
      }
    }
  }
}

function laneHeadingAt(pts, fromEnd) {
  const n = pts.length / 2;
  if (!fromEnd) {
    let j = 1;
    while (j < n - 1 && Math.hypot(pts[j * 2] - pts[0], pts[j * 2 + 1] - pts[1]) < 1.5) {
      j++;
    }
    return headingOf(pts[j * 2] - pts[0], pts[j * 2 + 1] - pts[1]);
  }
  const lx = pts[n * 2 - 2];
  const lz = pts[n * 2 - 1];
  let j = n - 2;
  while (j > 0 && Math.hypot(lx - pts[j * 2], lz - pts[j * 2 + 1]) < 1.5) {
    j--;
  }
  return headingOf(lx - pts[j * 2], lz - pts[j * 2 + 1]);
}

function newLane(ctx, props, pts, ws) {
  const s = arcLengths(pts, ctx.alloc(pts.length / 2));
  const n = pts.length / 2;
  const length = Math.max(s[n - 1], 0.01);
  const lane = {
    id: ctx.lanes.length,
    roadId: props.roadId,
    linkId: props.linkId,
    dir: props.dir,
    index: props.index,
    cls: props.cls,
    name: props.name || null,
    rank: props.rank,
    limit: props.limit,
    width: props.width,
    offset: props.offset || 0,
    pts,
    s,
    length,
    from: props.from,
    to: props.to,
    next: [],
    prev: [],
    isConnector: !!props.isConnector,
    control: 'none',
    stopS: length,
    stopBack: 0,
    signalId: -1,
    group: -1,
    sign: null,
    rule: null,
    prio: props.rank * 2,
    internal: false,
    main: false,
    weight: props.weight,
    layer: props.layer,
    roundabout: !!props.roundabout,
    oneway: !!props.oneway,
    ws: ws || null,
    y: null,
    vcap: null,
    crossings: null,
    conf: null,
    vconf: null,
    siblings: null,
    junction: -1,
    node: props.node ?? -1,
    inLane: props.inLane ?? -1,
    outLane: props.outLane ?? -1,
    turn: props.turn || null,
    turnAngle: props.turnAngle || 0,
    startHeading: laneHeadingAt(pts, false),
    endHeading: laneHeadingAt(pts, true)
  };
  ctx.lanes.push(lane);
  return lane;
}

function curvatureCaps(lane) {
  const pts = lane.pts;
  const n = pts.length / 2;
  if (n < 3) {
    return;
  }
  let caps = null;
  for (let i = 1; i < n - 1; i++) {
    const r = circumRadius(pts[i * 2 - 2], pts[i * 2 - 1], pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3]);
    const v = Math.max(MIN_TURN_SPEED, Math.sqrt(LAT_ACCEL * r));
    if (v < lane.limit) {
      if (!caps) {
        caps = new Float32Array(n).fill(Infinity);
      }
      caps[i] = v;
    }
  }
  lane.vcap = caps;
}

function buildTwinIndex(ways) {
  const cells = new Map();
  let maxWidth = 0;
  for (const way of ways) {
    if (!way.oneway) {
      continue;
    }
    maxWidth = Math.max(maxWidth, way.width);
    for (let i = 0; i < way.n - 1; i++) {
      const x0 = Math.floor(Math.min(way.xs[i], way.xs[i + 1]) / TWIN_CELL);
      const x1 = Math.floor(Math.max(way.xs[i], way.xs[i + 1]) / TWIN_CELL);
      const z0 = Math.floor(Math.min(way.zs[i], way.zs[i + 1]) / TWIN_CELL);
      const z1 = Math.floor(Math.max(way.zs[i], way.zs[i + 1]) / TWIN_CELL);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const key = gx * 100000 + gz;
          let list = cells.get(key);
          if (!list) {
            list = [];
            cells.set(key, list);
          }
          list.push(way.index, i);
        }
      }
    }
  }
  return { cells, maxWidth };
}

function twinRoom(ctx, way, xs, zs) {
  const index = ctx.twins;
  if (!index || !way.oneway) {
    return null;
  }
  const n = xs.length;
  const half = way.width * 0.5;
  const reach = half + index.maxWidth * 0.5 + 0.5;
  let room = null;
  for (let k = 0; k < n; k++) {
    const kp = k > 0 ? k - 1 : k;
    const kn = k < n - 1 ? k + 1 : k;
    let tx = xs[kn] - xs[kp];
    let tz = zs[kn] - zs[kp];
    const tl = Math.hypot(tx, tz);
    if (tl < 1e-6) {
      continue;
    }
    tx /= tl;
    tz /= tl;
    const x = xs[k];
    const z = zs[k];
    let best = Infinity;
    const gx0 = Math.floor((x - reach) / TWIN_CELL);
    const gx1 = Math.floor((x + reach) / TWIN_CELL);
    const gz0 = Math.floor((z - reach) / TWIN_CELL);
    const gz1 = Math.floor((z + reach) / TWIN_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = index.cells.get(gx * 100000 + gz);
        if (!list) {
          continue;
        }
        for (let q = 0; q < list.length; q += 2) {
          const other = ctx.ways[list[q]];
          if (other === way || other.layer !== way.layer) {
            continue;
          }
          const i = list[q + 1];
          const ax = other.xs[i];
          const az = other.zs[i];
          const bx = other.xs[i + 1];
          const bz = other.zs[i + 1];
          const sl = Math.hypot(bx - ax, bz - az);
          if (sl < 1e-6 || ((bx - ax) * tx + (bz - az) * tz) / sl > TWIN_DOT) {
            continue;
          }
          pointSegment(x, z, ax, az, bx, bz, twinHit);
          const qx = ax + (bx - ax) * twinHit.t - x;
          const qz = az + (bz - az) * twinHit.t - z;
          if (-tz * qx + tx * qz >= 0) {
            continue;
          }
          const d = Math.sqrt(twinHit.d2);
          const limit = half + other.width * 0.5;
          if (d >= limit) {
            continue;
          }
          const share = (d * way.width) / (way.width + other.width);
          if (share < best) {
            best = share;
          }
        }
      }
    }
    if (best < half) {
      if (!room) {
        room = new Float64Array(n).fill(half);
      }
      room[k] = best;
    }
  }
  return room;
}

function buildLinkLanes(ctx, link) {
  const way = link.way;
  const n = link.i1 - link.i0 + 1;
  const xs = new Array(n);
  const zs = new Array(n);
  const ws = new Array(n);
  for (let k = 0; k < n; k++) {
    xs[k] = way.xs[link.i0 + k];
    zs[k] = way.zs[link.i0 + k];
    ws[k] = way.vs[link.i0 + k];
  }
  const round = roundCorners(xs, zs, ws, CORNER_RADIUS);
  const s = cumulative(round.xs, round.zs);
  const L = s[s.length - 1];
  let a = link.sb0;
  let b = link.sb1;
  if (a + b > L - MIN_LANE) {
    const k = Math.max(0, L - MIN_LANE) / (a + b || 1);
    a *= k;
    b *= k;
  }
  const clip = clipPolyline(round.xs, round.zs, round.ws, s, a, Math.max(a, L - b));
  const c = resample(clip.xs, clip.zs, clip.ws, RESAMPLE_STEP);
  link.cx = c.xs;
  link.cz = c.zs;
  const common = {
    roadId: way.id,
    linkId: link.id,
    cls: way.cls,
    name: way.name,
    rank: way.rank,
    limit: way.limit,
    width: way.band,
    weight: way.weight,
    layer: way.layer,
    roundabout: way.roundabout,
    oneway: way.oneway,
    dir: 1,
    index: 0,
    offset: 0,
    from: link.a,
    to: link.b
  };
  const keptWs = () => {
    const ws = ctx.alloc(offsetKept.length);
    for (let q = 0; q < offsetKept.length; q++) {
      ws[q] = c.ws[offsetKept[q]];
    }
    return ws;
  };
  const shiftF = way.oneway ? 0 : Math.max(0, MIN_CENTRE_OFFSET - (way.width * 0.5 - (way.nF - 0.5) * way.band));
  const shiftB = Math.max(0, MIN_CENTRE_OFFSET - (way.width * 0.5 - (way.nB - 0.5) * way.band));
  const room = twinRoom(ctx, way, c.xs, c.zs);
  let offsets = null;
  if (room) {
    ctx.squeezed++;
    offsets = new Float64Array(c.xs.length);
  }
  for (let j = 0; j < way.nF; j++) {
    common.dir = 1;
    common.index = j;
    common.offset = way.width * 0.5 - (j + 0.5) * way.band + shiftF;
    common.from = link.a;
    common.to = link.b;
    let source = common.offset;
    if (room) {
      const half = way.width * 0.5;
      const floor = Math.min(half, way.nF * TWIN_MIN_BAND - half);
      for (let k = 0; k < offsets.length; k++) {
        const band = (half + Math.max(room[k], floor)) / way.nF;
        offsets[k] = half - (j + 0.5) * band;
      }
      source = offsets;
      common.offset = offsets[offsets.length >> 1];
    }
    const pts = offsetPolyline(c.xs, c.zs, source, false, ctx.alloc);
    const lane = newLane(ctx, common, pts, keptWs());
    curvatureCaps(lane);
    link.fwd.push(lane.id);
  }
  for (let j = 0; j < way.nB; j++) {
    common.dir = -1;
    common.index = j;
    common.offset = way.width * 0.5 - (j + 0.5) * way.band + shiftB;
    common.from = link.b;
    common.to = link.a;
    const pts = offsetPolyline(c.xs, c.zs, common.offset, true, ctx.alloc);
    const lane = newLane(ctx, common, pts, keptWs());
    curvatureCaps(lane);
    link.bwd.push(lane.id);
  }
  for (const list of [link.fwd, link.bwd]) {
    for (const id of list) {
      ctx.lanes[id].siblings = list;
    }
  }
}

function arriving(end) {
  return end.atStart ? end.link.bwd : end.link.fwd;
}

function departing(end) {
  return end.atStart ? end.link.fwd : end.link.bwd;
}

function farNode(end) {
  return end.atStart ? end.link.b : end.link.a;
}

function applySigns(ctx, W, sig) {
  const { nodes } = ctx;
  const signs = Array.isArray(sig.stopSigns) ? sig.stopSigns : [];
  let applied = 0;
  const mark = (laneIds, kind) => {
    for (const id of laneIds) {
      const lane = ctx.lanes[id];
      if (!lane.sign || kind === 'stop') {
        lane.sign = kind;
      }
    }
    if (laneIds.length) {
      applied++;
    }
  };
  const forwardFrom = (way, k, kind) => {
    let travelled = 0;
    for (let q = k; q < way.links.length; q++) {
      const link = way.links[q];
      if (nodes[link.b].deg >= 3 || nodes[link.b].ctrl >= 0) {
        mark(link.fwd, kind);
        return;
      }
      travelled += link.length;
      if (travelled > SIGN_REACH) {
        return;
      }
    }
  };
  const backwardFrom = (way, k, kind) => {
    let travelled = 0;
    for (let q = k; q >= 0; q--) {
      const link = way.links[q];
      if (nodes[link.a].deg >= 3 || nodes[link.a].ctrl >= 0) {
        mark(link.bwd, kind);
        return;
      }
      travelled += link.length;
      if (travelled > SIGN_REACH) {
        return;
      }
    }
  };
  for (const item of signs) {
    const way = W.byOsm.get(item.wayId);
    if (!way || way.links.length === 0) {
      continue;
    }
    const idx = mappedIndex(way, item.idx);
    if (idx < 0) {
      continue;
    }
    const kind = item.kind === 'stop' ? 'stop' : 'give_way';
    let direction = item.direction === 'forward' ? 1 : item.direction === 'backward' ? -1 : 0;
    if (way.reversed && direction !== 0) {
      direction = -direction;
    }
    let k = way.links.findIndex((l) => l.i0 <= idx && idx <= l.i1);
    if (k < 0) {
      continue;
    }
    if (direction === 1) {
      if (way.links[k].i0 === idx && k > 0) {
        k--;
      }
      forwardFrom(way, k, kind);
    } else if (direction === -1) {
      if (way.links[k].i1 === idx && k + 1 < way.links.length) {
        k++;
      }
      backwardFrom(way, k, kind);
    } else {
      const link = way.links[k];
      const atNodeEnd = link.i1 === idx;
      const atNodeStart = link.i0 === idx;
      if (atNodeEnd || atNodeStart) {
        const nodeId = atNodeEnd ? link.b : link.a;
        if (nodes[nodeId].deg >= 3) {
          for (const end of nodes[nodeId].ends) {
            if (end.link.way === way) {
              mark(arriving(end), kind);
            }
          }
          continue;
        }
      }
      const toEnd = way.vs[link.i1] - way.vs[idx];
      const toStart = way.vs[idx] - way.vs[link.i0];
      if (toEnd <= toStart) {
        forwardFrom(way, k, kind);
      } else {
        backwardFrom(way, k, kind);
      }
    }
  }
  return applied;
}

function assignControls(ctx) {
  const { nodes, lanes, controllers } = ctx;
  for (const node of nodes) {
    const deg = node.ends.length;
    if (deg < 3 && node.ctrl < 0) {
      continue;
    }
    const approaches = node.ends.filter((e) => arriving(e).length > 0);
    let maxRank = -Infinity;
    let minRank = Infinity;
    let hasRoundabout = false;
    for (const e of node.ends) {
      maxRank = Math.max(maxRank, e.link.way.rank);
      minRank = Math.min(minRank, e.link.way.rank);
      hasRoundabout = hasRoundabout || e.link.way.roundabout;
    }
    const ctrl = node.ctrl >= 0 ? controllers[node.ctrl] : null;
    for (const e of approaches) {
      const ids = arriving(e);
      const way = e.link.way;
      const sign = ids.reduce((acc, id) => acc || lanes[id].sign, null);
      let control = 'none';
      let rule = null;
      let internal = false;
      let prio = way.rank * 2;
      if (ctrl) {
        const other = nodes[farNode(e)];
        if (ctrl.kind !== 'midblock' && other.ctrl === node.ctrl && e.link.length < INTERNAL_MAX) {
          control = 'yield';
          rule = 'internal';
          internal = true;
          prio = 50;
        } else {
          control = 'signal';
          prio = 100;
          ctrl.approaches.push({ laneIds: ids.slice(), node: node.id, rank: way.rank, heading: lanes[ids[0]].endHeading, group: 0 });
        }
      } else {
        if (sign) {
          control = sign === 'stop' ? 'stop' : 'yield';
        } else if (hasRoundabout) {
          control = way.roundabout ? 'priority' : 'yield';
        } else if (maxRank === minRank) {
          control = 'none';
          rule = 'right';
        } else {
          control = way.rank === maxRank ? 'priority' : 'yield';
        }
        prio = way.rank * 2 + (hasRoundabout && way.roundabout ? 40 : 0) - (sign ? 30 : 0);
      }
      for (const id of ids) {
        const lane = lanes[id];
        lane.control = control;
        lane.rule = rule;
        lane.internal = internal;
        lane.prio = prio;
        lane.junction = node.junction;
        lane.stopS = Math.max(0, lane.length - 0.3);
        if (control === 'signal') {
          lane.signalId = node.ctrl;
        }
      }
    }
  }
}

function movementType(turn) {
  if (turn > STRAIGHT_LIMIT) {
    return 'right';
  }
  if (turn < -STRAIGHT_LIMIT) {
    return 'left';
  }
  return 'straight';
}

function makeConnector(ctx, inId, outId, node, type, turn) {
  const A = ctx.lanes[inId];
  for (const c of A.next) {
    if (ctx.lanes[c].outLane === outId) {
      return null;
    }
  }
  const B = ctx.lanes[outId];
  const na = A.pts.length / 2;
  const p0x = A.pts[na * 2 - 2];
  const p0z = A.pts[na * 2 - 1];
  const t0x = Math.sin(A.endHeading);
  const t0z = -Math.cos(A.endHeading);
  const p3x = B.pts[0];
  const p3z = B.pts[1];
  const t3x = Math.sin(B.startHeading);
  const t3z = -Math.cos(B.startHeading);
  const pts = bezierConnector(p0x, p0z, t0x, t0z, p3x, p3z, t3x, t3z, ctx.alloc);
  const radius = minRadius(pts);
  const curve = Number.isFinite(radius) ? Math.max(MIN_TURN_SPEED, Math.sqrt(LAT_ACCEL * radius)) : Infinity;
  const lane = newLane(ctx, {
    roadId: B.roadId,
    linkId: -1,
    dir: 0,
    index: 0,
    cls: B.cls,
    name: B.name,
    rank: B.rank,
    limit: Math.min(A.limit, B.limit, curve),
    width: Math.min(A.width, B.width),
    weight: TURN_WEIGHT[type] * B.weight,
    layer: nodeLayer(ctx, node),
    roundabout: A.roundabout && B.roundabout,
    isConnector: true,
    node: node.id,
    inLane: inId,
    outLane: outId,
    turn: type,
    turnAngle: turn,
    from: node.id,
    to: node.id
  }, pts, null);
  lane.junction = node.junction;
  lane.next.push(outId);
  lane.prev.push(inId);
  A.next.push(lane.id);
  B.prev.push(lane.id);
  node.connectors.push(lane.id);
  return lane;
}

function nodeLayer(ctx, node) {
  return node.layer;
}

function buildConnectors(ctx) {
  const { nodes, lanes } = ctx;
  for (const node of nodes) {
    if (node.ends.length < 2) {
      continue;
    }
    const fed = new Set();
    const moveList = [];
    for (const ei of node.ends) {
      const inIds = arriving(ei);
      if (inIds.length === 0) {
        continue;
      }
      const hIn = lanes[inIds[0]].endHeading;
      const moves = [];
      for (const eo of node.ends) {
        if (eo === ei) {
          continue;
        }
        const outIds = departing(eo);
        if (outIds.length === 0) {
          continue;
        }
        const turn = wrapAngle(lanes[outIds[0]].startHeading - hIn);
        if (Math.abs(turn) > UTURN) {
          continue;
        }
        if (eo.link === ei.link && node.ends.length > 2) {
          continue;
        }
        moves.push({ eo, outIds, turn, type: movementType(turn) });
      }
      if (moves.length === 0) {
        continue;
      }
      const n = inIds.length;
      const perm = Array.from({ length: n }, () => []);
      const turnLanes = ei.atStart ? null : ei.link.way.turnLanes;
      moves.forEach((m, mi) => {
        let any = false;
        if (turnLanes && moves.length > 1) {
          for (let j = 0; j < n; j++) {
            if (turnLanes[j] & TURN_FLAG[m.type]) {
              perm[j].push(mi);
              any = true;
            }
          }
        }
        if (any) {
          return;
        }
        if (moves.length === 1 || n === 1) {
          for (let j = 0; j < n; j++) {
            perm[j].push(mi);
          }
        } else if (m.type === 'right') {
          perm[0].push(mi);
        } else if (m.type === 'left') {
          perm[n - 1].push(mi);
        } else {
          for (let j = 0; j < n; j++) {
            perm[j].push(mi);
          }
        }
      });
      for (let j = 0; j < n; j++) {
        if (perm[j].length > 0) {
          continue;
        }
        for (let d = 1; d < n; d++) {
          const src = j - d >= 0 && perm[j - d].length ? j - d : j + d < n && perm[j + d].length ? j + d : -1;
          if (src >= 0) {
            perm[j].push(...perm[src]);
            break;
          }
        }
      }
      moves.forEach((m, mi) => {
        const allowed = [];
        for (let j = 0; j < n; j++) {
          if (perm[j].includes(mi)) {
            allowed.push(j);
          }
        }
        const k = m.outIds.length;
        const link = (j, o) => {
          const c = makeConnector(ctx, inIds[j], m.outIds[o], node, m.type, m.turn);
          fed.add(m.outIds[o]);
          if (c) {
            moveList.push({ inLane: inIds[j], outLink: m.eo, outIndex: o, type: m.type, turn: m.turn });
          }
        };
        if (m.type === 'left') {
          for (let q = 0; q < allowed.length; q++) {
            link(allowed[allowed.length - 1 - q], k - 1 - Math.min(q, k - 1));
          }
        } else if (m.type === 'right' || allowed.length >= k) {
          for (let q = 0; q < allowed.length; q++) {
            link(allowed[q], Math.min(q, k - 1));
          }
        } else {
          for (let q = 0; q < allowed.length - 1; q++) {
            link(allowed[q], q);
          }
          for (let o = allowed.length - 1; o < k; o++) {
            link(allowed[allowed.length - 1], o);
          }
        }
      });
    }
    for (const eo of node.ends) {
      const outIds = departing(eo);
      for (let o = 0; o < outIds.length; o++) {
        if (fed.has(outIds[o])) {
          continue;
        }
        let best = null;
        for (const m of moveList) {
          if (m.outLink === eo && (!best || Math.abs(m.outIndex - o) < Math.abs(best.outIndex - o))) {
            best = m;
          }
        }
        if (best) {
          makeConnector(ctx, best.inLane, outIds[o], node, best.type, best.turn);
          fed.add(outIds[o]);
        }
      }
    }
  }
}

function yieldsTo(lanes, a, b) {
  const A = lanes[a.inLane];
  const B = lanes[b.inLane];
  if (A.linkId === B.linkId && A.dir === B.dir) {
    return A.index > B.index || (A.index === B.index && a.id > b.id);
  }
  let pa = A.prio;
  let pb = B.prio;
  if (A.control === 'signal' && B.control === 'signal') {
    pa = 0;
    pb = 0;
  }
  if (pa !== pb) {
    return pa < pb;
  }
  const hA = A.endHeading;
  const hB = B.endHeading;
  if (Math.abs(wrapAngle(hA - hB)) > 2.3) {
    const la = a.turn === 'left';
    const lb = b.turn === 'left';
    if (la !== lb) {
      return la;
    }
  }
  const cr = Math.sin(hB) * -Math.cos(hA) - -Math.cos(hB) * Math.sin(hA);
  if (cr > 0.05) {
    return true;
  }
  if (cr < -0.05) {
    return false;
  }
  return a.id > b.id;
}

const EMPTY_CONF = new Float32Array(0);
const zone = { enter: 0, exit: 0 };

function groupNodes(ctx) {
  const nodes = ctx.nodes;
  const parent = new Int32Array(nodes.length);
  for (let i = 0; i < parent.length; i++) {
    parent[i] = i;
  }
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (const link of ctx.links) {
    const id = link.fwd.length ? link.fwd[0] : link.bwd.length ? link.bwd[0] : -1;
    if (id < 0 || link.a === link.b || ctx.lanes[id].length > GROUP_LANE) {
      continue;
    }
    const a = nodes[link.a];
    const b = nodes[link.b];
    if (Math.hypot(a.x - b.x, a.z - b.z) > GROUP_SPAN) {
      continue;
    }
    const ra = find(link.a);
    const rb = find(link.b);
    if (ra !== rb) {
      parent[ra] = rb;
    }
  }
  const groups = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const r = find(i);
    if (r === i && parent[i] === i) {
      continue;
    }
    let list = groups.get(r);
    if (!list) {
      list = [r];
      groups.set(r, list);
    }
    if (i !== r) {
      list.push(i);
    }
  }
  let count = 0;
  for (const list of groups.values()) {
    if (list.length < 2) {
      continue;
    }
    count++;
    for (const id of list) {
      nodes[id].group = list;
    }
  }
  return count;
}

function markStopBack(ctx) {
  let count = 0;
  for (const lane of ctx.lanes) {
    if (lane.isConnector || lane.length >= MICRO_APPROACH || lane.prev.length !== 1 || (lane.control === 'none' && lane.rule !== 'right')) {
      continue;
    }
    const pc = ctx.lanes[lane.prev[0]];
    if (!pc.isConnector || ctx.nodes[pc.node].ends.length > 2) {
      continue;
    }
    const before = ctx.lanes[pc.inLane];
    const limit = pc.length + lane.stopS + before.length * 0.7;
    const node = ctx.nodes[lane.to];
    const members = node.group || [node.id];
    let back = Math.min(pc.length + lane.stopS + 0.8, limit);
    while (back < limit) {
      const behind = back - lane.stopS;
      if (behind <= pc.length) {
        lanePoint(pc, pc.length - behind, stopPoint);
      } else {
        lanePoint(before, before.length - (behind - pc.length), stopPoint);
      }
      let clear = true;
      for (const m of members) {
        for (const id of ctx.nodes[m].connectors) {
          const conn = ctx.lanes[id];
          if (conn.inLane === lane.id || conn.layer !== lane.layer) {
            continue;
          }
          distanceToPolyline(stopPoint.x, stopPoint.z, conn.pts, conn.s, stopDist);
          if (stopDist.d < STOP_CLEARANCE) {
            clear = false;
            break;
          }
        }
        if (!clear) {
          break;
        }
      }
      if (clear) {
        break;
      }
      back += 0.5;
    }
    lane.stopBack = Math.min(back, limit);
    count++;
  }
  return count;
}

function lanePoint(lane, s, out) {
  const arr = lane.s;
  const p = lane.pts;
  const n = arr.length;
  let k = 0;
  while (k < n - 2 && arr[k + 1] < s) {
    k++;
  }
  const span = arr[k + 1] - arr[k];
  const t = span > 1e-9 ? Math.min(1, Math.max(0, (s - arr[k]) / span)) : 0;
  out.x = p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t;
  out.z = p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t;
  return out;
}

function computeNodeConflicts(lanes, node, nodes) {
  const ids = [];
  const members = node.group || [node.id];
  for (const m of members) {
    for (const id of nodes[m].connectors) {
      ids.push(id);
    }
  }
  const conns = ids.map((id) => lanes[id]);
  const lists = conns.map(() => []);
  const boxes = conns.map((c) => bbox(c.pts));
  let pairs = 0;
  for (let i = 0; i < conns.length; i++) {
    const a = conns[i];
    for (let j = i + 1; j < conns.length; j++) {
      const b = conns[j];
      const ba = boxes[i];
      const bb = boxes[j];
      if (ba.minX > bb.maxX + NEAR_MISS || bb.minX > ba.maxX + NEAR_MISS || ba.minZ > bb.maxZ + NEAR_MISS || bb.minZ > ba.maxZ + NEAR_MISS) {
        continue;
      }
      if (a.outLane === b.inLane || b.outLane === a.inLane) {
        continue;
      }
      if (a.inLane === b.inLane) {
        const pa = separationProfile(a.pts, a.s, b.pts, b.s, SEPARATION, true);
        const pb = separationProfile(b.pts, b.s, a.pts, a.s, SEPARATION, true);
        lists[i].push(b.id, CONFLICT_DIVERGE, pa.sa, pb.sa, 0, pb.sa, pa.sa);
        lists[j].push(a.id, CONFLICT_DIVERGE, pb.sa, pa.sa, 0, pa.sa, pb.sa);
        pairs++;
        continue;
      }
      let type = 0;
      let sa = 0;
      let sb = 0;
      let ea = 0;
      let eb = 0;
      if (a.outLane === b.outLane) {
        const pa = separationProfile(a.pts, a.s, b.pts, b.s, SEPARATION, false);
        const pb = separationProfile(b.pts, b.s, a.pts, a.s, SEPARATION, false);
        type = CONFLICT_MERGE;
        sa = pa.sa;
        sb = pb.sa;
        ea = a.length;
        eb = b.length;
      } else {
        const cross = firstCrossing(a.pts, a.s, b.pts, b.s);
        if (cross) {
          type = CONFLICT_CROSS;
          sa = cross.sa;
          sb = cross.sb;
        } else {
          const close = closestApproach(a.pts, a.s, b.pts, b.s);
          if (close.d < NEAR_MISS) {
            type = CONFLICT_CROSS;
            sa = close.sa;
            sb = close.sb;
          }
        }
        if (type) {
          crossZone(a.pts, a.s, b.pts, b.s, sa, SEPARATION, zone);
          const za = zone.enter;
          ea = zone.exit;
          crossZone(b.pts, b.s, a.pts, a.s, sb, SEPARATION, zone);
          sa = za;
          sb = zone.enter;
          eb = zone.exit;
        }
      }
      if (!type) {
        continue;
      }
      const ay = yieldsTo(lanes, a, b);
      lists[i].push(b.id, type, sa, sb, ay ? 1 : 0, eb, ea);
      lists[j].push(a.id, type, sb, sa, ay ? 0 : 1, ea, eb);
      pairs++;
    }
  }
  conns.forEach((c, i) => {
    c.conf = lists[i].length ? Float32Array.from(lists[i]) : EMPTY_CONF;
  });
  for (const m of members) {
    nodes[m].conflictPairs = 0;
  }
  node.conflictPairs = pairs;
  return pairs;
}

function ensureNodeConflicts(lanes, node, nodes) {
  if (node.conflictPairs >= 0) {
    return 0;
  }
  if (!node.group && node.connectors.length < 2) {
    for (const id of node.connectors) {
      lanes[id].conf = EMPTY_CONF;
    }
    node.conflictPairs = 0;
    return 0;
  }
  return computeNodeConflicts(lanes, node, nodes);
}

function buildLaneGrid(lanes) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const lane of lanes) {
    const p = lane.pts;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minZ) minZ = p[i + 1];
      if (p[i + 1] > maxZ) maxZ = p[i + 1];
    }
  }
  if (!Number.isFinite(minX)) {
    minX = minZ = 0;
    maxX = maxZ = 1;
  }
  minX -= GRID_CELL;
  minZ -= GRID_CELL;
  const inv = 1 / GRID_CELL;
  const nx = Math.ceil((maxX - minX) * inv) + 2;
  const nz = Math.ceil((maxZ - minZ) * inv) + 2;
  const cells = nx * nz;
  const counts = new Int32Array(cells + 1);
  for (let pass = 0; pass < 2; pass++) {
    const fill = pass === 1 ? counts.slice(0, cells) : null;
    const segLane = pass === 1 ? new Int32Array(counts[cells]) : null;
    const segIdx = pass === 1 ? new Int32Array(counts[cells]) : null;
    for (let id = 0; id < lanes.length; id++) {
      const p = lanes[id].pts;
      const n = p.length / 2;
      for (let k = 0; k < n - 1; k++) {
        const ax = p[k * 2];
        const az = p[k * 2 + 1];
        const bx = p[k * 2 + 2];
        const bz = p[k * 2 + 3];
        const x0 = Math.floor(((ax < bx ? ax : bx) - minX) * inv);
        const x1 = Math.floor(((ax < bx ? bx : ax) - minX) * inv);
        const z0 = Math.floor(((az < bz ? az : bz) - minZ) * inv);
        const z1 = Math.floor(((az < bz ? bz : az) - minZ) * inv);
        for (let gz = z0; gz <= z1; gz++) {
          for (let gx = x0; gx <= x1; gx++) {
            const cell = gz * nx + gx;
            if (pass === 0) {
              counts[cell + 1]++;
            } else {
              const at = fill[cell]++;
              segLane[at] = id;
              segIdx[at] = k;
            }
          }
        }
      }
    }
    if (pass === 0) {
      for (let i = 0; i < cells; i++) {
        counts[i + 1] += counts[i];
      }
    } else {
      return { minX, minZ, nx, nz, start: counts, segLane, segIdx };
    }
  }
  return null;
}

function mapCrossings(ctx, W, sig) {
  const { lanes, grid, controllers, ctrlGrid } = ctx;
  const crossings = [];
  const perLane = new Map();
  const hitOut = { t: 0, u: 0 };
  const seen = new Int32Array(lanes.length).fill(-1);
  for (const item of Array.isArray(sig.crossings) ? sig.crossings : []) {
    const way = W.byOsm.get(item.wayId);
    if (!way) {
      continue;
    }
    let hx = item.hx;
    let hz = item.hz;
    if (typeof hx !== 'number' || typeof hz !== 'number') {
      const idx = mappedIndex(way, item.idx);
      const i = Math.max(0, Math.min(way.n - 2, idx));
      hx = way.xs[i + 1] - way.xs[i];
      hz = way.zs[i + 1] - way.zs[i];
    }
    const hl = Math.hypot(hx, hz) || 1;
    hx /= hl;
    hz /= hl;
    const nx = -hz;
    const nz = hx;
    const half = way.width * 0.5 + 0.6;
    const cx = item.x;
    const cz = item.z;
    const ax = cx - nx * half;
    const az = cz - nz * half;
    const bx = cx + nx * half;
    const bz = cz + nz * half;
    const id = crossings.length;
    const crossing = {
      id: item.id,
      index: id,
      osmId: item.id,
      wayId: item.wayId,
      x: cx,
      z: cz,
      hx,
      hz,
      nx,
      nz,
      ax,
      az,
      bx,
      bz,
      length: half * 2,
      width: CROSS_BAND,
      kind: item.kind || null,
      priority: item.priority || null,
      laneIds: [],
      laneS: [],
      laneU: [],
      signalId: -1,
      signalled: false,
      group: -1,
      layer: way.layer
    };
    const gx0 = Math.floor((Math.min(ax, bx) - grid.minX) / GRID_CELL);
    const gx1 = Math.floor((Math.max(ax, bx) - grid.minX) / GRID_CELL);
    const gz0 = Math.floor((Math.min(az, bz) - grid.minZ) / GRID_CELL);
    const gz1 = Math.floor((Math.max(az, bz) - grid.minZ) / GRID_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        if (gx < 0 || gz < 0 || gx >= grid.nx || gz >= grid.nz) {
          continue;
        }
        const cell = gz * grid.nx + gx;
        for (let q = grid.start[cell]; q < grid.start[cell + 1]; q++) {
          const laneId = grid.segLane[q];
          if (seen[laneId] === id) {
            continue;
          }
          const lane = lanes[laneId];
          if (lane.layer !== way.layer) {
            continue;
          }
          const k = grid.segIdx[q];
          const p = lane.pts;
          const sx = p[k * 2 + 2] - p[k * 2];
          const sz = p[k * 2 + 3] - p[k * 2 + 1];
          const sl = Math.hypot(sx, sz);
          if (sl < 1e-6 || Math.abs((sx * nx + sz * nz) / sl) > 0.85) {
            continue;
          }
          if (segmentIntersect(p[k * 2], p[k * 2 + 1], p[k * 2 + 2], p[k * 2 + 3], ax, az, bx, bz, hitOut)) {
            seen[laneId] = id;
            const s = lane.s[k] + (lane.s[k + 1] - lane.s[k]) * hitOut.t;
            const u = (hitOut.u - 0.5) * half * 2;
            crossing.laneIds.push(laneId);
            crossing.laneS.push(s);
            crossing.laneU.push(u);
            let list = perLane.get(laneId);
            if (!list) {
              list = [];
              perLane.set(laneId, list);
            }
            list.push(id, s, u);
          }
        }
      }
    }
    if (crossing.laneIds.length === 0) {
      continue;
    }
    if (item.priority === 'signals' || item.kind === 'traffic_signals') {
      let best = -1;
      let bestD = Infinity;
      ctrlGrid.near(cx, cz, MIDBLOCK_CLEAR, (node, d) => {
        if (node.ctrl >= 0 && d < bestD) {
          bestD = d;
          best = node.ctrl;
        }
      });
      if (best >= 0) {
        const ctrl = controllers[best];
        crossing.signalId = best;
        crossing.signalled = true;
        if (ctrl.kind === 'midblock') {
          crossing.group = 0;
        } else {
          const h = headingOf(hx, hz);
          crossing.group = Math.abs(wrapAngle(2 * (h - ctrl.axis))) < Math.PI / 2 ? 0 : 1;
        }
        ctrl.crossings.push(id);
      }
    }
    crossings.push(crossing);
  }
  for (const [laneId, list] of perLane) {
    const triples = [];
    for (let q = 0; q < list.length; q += 3) {
      triples.push([list[q], list[q + 1], list[q + 2]]);
    }
    triples.sort((a, b) => a[1] - b[1]);
    const arr = new Float32Array(triples.length * 3);
    triples.forEach((t, i) => {
      arr[i * 3] = t[0];
      arr[i * 3 + 1] = t[1];
      arr[i * 3 + 2] = t[2];
    });
    lanes[laneId].crossings = arr;
  }
  for (const lane of lanes) {
    if (lane.isConnector || !lane.crossings || lane.control === 'none' && lane.rule !== 'right') {
      continue;
    }
    const arr = lane.crossings;
    for (let q = 0; q < arr.length; q += 3) {
      const s = arr[q + 1];
      if (s > lane.length - 25 && s < lane.length + 1) {
        lane.stopS = Math.max(0, Math.min(lane.stopS, s - CROSS_BAND * 0.5 - 1));
        break;
      }
    }
  }
  return crossings;
}

function planSignals(ctx, rng) {
  const { controllers, lanes } = ctx;
  const specs = [];
  for (const ctrl of controllers) {
    let axis = 0;
    let bestScore = -Infinity;
    let maxRank = 0;
    for (const ap of ctrl.approaches) {
      const score = ap.rank * 10 + ap.laneIds.length;
      maxRank = Math.max(maxRank, ap.rank);
      if (score > bestScore) {
        bestScore = score;
        axis = ap.heading;
      }
    }
    ctrl.axis = axis;
    const weights = [0, 0];
    for (const ap of ctrl.approaches) {
      ap.group = ctrl.kind === 'midblock' ? 0 : Math.abs(wrapAngle(2 * (ap.heading - axis))) < Math.PI / 2 ? 0 : 1;
      weights[ap.group] += (ap.rank + 1) * ap.laneIds.length;
      for (const id of ap.laneIds) {
        lanes[id].group = ap.group;
      }
    }
    let g0;
    let g1;
    if (ctrl.kind === 'midblock') {
      g0 = 36 + Math.round(rng() * 6);
      g1 = 14;
    } else {
      const cycle = Math.max(56, Math.min(76, 60 + (maxRank >= 5 ? 6 : 0) + (ctrl.approaches.length >= 4 ? 4 : 0) + Math.round((rng() - 0.5) * 8)));
      const green = cycle - 10;
      if (weights[1] <= 0) {
        g1 = 12;
        g0 = green - g1;
      } else {
        g0 = Math.max(14, Math.min(green - 14, Math.round((green * weights[0]) / (weights[0] + weights[1]))));
        g1 = green - g0;
      }
    }
    ctrl.g0 = g0;
    ctrl.g1 = g1;
    ctrl.cycle = g0 + g1 + 10;
    ctrl.offset = rng() * ctrl.cycle;
    specs.push({ g0, g1, offset: ctrl.offset });
  }
  return createSignalEngine(specs);
}

function stronglyConnected(lanes) {
  const n = lanes.length;
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const comp = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const callLane = new Int32Array(n);
  const callEdge = new Int32Array(n);
  let sp = 0;
  let counter = 0;
  let comps = 0;
  const sizes = [];
  for (let root = 0; root < n; root++) {
    if (index[root] >= 0) {
      continue;
    }
    let depth = 0;
    callLane[0] = root;
    callEdge[0] = 0;
    index[root] = low[root] = counter++;
    stack[sp++] = root;
    onStack[root] = 1;
    while (depth >= 0) {
      const v = callLane[depth];
      const next = lanes[v].next;
      if (callEdge[depth] < next.length) {
        const w = next[callEdge[depth]++];
        if (index[w] < 0) {
          index[w] = low[w] = counter++;
          stack[sp++] = w;
          onStack[w] = 1;
          depth++;
          callLane[depth] = w;
          callEdge[depth] = 0;
        } else if (onStack[w]) {
          low[v] = Math.min(low[v], index[w]);
        }
        continue;
      }
      if (low[v] === index[v]) {
        let size = 0;
        let w;
        do {
          w = stack[--sp];
          onStack[w] = 0;
          comp[w] = comps;
          size++;
        } while (w !== v);
        sizes.push(size);
        comps++;
      }
      depth--;
      if (depth >= 0) {
        const u = callLane[depth];
        low[u] = Math.min(low[u], low[v]);
      }
    }
  }
  let main = 0;
  for (let c = 1; c < sizes.length; c++) {
    if (sizes[c] > sizes[main]) {
      main = c;
    }
  }
  let mainCount = 0;
  let mainLength = 0;
  let totalLength = 0;
  for (let i = 0; i < n; i++) {
    totalLength += lanes[i].length;
    if (comp[i] === main) {
      lanes[i].main = true;
      mainCount++;
      mainLength += lanes[i].length;
    }
  }
  return { components: comps, mainCount, mainShare: n ? mainCount / n : 0, mainLengthShare: totalLength ? mainLength / totalLength : 0 };
}

export function buildRoadNet(world) {
  const started = now();
  const timings = {};
  let last = started;
  const mark = (name) => {
    const t = now();
    timings[name] = Math.round(t - last);
    last = t;
  };
  const city = world && world.city ? world.city : { roads: [] };
  const sig = (world && world.signalsData) || {};
  const rng = world && typeof world.rng === 'function' ? world.rng(9127) : createRng(9127);
  const W = collectWays(Array.isArray(city.roads) ? city.roads : []);
  mark('ways');
  const G = buildNodes(W.ways);
  mark('nodes');
  const signals = mapSignals(W, G, sig);
  mark('signals');
  const links = pruneSpurs(G, buildLinks(W, G), SPUR_CLASSES);
  computeSetbacks(G, signals.controllers);
  mark('links');
  const ctx = { lanes: [], nodes: G.nodes, links, ways: W.ways, twins: buildTwinIndex(W.ways), squeezed: 0, controllers: signals.controllers, ctrlGrid: signals.grid, grid: null, alloc: createFloatPool(1 << 20) };
  for (const link of links) {
    buildLinkLanes(ctx, link);
  }
  mark('lanes');
  const junctions = [];
  for (const node of G.nodes) {
    if (node.ends.length >= 3 || node.ctrl >= 0) {
      node.junction = junctions.length;
      junctions.push({ id: node.junction, nodeId: node.id, x: node.x, z: node.z, laneIds: node.connectors, width: 0, signalId: node.ctrl, degree: node.ends.length });
    }
  }
  const signsApplied = applySigns(ctx, W, sig);
  assignControls(ctx);
  buildConnectors(ctx);
  const nodeGroups = groupNodes(ctx);
  const stopBacks = markStopBack(ctx);
  mark('connectors');
  for (const j of junctions) {
    const node = G.nodes[j.nodeId];
    let r = 0;
    for (const e of node.ends) {
      r = Math.max(r, e.sb + e.link.way.width * 0.25);
    }
    j.width = r * 2;
    j.laneIds = node.connectors;
  }
  ctx.grid = buildLaneGrid(ctx.lanes);
  mark('grid');
  for (const ctrl of ctx.controllers) {
    if (!('axis' in ctrl)) {
      ctrl.axis = 0;
    }
  }
  const engine = planSignals(ctx, rng);
  const crossings = mapCrossings(ctx, W, sig);
  mark('crossings');
  const scc = stronglyConnected(ctx.lanes);
  mark('scc');
  let linkLanes = 0;
  for (const lane of ctx.lanes) {
    if (!lane.isConnector) {
      linkLanes++;
    }
  }
  const net = createNetRuntime(world, ctx, {
    junctions,
    crossings,
    engine,
    W,
    G,
    stats: {
      ways: W.ways.length,
      nodes: G.nodes.length,
      links: links.length,
      lanes: ctx.lanes.length,
      linkLanes,
      connectors: ctx.lanes.length - linkLanes,
      junctions: junctions.length,
      signals: ctx.controllers.length,
      midblockSignals: ctx.controllers.filter((c) => c.kind === 'midblock').length,
      signsApplied,
      squeezedLinks: ctx.squeezed,
      nodeGroups,
      stopBacks,
      crossings: crossings.length,
      ...scc,
      timings,
      buildMs: 0
    }
  });
  mark('runtime');
  net.stats.buildMs = Math.round(now() - started);
  return net;
}

function createNetRuntime(world, ctx, parts) {
  const lanes = ctx.lanes;
  const grid = ctx.grid;
  const { junctions, crossings, engine, W, stats } = parts;
  const nodes = ctx.nodes;
  const controllers = ctx.controllers;
  const crossingCount = crossings.length;
  const occFrame = new Int32Array(crossingCount).fill(-10);
  const occMin = new Float32Array(crossingCount);
  const occMax = new Float32Array(crossingCount);
  const crossingCells = new Map();
  const crossingIndex = new Map();
  for (const c of crossings) {
    crossingIndex.set(c.id, c.index);
    const key = Math.floor(c.x / POINT_CELL) * 100000 + Math.floor(c.z / POINT_CELL);
    let list = crossingCells.get(key);
    if (!list) {
      list = [];
      crossingCells.set(key, list);
    }
    list.push(c.index);
  }
  const surface = world && world.surface && typeof world.surface.heightAt === 'function' ? world.surface : null;
  const ground = world && typeof world.heightAt === 'function' ? world.heightAt : null;
  const nearest = { lane: null, laneId: -1, s: 0, offset: 0, dist: 0 };
  const seg = { t: 0, d2: 0, side: 0 };
  const crossHit = { t: 0, u: 0 };
  let frame = 0;
  let updates = 0;
  let segMap = null;
  let linkNext = null;

  function laneOf(lane) {
    return typeof lane === 'number' ? lanes[lane] : lane;
  }

  function update(dt) {
    if (dt > 0) {
      engine.advance(dt);
    }
    frame++;
    updates++;
  }

  function signalCode(laneId) {
    const lane = lanes[laneId];
    if (!lane || lane.control !== 'signal' || lane.signalId < 0) {
      return -1;
    }
    return engine.state(lane.signalId, lane.group);
  }

  function signalState(laneId) {
    return signalStateName(signalCode(laneId));
  }

  function signalRemaining(laneId) {
    const lane = lanes[laneId];
    if (!lane || lane.control !== 'signal' || lane.signalId < 0) {
      return Infinity;
    }
    return engine.remaining(lane.signalId, lane.group);
  }

  function crossingIndexOf(crossingId) {
    const i = crossingIndex.get(crossingId);
    if (i !== undefined) {
      return i;
    }
    return Number.isInteger(crossingId) && crossingId >= 0 && crossingId < crossingCount ? crossingId : -1;
  }

  function pedSignal(crossingId) {
    const i = crossingIndexOf(crossingId);
    const c = i >= 0 ? crossings[i] : null;
    if (!c || c.signalId < 0) {
      return null;
    }
    return engine.pedWalk(c.signalId, c.group) ? 'walk' : 'dont';
  }

  function pedRemaining(crossingId) {
    const i = crossingIndexOf(crossingId);
    const c = i >= 0 ? crossings[i] : null;
    if (!c || c.signalId < 0) {
      return 0;
    }
    return engine.pedRemaining(c.signalId, c.group);
  }

  function lampState(ctrlId, group) {
    return engine.lamp(ctrlId, group);
  }

  function pedLamp(ctrlId, group) {
    return engine.pedWalk(ctrlId, group);
  }

  function markCrossing(i, u, radius) {
    if (occFrame[i] !== frame) {
      occFrame[i] = frame;
      occMin[i] = u - radius;
      occMax[i] = u + radius;
      return;
    }
    if (u - radius < occMin[i]) {
      occMin[i] = u - radius;
    }
    if (u + radius > occMax[i]) {
      occMax[i] = u + radius;
    }
  }

  function reportPedestrian(crossingId, u, radius = 0.4) {
    const i = crossingIndexOf(crossingId);
    if (i >= 0) {
      markCrossing(i, u, radius);
    }
  }

  function reportPedestrianAt(x, z, radius = 0.4) {
    let hits = 0;
    const gx0 = Math.floor((x - POINT_REACH) / POINT_CELL);
    const gz0 = Math.floor((z - POINT_REACH) / POINT_CELL);
    const gx1 = Math.floor((x + POINT_REACH) / POINT_CELL);
    const gz1 = Math.floor((z + POINT_REACH) / POINT_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = crossingCells.get(gx * 100000 + gz);
        if (!list) {
          continue;
        }
        for (let k = 0; k < list.length; k++) {
          const c = crossings[list[k]];
          const dx = x - c.x;
          const dz = z - c.z;
          const along = dx * c.nx + dz * c.nz;
          const perp = dx * c.hx + dz * c.hz;
          if (perp <= c.width * 0.5 + 1.5 && perp >= -c.width * 0.5 - 1.5 && along <= c.length * 0.5 + 1.2 && along >= -c.length * 0.5 - 1.2) {
            markCrossing(c.index, along, radius);
            hits++;
          }
        }
      }
    }
    return hits;
  }

  function crossingOccupied(index, u0, u1) {
    if (frame - occFrame[index] > 1) {
      return false;
    }
    return occMax[index] >= u0 && occMin[index] <= u1;
  }

  function crossingsNear(x, z, r, out) {
    let count = 0;
    const gx0 = Math.floor((x - r) / POINT_CELL);
    const gz0 = Math.floor((z - r) / POINT_CELL);
    const gx1 = Math.floor((x + r) / POINT_CELL);
    const gz1 = Math.floor((z + r) / POINT_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = crossingCells.get(gx * 100000 + gz);
        if (!list) {
          continue;
        }
        for (let k = 0; k < list.length; k++) {
          const c = crossings[list[k]];
          if ((c.x - x) * (c.x - x) + (c.z - z) * (c.z - z) <= r * r) {
            out[count++] = c.index;
          }
        }
      }
    }
    return count;
  }

  function nearestLane(x, z, heading, out, maxDist = 20) {
    const target = out || nearest;
    const useHeading = typeof heading === 'number' && heading === heading;
    let best = Infinity;
    let bestLane = -1;
    let bestS = 0;
    let bestOff = 0;
    let bestDist = 0;
    const gx0 = Math.max(0, Math.floor((x - maxDist - grid.minX) / GRID_CELL));
    const gx1 = Math.min(grid.nx - 1, Math.floor((x + maxDist - grid.minX) / GRID_CELL));
    const gz0 = Math.max(0, Math.floor((z - maxDist - grid.minZ) / GRID_CELL));
    const gz1 = Math.min(grid.nz - 1, Math.floor((z + maxDist - grid.minZ) / GRID_CELL));
    const hs = useHeading ? Math.sin(heading) : 0;
    const hc = useHeading ? -Math.cos(heading) : 0;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = gz * grid.nx + gx;
        for (let q = grid.start[cell]; q < grid.start[cell + 1]; q++) {
          const lane = lanes[grid.segLane[q]];
          const k = grid.segIdx[q];
          const p = lane.pts;
          pointSegment(x, z, p[k * 2], p[k * 2 + 1], p[k * 2 + 2], p[k * 2 + 3], seg);
          const d = Math.sqrt(seg.d2);
          if (d > maxDist) {
            continue;
          }
          let score = d;
          if (useHeading) {
            const sx = p[k * 2 + 2] - p[k * 2];
            const sz = p[k * 2 + 3] - p[k * 2 + 1];
            const sl = Math.hypot(sx, sz) || 1;
            const cos = (sx * hs + sz * hc) / sl;
            if (cos < 0.25) {
              continue;
            }
            score += 5 * (1 - cos);
          }
          if (lane.isConnector) {
            score += 0.25;
          }
          if (score < best) {
            best = score;
            bestLane = lane.id;
            bestS = lane.s[k] + (lane.s[k + 1] - lane.s[k]) * seg.t;
            const sl = Math.hypot(p[k * 2 + 2] - p[k * 2], p[k * 2 + 3] - p[k * 2 + 1]) || 1;
            bestOff = -seg.side / sl;
            bestDist = d;
          }
        }
      }
    }
    if (bestLane < 0) {
      return null;
    }
    target.lane = lanes[bestLane];
    target.laneId = bestLane;
    target.s = bestS;
    target.offset = bestOff;
    target.dist = bestDist;
    return target;
  }

  function ensureY(lane) {
    if (lane.y) {
      return lane.y;
    }
    const n = lane.pts.length / 2;
    const y = new Float32Array(n);
    lane.y = y;
    const p = lane.pts;
    if (lane.isConnector) {
      const a = ensureY(lanes[lane.inLane]);
      const b = ensureY(lanes[lane.outLane]);
      const ya = a[a.length - 1];
      const yb = b[0];
      for (let i = 0; i < n; i++) {
        const t = lane.length > 0 ? lane.s[i] / lane.length : 0;
        const hint = ya + (yb - ya) * t;
        y[i] = sampleHeight(p[i * 2], p[i * 2 + 1], hint);
      }
      return y;
    }
    const drape = surface && typeof surface.drape === 'function' ? surface.drape(lane.roadId) : null;
    let hint = NaN;
    for (let i = 0; i < n; i++) {
      const x = p[i * 2];
      const z = p[i * 2 + 1];
      if (drape && lane.ws) {
        hint = drape.centre(lane.ws[i]);
      }
      y[i] = sampleHeight(x, z, hint);
      hint = y[i];
    }
    return y;
  }

  function sampleHeight(x, z, hint) {
    if (surface) {
      const v = surface.heightAt(x, z, hint === hint ? hint : undefined);
      if (v === v) {
        return v;
      }
    }
    if (ground) {
      return ground(x, z);
    }
    return hint === hint ? hint : 0;
  }

  function pointAt(laneRef, s, out) {
    const lane = laneOf(laneRef);
    const arr = lane.s;
    const n = arr.length;
    const p = lane.pts;
    let k = 0;
    if (s <= 0) {
      k = 0;
      s = 0;
    } else if (s >= lane.length) {
      k = n - 2;
      s = lane.length;
    } else {
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (arr[mid] <= s) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      k = lo;
    }
    if (k > n - 2) {
      k = n - 2;
    }
    const span = arr[k + 1] - arr[k];
    const t = span > 1e-9 ? Math.min(1, Math.max(0, (s - arr[k]) / span)) : 0;
    const dx = p[k * 2 + 2] - p[k * 2];
    const dz = p[k * 2 + 3] - p[k * 2 + 1];
    out.x = p[k * 2] + dx * t;
    out.z = p[k * 2 + 1] + dz * t;
    out.heading = Math.atan2(dx, -dz);
    const y = lane.y || ensureY(lane);
    out.y = y[k] + (y[k + 1] - y[k]) * t;
    return out;
  }

  function buildSegMap() {
    segMap = new Map();
    linkNext = new Map();
    for (const link of ctx.links) {
      const w = link.way;
      for (let i = link.i0; i < link.i1; i++) {
        const ka = nodeKey(w.xs[i], w.zs[i]);
        const kb = nodeKey(w.xs[i + 1], w.zs[i + 1]);
        if (link.fwd.length) {
          segMap.set(`${ka}|${kb}`, link.id * 2);
        }
        if (link.bwd.length) {
          segMap.set(`${kb}|${ka}`, link.id * 2 + 1);
        }
      }
    }
    for (const link of ctx.links) {
      for (const dir of [0, 1]) {
        const ids = dir === 0 ? link.fwd : link.bwd;
        const set = new Set();
        for (const id of ids) {
          for (const c of lanes[id].next) {
            const out = lanes[lanes[c].outLane];
            set.add(out.linkId * 2 + (out.dir === 1 ? 0 : 1));
          }
        }
        linkNext.set(link.id * 2 + dir, [...set]);
      }
    }
  }

  function linkDirLanes(code) {
    const link = ctx.links[code >> 1];
    return (code & 1) === 0 ? link.fwd : link.bwd;
  }

  function bridge(from, to, maxDepth) {
    const prev = new Map([[from, -1]]);
    let frontier = [from];
    for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
      const nextFrontier = [];
      for (const code of frontier) {
        for (const nxt of linkNext.get(code) || []) {
          if (prev.has(nxt)) {
            continue;
          }
          prev.set(nxt, code);
          if (nxt === to) {
            const path = [];
            let cur = prev.get(to);
            while (cur !== from && cur !== -1) {
              path.push(cur);
              cur = prev.get(cur);
            }
            return path.reverse();
          }
          nextFrontier.push(nxt);
        }
      }
      frontier = nextFrontier;
    }
    return null;
  }

  function routeToLanes(routePath) {
    const path = routePath && !Array.isArray(routePath) && Array.isArray(routePath.path) ? routePath.path : routePath;
    const info = { pairs: 0, matched: 0, bridged: 0, gaps: 0, lanes: 0, ok: false };
    routeToLanes.last = info;
    if (!Array.isArray(path) || path.length < 2) {
      return [];
    }
    if (!segMap) {
      buildSegMap();
    }
    const codes = [];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const ax = Array.isArray(a) ? a[0] : a.x;
      const az = Array.isArray(a) ? a[1] : a.z;
      const bx = Array.isArray(b) ? b[0] : b.x;
      const bz = Array.isArray(b) ? b[1] : b.z;
      info.pairs++;
      const code = segMap.get(`${nodeKey(ax, az)}|${nodeKey(bx, bz)}`);
      if (code === undefined) {
        continue;
      }
      info.matched++;
      if (codes.length === 0 || codes[codes.length - 1] !== code) {
        codes.push(code);
      }
    }
    if (codes.length === 0) {
      return [];
    }
    const seq = [codes[0]];
    const gapAfter = new Set();
    for (let i = 1; i < codes.length; i++) {
      const prev = seq[seq.length - 1];
      const code = codes[i];
      if ((linkNext.get(prev) || []).includes(code)) {
        seq.push(code);
        continue;
      }
      const mid = bridge(prev, code, 14);
      if (mid) {
        seq.push(...mid, code);
        info.bridged++;
      } else {
        gapAfter.add(seq.length - 1);
        seq.push(code);
        info.gaps++;
      }
    }
    const result = [];
    const pickStart = (ids) => ids[0];
    let current = pickStart(linkDirLanes(seq[0]));
    for (let i = 0; i < seq.length; i++) {
      const ids = linkDirLanes(seq[i]);
      if (i === seq.length - 1 || gapAfter.has(i)) {
        result.push(current);
        if (i < seq.length - 1) {
          current = pickStart(linkDirLanes(seq[i + 1]));
        }
        continue;
      }
      const nextIds = linkDirLanes(seq[i + 1]);
      let best = null;
      for (const exitLane of ids) {
        for (const c of lanes[exitLane].next) {
          const outId = lanes[c].outLane;
          if (!nextIds.includes(outId)) {
            continue;
          }
          const cost = Math.abs(lanes[exitLane].index - lanes[current].index) * 3 + lanes[outId].index;
          if (!best || cost < best.cost) {
            best = { cost, exitLane, conn: c, outId };
          }
        }
      }
      if (!best) {
        result.push(current);
        current = pickStart(nextIds);
        info.gaps++;
        continue;
      }
      result.push(current);
      if (best.exitLane !== current) {
        result.push(best.exitLane);
      }
      result.push(best.conn);
      current = best.outId;
    }
    info.lanes = result.length;
    info.ok = info.gaps === 0 && info.matched >= info.pairs * 0.95;
    return result;
  }

  function conflictsOf(laneRef) {
    const lane = laneOf(laneRef);
    if (!lane || !lane.isConnector) {
      return EMPTY_CONF;
    }
    if (!lane.conf) {
      ensureNodeConflicts(lanes, nodes[lane.node], nodes);
    }
    return lane.conf;
  }

  function related(a, b) {
    if (a.layer !== b.layer || (a.linkId >= 0 && a.linkId === b.linkId)) {
      return true;
    }
    if (a.isConnector && b.isConnector) {
      if (a.node === b.node) {
        return true;
      }
      const g = nodes[a.node].group;
      return !!g && g === nodes[b.node].group;
    }
    if (a.isConnector || b.isConnector) {
      const c = a.isConnector ? a : b;
      const l = a.isConnector ? b : a;
      if (c.inLane === l.id || c.outLane === l.id || l.from === c.node || l.to === c.node) {
        return true;
      }
      const g = nodes[c.node].group;
      return !!g && (g.includes(l.from) || g.includes(l.to));
    }
    return a.from === b.from || a.from === b.to || a.to === b.from || a.to === b.to;
  }

  function foreignOf(laneRef) {
    const lane = laneOf(laneRef);
    if (!lane) {
      return EMPTY_CONF;
    }
    if (lane.vconf) {
      return lane.vconf;
    }
    let list = null;
    const p = lane.pts;
    const n = p.length / 2;
    const inv = 1 / GRID_CELL;
    for (let k = 0; k < n - 1; k++) {
      const ax = p[k * 2];
      const az = p[k * 2 + 1];
      const bx = p[k * 2 + 2];
      const bz = p[k * 2 + 3];
      const x0 = Math.max(0, Math.floor(((ax < bx ? ax : bx) - grid.minX) * inv));
      const x1 = Math.min(grid.nx - 1, Math.floor(((ax < bx ? bx : ax) - grid.minX) * inv));
      const z0 = Math.max(0, Math.floor(((az < bz ? az : bz) - grid.minZ) * inv));
      const z1 = Math.min(grid.nz - 1, Math.floor(((az < bz ? bz : az) - grid.minZ) * inv));
      for (let gz = z0; gz <= z1; gz++) {
        for (let gx = x0; gx <= x1; gx++) {
          const cell = gz * grid.nx + gx;
          for (let q = grid.start[cell]; q < grid.start[cell + 1]; q++) {
            const oid = grid.segLane[q];
            if (oid === lane.id) {
              continue;
            }
            const other = lanes[oid];
            const j = grid.segIdx[q];
            const m = other.pts;
            if (!segmentIntersect(ax, az, bx, bz, m[j * 2], m[j * 2 + 1], m[j * 2 + 2], m[j * 2 + 3], crossHit)) {
              continue;
            }
            if (related(lane, other)) {
              continue;
            }
            const sMine = lane.s[k] + (lane.s[k + 1] - lane.s[k]) * crossHit.t;
            const sOther = other.s[j] + (other.s[j + 1] - other.s[j]) * crossHit.u;
            if (!list) {
              list = [];
            }
            let dup = false;
            for (let r = 0; r < list.length; r += 3) {
              if (list[r] === oid && Math.abs(list[r + 1] - sMine) < 2) {
                dup = true;
                break;
              }
            }
            if (!dup) {
              list.push(oid, sMine, sOther);
            }
          }
        }
      }
    }
    lane.vconf = list ? Float32Array.from(list) : EMPTY_CONF;
    return lane.vconf;
  }

  function buildAllConflicts() {
    let pairs = 0;
    for (const node of nodes) {
      pairs += ensureNodeConflicts(lanes, node, nodes);
    }
    return pairs;
  }

  return {
    lanes,
    junctions,
    crossings,
    signals: controllers,
    stats,
    engine,
    get frame() {
      return frame;
    },
    get updates() {
      return updates;
    },
    get time() {
      return engine.time;
    },
    update,
    signalState,
    signalCode,
    signalRemaining,
    pedSignal,
    pedRemaining,
    lampState,
    pedLamp,
    reportPedestrian,
    reportPedestrianAt,
    crossingIndexOf,
    crossingOccupied,
    crossingsNear,
    nearestLane,
    pointAt,
    laneY: ensureY,
    routeToLanes,
    conflictsOf,
    foreignOf,
    buildAllConflicts,
    isRed(laneId) {
      return signalCode(laneId) === SIGNAL_RED;
    },
    ways: W.ways.length
  };
}
