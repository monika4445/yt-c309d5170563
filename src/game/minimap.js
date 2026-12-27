import { isVehicleWay } from '../graph.js';
import { t } from './i18n.js';

const CELL = 400;
const VIEW_RADIUS = 260;
const REDRAW_MS = 50;
const CENTER_Y = 0.6;
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
const COLORS = {
  background: 'rgba(12, 28, 46, 0.9)',
  minor: '#3a4f66',
  major: '#7890aa',
  routeGlow: 'rgba(54, 163, 255, 0.35)',
  route: '#36a3ff',
  stop: '#f2efe9',
  stopEdge: '#0b4f8a',
  passed: '#6c7a89',
  next: '#ffb347',
  bus: '#ffb347',
  busEdge: '#ffffff',
  north: '#f2efe9',
  northText: '#0c1c2e'
};

class SegmentList {
  constructor() {
    this.cmds = [];
  }

  moveTo(x, y) {
    this.cmds.push(0, x, y);
  }

  lineTo(x, y) {
    this.cmds.push(1, x, y);
  }
}

function makePath() {
  return typeof Path2D !== 'undefined' ? new Path2D() : new SegmentList();
}

function cellKey(cx, cz) {
  return cx * 100000 + cz;
}

function stopIndexOf(route, nextStop) {
  if (Number.isFinite(nextStop)) {
    return nextStop;
  }
  if (nextStop && route && Array.isArray(route.stops)) {
    return route.stops.indexOf(nextStop);
  }
  return -1;
}

