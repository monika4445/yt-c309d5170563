import * as THREE from 'three';
import { roadStyle, carriageWidth } from '../roads.js';
import { createRng } from '../rng.js';
import { CLIP_IDLE, CLIP_WALK, CLIP_BOARD, WALK_CLIP_SPEED, createOutfitPicker } from './vat.js';

export const BLOCKING_CLASSES = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'residential', 'unclassified']);
export const EDGE_WALK = 0;
export const EDGE_CROSS = 1;
export const MODE_FREE = 0;
export const MODE_PLAN = 1;
export const MODE_WALK = 2;
export const MODE_WAIT = 3;
export const MODE_PAUSE = 4;
export const MODE_SCRIPT = 5;
export const MODE_JOIN = 6;
export const KIND_AMBIENT = 0;
export const KIND_SCRIPTED = 1;

const FOOT_HALF = { footway: 0.8, pedestrian: 1.6, path: 0.55, steps: 0.65 };
const IMPLICIT_CLASSES = new Set(['residential', 'unclassified', 'tertiary']);
const SAMPLE_STEP = 8;
const LAYER_STEP_HEIGHT = 0.9;
const BLOCK_CELL = 24;
const BLOCK_REACH = 6;
const NODE_CELL = 12;
const STITCH_RADIUS = 6.5;
const CONNECT_RADIUS = 7.5;
const CROSS_HALF_WIDTH = 1.25;
const MIN_EDGE_HW = 0.2;
const MIN_COMPONENT = 40;
const IMPLICIT_MAX_GAP = 18;
const IMPLICIT_CLEAR_EXPLICIT = 14;
const IMPLICIT_CLEAR_SIGNAL = 30;
const PATH_MAX = 128;
const SEARCH_BUDGET = 3000;
const HEAP_CAP = 1 << 15;
const PLANS_PER_FRAME = 8;
const SPAWNS_PER_FRAME = 10;
const RING_RADIUS = 350;
const DESPAWN_RADIUS = 390;
const SPAWN_MIN_HIDDEN = 18;
const VISIBLE_SPAWN_LIMIT = 320;
const TELEPORT_DISTANCE = 160;
const SEPARATION_RADIUS = 0.75;
const SEPARATION_GAIN = 3.2;
const HASH_SIZE = 4096;
const HASH_CELL = 1.2;
const ADVANCE_EPS = 0.45;
const LOOKAHEAD = 1.6;
const SCRIPT_ARRIVE = 0.12;
const GOAL_MIN = 50;
const GOAL_MAX = 260;
const PAUSE_CHANCE = 0.3;
const CROSS_SPEED = 1.12;
const ASSERTIVE_WAIT = 12;
const OBSTACLE_SLOTS = 64;
const QUALITY_WALKERS = { low: 220, medium: 420, high: 620 };
const QUALITY_DRAW_RANGE = { low: 170, medium: 220, high: 250 };
const QUALITY_SHADOW_RANGE = { low: 35, medium: 45, high: 60 };
const CULL_RADIUS = 2.5;
const F_SEP_X = 0;
const F_SEP_Z = 1;
const F_AHEAD = 2;
const F_DIR_X = 3;
const F_DIR_Z = 4;
const F_DES_X = 5;
const F_DES_Z = 6;
const F_CAP = 7;
const F_HEAD = 8;
const F_NEED = 9;
const F_KEY = 10;
const HOUR_PROFILE = [0.15, 0.12, 0.1, 0.1, 0.12, 0.25, 0.4, 0.7, 0.85, 0.85, 0.85, 0.9, 0.9, 0.9, 0.85, 0.85, 0.9, 1, 1, 1, 1, 0.95, 0.8, 0.45];

function layerOf(way) {
  if (typeof way.layer === 'number' && Number.isFinite(way.layer)) {
    return way.layer;
  }
  if (way.bridge === true) {
    return 1;
  }
  return way.tunnel === true ? -1 : 0;
}

function pointSegDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - ax - dx * t;
  const ez = pz - az - dz * t;
  return Math.sqrt(ex * ex + ez * ez);
}

function orient(ax, az, bx, bz, cx, cz) {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

function segSegDist(ax, az, bx, bz, cx, cz, dx, dz) {
  const o1 = orient(ax, az, bx, bz, cx, cz);
  const o2 = orient(ax, az, bx, bz, dx, dz);
  const o3 = orient(cx, cz, dx, dz, ax, az);
  const o4 = orient(cx, cz, dx, dz, bx, bz);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return 0;
  }
  return Math.min(pointSegDist(ax, az, cx, cz, dx, dz), pointSegDist(bx, bz, cx, cz, dx, dz), pointSegDist(cx, cz, ax, az, bx, bz), pointSegDist(dx, dz, ax, az, bx, bz));
}

function buildCsrGrid(count, cell, xsOf, cellsOf) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const b = xsOf(i);
    minX = Math.min(minX, b[0]);
    minZ = Math.min(minZ, b[1]);
    maxX = Math.max(maxX, b[2]);
    maxZ = Math.max(maxZ, b[3]);
  }
  if (count === 0) {
    minX = minZ = 0;
    maxX = maxZ = 1;
  }
  const ox = minX - cell;
  const oz = minZ - cell;
  const nx = Math.max(1, Math.ceil((maxX - ox) / cell) + 2);
  const nz = Math.max(1, Math.ceil((maxZ - oz) / cell) + 2);
  const counts = new Int32Array(nx * nz + 1);
  const visit = (i, fn) => {
    const b = cellsOf(i);
    const gx0 = Math.max(0, Math.floor((b[0] - ox) / cell));
    const gz0 = Math.max(0, Math.floor((b[1] - oz) / cell));
    const gx1 = Math.min(nx - 1, Math.floor((b[2] - ox) / cell));
    const gz1 = Math.min(nz - 1, Math.floor((b[3] - oz) / cell));
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        fn(gz * nx + gx);
      }
    }
  };
  for (let i = 0; i < count; i++) {
    visit(i, (c) => {
      counts[c + 1]++;
    });
  }
  for (let c = 0; c < nx * nz; c++) {
    counts[c + 1] += counts[c];
  }
  const items = new Int32Array(counts[nx * nz]);
  const fill = counts.slice(0, nx * nz);
  for (let i = 0; i < count; i++) {
    visit(i, (c) => {
      items[fill[c]++] = i;
    });
  }
  return { ox, oz, nx, nz, cell, start: counts, items };
}

function buildBlockers(roads) {
  const ax = [];
  const az = [];
  const bx = [];
  const bz = [];
  const half = [];
  const layer = [];
  const way = [];
  roads.forEach((w, wi) => {
    if (!BLOCKING_CLASSES.has(w.cls) || !Array.isArray(w.pts) || w.pts.length < 2) {
      return;
    }
    const style = roadStyle(w);
    if (!style) {
      return;
    }
    const h = carriageWidth(w, style) * 0.5;
    const l = layerOf(w);
    for (let i = 1; i < w.pts.length; i++) {
      const a = w.pts[i - 1];
      const b = w.pts[i];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) {
        continue;
      }
      ax.push(a[0]);
      az.push(a[1]);
      bx.push(b[0]);
      bz.push(b[1]);
      half.push(h);
      layer.push(l);
      way.push(wi);
    }
  });
  const count = ax.length;
  const blockers = {
    count,
    ax: Float64Array.from(ax),
    az: Float64Array.from(az),
    bx: Float64Array.from(bx),
    bz: Float64Array.from(bz),
    half: Float32Array.from(half),
    layer: Int8Array.from(layer),
    way: Int32Array.from(way),
    stamp: new Uint32Array(count),
    stampValue: 0,
    lastWay: -1,
    lastSeg: -1
  };
  const box = (i) => {
    const r = half[i] + BLOCK_REACH;
    return [Math.min(ax[i], bx[i]) - r, Math.min(az[i], bz[i]) - r, Math.max(ax[i], bx[i]) + r, Math.max(az[i], bz[i]) + r];
  };
  blockers.grid = buildCsrGrid(count, BLOCK_CELL, box, box);
  return blockers;
}

export function clearanceAt(blockers, x, z, layer) {
  const g = blockers.grid;
  const gx = Math.floor((x - g.ox) / g.cell);
  const gz = Math.floor((z - g.oz) / g.cell);
  blockers.lastWay = -1;
  blockers.lastSeg = -1;
  if (gx < 0 || gz < 0 || gx >= g.nx || gz >= g.nz) {
    return Infinity;
  }
  const c = gz * g.nx + gx;
  let best = Infinity;
  for (let k = g.start[c]; k < g.start[c + 1]; k++) {
    const s = g.items[k];
    if (blockers.layer[s] !== layer) {
      continue;
    }
    const d = pointSegDist(x, z, blockers.ax[s], blockers.az[s], blockers.bx[s], blockers.bz[s]) - blockers.half[s];
    if (d < best) {
      best = d;
      blockers.lastWay = blockers.way[s];
      blockers.lastSeg = s;
    }
  }
  return best;
}

function segmentClearance(blockers, ax, az, bx, bz, layer) {
  const g = blockers.grid;
  const gx0 = Math.max(0, Math.floor((Math.min(ax, bx) - g.ox) / g.cell));
  const gz0 = Math.max(0, Math.floor((Math.min(az, bz) - g.oz) / g.cell));
  const gx1 = Math.min(g.nx - 1, Math.floor((Math.max(ax, bx) - g.ox) / g.cell));
  const gz1 = Math.min(g.nz - 1, Math.floor((Math.max(az, bz) - g.oz) / g.cell));
  blockers.stampValue++;
  const stamp = blockers.stampValue;
  let best = Infinity;
  for (let gz = gz0; gz <= gz1; gz++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const c = gz * g.nx + gx;
      for (let k = g.start[c]; k < g.start[c + 1]; k++) {
        const s = g.items[k];
        if (blockers.stamp[s] === stamp || blockers.layer[s] !== layer) {
          continue;
        }
        blockers.stamp[s] = stamp;
        const d = segSegDist(ax, az, bx, bz, blockers.ax[s], blockers.az[s], blockers.bx[s], blockers.bz[s]) - blockers.half[s];
        if (d < best) {
          best = d;
        }
      }
    }
  }
  return best;
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.05) {
      out.push(p);
    }
  }
  return out;
}

