import * as THREE from 'three';

const FONT = '"Noto Sans Armenian", "Arial Armenian", "Mshtakan", "Sylfaen", "Segoe UI", "Arial Unicode MS", Arial, sans-serif';
const LED_ON = '#ff9a2e';
const LED_OFF = '#2a1606';
const LED_PITCH = 6;
const LED_ROWS = 19;
const PAGE_TIME = 2.6;
const DASH_W = 512;
const DASH_H = 192;
const DASH_PERIOD = 1 / 15;
const ROLL_CENTRE = 0.75;
const HEADLIGHT_CANDELA = 40;
const LIVERY = { Accent: 0x1fc0a0, Plate: 0xf2b400 };
const LAMP_LEVEL = { head: 2.6, drl: 0.5, tail: 1.1, brake: 2.4, indicator: 3.2, reverse: 2.2, cabinOn: 1.0, cabinOff: 0.05 };
const WHEELS = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
const GEAR_LABELS = ['D', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'];

function clampIndex(i) {
  return i < 0 ? 0 : i > 8 ? 8 : i | 0;
}
const LAMP_NODES = {
  head: ['light_head_L', 'light_head_R'],
  tail: ['light_tail_L', 'light_tail_R'],
  brake: ['light_brake_L', 'light_brake_R'],
  left: ['light_ind_FL', 'light_ind_RL'],
  right: ['light_ind_FR', 'light_ind_RR'],
  reverse: ['light_rev_L', 'light_rev_R']
};
const DEFAULT_DOORS = [
  { name: 'door_1_L', pivot: [1.245, 0.34, -3.75], axis: [0, 1, 0], openAngleDeg: 90 },
  { name: 'door_1_R', pivot: [1.245, 0.34, -4.95], axis: [0, 1, 0], openAngleDeg: -90 },
  { name: 'door_2_L', pivot: [1.245, 0.34, 0.1], axis: [0, 1, 0], openAngleDeg: 90 },
  { name: 'door_2_R', pivot: [1.245, 0.34, -1.1], axis: [0, 1, 0], openAngleDeg: -90 },
  { name: 'door_3_L', pivot: [1.245, 0.34, 4.95], axis: [0, 1, 0], openAngleDeg: 90 },
  { name: 'door_3_R', pivot: [1.245, 0.34, 3.75], axis: [0, 1, 0], openAngleDeg: -90 }
];

function makeCanvas(w, h) {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  return null;
}

function canvasTexture(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

async function resolveGltf(world, spec) {
  const assets = world && world.assets ? world.assets : null;
  const given = assets ? assets[spec.asset] : null;
  if (given && given.scene) {
    return given;
  }
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return null;
  }
  try {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    return await loader.loadAsync(`assets/${spec.file}`);
  } catch (error) {
    console.warn(`Bus model ${spec.file} failed to load, using a procedural bus`, error);
    return null;
  }
}

function fallbackBus(spec, owned) {
  const root = new THREE.Group();
  root.name = 'Scene';
  const mat = (name, color, extra = {}) => {
    const m = new THREE.MeshStandardMaterial({ name, color, roughness: 0.5, metalness: 0, ...extra });
    owned.materials.push(m);
    return m;
  };
  const geo = (g) => {
    owned.geometries.push(g);
    return g;
  };
  const add = (parent, name, geometry, material, x, y, z) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  const L = spec.length;
  const W = spec.width;
  const cz = spec.bodyCentreZ;
  const body = new THREE.Group();
  body.name = 'body';
  root.add(body);
  add(body, 'body_shell', geo(new THREE.BoxGeometry(W, 1.1, L)), mat('Paint', 0xf2f3f5), 0, 0.85, cz);
  add(body, 'body_band', geo(new THREE.BoxGeometry(W + 0.01, 1.2, L - 0.4)), mat('Trim', 0x1c2228, { roughness: 0.2 }), 0, 2.0, cz);
  add(body, 'body_roof', geo(new THREE.BoxGeometry(W, 0.35, L)), mat('Paint2', 0xf2f3f5), 0, 2.77, cz);
  add(body, 'body_skirt', geo(new THREE.BoxGeometry(W + 0.02, 0.18, L)), mat('Accent', 0x1fc0a0), 0, 0.4, cz);
  const eye = new THREE.Object3D();
  eye.name = 'driver_eye';
  eye.position.set(-0.72, 1.86, -4.42);
  root.add(eye);
  const quad = (name, w, h, x, y, z, ry, matName) => {
    const g = geo(new THREE.PlaneGeometry(w, h));
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setY(i, 1 - uv.getY(i));
    }
    const m = add(root, name, g, mat(matName, 0x191919, { emissive: 0xffc43f }), x, y, z);
    m.rotation.y = ry;
    return m;
  };
  quad('dest_front', 1.9, 0.22, 0, 2.75, -L / 2 + cz - 0.01, Math.PI, 'Dest_Front');
  quad('dest_side', 1.1, 0.22, W / 2 + 0.01, 2.39, -3.05, Math.PI / 2, 'Dest_Side');
  quad('dest_rear', 0.7, 0.22, 0, 2.41, L / 2 + cz + 0.01, 0, 'Dest_Rear');
  const dash = quad('dash_cluster', 0.4, 0.15, -0.72, 1.34, -5.235, 0, 'Dash_Cluster');
  dash.rotation.x = -0.57;
  const wheelGeo = geo(new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, 0.3, 20));
  wheelGeo.rotateZ(Math.PI / 2);
  const rubber = mat('Rubber', 0x292929, { roughness: 0.9 });
  const positions = [
    ['wheel_FL', -spec.trackFront / 2, -spec.wheelbase / 2],
    ['wheel_FR', spec.trackFront / 2, -spec.wheelbase / 2],
    ['wheel_RL', -spec.trackRear / 2, spec.wheelbase / 2],
    ['wheel_RR', spec.trackRear / 2, spec.wheelbase / 2]
  ];
  for (const [name, x, z] of positions) {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(x, spec.wheelRadius, z);
    add(g, `${name}_1`, wheelGeo, rubber, 0, 0, 0);
    root.add(g);
  }
  const wheelRim = geo(new THREE.TorusGeometry(0.22, 0.03, 8, 24));
  const sw = add(root, 'steering_wheel', wheelRim, mat('Plastic', 0x4d4f51), -0.72, 1.36, -4.98);
  sw.rotation.x = 0.611;
  wheelRim.rotateX(Math.PI / 2);
  const doorGeo = geo(new THREE.BoxGeometry(0.04, 2.2, 0.6));
  const doorMat = mat('DoorGlass', 0x273538, { roughness: 0.1, transparent: true, opacity: 0.7 });
  for (const d of DEFAULT_DOORS) {
    const g = new THREE.Group();
    g.name = d.name;
    g.position.set(d.pivot[0] + 0.04, d.pivot[1], d.pivot[2]);
    const leafDir = d.openAngleDeg > 0 ? -1 : 1;
    add(g, `${d.name}_1`, doorGeo, doorMat, 0, 1.1, 0.3 * leafDir);
    root.add(g);
  }
  const lampGeo = geo(new THREE.BoxGeometry(0.18, 0.12, 0.04));
  const lamp = (name, color, emissive, x, y, z) => add(root, name, lampGeo, mat(name, color, { emissive }), x, y, z);
  const front = -L / 2 + cz - 0.03;
  const rear = L / 2 + cz + 0.03;
  lamp('light_head_L', 0xf3f6f9, 0xfffcf3, -0.84, 0.75, front);
  lamp('light_head_R', 0xf3f6f9, 0xfffcf3, 0.84, 0.75, front);
  lamp('light_ind_FL', 0xf3c459, 0xffb327, -1.0, 0.75, front);
  lamp('light_ind_FR', 0xf3c459, 0xffb327, 1.0, 0.75, front);
  lamp('light_tail_L', 0xb32727, 0xf33027, -0.94, 1.42, rear);
  lamp('light_tail_R', 0xb32727, 0xf33027, 0.94, 1.42, rear);
  lamp('light_brake_L', 0xc42727, 0xff3830, -0.94, 1.22, rear);
  lamp('light_brake_R', 0xc42727, 0xff3830, 0.94, 1.22, rear);
  lamp('light_ind_RL', 0xf3bc59, 0xffb327, -0.94, 1.6, rear);
  lamp('light_ind_RR', 0xf3bc59, 0xffb327, 0.94, 1.6, rear);
  lamp('light_rev_L', 0xededed, 0xffffff, -0.94, 1.06, rear);
  lamp('light_rev_R', 0xededed, 0xffffff, 0.94, 1.06, rear);
  return root;
}

