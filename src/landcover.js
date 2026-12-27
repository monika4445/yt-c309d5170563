import { CanvasTexture, NoColorSpace, SRGBColorSpace } from 'three';
import { roadStyle, carriageWidth } from './roads.js';
import { valueNoise } from './textures.js';

const SIZE = 4096;
const NOISE_SIZE = 256;

const LANDUSE_COLORS = {
  residential: '#a08f78',
  industrial: '#918779',
  retail: '#9c8d79',
  commercial: '#9c8d79'
};

const GREEN_COLORS = {
  pitch: '#66804a',
  playground: '#9a9468',
  grass: '#6c7046',
  wood: '#4e5e34',
  forest: '#4e5e34',
  garden: '#6a7244',
  park: '#66703e',
  cemetery: '#7a7c58',
  recreation_ground: '#72784a'
};

const ROAD_COLORS = { asphalt: '#55565a', concrete: '#b9b5ad', gravel: '#968670' };
const WATER_COLOR = '#3f6d7a';
const BASE_COLOR = '#9e8b72';
const RAIL_COLOR = '#6f6a62';
const RAIL_WIDTH = 4;

function polygonPath(ctx, toCanvas, outer, holes) {
  ctx.beginPath();
  for (const ring of [outer, ...holes]) {
    ring.forEach((p, i) => {
      const x = toCanvas.x(p.x);
      const y = toCanvas.y(p.z);
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.closePath();
  }
}

function strokePolyline(ctx, toCanvas, pts, widthPx) {
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = toCanvas.x(p[0]);
    const y = toCanvas.y(p[1]);
    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  });
  ctx.lineWidth = widthPx;
  ctx.stroke();
}

function fillPolygons(ctx, toCanvas, list, colorOf) {
  for (const item of list) {
    const color = colorOf(item);
    if (!color) {
      continue;
    }
    polygonPath(ctx, toCanvas, item.outer, item.holes);
    ctx.fillStyle = color;
    ctx.fill('evenodd');
  }
}

function prepareRing(ring) {
  return ring.map((p) => ({ x: p[0], z: p[1] }));
}

function polygonsFrom(list) {
  return list.map((item) => ({
    outer: prepareRing(item.rings),
    holes: (item.holes || []).map(prepareRing)
  }));
}

function drawNoise(ctx) {
  const noise = document.createElement('canvas');
  noise.width = NOISE_SIZE;
  noise.height = NOISE_SIZE;
  const nctx = noise.getContext('2d');
  const image = nctx.createImageData(NOISE_SIZE, NOISE_SIZE);
  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      const v = valueNoise(x / 32, y / 32, 8, 91) * 0.35 + valueNoise(x / 8, y / 8, 32, 92) * 0.35 + valueNoise(x / 2, y / 2, 128, 93) * 0.3;
      const p = (y * NOISE_SIZE + x) * 4;
      const c = Math.round(128 + (v - 0.5) * 255);
      image.data[p] = c;
      image.data[p + 1] = c;
      image.data[p + 2] = c;
      image.data[p + 3] = 255;
    }
  }
  nctx.putImageData(image, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = ctx.createPattern(noise, 'repeat');
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.restore();
}

function drawRoads(ctx, toCanvas, city, scale) {
  for (const way of city.roads) {
    const style = roadStyle(way);
    if (!style) {
      continue;
    }
    const vehicle = style.surface === 'asphalt';
    const width = vehicle ? carriageWidth(way, style) : style.width;
    ctx.strokeStyle = ROAD_COLORS[style.surface];
    strokePolyline(ctx, toCanvas, way.pts, Math.max(1, width * scale.x));
  }
}

function drawRails(ctx, toCanvas, city, scale) {
  ctx.strokeStyle = RAIL_COLOR;
  for (const way of city.rails) {
    if (way.cls !== 'subway') {
      strokePolyline(ctx, toCanvas, way.pts, Math.max(1, RAIL_WIDTH * scale.x));
    }
  }
}

function drawWaterways(ctx, toCanvas, city, scale) {
  ctx.strokeStyle = WATER_COLOR;
  for (const way of city.waterways) {
    const width = typeof way.width === 'number' && way.width > 0 ? way.width : 8;
    strokePolyline(ctx, toCanvas, way.pts, Math.max(1, width * scale.x));
  }
}