function offsetLine(pts, d) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    let mx = 0;
    let mz = 0;
    let n1x = 0;
    let n1z = 0;
    let count = 0;
    if (i > 0) {
      const dx = pts[i][0] - pts[i - 1][0];
      const dz = pts[i][1] - pts[i - 1][1];
      const len = Math.hypot(dx, dz);
      n1x = -dz / len;
      n1z = dx / len;
      mx += n1x;
      mz += n1z;
      count++;
    }
    if (i < n - 1) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dz = pts[i + 1][1] - pts[i][1];
      const len = Math.hypot(dx, dz);
      const n2x = -dz / len;
      const n2z = dx / len;
      if (count === 0) {
        n1x = n2x;
        n1z = n2z;
      }
      mx += n2x;
      mz += n2z;
      count++;
    }
    const ml = Math.hypot(mx, mz);
    let scale = 1;
    if (ml < 1e-6) {
      mx = n1x;
      mz = n1z;
    } else {
      mx /= ml;
      mz /= ml;
      const cos = mx * n1x + mz * n1z;
      scale = 1 / Math.max(0.5, cos);
    }
    out.push([pts[i][0] + mx * d * scale, pts[i][1] + mz * d * scale]);
  }
  return out;
}

function crossingSources(world, net) {
  const sources = [];
  const seen = new Map();
  const signalsData = world.signalsData || {};
  for (const c of signalsData.crossings || []) {
    if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) {
      continue;
    }
    const entry = { id: c.id, x: c.x, z: c.z, wayId: c.wayId ?? null, hx: c.hx, hz: c.hz, kind: c.kind ?? null };
    seen.set(c.id, entry);
    sources.push(entry);
  }
  if (net && Array.isArray(net.crossings)) {
    for (const c of net.crossings) {
      if (!c || seen.has(c.id) || !Number.isFinite(c.x) || !Number.isFinite(c.z)) {
        continue;
      }
      const entry = { id: c.id, x: c.x, z: c.z, wayId: null, hx: null, hz: null, kind: null };
      seen.set(c.id, entry);
      sources.push(entry);
    }
  }
  return sources;
}