function createScratch() {
  const canvas = makeCanvas(1024, LED_ROWS + 6);
  if (!canvas) {
    return null;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return ctx ? { canvas, ctx } : null;
}

function rasterText(scratch, text, fontPx, maxWidth, minScale) {
  const ctx = scratch.ctx;
  const rows = LED_ROWS;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, scratch.canvas.width, scratch.canvas.height);
  ctx.font = `700 ${fontPx}px ${FONT}`;
  const natural = Math.max(1, ctx.measureText(text).width);
  const scale = Math.max(minScale, Math.min(1, maxWidth / natural));
  const width = Math.min(scratch.canvas.width, Math.ceil(natural * scale) + 1);
  ctx.setTransform(scale, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, rows / 2 + 1);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const data = ctx.getImageData(0, 0, width, rows).data;
  const bits = new Uint8Array(width * rows);
  for (let i = 0; i < width * rows; i++) {
    bits[i] = data[i * 4 + 3] > 110 ? 1 : 0;
  }
  return { bits, width, natural, scale };
}

function blit(target, cols, glyph, x0) {
  for (let y = 0; y < LED_ROWS; y++) {
    for (let x = 0; x < glyph.width; x++) {
      const tx = x0 + x;
      if (tx >= 0 && tx < cols && glyph.bits[y * glyph.width + x]) {
        target[y * cols + tx] = 1;
      }
    }
  }
}

