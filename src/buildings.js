import { cleanRing, signedArea, triangulatePolygon } from './polygon.js';
import { hashUnit } from './rng.js';

export const FACADE_TILE = 12.8;
const ROOF_TILE = 4;
const MIN_AREA = 6;
const MIN_HEIGHT = 3;
const HEIGHT_STEPS = 4;
const LENGTH_STEPS = 4;
const LENGTH_SPAN = 8192;
const STYLE_CLASSIC = 0;
const STYLE_MODERN = 1;
const STYLE_PANEL = 2;
const STYLE_HOUSE = 3;
const ROAD_CELL = 64;
const SHOP_REACH = 15;
const SHOP_CLASSES = { trunk: 1, primary: 1, secondary: 1, trunk_link: 1, primary_link: 1, secondary_link: 1, tertiary: 0.5 };
const TUFF = [
  { weight: 24, rgb: [206, 152, 138] },
  { weight: 14, rgb: [212, 156, 124] },
  { weight: 12, rgb: [208, 168, 118] },
  { weight: 15, rgb: [218, 198, 168] },
  { weight: 10, rgb: [194, 189, 182] },
  { weight: 9, rgb: [166, 118, 104] },
  { weight: 9, rgb: [188, 142, 134] },
  { weight: 7, rgb: [100, 95, 93] }
];
const PANEL = [
  { weight: 30, rgb: [196, 192, 184] },
  { weight: 22, rgb: [210, 198, 178] },
  { weight: 18, rgb: [218, 212, 202] },
  { weight: 14, rgb: [204, 184, 172] },
  { weight: 16, rgb: [172, 170, 166] }
];
const ROOFS = [
  { weight: 34, rgb: [214, 204, 190] },
  { weight: 18, rgb: [204, 142, 114] },
  { weight: 16, rgb: [226, 220, 208] },
  { weight: 10, rgb: [150, 142, 134] },
  { weight: 22, rgb: null }
];
const TUFF_TOTAL = TUFF.reduce((sum, item) => sum + item.weight, 0);
const PANEL_TOTAL = PANEL.reduce((sum, item) => sum + item.weight, 0);
const ROOF_TOTAL = ROOFS.reduce((sum, item) => sum + item.weight, 0);

function srgbToLinear(value) {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function pick(list, total, u) {
  let acc = 0;
  for (const item of list) {
    acc += item.weight / total;
    if (u < acc) {
      return item;
    }
  }
  return list[list.length - 1];
}

function tint(rgb, shade, out) {
  out[0] = srgbToLinear(rgb[0]) * shade;
  out[1] = srgbToLinear(rgb[1]) * shade;
  out[2] = srgbToLinear(rgb[2]) * shade;
  return out;
}

function buildingColors(id, style, wall, roof) {
  const stone = style === STYLE_PANEL ? pick(PANEL, PANEL_TOTAL, hashUnit(id, 7, 29)).rgb : pick(TUFF, TUFF_TOTAL, hashUnit(id, 7, 29)).rgb;
  tint(stone, 0.9 + 0.2 * hashUnit(id, 8, 29), wall);
  const top = pick(ROOFS, ROOF_TOTAL, hashUnit(id, 9, 29)).rgb;
  if (top) {
    tint(top, 0.88 + 0.24 * hashUnit(id, 10, 29), roof);
  } else {
    tint(stone, 1.05, roof);
  }
}

function styleOf(id, height, x, z) {
  if (height < 7.5) {
    return STYLE_HOUSE;
  }
  const r = Math.hypot(x, z);
  const u = hashUnit(id, 12, 29);
  const tall = height >= 24;
  const panel = r < 1200 ? 0.04 : r < 2600 ? (tall ? 0.32 : 0.2) : tall ? 0.55 : 0.42;
  const classic = (1 - panel) * (height >= 30 ? 0.15 : r < 1500 ? 0.62 : r < 3000 ? 0.34 : 0.16);
  if (u < panel) {
    return STYLE_PANEL;
  }
  return u < panel + classic ? STYLE_CLASSIC : STYLE_MODERN;
}

function buildRoadIndex(roads) {
  const cells = new Map();
  const segments = [];
  for (const road of roads || []) {
    const weight = SHOP_CLASSES[road.cls];
    if (!weight || road.tunnel || !road.pts) {
      continue;
    }
    const half = Math.max(2, road.lanes || 2) * 1.75;
    for (let i = 0; i + 1 < road.pts.length; i++) {
      const [x0, z0] = road.pts[i];
      const [x1, z1] = road.pts[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.5) {
        continue;
      }
      const index = segments.length;
      segments.push({ x0, z0, dx: (x1 - x0) / len, dz: (z1 - z0) / len, len, half, weight });
      const gx0 = Math.floor(Math.min(x0, x1) / ROAD_CELL);
      const gx1 = Math.floor(Math.max(x0, x1) / ROAD_CELL);
      const gz0 = Math.floor(Math.min(z0, z1) / ROAD_CELL);
      const gz1 = Math.floor(Math.max(z0, z1) / ROAD_CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = gx * 65536 + gz;
          let list = cells.get(key);
          if (!list) {
            list = [];
            cells.set(key, list);
          }
          list.push(index);
        }
      }
    }
  }
  return { cells, segments };
}