export function buildSidewalkGraph(world, net) {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const roads = (world.city && world.city.roads) || [];
  const blockers = buildBlockers(roads);
  const nx = [];
  const nz = [];
  const nLayer = [];
  const nPiece = [];
  const nHw = [];
  const ea = [];
  const eb = [];
  const eHw = [];
  const eKind = [];
  const eRef = [];
  const keyed = new Map();
  const gaps = [];
  const records = [];
  let pieces = 0;
  let droppedEdges = 0;

  const addNode = (x, z, layer, piece, hw, key) => {
    if (key) {
      const found = keyed.get(key);
      if (found !== undefined) {
        nHw[found] = Math.max(nHw[found], hw);
        return found;
      }
    }
    const id = nx.length;
    nx.push(x);
    nz.push(z);
    nLayer.push(layer);
    nPiece.push(piece);
    nHw.push(hw);
    if (key) {
      keyed.set(key, id);
    }
    return id;
  };
  const addEdge = (a, b, hw, kind, ref) => {
    ea.push(a);
    eb.push(b);
    eHw.push(hw);
    eKind.push(kind);
    eRef.push(ref);
    return ea.length - 1;
  };
  const surface = world.surface && typeof world.surface.heightAt === 'function' ? world.surface : null;
  const groundAt = typeof world.heightAt === 'function' ? world.heightAt : () => 0;
  const heights = new Map();
  const heightOf = (n) => {
    let y = heights.get(n);
    if (y === undefined) {
      const g = groundAt(nx[n], nz[n]);
      y = surface ? surface.heightAt(nx[n], nz[n], nLayer[n] > 0 ? undefined : nLayer[n] < 0 ? g - 6 : g + 0.1) : g;
      if (!(y === y)) {
        y = g;
      }
      heights.set(n, y);
    }
    return y;
  };
  const walkEdge = (a, b, hw, layer, otherLayer) => {
    if (a === b) {
      return -1;
    }
    let clear = segmentClearance(blockers, nx[a], nz[a], nx[b], nz[b], layer) - 0.05;
    if (otherLayer !== undefined && otherLayer !== layer) {
      clear = Math.min(clear, segmentClearance(blockers, nx[a], nz[a], nx[b], nz[b], otherLayer) - 0.05);
    }
    const w = Math.min(hw, clear);
    if (w < MIN_EDGE_HW) {
      droppedEdges++;
      return -1;
    }
    return addEdge(a, b, w, EDGE_WALK, -1);
  };

  const emitLine = (line, hw, layer, wayIndex, useKeys) => {
    if (line.length < 2) {
      return;
    }
    const sx = [];
    const sz = [];
    const orig = [];
    for (let i = 0; i < line.length; i++) {
      if (i > 0) {
        const ax = line[i - 1][0];
        const az = line[i - 1][1];
        const len = Math.hypot(line[i][0] - ax, line[i][1] - az);
        const steps = Math.ceil(len / SAMPLE_STEP);
        for (let k = 1; k < steps; k++) {
          const t = k / steps;
          sx.push(ax + (line[i][0] - ax) * t);
          sz.push(az + (line[i][1] - az) * t);
          orig.push(false);
        }
      }
      sx.push(line[i][0]);
      sz.push(line[i][1]);
      orig.push(true);
    }
    const need = hw + 0.1;
    const ok = sx.map((x, i) => clearanceAt(blockers, x, sz[i], layer) >= need);
    const bisect = (goodX, goodZ, badX, badZ) => {
      let gx = goodX;
      let gz = goodZ;
      let bx = badX;
      let bz = badZ;
      for (let n = 0; n < 9; n++) {
        const mx = (gx + bx) * 0.5;
        const mz = (gz + bz) * 0.5;
        if (clearanceAt(blockers, mx, mz, layer) >= need) {
          gx = mx;
          gz = mz;
        } else {
          bx = mx;
          bz = mz;
        }
      }
      return [gx, gz];
    };
    let prev = -1;
    let piece = pieces++;
    let gapFrom = -1;
    let gapWays = null;
    for (let i = 0; i < sx.length; i++) {
      if (ok[i]) {
        if (i > 0 && !ok[i - 1]) {
          const p = bisect(sx[i], sz[i], sx[i - 1], sz[i - 1]);
          piece = pieces++;
          const node = addNode(p[0], p[1], layer, piece, hw, null);
          if (gapFrom >= 0 && gapWays && gapWays.size === 1) {
            const blockWay = gapWays.values().next().value;
            if (blockWay !== wayIndex) {
              gaps.push({ a: gapFrom, b: node, way: blockWay, layer });
            }
          }
          gapFrom = -1;
          gapWays = null;
          prev = node;
        }
        const key = useKeys && orig[i] ? `${sx[i].toFixed(1)},${sz[i].toFixed(1)},${layer}` : null;
        const node = addNode(sx[i], sz[i], layer, piece, hw, key);
        if (prev >= 0 && prev !== node) {
          walkEdge(prev, node, hw, layer);
        }
        prev = node;
      } else {
        if (i > 0 && ok[i - 1] && prev >= 0) {
          const p = bisect(sx[i - 1], sz[i - 1], sx[i], sz[i]);
          const node = addNode(p[0], p[1], layer, piece, hw, null);
          walkEdge(prev, node, hw, layer);
          gapFrom = node;
          gapWays = new Set();
        }
        clearanceAt(blockers, sx[i], sz[i], layer);
        if (gapWays && blockers.lastWay >= 0) {
          gapWays.add(blockers.lastWay);
        }
        prev = -1;
      }
    }
  };

  roads.forEach((way, wayIndex) => {
    if (!Array.isArray(way.pts) || way.pts.length < 2) {
      return;
    }
    const style = roadStyle(way);
    const layer = layerOf(way);
    if (style && style.sidewalk > 0) {
      const pts = dedupe(way.pts);
      if (pts.length < 2) {
        return;
      }
      const half = carriageWidth(way, style) * 0.5;
      const sw = style.sidewalk;
      const hw = Math.max(0.45, sw * 0.5 - 0.25);
      for (const side of [1, -1]) {
        emitLine(offsetLine(pts, side * (half + sw * 0.5)), hw, layer, wayIndex, false);
      }
    } else if (FOOT_HALF[way.cls] !== undefined) {
      const pts = dedupe(way.pts);
      if (pts.length >= 2) {
        emitLine(pts, FOOT_HALF[way.cls], layer, wayIndex, true);
      }
    }
  });

  const nodeGrid = (() => {
    const box = (i) => [nx[i], nz[i], nx[i], nz[i]];
    return buildCsrGrid(nx.length, 8, box, box);
  })();
  const nearby = (x, z, radius, layer, out) => {
    const anyLayer = layer === null;
    out.length = 0;
    const g = nodeGrid;
    const gx0 = Math.max(0, Math.floor((x - radius - g.ox) / g.cell));
    const gz0 = Math.max(0, Math.floor((z - radius - g.oz) / g.cell));
    const gx1 = Math.min(g.nx - 1, Math.floor((x + radius - g.ox) / g.cell));
    const gz1 = Math.min(g.nz - 1, Math.floor((z + radius - g.oz) / g.cell));
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const c = gz * g.nx + gx;
        for (let k = g.start[c]; k < g.start[c + 1]; k++) {
          const j = g.items[k];
          if (!anyLayer && nLayer[j] !== layer) {
            continue;
          }
          const d = Math.hypot(nx[j] - x, nz[j] - z);
          if (d <= radius) {
            out.push([d, j]);
          }
        }
      }
    }
    out.sort((p, q) => p[0] - q[0]);
    return out;
  };

  const baseNodes = nx.length;
  const degree = new Int32Array(baseNodes);
  const adjacency = new Map();
  const linkKey = (a, b) => (a < b ? a * 4194304 + b : b * 4194304 + a);
  for (let e = 0; e < ea.length; e++) {
    degree[ea[e]]++;
    degree[eb[e]]++;
    adjacency.set(linkKey(ea[e], eb[e]), e);
  }
  const candidates = [];
  let stitches = 0;
  let crossLayerStitches = 0;
  for (let i = 0; i < baseNodes; i++) {
    if (degree[i] > 1) {
      continue;
    }
    nearby(nx[i], nz[i], STITCH_RADIUS, null, candidates);
    let made = 0;
    const usedPieces = new Set();
    for (const [, j] of candidates) {
      if (j === i || nPiece[j] === nPiece[i] || usedPieces.has(nPiece[j]) || adjacency.has(linkKey(i, j))) {
        continue;
      }
      if (nLayer[j] !== nLayer[i] && Math.abs(heightOf(i) - heightOf(j)) > LAYER_STEP_HEIGHT) {
        continue;
      }
      const e = walkEdge(i, j, Math.min(nHw[i], nHw[j]), nLayer[i], nLayer[j]);
      if (e >= 0) {
        adjacency.set(linkKey(i, j), e);
        usedPieces.add(nPiece[j]);
        stitches++;
        if (nLayer[j] !== nLayer[i]) {
          crossLayerStitches++;
        }
        made++;
        if (made >= 2) {
          break;
        }
      }
    }
  }

  const roadIndexById = new Map();
  roads.forEach((way, index) => {
    if (!roadIndexById.has(way.id)) {
      roadIndexById.set(way.id, index);
    }
  });
  const signalPoints = [];
  for (const s of (world.signalsData && world.signalsData.signals) || []) {
    if (Number.isFinite(s.x) && Number.isFinite(s.z)) {
      signalPoints.push(s.x, s.z);
    }
  }
  const nearSignal = (x, z, radius) => {
    for (let k = 0; k < signalPoints.length; k += 2) {
      if (Math.hypot(signalPoints[k] - x, signalPoints[k + 1] - z) < radius) {
        return true;
      }
    }
    return false;
  };
  const connectEnd = (node, layer) => {
    nearby(nx[node], nz[node], CONNECT_RADIUS, layer, candidates);
    let made = 0;
    for (const [, j] of candidates) {
      if (j === node || j >= baseNodes) {
        continue;
      }
      const e = walkEdge(node, j, Math.min(0.9, nHw[j]), layer);
      if (e >= 0) {
        made++;
        if (made >= 2) {
          break;
        }
      }
    }
    return made;
  };
  let explicitCount = 0;
  let mergedCount = 0;
  let skippedCrossings = 0;
  for (const source of crossingSources(world, net)) {
    const wayIndex = source.wayId !== null ? roadIndexById.get(source.wayId) : undefined;
    const way = wayIndex !== undefined ? roads[wayIndex] : null;
    if (way && !BLOCKING_CLASSES.has(way.cls)) {
      continue;
    }
    const layer = way ? layerOf(way) : 0;
    const clearHere = clearanceAt(blockers, source.x, source.z, layer);
    const seg = blockers.lastSeg;
    if (seg < 0 || clearHere > 1.5) {
      skippedCrossings++;
      continue;
    }
    let ux = Number.isFinite(source.hx) ? source.hx : blockers.bx[seg] - blockers.ax[seg];
    let uz = Number.isFinite(source.hz) ? source.hz : blockers.bz[seg] - blockers.az[seg];
    const ul = Math.hypot(ux, uz) || 1;
    ux /= ul;
    uz /= ul;
    const cxn = -uz;
    const czn = ux;
    const reach = [0, 0];
    let failed = false;
    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? 1 : -1;
      let found = -1;
      for (let t = 0.4; t < 40; t += 0.4) {
        if (clearanceAt(blockers, source.x + cxn * sign * t, source.z + czn * sign * t, layer) >= 0.6) {
          found = t + 0.25;
          break;
        }
      }
      if (found < 0) {
        failed = true;
        break;
      }
      reach[side] = found;
    }
    const roadHalf = blockers.half[seg];
    if (failed || reach[0] + reach[1] > 2 * roadHalf + 16) {
      skippedCrossings++;
      continue;
    }
    const axp = source.x + cxn * reach[0];
    const azp = source.z + czn * reach[0];
    const bxp = source.x - cxn * reach[1];
    const bzp = source.z - czn * reach[1];
    const mx = (axp + bxp) * 0.5;
    const mz = (azp + bzp) * 0.5;
    let merged = null;
    for (const rec of records) {
      if (Math.abs(rec.nx * cxn + rec.nz * czn) > 0.9 && Math.hypot(rec.x - mx, rec.z - mz) < 6 && Math.abs((rec.x - mx) * ux + (rec.z - mz) * uz) < 3) {
        merged = rec;
        break;
      }
    }
    if (merged) {
      if (!merged.ids.includes(source.id)) {
        merged.ids.push(source.id);
      }
      merged.signalKind = merged.signalKind || source.kind === 'traffic_signals';
      mergedCount++;
      continue;
    }
    const piece = pieces++;
    const na = addNode(axp, azp, layer, piece, 0.9, null);
    const nb = addNode(bxp, bzp, layer, piece, 0.9, null);
    const linkedA = connectEnd(na, layer);
    const linkedB = connectEnd(nb, layer);
    if (linkedA === 0 || linkedB === 0) {
      skippedCrossings++;
      continue;
    }
    const rec = {
      index: records.length,
      ids: [source.id],
      implicit: false,
      signalKind: source.kind === 'traffic_signals',
      x: mx,
      z: mz,
      ux,
      uz,
      nx: cxn,
      nz: czn,
      half: (reach[0] + reach[1]) * 0.5,
      layer,
      edge: -1,
      a: na,
      b: nb
    };
    rec.edge = addEdge(na, nb, CROSS_HALF_WIDTH, EDGE_CROSS, rec.index);
    records.push(rec);
    explicitCount++;
  }
  let implicitCount = 0;
  for (const gap of gaps) {
    const way = roads[gap.way];
    if (!way || !IMPLICIT_CLASSES.has(way.cls)) {
      continue;
    }
    const ax = nx[gap.a];
    const az = nz[gap.a];
    const bx = nx[gap.b];
    const bz = nz[gap.b];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1 || len > IMPLICIT_MAX_GAP) {
      continue;
    }
    const mx = (ax + bx) * 0.5;
    const mz = (az + bz) * 0.5;
    if (nearSignal(mx, mz, IMPLICIT_CLEAR_SIGNAL)) {
      continue;
    }
    let close = false;
    for (const rec of records) {
      if (Math.hypot(rec.x - mx, rec.z - mz) < (rec.implicit ? 3 : IMPLICIT_CLEAR_EXPLICIT)) {
        close = true;
        break;
      }
    }
    if (close) {
      continue;
    }
    const cxn = (bx - ax) / len;
    const czn = (bz - az) / len;
    const rec = {
      index: records.length,
      ids: [],
      implicit: true,
      signalKind: false,
      x: mx,
      z: mz,
      ux: czn,
      uz: -cxn,
      nx: cxn,
      nz: czn,
      half: len * 0.5,
      layer: gap.layer,
      edge: -1,
      a: gap.a,
      b: gap.b
    };
    rec.edge = addEdge(gap.a, gap.b, Math.min(CROSS_HALF_WIDTH, Math.max(0.5, Math.min(nHw[gap.a], nHw[gap.b]))), EDGE_CROSS, rec.index);
    records.push(rec);
    implicitCount++;
  }

  const nodeCount = nx.length;
  const edgeCount = ea.length;
  const nodeX = Float32Array.from(nx);
  const nodeZ = Float32Array.from(nz);
  const nodeLayer = Int8Array.from(nLayer);
  const nodeY = new Float32Array(nodeCount).fill(NaN);
  for (const [n, y] of heights) {
    nodeY[n] = y;
  }
  const edgeA = Int32Array.from(ea);
  const edgeB = Int32Array.from(eb);
  const edgeHw = Float32Array.from(eHw);
  const edgeKind = Uint8Array.from(eKind);
  const edgeRef = Int32Array.from(eRef);
  const edgeLen = new Float32Array(edgeCount);
  const edgeCost = new Float32Array(edgeCount);
  let totalLength = 0;
  for (let e = 0; e < edgeCount; e++) {
    const len = Math.hypot(nodeX[edgeB[e]] - nodeX[edgeA[e]], nodeZ[edgeB[e]] - nodeZ[edgeA[e]]);
    edgeLen[e] = len;
    let cost = len;
    if (edgeKind[e] === EDGE_CROSS) {
      const rec = records[edgeRef[e]];
      cost += rec.implicit ? 14 : rec.signalKind ? 16 : 8;
    }
    edgeCost[e] = cost;
    totalLength += len;
  }
  const adjStart = new Int32Array(nodeCount + 1);
  for (let e = 0; e < edgeCount; e++) {
    adjStart[edgeA[e] + 1]++;
    adjStart[edgeB[e] + 1]++;
  }
  for (let i = 0; i < nodeCount; i++) {
    adjStart[i + 1] += adjStart[i];
  }
  const adjNode = new Int32Array(adjStart[nodeCount]);
  const adjEdge = new Int32Array(adjStart[nodeCount]);
  const fill = adjStart.slice(0, nodeCount);
  for (let e = 0; e < edgeCount; e++) {
    adjNode[fill[edgeA[e]]] = edgeB[e];
    adjEdge[fill[edgeA[e]]++] = e;
    adjNode[fill[edgeB[e]]] = edgeA[e];
    adjEdge[fill[edgeB[e]]++] = e;
  }
  const parent = new Int32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    parent[i] = i;
  }
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let e = 0; e < edgeCount; e++) {
    const ra = find(edgeA[e]);
    const rb = find(edgeB[e]);
    if (ra !== rb) {
      parent[ra] = rb;
    }
  }
  const component = new Int32Array(nodeCount);
  const rootLabel = new Map();
  const sizes = [];
  for (let i = 0; i < nodeCount; i++) {
    const r = find(i);
    let label = rootLabel.get(r);
    if (label === undefined) {
      label = sizes.length;
      rootLabel.set(r, label);
      sizes.push(0);
    }
    component[i] = label;
    sizes[label]++;
  }
  const componentSize = Int32Array.from(sizes);
  let largest = 0;
  for (const s of sizes) {
    largest = Math.max(largest, s);
  }
  let spawnable = 0;
  for (let i = 0; i < nodeCount; i++) {
    if (componentSize[component[i]] >= MIN_COMPONENT && adjStart[i + 1] > adjStart[i]) {
      spawnable++;
    }
  }
  const box = (i) => [nodeX[i], nodeZ[i], nodeX[i], nodeZ[i]];
  const grid = buildCsrGrid(nodeCount, NODE_CELL, box, box);
  const finished = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    nodeCount,
    edgeCount,
    nodeX,
    nodeZ,
    nodeLayer,
    nodeY,
    edgeA,
    edgeB,
    edgeHw,
    edgeKind,
    edgeRef,
    edgeLen,
    edgeCost,
    adjStart,
    adjNode,
    adjEdge,
    component,
    componentSize,
    grid,
    crossings: records,
    blockers,
    stats: {
      nodes: nodeCount,
      edges: edgeCount,
      lengthKm: +(totalLength / 1000).toFixed(1),
      pieces,
      stitches,
      crossLayerStitches,
      droppedEdges,
      crossingsExplicit: explicitCount,
      crossingsMerged: mergedCount,
      crossingsSkipped: skippedCrossings,
      crossingsImplicit: implicitCount,
      components: sizes.length,
      largestComponent: largest,
      spawnableNodes: spawnable,
      buildMs: Math.round(finished - started)
    }
  };
}