function splitPages(scratch, text, fontPx, zone) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [''];
  }
  const ctx = scratch.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.font = `700 ${fontPx}px ${FONT}`;
  const limit = zone / 0.62;
  const pages = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > limit) {
      pages.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) {
    pages.push(line);
  }
  return pages;
}

function createLed(cols, owned) {
  const canvas = makeCanvas(cols * LED_PITCH, LED_ROWS * LED_PITCH);
  if (!canvas) {
    return null;
  }
  const ctx = canvas.getContext('2d');
  const background = makeCanvas(canvas.width, canvas.height);
  const bctx = background.getContext('2d');
  bctx.fillStyle = '#060504';
  bctx.fillRect(0, 0, background.width, background.height);
  bctx.fillStyle = LED_OFF;
  const r = LED_PITCH * 0.36;
  for (let y = 0; y < LED_ROWS; y++) {
    for (let x = 0; x < cols; x++) {
      bctx.beginPath();
      bctx.arc((x + 0.5) * LED_PITCH, (y + 0.5) * LED_PITCH, r, 0, Math.PI * 2);
      bctx.fill();
    }
  }
  const dot = makeCanvas(LED_PITCH, LED_PITCH);
  const dctx = dot.getContext('2d');
  const grad = dctx.createRadialGradient(LED_PITCH / 2, LED_PITCH / 2, 0, LED_PITCH / 2, LED_PITCH / 2, LED_PITCH * 0.48);
  grad.addColorStop(0, '#ffe2b0');
  grad.addColorStop(0.45, LED_ON);
  grad.addColorStop(1, 'rgba(255,120,20,0)');
  dctx.fillStyle = grad;
  dctx.fillRect(0, 0, LED_PITCH, LED_PITCH);
  const texture = canvasTexture(canvas);
  owned.textures.push(texture);
  const led = {
    cols,
    canvas,
    texture,
    bits: new Uint8Array(cols * LED_ROWS),
    pages: [],
    page: 0,
    timer: 0,
    draw() {
      ctx.drawImage(background, 0, 0);
      const bits = led.bits;
      for (let y = 0; y < LED_ROWS; y++) {
        for (let x = 0; x < cols; x++) {
          if (bits[y * cols + x]) {
            ctx.drawImage(dot, x * LED_PITCH, y * LED_PITCH);
          }
        }
      }
      texture.needsUpdate = true;
    }
  };
  led.draw();
  return led;
}