function facesShopStreet(index, mx, mz, nx, nz, tx, tz, halfLen, chance) {
  const reach = SHOP_REACH + 12;
  const cx = mx + nx * reach * 0.5;
  const cz = mz + nz * reach * 0.5;
  const gx0 = Math.floor((cx - reach) / ROAD_CELL);
  const gx1 = Math.floor((cx + reach) / ROAD_CELL);
  const gz0 = Math.floor((cz - reach) / ROAD_CELL);
  const gz1 = Math.floor((cz + reach) / ROAD_CELL);
  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gz = gz0; gz <= gz1; gz++) {
      const list = index.cells.get(gx * 65536 + gz);
      if (!list) {
        continue;
      }
      for (const k of list) {
        const s = index.segments[k];
        if (Math.abs(s.dx * tx + s.dz * tz) < 0.82 || chance >= s.weight) {
          continue;
        }
        const t = Math.max(0, Math.min(s.len, (mx - s.x0) * s.dx + (mz - s.z0) * s.dz));
        const vx = s.x0 + s.dx * t - mx;
        const vz = s.z0 + s.dz * t - mz;
        const ahead = vx * nx + vz * nz;
        const side = Math.abs(vx * tx + vz * tz);
        if (ahead > 1.5 && ahead < s.half + SHOP_REACH && side < halfLen + 4) {
          return true;
        }
      }
    }
  }
  return false;
}

function outwardScale(area, isHole) {
  const side = area > 0 ? 1 : -1;
  return isHole ? -side : side;
}

function packShape(height, len) {
  const h = Math.min(2046, Math.round(height * HEIGHT_STEPS));
  const l = Math.min(LENGTH_SPAN - 1, Math.round(len * LENGTH_STEPS));
  return h * LENGTH_SPAN + l;
}

function emitWalls(builder, ring, area, isHole, terrain, base, roof, info, color) {
  const count = ring.length;
  const scale = outwardScale(area, isHole);
  const height = roof - base;
  const [r, g, bl] = color;
  for (let k = 0; k < count; k++) {
    const p0 = ring[k];
    const p1 = ring[(k + 1) % count];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) {
      continue;
    }
    const nx = (scale * dz) / len;
    const nz = (-scale * dx) / len;
    const g0 = terrain.height(p0.x, p0.z);
    const g1 = terrain.height(p1.x, p1.z);
    const yb0 = Math.min(g0, roof - 1) - 0.6;
    const yb1 = Math.min(g1, roof - 1) - 0.6;
    const u0 = scale > 0 ? len : 0;
    const u1 = scale > 0 ? 0 : len;
    const shop = info.shopChance < 1 && !isHole && len > 3 && facesShopStreet(info.roads, (p0.x + p1.x) * 0.5, (p0.z + p1.z) * 0.5, nx, nz, nz, -nx, len * 0.5, info.shopChance) ? 1 : 0;
    const shape = packShape(height, len);
    const flags = shop + 2 * info.style + info.seed;
    const a = builder.vertex(p0.x, yb0, p0.z, nx, 0, nz, u0, yb0 - base, shape, flags, r, g, bl);
    const b = builder.vertex(p1.x, yb1, p1.z, nx, 0, nz, u1, yb1 - base, shape, flags, r, g, bl);
    const c = builder.vertex(p1.x, roof, p1.z, nx, 0, nz, u1, height, shape, flags, r, g, bl);
    const d = builder.vertex(p0.x, roof, p0.z, nx, 0, nz, u0, height, shape, flags, r, g, bl);
    builder.quad(a, b, c, d);
  }
}

function emitRoof(builder, outer, holes, roof, color) {
  const tri = triangulatePolygon(outer, holes);
  const ids = tri.points.map((p) => builder.vertex(p.x, roof, p.z, 0, 1, 0, p.x / ROOF_TILE, p.z / ROOF_TILE, 0, 0, color[0], color[1], color[2]));
  for (let f = 0; f + 2 < tri.faces.length; f += 3) {
    builder.orientedTriangle(ids[tri.faces[f]], ids[tri.faces[f + 1]], ids[tri.faces[f + 2]]);
  }
}

function centroidOf(ring) {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p.x;
    z += p.z;
  }
  return { x: x / ring.length, z: z / ring.length };
}

export function addBuildings(city, terrain, bucket) {
  const wall = [1, 1, 1];
  const top = [1, 1, 1];
  const info = { roads: buildRoadIndex(city.roads), style: 0, seed: 0, shopChance: 1 };
  bucket.layouts.facade = { ...(bucket.layouts.facade || {}), color: true, uv1: true };
  let count = 0;
  let skipped = 0;
  for (const b of city.buildings) {
    const outer = cleanRing(b.rings);
    if (outer.length < 3) {
      skipped++;
      continue;
    }
    const area = signedArea(outer);
    if (Math.abs(area) < MIN_AREA) {
      skipped++;
      continue;
    }
    const holes = (b.holes || []).map(cleanRing).filter((ring) => ring.length >= 3);
    let base = Infinity;
    for (const p of outer) {
      base = Math.min(base, terrain.height(p.x, p.z));
    }
    const height = Math.max(MIN_HEIGHT, typeof b.h === 'number' ? b.h : 9.6);
    const roof = base + height;
    const c = centroidOf(outer);
    info.style = styleOf(b.id, height, c.x, c.z);
    info.seed = Math.min(0.999, hashUnit(b.id, 31, 7));
    info.shopChance = height >= 6 ? hashUnit(b.id, 33, 7) : 1;
    buildingColors(b.id, info.style, wall, top);
    const walls = bucket.part('facade', c.x, c.z);
    emitWalls(walls, outer, area, false, terrain, base, roof, info, wall);
    for (const hole of holes) {
      emitWalls(walls, hole, signedArea(hole), true, terrain, base, roof, info, wall);
    }
    emitRoof(bucket.part('roof', c.x, c.z), outer, holes, roof, top);
    count++;
  }
  return { buildings: count, skipped };
}