export function nearestNode(graph, x, z, radius, componentFilter) {
  const g = graph.grid;
  const gx0 = Math.max(0, Math.floor((x - radius - g.ox) / g.cell));
  const gz0 = Math.max(0, Math.floor((z - radius - g.oz) / g.cell));
  const gx1 = Math.min(g.nx - 1, Math.floor((x + radius - g.ox) / g.cell));
  const gz1 = Math.min(g.nz - 1, Math.floor((z + radius - g.oz) / g.cell));
  let best = -1;
  let bestD = radius * radius;
  for (let gz = gz0; gz <= gz1; gz++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const c = gz * g.nx + gx;
      for (let k = g.start[c]; k < g.start[c + 1]; k++) {
        const j = g.items[k];
        if (graph.adjStart[j + 1] === graph.adjStart[j]) {
          continue;
        }
        if (componentFilter === -2) {
          if (graph.componentSize[graph.component[j]] < MIN_COMPONENT) {
            continue;
          }
        } else if (componentFilter >= 0 && graph.component[j] !== componentFilter) {
          continue;
        }
        const dx = graph.nodeX[j] - x;
        const dz = graph.nodeZ[j] - z;
        const d = dx * dx + dz * dz;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
    }
  }
  return best;
}

export function createPedestrians(world, graph, net, options = {}) {
  const quality = options.quality || world.quality || 'medium';
  const baseWalkers = QUALITY_WALKERS[quality] || QUALITY_WALKERS.medium;
  const walkerMax = Math.round(baseWalkers * 1.5);
  const capacity = options.capacity || walkerMax + 200;
  const rng = typeof world.rng === 'function' ? world.rng(options.seed ?? 0x5eed1) : createRng(options.seed ?? 0x5eed1);
  const pickOutfit = createOutfitPicker();
  const outfit = new Array(5);
  const surface = world.surface && typeof world.surface.heightAt === 'function' ? world.surface : null;
  const ground = typeof world.heightAt === 'function' ? world.heightAt : () => 0;
  const N = graph.nodeCount;
  const { nodeX, nodeZ, nodeY, nodeLayer, edgeA, edgeB, edgeHw, edgeKind, edgeRef, edgeLen, edgeCost, adjStart, adjNode, adjEdge, component, componentSize } = graph;
  const records = graph.crossings;

  const mode = new Uint8Array(capacity);
  const kind = new Uint8Array(capacity);
  const px = new Float32Array(capacity);
  const pz = new Float32Array(capacity);
  const py = new Float32Array(capacity);
  const vx = new Float32Array(capacity);
  const vz = new Float32Array(capacity);
  const head = new Float32Array(capacity);
  const pref = new Float32Array(capacity);
  const latf = new Float32Array(capacity);
  const scale = new Float32Array(capacity);
  const timer = new Float32Array(capacity);
  const waitT = new Float32Array(capacity);
  const yoff = new Float32Array(capacity);
  const curEdge = new Int32Array(capacity).fill(-1);
  const fromNode = new Int32Array(capacity).fill(-1);
  const toNode = new Int32Array(capacity).fill(-1);
  const crossEdge = new Int32Array(capacity).fill(-1);
  const goalNode = new Int32Array(capacity).fill(-1);
  const replans = new Uint8Array(capacity);
  const path = new Int32Array(capacity * PATH_MAX);
  const pathLen = new Int32Array(capacity);
  const pathPos = new Int32Array(capacity);
  const clip = new Uint8Array(capacity);
  const animParam = new Float32Array(capacity);
  const animRate = new Float32Array(capacity);
  const phase = new Float32Array(capacity);
  const lockUntil = new Float32Array(capacity);
  const tx = new Float32Array(capacity);
  const tz = new Float32Array(capacity);
  const tHead = new Float32Array(capacity);
  const tSpeed = new Float32Array(capacity);
  const arrived = new Uint8Array(capacity);
  const hasFinal = new Uint8Array(capacity);
  const finalX = new Float32Array(capacity);
  const finalZ = new Float32Array(capacity);
  const finalHead = new Float32Array(capacity);
  const joinNode = new Int32Array(capacity).fill(-1);
  const hashStart = new Int32Array(HASH_SIZE + 1);
  const hashFill = new Int32Array(HASH_SIZE);
  const hashItems = new Int32Array(capacity);
  const agentHash = new Int32Array(capacity);
  const gScore = new Float32Array(N);
  const cameFrom = new Int32Array(N);
  const seen = new Uint32Array(N);
  const closed = new Uint32Array(N);
  const heapNode = new Int32Array(HEAP_CAP);
  const heapKey = new Float32Array(HEAP_CAP);
  const scratch = new Int32Array(SEARCH_BUDGET + 8);
  const recStamp = new Uint32Array(records.length);
  const recResult = new Uint8Array(records.length);
  const recWalkSince = new Float32Array(records.length).fill(-1);
  const occupancy = new Uint16Array(records.length);
  const occupied = new Int32Array(capacity);
  let occupiedCount = 0;
  const obstacleOut = [];
  for (let k = 0; k < OBSTACLE_SLOTS; k++) {
    obstacleOut.push({ x: 0, z: 0, heading: 0, length: 4.5, width: 1.8, speed: 0 });
  }
  const frustum = new THREE.Frustum();
  const projScreen = new THREE.Matrix4();
  const sphere = new THREE.Sphere(new THREE.Vector3(), 1.2);
  const camPos = new THREE.Vector3();
  const planes = new Float64Array(24);
  const f64 = new Float64Array(11);
  const drawRange = options.drawRange || QUALITY_DRAW_RANGE[quality] || QUALITY_DRAW_RANGE.medium;
  const shadowRange = Math.min(drawRange, options.shadowRange || QUALITY_SHADOW_RANGE[quality] || QUALITY_SHADOW_RANGE.medium);
  let searchStamp = 0;
  let heapSize = 0;
  let frameStamp = 0;
  let highWater = 0;
  let clock = 0;
  let centreX = 0;
  let centreZ = 0;
  let hasCentre = false;
  let needFill = true;
  let densityMul = 1;
  let absoluteTarget = -1;
  let ambientAlive = 0;
  let planCursor = 0;
  let meshes = null;
  let traffic = null;
  let player = null;
  let viewValid = false;
  let stepDt = 0;
  const stats = { plans: 0, planFails: 0, spawns: 0, despawns: 0 };

  function hourFactor() {
    const hours = world.clock && Number.isFinite(world.clock.hours) ? world.clock.hours : 13;
    const h = ((hours % 24) + 24) % 24;
    const i = Math.floor(h);
    const f = h - i;
    return HOUR_PROFILE[i] * (1 - f) + HOUR_PROFILE[(i + 1) % 24] * f;
  }

  function targetWalkers() {
    if (absoluteTarget >= 0) {
      return Math.min(walkerMax, absoluteTarget);
    }
    return Math.min(walkerMax, Math.round(baseWalkers * densityMul * hourFactor()));
  }

  function nodeHeight(n) {
    if (!(nodeY[n] === nodeY[n])) {
      fillNodeHeight(n);
    }
    return nodeY[n];
  }

  function ensureHeights(a, b) {
    if (!(nodeY[a] === nodeY[a])) {
      fillNodeHeight(a);
    }
    if (!(nodeY[b] === nodeY[b])) {
      fillNodeHeight(b);
    }
  }

  function fillNodeHeight(n) {
    let y;
    const x = nodeX[n];
    const z = nodeZ[n];
    const g = ground(x, z);
    if (surface) {
      const layer = nodeLayer[n];
      if (layer > 0) {
        y = surface.heightAt(x, z);
      } else if (layer < 0) {
        y = surface.heightAt(x, z, g - 6);
      } else {
        y = surface.heightAt(x, z, g + 0.1);
      }
    } else {
      y = g + 0.15;
    }
    if (!(y === y)) {
      y = g;
    }
    nodeY[n] = y;
  }

  function agentHeight(i) {
    const x = px[i];
    const z = pz[i];
    if (surface) {
      const y = surface.heightAt(x, z, py[i]);
      if (y === y) {
        py[i] = y;
        return;
      }
    }
    py[i] = ground(x, z) + 0.12;
  }

  function sampleHeight(x, z, hint) {
    if (surface) {
      const y = surface.heightAt(x, z, hint);
      if (y === y) {
        return y;
      }
    }
    return ground(x, z) + 0.12;
  }

  function edgeBetween(u, v) {
    for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
      if (adjNode[k] === v) {
        return adjEdge[k];
      }
    }
    return -1;
  }

  function heapPush(n) {
    if (heapSize >= HEAP_CAP) {
      return;
    }
    const key = f64[F_KEY];
    let i = heapSize++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapKey[p] <= key) {
        break;
      }
      heapNode[i] = heapNode[p];
      heapKey[i] = heapKey[p];
      i = p;
    }
    heapNode[i] = n;
    heapKey[i] = key;
  }

  function heapPop() {
    const top = heapNode[0];
    heapSize--;
    if (heapSize > 0) {
      const lastN = heapNode[heapSize];
      const lastK = heapKey[heapSize];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heapSize) {
          break;
        }
        if (c + 1 < heapSize && heapKey[c + 1] < heapKey[c]) {
          c++;
        }
        if (heapKey[c] >= lastK) {
          break;
        }
        heapNode[i] = heapNode[c];
        heapKey[i] = heapKey[c];
        i = c;
      }
      heapNode[i] = lastN;
      heapKey[i] = lastK;
    }
    return top;
  }

  function findPath(start, goal, agent) {
    searchStamp++;
    heapSize = 0;
    const gx = nodeX[goal];
    const gz = nodeZ[goal];
    gScore[start] = 0;
    cameFrom[start] = -1;
    seen[start] = searchStamp;
    const sx = nodeX[start] - gx;
    const sz = nodeZ[start] - gz;
    f64[F_KEY] = Math.sqrt(sx * sx + sz * sz);
    heapPush(start);
    let best = start;
    let bestH = Infinity;
    let expanded = 0;
    while (heapSize > 0) {
      const u = heapPop();
      if (closed[u] === searchStamp) {
        continue;
      }
      closed[u] = searchStamp;
      const ux = nodeX[u] - gx;
      const uz = nodeZ[u] - gz;
      const hu = Math.sqrt(ux * ux + uz * uz);
      if (hu < bestH) {
        bestH = hu;
        best = u;
      }
      if (u === goal || ++expanded > SEARCH_BUDGET) {
        break;
      }
      const gu = gScore[u];
      for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
        const v = adjNode[k];
        if (closed[v] === searchStamp) {
          continue;
        }
        const cost = gu + edgeCost[adjEdge[k]];
        if (seen[v] !== searchStamp || cost < gScore[v]) {
          seen[v] = searchStamp;
          gScore[v] = cost;
          cameFrom[v] = u;
          const vxg = nodeX[v] - gx;
          const vzg = nodeZ[v] - gz;
          f64[F_KEY] = cost + Math.sqrt(vxg * vxg + vzg * vzg);
          heapPush(v);
        }
      }
    }
    let count = 0;
    for (let n = best; n !== -1 && count < scratch.length; n = cameFrom[n]) {
      scratch[count++] = n;
    }
    const length = Math.min(count, PATH_MAX);
    const base = agent * PATH_MAX;
    for (let j = 0; j < length; j++) {
      path[base + j] = scratch[count - 1 - j];
    }
    return length;
  }

  function pickGoal(start) {
    const comp = component[start];
    for (let attempt = 0; attempt < 6; attempt++) {
      const angle = rng() * Math.PI * 2;
      const d = GOAL_MIN + rng() * (GOAL_MAX - GOAL_MIN);
      const node = nearestNode(graph, nodeX[start] + Math.cos(angle) * d, nodeZ[start] + Math.sin(angle) * d, 30, comp);
      if (node >= 0 && node !== start) {
        return node;
      }
    }
    return -1;
  }

  function wanderPath(start, agent, previous, maxLength) {
    const base = agent * PATH_MAX;
    path[base] = start;
    let length = 1;
    let prev = previous;
    let cur = start;
    while (length < maxLength) {
      const deg = adjStart[cur + 1] - adjStart[cur];
      if (deg === 0) {
        break;
      }
      let pick = adjStart[cur] + Math.floor(rng() * deg);
      for (let tries = 0; tries < deg; tries++) {
        const backtrack = adjNode[pick] === prev && deg > 1;
        const crossing = edgeKind[adjEdge[pick]] === EDGE_CROSS && rng() < 0.6 && deg > 1;
        if (!backtrack && !crossing) {
          break;
        }
        pick = adjStart[cur] + ((pick - adjStart[cur] + 1) % deg);
      }
      prev = cur;
      cur = adjNode[pick];
      path[base + length++] = cur;
    }
    return length;
  }

  function setClip(i, c) {
    if (clock < lockUntil[i]) {
      return;
    }
    if (clip[i] !== c) {
      clip[i] = c;
      animParam[i] = phase[i];
      animRate[i] = c === CLIP_WALK ? Math.max(0.6, pref[i] / WALK_CLIP_SPEED) : 0.85 + 0.3 * ((phase[i] * 7.3) % 1);
    }
  }

  function playOnce(i, c, rate, duration) {
    clip[i] = c;
    animParam[i] = clock;
    animRate[i] = rate;
    lockUntil[i] = clock + duration / rate;
  }

  function allocate() {
    for (let i = 0; i < capacity; i++) {
      if (mode[i] === MODE_FREE) {
        if (i + 1 > highWater) {
          highWater = i + 1;
        }
        return i;
      }
    }
    return -1;
  }

  function initAgent(i, x, z, y, heading, agentKind) {
    kind[i] = agentKind;
    px[i] = x;
    pz[i] = z;
    py[i] = y;
    vx[i] = 0;
    vz[i] = 0;
    head[i] = heading;
    const elderly = rng() < 0.1;
    pref[i] = elderly ? 1.1 + rng() * 0.1 : 1.15 + rng() * 0.45;
    latf[i] = 0.1 + rng() * 0.75;
    const female = rng() < 0.52;
    scale[i] = female ? 0.88 + rng() * 0.07 : 0.95 + rng() * 0.08;
    timer[i] = 0;
    waitT[i] = 0;
    yoff[i] = 0;
    curEdge[i] = -1;
    fromNode[i] = -1;
    toNode[i] = -1;
    crossEdge[i] = -1;
    goalNode[i] = -1;
    replans[i] = 0;
    pathLen[i] = 0;
    pathPos[i] = 0;
    phase[i] = rng() * 2;
    lockUntil[i] = 0;
    clip[i] = 255;
    arrived[i] = 0;
    hasFinal[i] = 0;
    joinNode[i] = -1;
    setClip(i, CLIP_IDLE);
    if (meshes) {
      meshes.setColor(i, pickOutfit(rng, outfit));
    }
  }

  function freeAgent(i) {
    if (mode[i] === MODE_FREE) {
      return;
    }
    if (kind[i] === KIND_AMBIENT) {
      ambientAlive--;
    }
    mode[i] = MODE_FREE;
    while (highWater > 0 && mode[highWater - 1] === MODE_FREE) {
      highWater--;
    }
  }

  function updateView() {
    const camera = world.camera;
    viewValid = false;
    if (!camera || !camera.projectionMatrix || !camera.matrixWorldInverse) {
      return;
    }
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
    camPos.setFromMatrixPosition(camera.matrixWorld);
    for (let p = 0; p < 6; p++) {
      const plane = frustum.planes[p];
      planes[p * 4] = plane.normal.x;
      planes[p * 4 + 1] = plane.normal.y;
      planes[p * 4 + 2] = plane.normal.z;
      planes[p * 4 + 3] = plane.constant;
    }
    viewValid = true;
  }

  function inView(x, y, z, r) {
    for (let p = 0; p < 24; p += 4) {
      if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < -r) {
        return false;
      }
    }
    return true;
  }

  function isVisible(x, y, z) {
    if (!viewValid) {
      return false;
    }
    const dx = x - camPos.x;
    const dz = z - camPos.z;
    if (dx * dx + dz * dz > VISIBLE_SPAWN_LIMIT * VISIBLE_SPAWN_LIMIT) {
      return false;
    }
    sphere.center.set(x, y + 0.9, z);
    return frustum.intersectsSphere(sphere);
  }

  function spawnAmbient(allowVisible) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const inner = allowVisible ? 0 : SPAWN_MIN_HIDDEN;
      const r = Math.sqrt(inner * inner + rng() * (RING_RADIUS * RING_RADIUS - inner * inner));
      const angle = rng() * Math.PI * 2;
      const node = nearestNode(graph, centreX + Math.cos(angle) * r, centreZ + Math.sin(angle) * r, 20, -2);
      if (node < 0) {
        continue;
      }
      const deg = adjStart[node + 1] - adjStart[node];
      const k = adjStart[node] + Math.floor(rng() * deg);
      const e = adjEdge[k];
      if (edgeKind[e] === EDGE_CROSS) {
        continue;
      }
      if (rng() > Math.min(1, Math.max(0.3, edgeHw[e] / FOOT_HALF.pedestrian))) {
        continue;
      }
      const other = adjNode[k];
      const t = rng() * 0.8;
      const x = nodeX[node] + (nodeX[other] - nodeX[node]) * t;
      const z = nodeZ[node] + (nodeZ[other] - nodeZ[node]) * t;
      const y = nodeHeight(node) + (nodeHeight(other) - nodeHeight(node)) * t;
      if (!allowVisible && isVisible(x, y, z)) {
        continue;
      }
      const i = allocate();
      if (i < 0) {
        return false;
      }
      initAgent(i, x, z, y, Math.atan2(nodeX[other] - nodeX[node], -(nodeZ[other] - nodeZ[node])), KIND_AMBIENT);
      fromNode[i] = node;
      toNode[i] = other;
      curEdge[i] = e;
      if (!startPath(i, wanderPath(other, i, node, 6 + Math.floor(rng() * 14)))) {
        mode[i] = MODE_PLAN;
      }
      ambientAlive++;
      stats.spawns++;
      return true;
    }
    return false;
  }

  function stealAmbient() {
    let worst = -1;
    let worstD = -1;
    for (let i = 0; i < highWater; i++) {
      if (mode[i] === MODE_FREE || kind[i] !== KIND_AMBIENT || mode[i] === MODE_WAIT || (curEdge[i] >= 0 && edgeKind[curEdge[i]] === EDGE_CROSS)) {
        continue;
      }
      const dx = px[i] - centreX;
      const dz = pz[i] - centreZ;
      const d = dx * dx + dz * dz;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      freeAgent(worst);
    }
    return worst;
  }

  function manageDensity() {
    const target = targetWalkers();
    for (let i = 0; i < highWater; i++) {
      if (mode[i] === MODE_FREE || kind[i] !== KIND_AMBIENT) {
        continue;
      }
      const dx = px[i] - centreX;
      const dz = pz[i] - centreZ;
      if (dx * dx + dz * dz > DESPAWN_RADIUS * DESPAWN_RADIUS && !(curEdge[i] >= 0 && edgeKind[curEdge[i]] === EDGE_CROSS)) {
        freeAgent(i);
        stats.despawns++;
      }
    }
    if (ambientAlive > target + 20) {
      let excess = Math.min(6, ambientAlive - target);
      for (let i = highWater - 1; i >= 0 && excess > 0; i--) {
        if (mode[i] !== MODE_FREE && kind[i] === KIND_AMBIENT && (mode[i] === MODE_PLAN || mode[i] === MODE_PAUSE) && !isVisible(px[i], py[i], pz[i])) {
          freeAgent(i);
          excess--;
        }
      }
    }
    const fill = needFill;
    let budget = fill ? target : SPAWNS_PER_FRAME;
    let guard = fill ? target * 3 : SPAWNS_PER_FRAME * 2;
    while (ambientAlive < target && budget > 0 && guard-- > 0) {
      if (spawnAmbient(fill)) {
        budget--;
      }
    }
    needFill = false;
  }

  function hashOf(x, z) {
    const gx = Math.floor(x / HASH_CELL);
    const gz = Math.floor(z / HASH_CELL);
    return (Math.imul(gx, 92837111) ^ Math.imul(gz, 689287499)) & (HASH_SIZE - 1);
  }

  function rebuildHash() {
    hashStart.fill(0);
    for (let i = 0; i < highWater; i++) {
      if (mode[i] === MODE_FREE) {
        agentHash[i] = -1;
        continue;
      }
      const h = hashOf(px[i], pz[i]);
      agentHash[i] = h;
      hashStart[h + 1]++;
    }
    for (let h = 0; h < HASH_SIZE; h++) {
      hashStart[h + 1] += hashStart[h];
      hashFill[h] = hashStart[h];
    }
    for (let i = 0; i < highWater; i++) {
      const h = agentHash[i];
      if (h >= 0) {
        hashItems[hashFill[h]++] = i;
      }
    }
  }

  function separation(i) {
    const dirX = f64[F_DIR_X];
    const dirZ = f64[F_DIR_Z];
    let sx = 0;
    let sz = 0;
    let slow = 1;
    const x = px[i];
    const z = pz[i];
    const gx = Math.floor(x / HASH_CELL);
    const gz = Math.floor(z / HASH_CELL);
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const h = (Math.imul(gx + ox, 92837111) ^ Math.imul(gz + oz, 689287499)) & (HASH_SIZE - 1);
        for (let k = hashStart[h]; k < hashStart[h + 1]; k++) {
          const j = hashItems[k];
          if (j === i) {
            continue;
          }
          const dx = x - px[j];
          const dz = z - pz[j];
          const d2 = dx * dx + dz * dz;
          if (d2 >= SEPARATION_RADIUS * SEPARATION_RADIUS * 2.6 || d2 < 1e-8) {
            continue;
          }
          const d = Math.sqrt(d2);
          if (d < SEPARATION_RADIUS) {
            const push = (SEPARATION_RADIUS - d) / d;
            sx += dx * push;
            sz += dz * push;
          }
          const along = -(dx * dirX + dz * dirZ);
          if (along > 0.2 && along < 1.25) {
            const lateral = Math.abs(dx * dirZ - dz * dirX);
            if (lateral < 0.45) {
              const otherSpeed = vx[j] * dirX + vz[j] * dirZ;
              const ratio = Math.max(0.15, otherSpeed / Math.max(0.3, pref[i]));
              if (ratio < slow) {
                slow = ratio;
              }
            }
          }
        }
      }
    }
    f64[F_SEP_X] = sx;
    f64[F_SEP_Z] = sz;
    f64[F_AHEAD] = slow;
  }

  function vehicleBlocks(rec, o, defLength, defWidth) {
    const needTime = f64[F_NEED];
    const heading = o.heading || 0;
    const length = o.length || defLength;
    const width = o.width || defWidth;
    const speed = Math.abs(o.speed || 0);
    const rx = o.x - rec.x;
    const rz = o.z - rec.z;
    const across = rx * rec.nx + rz * rec.nz;
    if (Math.abs(across) > rec.half + width * 0.5 + 0.5) {
      return false;
    }
    const along = rx * rec.ux + rz * rec.uz;
    const fx = Math.sin(heading);
    const fz = -Math.cos(heading);
    const vu = (fx * rec.ux + fz * rec.uz) * speed;
    const hx = Math.abs(fx * rec.ux + fz * rec.uz);
    const reachAlong = hx * length * 0.5 + (1 - hx) * width * 0.5;
    const gap = Math.abs(along) - reachAlong - CROSS_HALF_WIDTH - 0.4;
    if (gap < 0) {
      return true;
    }
    const closing = along > 0 ? -vu : vu;
    if (closing < 0.8) {
      return false;
    }
    return gap / closing < needTime;
  }

  function crossingClear(rec, waited) {
    const walkTime = (rec.half * 2) / 1.3 + 1.2;
    f64[F_NEED] = waited > ASSERTIVE_WAIT ? 2.5 : walkTime;
    if (player && Number.isFinite(player.x) && Number.isFinite(player.z)) {
      if (vehicleBlocks(rec, player, 12, 2.55)) {
        return false;
      }
    }
    if (traffic && typeof traffic.obstacles === 'function') {
      const count = traffic.obstacles(rec.x, rec.z, Math.max(45, rec.half + 40), obstacleOut) | 0;
      const n = Math.min(count, obstacleOut.length);
      for (let k = 0; k < n; k++) {
        const o = obstacleOut[k];
        if (o && vehicleBlocks(rec, o, 4.5, 1.8)) {
          return false;
        }
      }
    }
    return true;
  }

  function canCross(r, i) {
    if (recStamp[r] === frameStamp) {
      return recResult[r] === 1;
    }
    recStamp[r] = frameStamp;
    const rec = records[r];
    let walk = false;
    let dont = false;
    if (net && typeof net.pedSignal === 'function') {
      for (let k = 0; k < rec.ids.length; k++) {
        const s = net.pedSignal(rec.ids[k]);
        if (s === 'dont') {
          dont = true;
        } else if (s === 'walk') {
          walk = true;
        }
      }
    }
    let result;
    if (walk && !dont) {
      if (recWalkSince[r] < 0) {
        recWalkSince[r] = clock;
      }
    } else {
      recWalkSince[r] = -1;
    }
    if (dont) {
      result = false;
    } else if (walk) {
      result = crossingClear(rec, 0) || clock - recWalkSince[r] > 3;
    } else {
      result = crossingClear(rec, waitT[i]);
    }
    recResult[r] = result ? 1 : 0;
    return result;
  }

  function startPath(i, length) {
    pathLen[i] = length;
    pathPos[i] = 0;
    if (length <= 0) {
      return false;
    }
    if (toNode[i] !== path[i * PATH_MAX]) {
      toNode[i] = path[i * PATH_MAX];
      curEdge[i] = -1;
    }
    mode[i] = MODE_WALK;
    return true;
  }

  function planFor(i) {
    let start = toNode[i];
    if (start < 0) {
      start = nearestNode(graph, px[i], pz[i], 25, -1);
      if (start < 0) {
        if (kind[i] === KIND_AMBIENT) {
          freeAgent(i);
        } else {
          mode[i] = MODE_PAUSE;
          timer[i] = 2;
        }
        return;
      }
      toNode[i] = start;
      curEdge[i] = -1;
    }
    let goal = goalNode[i];
    if (goal < 0 || goal === start || replans[i] > 4) {
      goal = pickGoal(start);
      goalNode[i] = goal;
      replans[i] = 0;
    }
    stats.plans++;
    let length = 0;
    if (goal >= 0) {
      length = findPath(start, goal, i);
      replans[i]++;
    }
    if (length < 3) {
      stats.planFails++;
      goalNode[i] = -1;
      length = wanderPath(start, i, fromNode[i], 40);
    }
    if (!startPath(i, length)) {
      if (kind[i] === KIND_AMBIENT) {
        freeAgent(i);
      } else {
        mode[i] = MODE_PAUSE;
        timer[i] = 2;
      }
    }
  }

  function planPaths() {
    if (highWater === 0) {
      planCursor = 0;
      return;
    }
    let planned = 0;
    for (let n = 0; n < highWater; n++) {
      const i = (planCursor + n) % highWater;
      if (mode[i] === MODE_PLAN) {
        planFor(i);
        planned++;
        if (planned >= PLANS_PER_FRAME) {
          planCursor = (i + 1) % highWater;
          return;
        }
      }
    }
  }

  function countOccupancy() {
    for (let k = 0; k < occupiedCount; k++) {
      occupancy[occupied[k]] = 0;
    }
    occupiedCount = 0;
    for (let i = 0; i < highWater; i++) {
      let r = -1;
      if (mode[i] === MODE_WAIT && crossEdge[i] >= 0) {
        r = edgeRef[crossEdge[i]];
      } else if (mode[i] !== MODE_FREE && curEdge[i] >= 0 && edgeKind[curEdge[i]] === EDGE_CROSS) {
        r = edgeRef[curEdge[i]];
      }
      if (r >= 0) {
        if (occupancy[r] === 0 && occupiedCount < occupied.length) {
          occupied[occupiedCount++] = r;
        }
        occupancy[r]++;
      }
    }
  }

  function finishPath(i) {
    if (hasFinal[i]) {
      hasFinal[i] = 0;
      mode[i] = MODE_SCRIPT;
      tx[i] = finalX[i];
      tz[i] = finalZ[i];
      tHead[i] = finalHead[i];
      arrived[i] = 0;
      curEdge[i] = -1;
      return;
    }
    if (goalNode[i] >= 0 && goalNode[i] !== toNode[i]) {
      mode[i] = MODE_PLAN;
      return;
    }
    goalNode[i] = -1;
    if (rng() < PAUSE_CHANCE) {
      mode[i] = MODE_PAUSE;
      timer[i] = 2 + rng() * 7;
    } else {
      mode[i] = MODE_PLAN;
    }
  }

  function advance(i) {
    const at = toNode[i];
    if (pathPos[i] + 1 >= pathLen[i]) {
      finishPath(i);
      return;
    }
    const next = path[i * PATH_MAX + pathPos[i] + 1];
    const e = edgeBetween(at, next);
    if (e < 0) {
      mode[i] = MODE_PLAN;
      return;
    }
    if (edgeKind[e] === EDGE_CROSS) {
      mode[i] = MODE_WAIT;
      crossEdge[i] = e;
      waitT[i] = 0;
      return;
    }
    fromNode[i] = at;
    toNode[i] = next;
    curEdge[i] = e;
    pathPos[i]++;
  }

  function clampToEdge(i, e) {
    const a = edgeA[e];
    const b = edgeB[e];
    const ax = nodeX[a];
    const az = nodeZ[a];
    const dx = nodeX[b] - ax;
    const dz = nodeZ[b] - az;
    const len2 = dx * dx + dz * dz;
    let t = len2 > 1e-9 ? ((px[i] - ax) * dx + (pz[i] - az) * dz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const cx = ax + dx * t;
    const cz = az + dz * t;
    const ex = px[i] - cx;
    const ez = pz[i] - cz;
    const d = Math.sqrt(ex * ex + ez * ez);
    const hw = edgeHw[e] - 0.02;
    if (d > hw) {
      const k = hw / d;
      px[i] = cx + ex * k;
      pz[i] = cz + ez * k;
    }
  }

  function avoidPlayer(i) {
    if (!player || !Number.isFinite(player.x)) {
      return;
    }
    const h = player.heading || 0;
    const fx = Math.sin(h);
    const fz = -Math.cos(h);
    const dx = px[i] - player.x;
    const dz = pz[i] - player.z;
    const lf = dx * fx + dz * fz;
    const lr = dx * -fz + dz * fx;
    const halfL = (player.length || 12) * 0.5 + 0.5;
    const halfW = (player.width || 2.55) * 0.5 + 0.45;
    if (Math.abs(lf) < halfL && Math.abs(lr) < halfW) {
      const side = lr >= 0 ? 1 : -1;
      const push = (halfW - Math.abs(lr)) * side;
      px[i] += -fz * push;
      pz[i] += fx * push;
    }
  }

  function steer(i, dt) {
    const k = Math.min(1, dt * 6);
    const cap = f64[F_CAP];
    vx[i] += (f64[F_DES_X] + f64[F_SEP_X] * SEPARATION_GAIN - vx[i]) * k;
    vz[i] += (f64[F_DES_Z] + f64[F_SEP_Z] * SEPARATION_GAIN - vz[i]) * k;
    const sp = Math.sqrt(vx[i] * vx[i] + vz[i] * vz[i]);
    if (sp > cap) {
      vx[i] *= cap / sp;
      vz[i] *= cap / sp;
    }
    px[i] += vx[i] * dt;
    pz[i] += vz[i] * dt;
  }

  function faceVelocity(i, dt, moving) {
    const sp2 = vx[i] * vx[i] + vz[i] * vz[i];
    if (sp2 > 0.04) {
      f64[F_HEAD] = Math.atan2(vx[i], -vz[i]);
      turnTo(i, dt, 7);
    }
    return sp2 > moving * moving;
  }

  function turnTo(i, dt, rate) {
    let diff = f64[F_HEAD] - head[i];
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    head[i] += diff * Math.min(1, dt * rate);
  }

  function stepWalk(i, dt) {
    let e = curEdge[i];
    if (e < 0) {
      if (fromNode[i] < 0) {
        fromNode[i] = toNode[i];
      }
      advance(i);
      if (mode[i] !== MODE_WALK) {
        return;
      }
      e = curEdge[i];
      if (e < 0) {
        mode[i] = MODE_PLAN;
        return;
      }
    }
    const a = fromNode[i];
    const b = toNode[i];
    const ax = nodeX[a];
    const az = nodeZ[a];
    const L = edgeLen[e];
    const ux = L > 1e-4 ? (nodeX[b] - ax) / L : 0;
    const uz = L > 1e-4 ? (nodeZ[b] - az) / L : 0;
    let s = (px[i] - ax) * ux + (pz[i] - az) * uz;
    if (s >= L - ADVANCE_EPS) {
      advance(i);
      if (mode[i] !== MODE_WALK || curEdge[i] === e) {
        return;
      }
      stepWalk(i, dt);
      return;
    }
    const crossing = edgeKind[e] === EDGE_CROSS;
    const hw = edgeHw[e];
    const lat = latf[i] * hw * (crossing ? 0.55 : 0.8);
    const look = Math.min(L, s + LOOKAHEAD);
    const targetX = ax + ux * look - uz * lat;
    const targetZ = az + uz * look + ux * lat;
    let dx = targetX - px[i];
    let dz = targetZ - pz[i];
    const dl = Math.sqrt(dx * dx + dz * dz) || 1;
    dx /= dl;
    dz /= dl;
    f64[F_DIR_X] = ux;
    f64[F_DIR_Z] = uz;
    separation(i);
    const ahead = f64[F_AHEAD];
    const speed = pref[i] * (crossing ? CROSS_SPEED * Math.max(0.6, ahead) : ahead);
    f64[F_DES_X] = dx * speed;
    f64[F_DES_Z] = dz * speed;
    f64[F_CAP] = pref[i] * 1.5;
    steer(i, dt);
    avoidPlayer(i);
    clampToEdge(i, e);
    s = (px[i] - ax) * ux + (pz[i] - az) * uz;
    const t = L > 1e-4 ? Math.min(1, Math.max(0, s / L)) : 0;
    if (crossing) {
      agentHeight(i);
    } else {
      ensureHeights(a, b);
      const ya = nodeY[a];
      py[i] = ya + (nodeY[b] - ya) * t;
    }
    setClip(i, faceVelocity(i, dt, 0.3) ? CLIP_WALK : CLIP_IDLE);
  }

  function stepWait(i, dt) {
    const ce = crossEdge[i];
    const r = edgeRef[ce];
    const rec = records[r];
    const at = toNode[i];
    waitT[i] += dt;
    const spread = (latf[i] - 0.45) * 1.6;
    const goalX = nodeX[at] + rec.ux * spread;
    const goalZ = nodeZ[at] + rec.uz * spread;
    let dx = goalX - px[i];
    let dz = goalZ - pz[i];
    const dl = Math.sqrt(dx * dx + dz * dz);
    f64[F_DIR_X] = rec.nx;
    f64[F_DIR_Z] = rec.nz;
    separation(i);
    const speed = dl > 0.15 ? Math.min(pref[i], dl * 1.5) : 0;
    if (dl > 1e-4) {
      dx /= dl;
      dz /= dl;
    }
    f64[F_DES_X] = dx * speed;
    f64[F_DES_Z] = dz * speed;
    f64[F_CAP] = pref[i];
    steer(i, dt);
    avoidPlayer(i);
    if (curEdge[i] >= 0) {
      clampToEdge(i, curEdge[i]);
    } else {
      clampToEdge(i, ce);
    }
    const other = edgeA[ce] === at ? edgeB[ce] : edgeA[ce];
    const faceX = nodeX[other] - nodeX[at];
    const faceZ = nodeZ[other] - nodeZ[at];
    if (vx[i] * vx[i] + vz[i] * vz[i] > 0.35 * 0.35) {
      faceVelocity(i, dt, 0.35);
      setClip(i, CLIP_WALK);
    } else {
      f64[F_HEAD] = Math.atan2(faceX, -faceZ);
      turnTo(i, dt, 4);
      setClip(i, CLIP_IDLE);
    }
    ensureHeights(at, at);
    py[i] = nodeY[at];
    if (canCross(r, i)) {
      mode[i] = MODE_WALK;
      fromNode[i] = at;
      toNode[i] = other;
      curEdge[i] = ce;
      crossEdge[i] = -1;
      pathPos[i]++;
    }
  }

  function stepIdle(i, dt) {
    const damp = dt < 1 / 6 ? 1 - dt * 6 : 0;
    vx[i] *= damp;
    vz[i] *= damp;
    f64[F_DIR_X] = 0;
    f64[F_DIR_Z] = 0;
    separation(i);
    px[i] += (vx[i] + f64[F_SEP_X] * 1.2) * dt;
    pz[i] += (vz[i] + f64[F_SEP_Z] * 1.2) * dt;
    avoidPlayer(i);
    const e = curEdge[i];
    if (e >= 0) {
      clampToEdge(i, e);
      const a = edgeA[e];
      const b = edgeB[e];
      const L = edgeLen[e];
      let t = L > 1e-4 ? ((px[i] - nodeX[a]) * (nodeX[b] - nodeX[a]) + (pz[i] - nodeZ[a]) * (nodeZ[b] - nodeZ[a])) / (L * L) : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      if (edgeKind[e] === EDGE_CROSS) {
        agentHeight(i);
      } else {
        ensureHeights(a, b);
        const ya = nodeY[a];
        py[i] = ya + (nodeY[b] - ya) * t;
      }
    } else if (toNode[i] >= 0) {
      const n = toNode[i];
      const dx = px[i] - nodeX[n];
      const dz = pz[i] - nodeZ[n];
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > 0.6) {
        px[i] = nodeX[n] + (dx / d) * 0.6;
        pz[i] = nodeZ[n] + (dz / d) * 0.6;
      }
      ensureHeights(n, n);
      py[i] = nodeY[n];
    }
    setClip(i, CLIP_IDLE);
    if (mode[i] === MODE_PAUSE) {
      timer[i] -= dt;
      if (timer[i] <= 0) {
        mode[i] = MODE_PLAN;
      }
    }
  }

  function stepScript(i, dt) {
    const dx = tx[i] - px[i];
    const dz = tz[i] - pz[i];
    const d = Math.sqrt(dx * dx + dz * dz);
    if (arrived[i] === 0 && d < SCRIPT_ARRIVE) {
      arrived[i] = 1;
    }
    if (arrived[i] === 1 && d > 0.45) {
      arrived[i] = 0;
    }
    const locked = clock < lockUntil[i];
    if (arrived[i] === 1 || locked) {
      vx[i] = 0;
      vz[i] = 0;
      if (!locked) {
        f64[F_DIR_X] = 0;
        f64[F_DIR_Z] = 0;
        separation(i);
        px[i] += f64[F_SEP_X] * 0.6 * dt;
        pz[i] += f64[F_SEP_Z] * 0.6 * dt;
        setClip(i, CLIP_IDLE);
      }
      const th = tHead[i];
      if (Number.isFinite(th)) {
        f64[F_HEAD] = th;
        turnTo(i, dt, locked ? 12 : 5);
      }
    } else {
      const inv = 1 / (d || 1);
      const speed = Math.min(tSpeed[i] || pref[i], Math.max(0.35, d * 2));
      f64[F_DIR_X] = dx * inv;
      f64[F_DIR_Z] = dz * inv;
      separation(i);
      f64[F_SEP_X] *= 0.5;
      f64[F_SEP_Z] *= 0.5;
      f64[F_DES_X] = dx * inv * speed;
      f64[F_DES_Z] = dz * inv * speed;
      f64[F_CAP] = (tSpeed[i] || pref[i]) * 1.3;
      steer(i, dt);
      setClip(i, faceVelocity(i, dt, 0.25) ? CLIP_WALK : CLIP_IDLE);
    }
    agentHeight(i);
    if (yoff[i] > 0) {
      yoff[i] = Math.max(0, yoff[i] - dt * 0.7);
    }
  }

  function stepJoin(i, dt) {
    const n = joinNode[i];
    if (n < 0) {
      mode[i] = MODE_PLAN;
      toNode[i] = -1;
      return;
    }
    const dx = nodeX[n] - px[i];
    const dz = nodeZ[n] - pz[i];
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.4) {
      fromNode[i] = n;
      toNode[i] = n;
      curEdge[i] = -1;
      joinNode[i] = -1;
      if (kind[i] === KIND_SCRIPTED) {
        kind[i] = KIND_AMBIENT;
        ambientAlive++;
      }
      mode[i] = MODE_PLAN;
      setClip(i, CLIP_IDLE);
      return;
    }
    f64[F_DIR_X] = dx / d;
    f64[F_DIR_Z] = dz / d;
    separation(i);
    f64[F_SEP_X] *= 0.5;
    f64[F_SEP_Z] *= 0.5;
    const speed = pref[i];
    f64[F_DES_X] = (dx / d) * speed;
    f64[F_DES_Z] = (dz / d) * speed;
    f64[F_CAP] = speed * 1.3;
    steer(i, dt);
    setClip(i, faceVelocity(i, dt, 0.25) ? CLIP_WALK : CLIP_IDLE);
    agentHeight(i);
    if (yoff[i] > 0) {
      yoff[i] = Math.max(0, yoff[i] - dt * 0.7);
    }
  }

  function updateCentre() {
    let x;
    let z;
    if (player && Number.isFinite(player.x) && Number.isFinite(player.z)) {
      x = player.x;
      z = player.z;
    } else if (world.camera) {
      x = world.camera.position.x;
      z = world.camera.position.z;
    } else {
      return;
    }
    const mx = x - centreX;
    const mz = z - centreZ;
    if (hasCentre && mx * mx + mz * mz > TELEPORT_DISTANCE * TELEPORT_DISTANCE) {
      needFill = true;
    }
    centreX = x;
    centreZ = z;
    hasCentre = true;
  }

  function update(dt, playerState, trafficApi) {
    stepDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    clock += stepDt;
    frameStamp++;
    player = playerState || null;
    traffic = trafficApi || null;
    updateCentre();
    updateView();
    if (hasCentre) {
      manageDensity();
    }
    rebuildHash();
    planPaths();
    for (let i = 0; i < highWater; i++) {
      const m = mode[i];
      if (m === MODE_FREE) {
        continue;
      }
      if (m === MODE_WALK) {
        stepWalk(i, stepDt);
      } else if (m === MODE_WAIT) {
        stepWait(i, stepDt);
      } else if (m === MODE_SCRIPT) {
        stepScript(i, stepDt);
      } else if (m === MODE_JOIN) {
        stepJoin(i, stepDt);
      } else {
        stepIdle(i, stepDt);
      }
    }
    countOccupancy();
  }

  function writeInstances() {
    if (!meshes) {
      return;
    }
    const view = viewValid;
    const ranged = view || hasCentre;
    const cx = view ? camPos.x : centreX;
    const cz = view ? camPos.z : centreZ;
    const near2 = shadowRange * shadowRange;
    const far2 = drawRange * drawRange;
    let n = 0;
    for (let i = 0; i < highWater; i++) {
      if (mode[i] === MODE_FREE) {
        continue;
      }
      const dx = px[i] - cx;
      const dz = pz[i] - cz;
      if (!ranged || dx * dx + dz * dz < near2) {
        writeSlot(n++, i);
      }
    }
    const shadowCount = n;
    if (ranged) {
      for (let i = 0; i < highWater; i++) {
        if (mode[i] === MODE_FREE) {
          continue;
        }
        const dx = px[i] - cx;
        const dz = pz[i] - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= near2 && d2 < far2 && (!view || inView(px[i], py[i] + 0.9, pz[i], CULL_RADIUS))) {
          writeSlot(n++, i);
        }
      }
    }
    meshes.setCount(n, shadowCount);
    meshes.setTime(clock);
  }

  function writeSlot(n, i) {
    const m = meshes.matrixArray;
    const an = meshes.animArray;
    const o = n * 16;
    const s = scale[i];
    const c = Math.cos(head[i]) * s;
    const sn = Math.sin(head[i]) * s;
    m[o] = c;
    m[o + 1] = 0;
    m[o + 2] = sn;
    m[o + 3] = 0;
    m[o + 4] = 0;
    m[o + 5] = s;
    m[o + 6] = 0;
    m[o + 7] = 0;
    m[o + 8] = -sn;
    m[o + 9] = 0;
    m[o + 10] = c;
    m[o + 11] = 0;
    m[o + 12] = px[i];
    m[o + 13] = py[i] + yoff[i];
    m[o + 14] = pz[i];
    m[o + 15] = 1;
    const a = n * 4;
    an[a] = clip[i];
    an[a + 1] = animParam[i];
    an[a + 2] = animRate[i];
    an[a + 3] = 0;
    meshes.place(n, i);
  }

  function attachMeshes(target) {
    meshes = target;
    for (let i = 0; i < highWater; i++) {
      if (mode[i] !== MODE_FREE) {
        meshes.setColor(i, pickOutfit(rng, outfit));
      }
    }
  }

  function spawnScripted(x, z, heading, y) {
    let i = allocate();
    if (i < 0) {
      i = stealAmbient();
      if (i < 0) {
        return -1;
      }
      highWater = Math.max(highWater, i + 1);
    }
    initAgent(i, x, z, Number.isFinite(y) ? y : sampleHeight(x, z, ground(x, z) + 0.1), heading, KIND_SCRIPTED);
    mode[i] = MODE_SCRIPT;
    tx[i] = x;
    tz[i] = z;
    tHead[i] = heading;
    tSpeed[i] = 0;
    arrived[i] = 1;
    return i;
  }

  function spawnRouted(startNode, goal, fx, fz, fh) {
    let i = allocate();
    if (i < 0) {
      i = stealAmbient();
      if (i < 0) {
        return -1;
      }
      highWater = Math.max(highWater, i + 1);
    }
    initAgent(i, nodeX[startNode], nodeZ[startNode], nodeHeight(startNode), 0, KIND_SCRIPTED);
    pref[i] = Math.max(pref[i], 1.45);
    fromNode[i] = startNode;
    toNode[i] = startNode;
    curEdge[i] = -1;
    const length = findPath(startNode, goal, i);
    hasFinal[i] = 1;
    finalX[i] = fx;
    finalZ[i] = fz;
    finalHead[i] = fh;
    if (length < 1 || path[i * PATH_MAX + length - 1] !== goal) {
      mode[i] = MODE_SCRIPT;
      tx[i] = fx;
      tz[i] = fz;
      tHead[i] = fh;
      hasFinal[i] = 0;
      px[i] = fx;
      pz[i] = fz;
      py[i] = sampleHeight(fx, fz, ground(fx, fz) + 0.1);
      arrived[i] = 1;
      return i;
    }
    goalNode[i] = goal;
    startPath(i, length);
    return i;
  }

  function scriptGo(i, x, z, speed, heading) {
    if (mode[i] === MODE_FREE) {
      return;
    }
    if (mode[i] !== MODE_SCRIPT) {
      if (kind[i] === KIND_AMBIENT) {
        kind[i] = KIND_SCRIPTED;
        ambientAlive--;
      }
    }
    const moved = mode[i] !== MODE_SCRIPT || Math.abs(tx[i] - x) > 0.05 || Math.abs(tz[i] - z) > 0.05;
    mode[i] = MODE_SCRIPT;
    hasFinal[i] = 0;
    tx[i] = x;
    tz[i] = z;
    tSpeed[i] = speed > 0 ? speed : pref[i];
    tHead[i] = Number.isFinite(heading) ? heading : NaN;
    if (moved) {
      const ax = x - px[i];
      const az = z - pz[i];
      arrived[i] = ax * ax + az * az < SCRIPT_ARRIVE * SCRIPT_ARRIVE ? 1 : 0;
    }
  }

  function release(i, hintX, hintZ) {
    if (mode[i] === MODE_FREE) {
      return;
    }
    const n = nearestNode(graph, Number.isFinite(hintX) ? hintX : px[i], Number.isFinite(hintZ) ? hintZ : pz[i], 40, -2);
    if (n < 0) {
      mode[i] = MODE_SCRIPT;
      arrived[i] = 1;
      return;
    }
    joinNode[i] = n;
    mode[i] = MODE_JOIN;
    hasFinal[i] = 0;
  }

  function obstacles(x, z, r, out) {
    let n = 0;
    const r2 = r * r;
    for (let i = 0; i < highWater; i++) {
      if (mode[i] === MODE_FREE) {
        continue;
      }
      const dx = px[i] - x;
      const dz = pz[i] - z;
      if (dx * dx + dz * dz > r2) {
        continue;
      }
      let o = out[n];
      if (!o) {
        o = { x: 0, z: 0, heading: 0, speed: 0, radius: 0.3, length: 0.5, width: 0.5, crossing: -1 };
        out[n] = o;
      }
      o.x = px[i];
      o.z = pz[i];
      o.heading = head[i];
      o.speed = Math.sqrt(vx[i] * vx[i] + vz[i] * vz[i]);
      o.radius = 0.3;
      o.length = 0.5;
      o.width = 0.5;
      o.crossing = curEdge[i] >= 0 && edgeKind[curEdge[i]] === EDGE_CROSS ? edgeRef[curEdge[i]] : -1;
      n++;
      if (n >= 512) {
        break;
      }
    }
    return n;
  }

  return {
    graph,
    capacity,
    walkerMax,
    stats,
    arrays: { mode, kind, px, pz, py, head, curEdge, clip, scale, vx, vz },
    get clock() {
      return clock;
    },
    get highWater() {
      return highWater;
    },
    get ambientAlive() {
      return ambientAlive;
    },
    targetWalkers,
    update,
    writeInstances,
    attachMeshes,
    setDensity(n) {
      if (!Number.isFinite(n) || n < 0) {
        return;
      }
      if (n <= 3) {
        densityMul = n;
        absoluteTarget = -1;
      } else {
        absoluteTarget = Math.round(n);
      }
    },
    isVisible,
    nodeHeight,
    sampleHeight,
    nearestNode: (x, z, radius, filter) => nearestNode(graph, x, z, radius, filter ?? -2),
    spawnScripted,
    spawnRouted,
    scriptGo,
    scriptFace(i, heading) {
      tHead[i] = heading;
    },
    playOnce(i, c, rate, duration) {
      playOnce(i, c, rate, duration);
    },
    boardClip: CLIP_BOARD,
    isArrived(i) {
      return mode[i] === MODE_SCRIPT && arrived[i] === 1;
    },
    isScripted(i) {
      return mode[i] === MODE_SCRIPT;
    },
    isAlive(i) {
      return mode[i] !== MODE_FREE;
    },
    position(i, out) {
      out.x = px[i];
      out.z = pz[i];
      out.y = py[i];
      out.heading = head[i];
      return out;
    },
    setYOffset(i, v) {
      yoff[i] = v;
    },
    release,
    free: freeAgent,
    obstacles,
    crossingOccupancy(r) {
      return r >= 0 && r < occupancy.length ? occupancy[r] : 0;
    },
    crossingBusy(r) {
      return r >= 0 && r < occupancy.length && occupancy[r] > 0;
    },
    reset() {
      for (let i = 0; i < highWater; i++) {
        freeAgent(i);
      }
      needFill = true;
    },
    requestFill() {
      needFill = true;
    }
  };
}