function composeLed(led, scratch, number, pages, pageIndex, layout) {
  led.bits.fill(0);
  const cols = led.cols;
  if (layout === 'number') {
    const g = rasterText(scratch, number, 19, cols - 2, 0.6);
    blit(led.bits, cols, g, Math.max(0, Math.floor((cols - g.width) / 2)));
    return;
  }
  const num = rasterText(scratch, number, 19, 44, 0.6);
  const numZone = Math.max(26, num.width + 4);
  blit(led.bits, cols, num, Math.max(0, Math.floor((numZone - num.width) / 2)));
  const zone = cols - numZone - 2;
  const text = pages[pageIndex % Math.max(1, pages.length)] || '';
  if (!text) {
    return;
  }
  const g = rasterText(scratch, text, 15, zone, 0.6);
  blit(led.bits, cols, g, numZone + 2 + Math.max(0, Math.floor((zone - g.width) / 2)));
}

function drawDialBase(ctx, cx, cy, radius, max, step, label, redFrom) {
  const a0 = Math.PI * 0.75;
  const a1 = Math.PI * 2.25;
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#3a4652';
  ctx.beginPath();
  ctx.arc(cx, cy, radius, a0, a1);
  ctx.stroke();
  if (redFrom < max) {
    ctx.strokeStyle = '#c8322a';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 4, a0 + (a1 - a0) * redFrom / max, a1);
    ctx.stroke();
  }
  ctx.fillStyle = '#cfd8e0';
  ctx.strokeStyle = '#cfd8e0';
  ctx.font = '600 15px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let v = 0; v <= max + 1e-6; v += step / 2) {
    const a = a0 + (a1 - a0) * v / max;
    const major = Math.abs((v / step) - Math.round(v / step)) < 1e-6;
    const r0 = radius - (major ? 14 : 8);
    ctx.lineWidth = major ? 2.5 : 1.2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
    ctx.stroke();
    if (major) {
      const lr = radius - 28;
      ctx.fillText(String(Math.round(label(v))), cx + Math.cos(a) * lr, cy + Math.sin(a) * lr);
    }
  }
}