export function createMinimap(canvas, world, net) {
  const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  const cells = new Map();
  const visible = [];
  let routeCache = null;
  let routeCacheId = null;
  let lastDraw = -Infinity;
  let fontSize = 0;
  let font = '';
  let disposed = false;
  const dprSource = globalThis.window || {};

  function cellFor(cx, cz) {
    const key = cellKey(cx, cz);
    let cell = cells.get(key);
    if (!cell) {
      cell = { cx, cz, major: makePath(), minor: makePath(), hasMajor: false, hasMinor: false };
      cells.set(key, cell);
    }
    return cell;
  }

  function build() {
    const roads = world && world.city && Array.isArray(world.city.roads) ? world.city.roads : [];
    for (const way of roads) {
      if (!isVehicleWay(way)) {
        continue;
      }
      const major = MAJOR.has(way.cls);
      const pts = way.pts;
      let current = null;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const cx = Math.floor(a[0] / CELL);
        const cz = Math.floor(a[1] / CELL);
        const cell = cellFor(cx, cz);
        const path = major ? cell.major : cell.minor;
        if (current !== path) {
          path.moveTo(a[0], a[1]);
          current = path;
        }
        path.lineTo(b[0], b[1]);
        if (major) {
          cell.hasMajor = true;
        } else {
          cell.hasMinor = true;
        }
      }
    }
  }

  function routeGraphics(route) {
    if (!route || !Array.isArray(route.path)) {
      return null;
    }
    if (routeCacheId === route.id && routeCache) {
      return routeCache;
    }
    const path = makePath();
    route.path.forEach((p, i) => {
      if (i === 0) {
        path.moveTo(p[0], p[1]);
      } else {
        path.lineTo(p[0], p[1]);
      }
    });
    const stops = Array.isArray(route.stops) ? route.stops : [];
    const xs = Float64Array.from(stops, (s) => s.x);
    const zs = Float64Array.from(stops, (s) => s.z);
    routeCache = { path, xs, zs, count: stops.length };
    routeCacheId = route.id;
    return routeCache;
  }

  function strokePath(path) {
    if (typeof Path2D !== 'undefined' && path instanceof Path2D) {
      ctx.stroke(path);
      return;
    }
    const cmds = path.cmds;
    ctx.beginPath();
    for (let i = 0; i < cmds.length; i += 3) {
      if (cmds[i] === 0) {
        ctx.moveTo(cmds[i + 1], cmds[i + 2]);
      } else {
        ctx.lineTo(cmds[i + 1], cmds[i + 2]);
      }
    }
    ctx.stroke();
  }

  function fitCanvas() {
    const w = canvas.clientWidth | 0;
    const h = canvas.clientHeight | 0;
    if (w === 0 || h === 0) {
      return false;
    }
    const dpr = Math.min(2, dprSource.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    return true;
  }

  function collectCells(x, z, reach) {
    visible.length = 0;
    const c0x = Math.floor((x - reach) / CELL);
    const c1x = Math.floor((x + reach) / CELL);
    const c0z = Math.floor((z - reach) / CELL);
    const c1z = Math.floor((z + reach) / CELL);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const cell = cells.get(cellKey(cx, cz));
        if (cell) {
          visible.push(cell);
        }
      }
    }
  }

  function draw(player, route, nextStop) {
    if (!fitCanvas()) {
      return;
    }
    const w = canvas.width;
    const h = canvas.height;
    const px = Number.isFinite(player.x) ? player.x : 0;
    const pz = Number.isFinite(player.z) ? player.z : 0;
    const heading = Number.isFinite(player.heading) ? player.heading : 0;
    const scale = (Math.min(w, h) * 0.5) / VIEW_RADIUS;
    const cx = w * 0.5;
    const cy = h * CENTER_Y;
    const cos = Math.cos(-heading);
    const sin = Math.sin(-heading);
    const a = scale * cos;
    const b = scale * sin;
    const c = -scale * sin;
    const d = scale * cos;
    const e = cx - (a * px + c * pz);
    const f = cy - (b * px + d * pz);
    const unit = 1 / scale;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = COLORS.background;
    ctx.fillRect(0, 0, w, h);

    ctx.setTransform(a, b, c, d, e, f);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    collectCells(px, pz, VIEW_RADIUS * 1.5 + CELL);
    ctx.strokeStyle = COLORS.minor;
    ctx.lineWidth = Math.max(5, 2.2 * unit);
    for (let i = 0; i < visible.length; i++) {
      if (visible[i].hasMinor) {
        strokePath(visible[i].minor);
      }
    }
    ctx.strokeStyle = COLORS.major;
    ctx.lineWidth = Math.max(9, 3.4 * unit);
    for (let i = 0; i < visible.length; i++) {
      if (visible[i].hasMajor) {
        strokePath(visible[i].major);
      }
    }

    const graphics = routeGraphics(route);
    if (graphics) {
      ctx.strokeStyle = COLORS.routeGlow;
      ctx.lineWidth = Math.max(16, 7 * unit);
      strokePath(graphics.path);
      ctx.strokeStyle = COLORS.route;
      ctx.lineWidth = Math.max(6, 3 * unit);
      strokePath(graphics.path);
      const k = stopIndexOf(route, nextStop);
      const r = Math.max(5, 3.2 * unit);
      ctx.lineWidth = Math.max(2, 1.2 * unit);
      for (let i = 0; i < graphics.count; i++) {
        if (i === k) {
          continue;
        }
        const sx = graphics.xs[i];
        const sz = graphics.zs[i];
        const dx = sx - px;
        const dz = sz - pz;
        if (dx * dx + dz * dz > VIEW_RADIUS * VIEW_RADIUS * 4) {
          continue;
        }
        ctx.beginPath();
        ctx.arc(sx, sz, r, 0, Math.PI * 2);
        ctx.fillStyle = k >= 0 && i < k ? COLORS.passed : COLORS.stop;
        ctx.fill();
        ctx.strokeStyle = COLORS.stopEdge;
        ctx.stroke();
      }
      if (k >= 0 && k < graphics.count) {
        const sx = graphics.xs[k];
        const sz = graphics.zs[k];
        const pulse = 1 + 0.25 * Math.sin(Date.now() / 160);
        ctx.beginPath();
        ctx.arc(sx, sz, r * 2.2 * pulse, 0, Math.PI * 2);
        ctx.strokeStyle = COLORS.next;
        ctx.lineWidth = Math.max(2.5, 1.4 * unit);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, sz, r * 1.3, 0, Math.PI * 2);
        ctx.fillStyle = COLORS.next;
        ctx.fill();
        drawEdgePointer(sx, sz, a, b, c, d, e, f, w, h);
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const size = Math.max(7, Math.min(w, h) * 0.055);
    ctx.beginPath();
    ctx.moveTo(cx, cy - size * 1.4);
    ctx.lineTo(cx + size, cy + size);
    ctx.lineTo(cx, cy + size * 0.45);
    ctx.lineTo(cx - size, cy + size);
    ctx.closePath();
    ctx.fillStyle = COLORS.bus;
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, size * 0.22);
    ctx.strokeStyle = COLORS.busEdge;
    ctx.stroke();

    const rim = Math.min(w, h) * 0.5 - size * 1.6;
    const nx = w * 0.5 + Math.sin(-heading) * rim;
    const ny = h * 0.5 - Math.cos(-heading) * rim;
    ctx.beginPath();
    ctx.arc(nx, ny, size * 1.15, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.north;
    ctx.fill();
    ctx.fillStyle = COLORS.northText;
    const px2 = Math.round(size * 1.15);
    if (px2 !== fontSize) {
      fontSize = px2;
      font = `700 ${px2}px "Noto Sans Armenian", system-ui, sans-serif`;
    }
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t('hud.north'), nx, ny + 0.5);
  }

  function drawEdgePointer(sx, sz, a, b, c, d, e, f, w, h) {
    const x = a * sx + c * sz + e;
    const y = b * sx + d * sz + f;
    const margin = Math.min(w, h) * 0.08;
    if (x > margin && x < w - margin && y > margin && y < h - margin) {
      return;
    }
    const mx = w * 0.5;
    const my = h * 0.5;
    const ang = Math.atan2(y - my, x - mx);
    const rim = Math.min(w, h) * 0.5 - margin * 0.7;
    const ex = mx + Math.cos(ang) * rim;
    const ey = my + Math.sin(ang) * rim;
    const s = margin * 0.55;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate(ex, ey);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(s, 0);
    ctx.lineTo(-s * 0.8, s * 0.75);
    ctx.lineTo(-s * 0.8, -s * 0.75);
    ctx.closePath();
    ctx.fillStyle = COLORS.next;
    ctx.fill();
    ctx.restore();
  }

  function update(player, route, nextStop) {
    if (disposed || !ctx || !player) {
      return false;
    }
    const now = globalThis.performance && typeof globalThis.performance.now === 'function' ? globalThis.performance.now() : Date.now();
    if (now - lastDraw < REDRAW_MS) {
      return false;
    }
    lastDraw = now;
    draw(player, route, nextStop);
    return true;
  }

  function dispose() {
    disposed = true;
    cells.clear();
    visible.length = 0;
    routeCache = null;
  }

  if (ctx) {
    build();
  }

  return {
    update,
    dispose,
    get cellCount() {
      return cells.size;
    },
    get hasNet() {
      return Boolean(net);
    }
  };
}