const OUTER_SIZE = 2048;
const CORE_LIGHT_SIZE = 2048;
const CORE_LIGHT_ROADS = {
  motorway: 'rgba(255,255,255,0.95)',
  trunk: 'rgba(255,255,255,0.95)',
  primary: 'rgba(255,255,255,0.85)',
  secondary: 'rgba(255,255,255,0.8)',
  tertiary: 'rgba(255,255,255,0.65)',
  other: 'rgba(255,255,255,0.4)'
};
const OUTER_AREA_COLORS = ['rgba(122,112,70,0.55)', 'rgba(60,78,36,0.85)', 'rgba(52,68,34,0.9)', 'rgba(84,98,52,0.85)', 'rgba(128,120,78,0.6)', 'rgba(96,100,72,0.8)', 'rgba(140,134,122,0.8)', 'rgba(164,152,132,0.85)', 'rgba(150,134,112,0.55)', 'rgba(150,138,120,0.7)', 'rgba(63,109,122,0.95)', 'rgba(200,204,200,0.85)'];
const OUTER_LINE_STYLES = [
  { color: '#4c4d50', width: 22 },
  { color: '#505154', width: 16 },
  { color: '#56575a', width: 11 },
  { color: '#5f5e5c', width: 7 },
  { color: '#6f6a62', width: 5 },
  { color: '#3f6d7a', width: 18 },
  { color: '#3f6d7a', width: 6 }
];
const OUTER_BASE = 'rgba(158,139,114,0.09)';
const OUTER_SPREAD = 70;
const OUTER_LIGHT_SIZE = 2048;
const OUTER_LIGHT_ROADS = ['rgba(255,255,255,0.95)', 'rgba(255,255,255,0.85)', 'rgba(255,255,255,0.65)', 'rgba(255,255,255,0.4)'];
const URBAN_GROUND = 'rgba(146,134,116,0.32)';
const GARDEN_GROUND = 'rgba(62,80,38,0.3)';