function createDash(owned) {
  const canvas = makeCanvas(DASH_W, DASH_H);
  if (!canvas) {
    return null;
  }
  const ctx = canvas.getContext('2d');
  const base = makeCanvas(DASH_W, DASH_H);
  const b = base.getContext('2d');
  const grad = b.createLinearGradient(0, 0, 0, DASH_H);
  grad.addColorStop(0, '#10161d');
  grad.addColorStop(1, '#06090c');
  b.fillStyle = grad;
  b.fillRect(0, 0, DASH_W, DASH_H);
  drawDialBase(b, 96, 100, 84, 100, 20, (v) => v, 1000);
  drawDialBase(b, 416, 100, 84, 3000, 500, (v) => v / 100, 2300);
  b.fillStyle = '#7d8a96';
  b.font = '600 11px Arial, sans-serif';
  b.textAlign = 'center';
  b.fillText('km/h', 96, 150);
  b.fillText('x100 /min', 416, 150);
  b.strokeStyle = '#26313b';
  b.lineWidth = 2;
  b.strokeRect(196, 24, 120, 86);
  const texture = canvasTexture(canvas);
  owned.textures.push(texture);
  const last = { speed: -1, rpm: -1, gear: '', lamps: -1, minute: -1, odo: -1 };
  function needle(cx, cy, radius, value, max, color) {
    const a = Math.PI * 0.75 + Math.PI * 1.5 * Math.min(1.04, Math.max(0, value / max));
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(a) * 10, cy - Math.sin(a) * 10);
    ctx.lineTo(cx + Math.cos(a) * (radius - 10), cy + Math.sin(a) * (radius - 10));
    ctx.stroke();
    ctx.fillStyle = '#20262c';
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.fill();
  }
  function lamp(x, y, on, color, draw) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = on ? color : '#1d242b';
    ctx.strokeStyle = on ? color : '#1d242b';
    draw(ctx);
    ctx.restore();
  }
  const arrow = (dir) => (c) => {
    c.beginPath();
    c.moveTo(-10 * dir, 0);
    c.lineTo(2 * dir, -9);
    c.lineTo(2 * dir, -4);
    c.lineTo(10 * dir, -4);
    c.lineTo(10 * dir, 4);
    c.lineTo(2 * dir, 4);
    c.lineTo(2 * dir, 9);
    c.closePath();
    c.fill();
  };
  const textLamp = (text) => (c) => {
    c.font = '700 13px Arial, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, 0, 0);
  };
  const triangle = (c) => {
    c.lineWidth = 2.5;
    c.beginPath();
    c.moveTo(0, -9);
    c.lineTo(9, 7);
    c.lineTo(-9, 7);
    c.closePath();
    c.stroke();
  };
  const door = (c) => {
    c.fillRect(-7, -9, 14, 18);
    c.fillStyle = '#06090c';
    c.fillRect(-1, -7, 2, 14);
  };
  const beam = (c) => {
    c.beginPath();
    c.arc(-3, 0, 7, Math.PI / 2, Math.PI * 1.5);
    c.closePath();
    c.fill();
    c.fillRect(5, -6, 6, 2);
    c.fillRect(5, -1, 6, 2);
    c.fillRect(5, 4, 6, 2);
  };
  const arrowLeft = arrow(1);
  const arrowRight = arrow(-1);
  const parkLamp = textLamp('(P)');
  const retarderLamp = textLamp('RET');
  const stopLamp = textLamp('STOP');
  const haltLamp = textLamp('HALT');
  const alertLamp = textLamp('!');
  return {
    canvas,
    texture,
    timer: 0,
    update(dt, s, hours) {
      this.timer -= dt;
      if (this.timer > 0) {
        return;
      }
      this.timer = DASH_PERIOD;
      const speed = Math.round(s.speed * 3.6);
      const rpm = Math.round(s.rpm / 20) * 20;
      const gear = s.gear === 'D' ? GEAR_LABELS[clampIndex(s.gearIndex)] : s.gear;
      const lamps = (s.indicatorLamp && (s.indicator < 0 || s.hazard) ? 1 : 0)
        | (s.indicatorLamp && (s.indicator > 0 || s.hazard) ? 2 : 0)
        | (s.hazard ? 4 : 0)
        | (s.doorProgress > 0 ? 8 : 0)
        | (s.parkingBrake ? 16 : 0)
        | (s.headlights ? 32 : 0)
        | (s.retarder > 0.3 ? 64 : 0)
        | (s.stopRequest ? 128 : 0)
        | (s.doorBrake ? 256 : 0)
        | (s.collided ? 512 : 0);
      const minute = Math.floor((((hours % 24) + 24) % 24) * 60);
      const odo = Math.floor(s.odometer / 100);
      if (speed === last.speed && rpm === last.rpm && gear === last.gear && lamps === last.lamps && minute === last.minute && odo === last.odo) {
        return;
      }
      last.speed = speed;
      last.rpm = rpm;
      last.gear = gear;
      last.lamps = lamps;
      last.minute = minute;
      last.odo = odo;
      ctx.drawImage(base, 0, 0);
      needle(96, 100, 84, Math.abs(s.speed * 3.6), 100, '#ff8a2a');
      needle(416, 100, 84, s.rpm, 3000, '#ff8a2a');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#e8eef3';
      ctx.font = '700 40px Arial, sans-serif';
      ctx.fillText(gear, 256, 56);
      ctx.font = '600 20px Arial, sans-serif';
      ctx.fillStyle = '#9fd3ff';
      ctx.fillText(`${speed} km/h`, 256, 94);
      ctx.font = '600 14px Arial, sans-serif';
      ctx.fillStyle = '#7d8a96';
      const hh = Math.floor(minute / 60);
      const mm = minute % 60;
      ctx.fillText(`${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm}`, 256, 128);
      ctx.fillText(`${(odo / 10).toFixed(1)} km`, 256, 146);
      lamp(206, 172, lamps & 1, '#3ddc5a', arrowLeft);
      lamp(306, 172, lamps & 2, '#3ddc5a', arrowRight);
      lamp(232, 172, lamps & 4, '#ff3b30', triangle);
      lamp(256, 172, lamps & 8, '#ffb020', door);
      lamp(280, 172, lamps & 16, '#ff3b30', parkLamp);
      lamp(36, 172, lamps & 32, '#3ddc5a', beam);
      lamp(156, 172, lamps & 64, '#ffd21f', retarderLamp);
      lamp(356, 172, lamps & 128, '#ffb020', stopLamp);
      lamp(476, 172, lamps & 256, '#ffb020', haltLamp);
      lamp(416, 172, lamps & 512, '#ff3b30', alertLamp);
      texture.needsUpdate = true;
    }
  };
}

function collectMaterials(root) {
  const set = new Set();
  root.traverse((o) => {
    if (o.material) {
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        set.add(m);
      }
    }
  });
  return [...set];
}

function cloneMaterialOn(mesh, owned, cache) {
  const source = mesh.material;
  let clone = cache.get(source);
  if (!clone) {
    clone = source.clone();
    cache.set(source, clone);
    owned.materials.push(clone);
  }
  mesh.material = clone;
  return clone;
}

export async function createBusModel(world, kind, spec) {
  const owned = { materials: [], textures: [], geometries: [] };
  const gltf = await resolveGltf(world, spec);
  let source;
  let procedural = false;
  if (gltf && gltf.scene) {
    source = gltf.scene.clone(true);
  } else {
    source = fallbackBus(spec, owned);
    procedural = true;
  }
  const root = new THREE.Group();
  root.name = `player_${kind}`;
  root.rotation.order = 'YXZ';
  const pivot = new THREE.Group();
  pivot.name = 'body_pivot';
  pivot.position.y = ROLL_CENTRE;
  const inner = new THREE.Group();
  inner.name = 'body_inner';
  inner.position.y = -ROLL_CENTRE;
  pivot.add(inner);
  root.add(pivot);
  const wheels = [];
  for (const name of WHEELS) {
    const node = source.getObjectByName(name);
    if (node) {
      node.rotation.order = 'YXZ';
      wheels.push(node);
    } else {
      wheels.push(null);
    }
  }
  for (const child of [...source.children]) {
    if (WHEELS.includes(child.name)) {
      root.add(child);
    } else {
      inner.add(child);
    }
  }
  const cache = new Map();
  root.traverse((o) => {
    if (o.isMesh) {
      const name = o.material && o.material.name ? o.material.name : '';
      const glass = name === 'Glass' || (o.material && o.material.transparent);
      o.castShadow = !glass && !name.startsWith('light_');
      o.receiveShadow = !glass;
    }
  });
  root.traverse((o) => {
    if (o.isMesh && o.material && LIVERY[o.material.name] !== undefined) {
      const m = cloneMaterialOn(o, owned, cache);
      m.color.setHex(LIVERY[m.name]);
    }
  });
  const lamps = {};
  for (const [group, names] of Object.entries(LAMP_NODES)) {
    lamps[group] = [];
    for (const name of names) {
      const node = root.getObjectByName(name);
      if (node && node.isMesh) {
        const m = cloneMaterialOn(node, owned, cache);
        m.emissiveIntensity = 0;
        lamps[group].push(m);
      }
    }
  }
  const cabinLamps = [];
  root.traverse((o) => {
    if (o.isMesh && o.material && o.material.name === 'Light_Cabin') {
      cabinLamps.push(cloneMaterialOn(o, owned, cache));
    }
  });
  const scratch = createScratch();
  const displays = [];
  const destination = { ref: '', hy: '', en: '', pages: [''] };
  const destCanvases = {};
  for (const [name, cols, layout] of [['dest_front', 164, 'full'], ['dest_side', 96, 'full'], ['dest_rear', 60, 'number']]) {
    const node = root.getObjectByName(name);
    if (!node || !node.isMesh || !scratch) {
      continue;
    }
    const led = createLed(cols, owned);
    if (!led) {
      continue;
    }
    const m = cloneMaterialOn(node, owned, cache);
    m.color.setRGB(0.02, 0.02, 0.02);
    m.map = null;
    m.emissive.setRGB(1, 1, 1);
    m.emissiveMap = led.texture;
    m.emissiveIntensity = 1.5;
    m.roughness = 0.35;
    m.metalness = 0;
    m.needsUpdate = true;
    led.layout = layout;
    displays.push(led);
    destCanvases[name.replace('dest_', '')] = led.canvas;
  }
  const dash = createDash(owned);
  const dashNode = root.getObjectByName('dash_cluster');
  if (dash && dashNode && dashNode.isMesh) {
    const m = cloneMaterialOn(dashNode, owned, cache);
    m.color.setRGB(0, 0, 0);
    m.map = null;
    m.emissive.setRGB(1, 1, 1);
    m.emissiveMap = dash.texture;
    m.emissiveIntensity = 1.0;
    m.roughness = 0.25;
    m.needsUpdate = true;
  }
  root.traverse((o) => {
    if (!o.isMesh || !o.material || Array.isArray(o.material)) {
      return;
    }
    const m = owned.materials.includes(o.material) ? o.material : cloneMaterialOn(o, owned, cache);
    if (m.name === 'Interior' && m.color) {
      m.color.setRGB(0.045, 0.047, 0.05);
    }
    if (m.transparent && m.side === THREE.DoubleSide) {
      m.forceSinglePass = true;
    }
  });
  const steering = root.getObjectByName('steering_wheel');
  const steeringBaseY = steering ? steering.rotation.y : 0;
  const driverEye = root.getObjectByName('driver_eye') || (() => {
    const eye = new THREE.Object3D();
    eye.name = 'driver_eye';
    eye.position.set(-0.72, 1.86, -4.42);
    inner.add(eye);
    return eye;
  })();
  const doorDefs = Array.isArray(spec.doorDefs) && spec.doorDefs.length ? spec.doorDefs : DEFAULT_DOORS;
  const doors = [];
  for (const def of doorDefs) {
    const node = root.getObjectByName(def.name);
    if (!node) {
      continue;
    }
    const m = /^door_(\d+)/.exec(def.name);
    doors.push({
      node,
      index: m ? Number(m[1]) - 1 : 0,
      base: node.quaternion.clone(),
      basePos: node.position.clone(),
      axis: new THREE.Vector3().fromArray(def.axis || [0, 1, 0]).normalize(),
      angle: THREE.MathUtils.degToRad(typeof def.openAngleDeg === 'number' ? def.openAngleDeg : 90),
      slide: Array.isArray(def.slide) ? new THREE.Vector3().fromArray(def.slide) : null
    });
  }
  let headlight = null;
  const quality = world && world.quality ? world.quality : 'medium';
  if (quality !== 'low') {
    headlight = new THREE.SpotLight(0xfff4e0, 0, 90, 0.55, 0.6, 1.8);
    headlight.name = 'bus_headlight';
    headlight.castShadow = false;
    headlight.position.set(0, 0.85, -5.9);
    headlight.target.position.set(0, -0.6, -30);
    inner.add(headlight);
    inner.add(headlight.target);
  }
  const lampState = { head: false, tail: false, brake: false, left: false, right: false, reverse: false, cabin: false };
  const lampApplied = { head: -1, tail: -1, brake: -1, left: -1, right: -1, reverse: -1, cabin: -1 };
  const tmpQ = new THREE.Quaternion();
  const halfWheelbase = spec.wheelbase / 2;
  let lastDoor = -1;
  let lastDoorMask = -1;

  function setLevel(group, level) {
    if (lampApplied[group] === level) {
      return;
    }
    lampApplied[group] = level;
    const list = group === 'cabin' ? cabinLamps : lamps[group];
    for (let i = 0; i < list.length; i++) {
      list[i].emissiveIntensity = level;
    }
  }

  function setLamps(l) {
    lampState.head = !!l.head;
    lampState.tail = !!l.tail;
    lampState.brake = !!l.brake;
    lampState.left = !!l.left;
    lampState.right = !!l.right;
    lampState.reverse = !!l.reverse;
    lampState.cabin = !!l.cabin;
    setLevel('head', lampState.head ? LAMP_LEVEL.head : LAMP_LEVEL.drl);
    setLevel('tail', lampState.tail ? LAMP_LEVEL.tail : 0);
    setLevel('brake', lampState.brake ? LAMP_LEVEL.brake : 0);
    setLevel('left', lampState.left ? LAMP_LEVEL.indicator : 0);
    setLevel('right', lampState.right ? LAMP_LEVEL.indicator : 0);
    setLevel('reverse', lampState.reverse ? LAMP_LEVEL.reverse : 0);
    setLevel('cabin', lampState.cabin ? LAMP_LEVEL.cabinOn : LAMP_LEVEL.cabinOff);
    if (headlight) {
      headlight.intensity = lampState.head ? HEADLIGHT_CANDELA : 0;
    }
  }

  function redrawDisplays() {
    for (const led of displays) {
      composeLed(led, scratch, destination.ref, destination.pages, led.page, led.layout);
      led.draw();
    }
  }

  function setDestination(ref, hy, en) {
    destination.ref = String(ref || '');
    destination.hy = String(hy || '');
    destination.en = String(en || '');
    if (!scratch) {
      return;
    }
    for (const led of displays) {
      const zone = led.cols - 30;
      led.pages = splitPages(scratch, destination.hy || destination.en, 15, zone);
      led.page = 0;
      led.timer = PAGE_TIME;
    }
    destination.pages = displays.length ? displays[0].pages : [''];
    for (const led of displays) {
      composeLed(led, scratch, destination.ref, led.pages, 0, led.layout);
      led.draw();
    }
  }

  function updateDisplays(dt) {
    for (let i = 0; i < displays.length; i++) {
      const led = displays[i];
      if (led.layout === 'number' || led.pages.length < 2) {
        continue;
      }
      led.timer -= dt;
      if (led.timer <= 0) {
        led.timer = PAGE_TIME;
        led.page = (led.page + 1) % led.pages.length;
        composeLed(led, scratch, destination.ref, led.pages, led.page, led.layout);
        led.draw();
      }
    }
  }

  function updateWheels(s) {
    const spin = -(s.wheelAngle % (Math.PI * 2));
    const delta = s.steerAngle;
    let left = 0;
    let right = 0;
    if (Math.abs(delta) > 1e-4) {
      const radius = spec.wheelbase / Math.tan(Math.abs(delta));
      const inner = Math.atan(spec.wheelbase / Math.max(0.5, radius - spec.trackFront / 2));
      const outer = Math.atan(spec.wheelbase / (radius + spec.trackFront / 2));
      if (delta > 0) {
        right = inner;
        left = outer;
      } else {
        left = -inner;
        right = -outer;
      }
    }
    if (wheels[0]) {
      wheels[0].rotation.set(spin, -left, 0, 'YXZ');
    }
    if (wheels[1]) {
      wheels[1].rotation.set(spin, -right, 0, 'YXZ');
    }
    if (wheels[2]) {
      wheels[2].rotation.x = spin;
    }
    if (wheels[3]) {
      wheels[3].rotation.x = spin;
    }
  }

  function updateDoors(progress, mask) {
    if (progress === lastDoor && mask === lastDoorMask) {
      return;
    }
    lastDoor = progress;
    lastDoorMask = mask;
    const e = progress * progress * (3 - 2 * progress);
    for (let i = 0; i < doors.length; i++) {
      const d = doors[i];
      const active = mask === 0 || (mask & (1 << d.index)) !== 0;
      const p = active ? e : 0;
      if (d.slide) {
        d.node.position.copy(d.basePos).addScaledVector(d.slide, p);
      } else {
        tmpQ.setFromAxisAngle(d.axis, d.angle * p);
        d.node.quaternion.copy(d.base).multiply(tmpQ);
      }
    }
  }

  function update(dt, s, doorMask) {
    updateWheels(s);
    if (steering) {
      steering.rotation.y = steeringBaseY - s.steeringWheelAngle;
    }
    pivot.rotation.set(s.bodyPitch - s.kneel * spec.kneelRoll * 0.3, 0, s.bodyRoll - s.kneel * spec.kneelRoll);
    pivot.position.y = ROLL_CENTRE - s.kneel * spec.kneelDrop;
    updateDoors(s.doorProgress, doorMask | 0);
    updateDisplays(dt);
    if (dash) {
      const hours = world && world.clock && typeof world.clock.hours === 'number' ? world.clock.hours : 12;
      dash.update(dt, s, hours);
    }
  }

  function dispose() {
    for (const m of owned.materials) {
      m.dispose();
    }
    for (const t of owned.textures) {
      t.dispose();
    }
    for (const g of owned.geometries) {
      g.dispose();
    }
    if (headlight) {
      headlight.dispose();
    }
    owned.materials.length = 0;
    owned.textures.length = 0;
    owned.geometries.length = 0;
  }

  setLamps(lampState);
  setDestination('', '', '');

  return {
    object3d: root,
    bodyPivot: pivot,
    driverEye,
    dashboardCanvas: dash ? dash.canvas : null,
    destinationCanvases: destCanvases,
    headlight,
    procedural,
    materials: collectMaterials(root),
    halfWheelbase,
    setLamps,
    setDestination,
    setPassengers() {},
    update,
    dispose
  };
}