function outerPolyline(ctx, set, index, toCanvas, close) {
  const pts = set.points;
  const s = set.scale;
  ctx.beginPath();
  for (let k = set.starts[index]; k < set.starts[index + 1]; k++) {
    const x = toCanvas.x(pts[k * 2] * s);
    const y = toCanvas.y(pts[k * 2 + 1] * s);
    if (k === set.starts[index]) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  if (close) {
    ctx.closePath();
  }
}

function drawOuterBuildings(ctx, parsed, toCanvas, scale, houses) {
  const s = parsed.scale;
  ctx.fillStyle = houses ? GARDEN_GROUND : URBAN_GROUND;
  const grow = houses ? 9 : 12;
  for (let i = 0; i < parsed.count; i++) {
    const house = parsed.kinds[i] === 1;
    if (house !== houses) {
      continue;
    }
    const w = parsed.ws[i] / 10 + grow;
    const d = parsed.ds[i] / 10 + grow;
    const a = (parsed.angles[i] / 65535) * Math.PI;
    ctx.setTransform(Math.cos(a) * scale.x, Math.sin(a) * scale.y, -Math.sin(a) * scale.x, Math.cos(a) * scale.y, toCanvas.x(parsed.xs[i] * s), toCanvas.y(parsed.zs[i] * s));
    ctx.fillRect(-w / 2, -d / 2, w, d);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function drawOuterSpread(ctx, parsed, toCanvas, scale) {
  const s = parsed.scale;
  ctx.fillStyle = OUTER_BASE;
  for (let i = 0; i < parsed.count; i++) {
    const w = parsed.ws[i] / 10 + OUTER_SPREAD;
    const d = parsed.ds[i] / 10 + OUTER_SPREAD;
    ctx.fillRect(toCanvas.x(parsed.xs[i] * s) - (w * scale.x) / 2, toCanvas.y(parsed.zs[i] * s) - (d * scale.y) / 2, w * scale.x, d * scale.y);
  }
}

export function createOuterLandcover(parsed, renderer) {
  const canvas = document.createElement('canvas');
  canvas.width = OUTER_SIZE;
  canvas.height = OUTER_SIZE;
  const ctx = canvas.getContext('2d');
  const b = parsed.bounds;
  const scale = { x: OUTER_SIZE / (b.maxX - b.minX), y: OUTER_SIZE / (b.maxZ - b.minZ) };
  const toCanvas = {
    x: (x) => (x - b.minX) * scale.x,
    y: (z) => (z - b.minZ) * scale.y
  };
  drawOuterSpread(ctx, parsed, toCanvas, scale);
  const areas = { ...parsed.areas, scale: parsed.scale };
  for (let i = 0; i < areas.count; i++) {
    ctx.fillStyle = OUTER_AREA_COLORS[areas.classes[i]] || OUTER_AREA_COLORS[4];
    outerPolyline(ctx, areas, i, toCanvas, true);
    ctx.fill();
  }
  drawOuterBuildings(ctx, parsed, toCanvas, scale, true);
  drawOuterBuildings(ctx, parsed, toCanvas, scale, false);
  const roads = { ...parsed.roads, scale: parsed.scale };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let cls = OUTER_LINE_STYLES.length - 1; cls >= 0; cls--) {
    const style = OUTER_LINE_STYLES[cls];
    ctx.strokeStyle = style.color;
    ctx.lineWidth = Math.max(0.7, style.width * scale.x);
    for (let i = 0; i < roads.count; i++) {
      if (roads.classes[i] === cls) {
        outerPolyline(ctx, roads, i, toCanvas, false);
        ctx.stroke();
      }
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = NoColorSpace;
  texture.premultiplyAlpha = true;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return { map: texture, lights: createOuterLights(parsed, roads, toCanvas, scale, renderer) };
}

function createOuterLights(parsed, roads, toCanvas, scale, renderer) {
  const canvas = document.createElement('canvas');
  canvas.width = OUTER_LIGHT_SIZE;
  canvas.height = OUTER_LIGHT_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, OUTER_LIGHT_SIZE, OUTER_LIGHT_SIZE);
  const k = OUTER_LIGHT_SIZE / OUTER_SIZE;
  const s = parsed.scale;
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let i = 0; i < parsed.count; i++) {
    const w = (parsed.ws[i] / 10 + 30) * scale.x * k;
    const d = (parsed.ds[i] / 10 + 30) * scale.y * k;
    ctx.fillRect(toCanvas.x(parsed.xs[i] * s) * k - w / 2, toCanvas.y(parsed.zs[i] * s) * k - d / 2, w, d);
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let cls = 3; cls >= 0; cls--) {
    ctx.strokeStyle = OUTER_LIGHT_ROADS[cls];
    ctx.lineWidth = Math.max(0.8, OUTER_LINE_STYLES[cls].width * scale.x * k * 0.8);
    for (let i = 0; i < roads.count; i++) {
      if (roads.classes[i] === cls) {
        ctx.save();
        ctx.scale(k, k);
        outerPolyline(ctx, roads, i, toCanvas, false);
        ctx.restore();
        ctx.stroke();
      }
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = NoColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function createCoreLights(city, core, renderer) {
  const canvas = document.createElement('canvas');
  canvas.width = CORE_LIGHT_SIZE;
  canvas.height = CORE_LIGHT_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, CORE_LIGHT_SIZE, CORE_LIGHT_SIZE);
  const scale = { x: CORE_LIGHT_SIZE / (core.maxX - core.minX), y: CORE_LIGHT_SIZE / (core.maxZ - core.minZ) };
  const toCanvas = {
    x: (x) => (x - core.minX) * scale.x,
    y: (z) => (z - core.minZ) * scale.y
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const way of city.roads) {
    const style = roadStyle(way);
    if (!style || style.surface !== 'asphalt') {
      continue;
    }
    ctx.strokeStyle = CORE_LIGHT_ROADS[way.cls] || CORE_LIGHT_ROADS.other;
    strokePolyline(ctx, toCanvas, way.pts, Math.max(0.8, carriageWidth(way, style) * scale.x * 0.7));
  }
  const texture = new CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = NoColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export function createLandcover(city, core, renderer) {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  const width = core.maxX - core.minX;
  const depth = core.maxZ - core.minZ;
  const scale = { x: SIZE / width, y: SIZE / depth };
  const toCanvas = {
    x: (x) => (x - core.minX) * scale.x,
    y: (z) => (z - core.minZ) * scale.y
  };
  ctx.fillStyle = BASE_COLOR;
  ctx.fillRect(0, 0, SIZE, SIZE);
  fillPolygons(ctx, toCanvas, polygonsFrom(city.landuse), (item) => LANDUSE_COLORS[item.kind]);
  fillPolygons(ctx, toCanvas, polygonsFrom(city.green), (item) => GREEN_COLORS[item.kind] || '#6b7046');
  fillPolygons(ctx, toCanvas, polygonsFrom(city.waterAreas), () => WATER_COLOR);
  drawWaterways(ctx, toCanvas, city, scale);
  drawRails(ctx, toCanvas, city, scale);
  drawRoads(ctx, toCanvas, city, scale);
  drawNoise(ctx);
  const texture = new CanvasTexture(canvas);
  texture.userData.nightLights = createCoreLights(city, core, renderer);
  texture.flipY = false;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
