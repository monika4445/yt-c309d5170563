import { Vector3 } from 'three';
import { resamplePolyline, toPoints } from './polygon.js';
import { ARARAT_LOCAL } from './geo.js';
import { pointNormals } from './strips.js';
import { bracket } from './heightfield.js';
import { wayDirection } from './graph.js';

const EYE_FLY = 2.0;
const FLY_SPEED = 14;
const SPRINT_FACTOR = 4;
const VERTICAL_SPEED = 8;
const LOOK_SPEED = 0.0028;
const DRIVER_EYE = 1.3;
const LANE_OFFSET = 1.9;
const CRUISE_SPEEDS_KMH = [40, 60];
const CRUISE_STREETS = ['Տիգրան Մեծի պողոտա', 'Մեսրոպ Մաշտոցի պողոտա'];
const MIN_AGL = 1.2;
const MAX_AGL = 3000;
const MAX_PITCH = 1.45;
const CRUISE_CLASSES = new Set(['trunk', 'primary']);
const LOOP_JOIN_DISTANCE = 80;

function keyOf(p) {
  return `${Math.round(p.x)},${Math.round(p.z)}`;
}

function addToIndex(index, key, value) {
  const list = index.get(key);
  if (list) {
    list.push(value);
  } else {
    index.set(key, [value]);
  }
}

function polylineLength(pts) {
  let length = 0;
  for (let i = 1; i < pts.length; i++) {
    length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  return length;
}

function cruisePieces(roads) {
  const pieces = [];
  for (const way of roads) {
    if (!CRUISE_STREETS.includes(way.name) || !CRUISE_CLASSES.has(way.cls) || !Array.isArray(way.pts) || way.pts.length < 2) {
      continue;
    }
    const direction = wayDirection(way);
    const pts = toPoints(way.pts);
    pieces.push({ pts: direction === -1 ? pts.reverse() : pts, twoWay: direction === 0 });
  }
  return pieces;
}

function takePiece(candidates, used, pieces, flipped) {
  for (const j of candidates) {
    if (!used[j] && (!flipped || pieces[j].twoWay)) {
      used[j] = 1;
      return j;
    }
  }
  return -1;
}

function growChain(seed, pieces, starts, ends, used) {
  let line = pieces[seed].pts.slice();
  let twoWay = pieces[seed].twoWay;
  for (;;) {
    const end = keyOf(line[line.length - 1]);
    let j = takePiece(starts.get(end) || [], used, pieces, false);
    if (j >= 0) {
      line = line.concat(pieces[j].pts.slice(1));
    } else {
      j = takePiece(ends.get(end) || [], used, pieces, true);
      if (j < 0) {
        break;
      }
      line = line.concat(pieces[j].pts.slice().reverse().slice(1));
    }
    twoWay = twoWay && pieces[j].twoWay;
  }
  for (;;) {
    const start = keyOf(line[0]);
    let j = takePiece(ends.get(start) || [], used, pieces, false);
    if (j >= 0) {
      line = pieces[j].pts.slice(0, -1).concat(line);
    } else {
      j = takePiece(starts.get(start) || [], used, pieces, true);
      if (j < 0) {
        break;
      }
      line = pieces[j].pts.slice().reverse().slice(0, -1).concat(line);
    }
    twoWay = twoWay && pieces[j].twoWay;
  }
  return { pts: line, twoWay, length: polylineLength(line) };
}

function uTurn(from, to) {
  const a = from[from.length - 1];
  const b = to[0];
  const pa = from[from.length - 2];
  const nb = to[1];
  const la = Math.hypot(a.x - pa.x, a.z - pa.z) || 1;
  const lb = Math.hypot(nb.x - b.x, nb.z - b.z) || 1;
  const reach = Math.max(4, Math.hypot(b.x - a.x, b.z - a.z) * 0.75);
  const c1 = { x: a.x + ((a.x - pa.x) / la) * reach, z: a.z + ((a.z - pa.z) / la) * reach };
  const c2 = { x: b.x - ((nb.x - b.x) / lb) * reach, z: b.z - ((nb.z - b.z) / lb) * reach };
  const out = [];
  const steps = 16;
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    const u = 1 - t;
    out.push({
      x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
      z: u * u * u * a.z + 3 * u * u * t * c1.z + 3 * u * t * t * c2.z + t * t * t * b.z
    });
  }
  return out;
}

function gap(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function bestLoop(chains) {
  let best = null;
  for (const a of chains) {
    for (const b of chains) {
      if (a === b || a.twoWay || b.twoWay || a.pts.length < 2 || b.pts.length < 2) {
        continue;
      }
      const there = gap(a.pts[a.pts.length - 1], b.pts[0]);
      const back = gap(b.pts[b.pts.length - 1], a.pts[0]);
      if (there > LOOP_JOIN_DISTANCE || back > LOOP_JOIN_DISTANCE) {
        continue;
      }
      const length = a.length + b.length + there + back;
      if (!best || length > best.length) {
        const pts = a.pts.concat(uTurn(a.pts, b.pts), b.pts, uTurn(b.pts, a.pts), [a.pts[0]]);
        best = { pts, length, loop: true, twoWay: false };
      }
    }
  }
  return best;
}

export function buildCruiseRoute(roads) {
  const pieces = cruisePieces(roads);
  if (pieces.length === 0) {
    throw new Error('No cruise avenue found in the road data');
  }
  const starts = new Map();
  const ends = new Map();
  pieces.forEach((piece, i) => {
    addToIndex(starts, keyOf(piece.pts[0]), i);
    addToIndex(ends, keyOf(piece.pts[piece.pts.length - 1]), i);
  });
  const used = new Uint8Array(pieces.length);
  const chains = [];
  for (let i = 0; i < pieces.length; i++) {
    if (!used[i]) {
      used[i] = 1;
      chains.push(growChain(i, pieces, starts, ends, used));
    }
  }
  let route = bestLoop(chains);
  if (!route) {
    const longest = chains.reduce((a, b) => (b.length > a.length ? b : a));
    route = { pts: longest.pts, loop: false, twoWay: longest.twoWay };
  }
  const dense = resamplePolyline(route.pts, 1);
  const normals = pointNormals(dense);
  const arc = Float64Array.from(dense, (p) => p.s);
  return { points: dense, normals, arc, length: arc[arc.length - 1], loop: route.loop, twoWay: route.twoWay };
}

export class Controls {
  constructor(camera, terrain, route, domElement) {
    this.camera = camera;
    this.terrain = terrain;
    this.route = route;
    this.keys = new Set();
    this.dragging = false;
    this.lastPointer = { x: 0, y: 0 };
    this.position = new Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.agl = EYE_FLY;
    this.cruiseOn = false;
    this.speedIndex = 0;
    this.cruise = { s: 0, dir: 1 };
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.enabled = true;
    this.surface = null;
    this.bindEvents(domElement);
    this.resetFly(0, 0);
  }

  bindEvents(domElement) {
    this.domElement = domElement;
    const release = () => this.releaseInput();
    window.addEventListener('keydown', (event) => this.onKey(event, true));
    window.addEventListener('keyup', (event) => this.onKey(event, false));
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        release();
      }
    });
    domElement.addEventListener('pointerdown', (event) => this.onPointer(event, true));
    domElement.addEventListener('contextmenu', (event) => event.preventDefault());
    domElement.addEventListener('lostpointercapture', () => {
      this.dragging = false;
    });
    window.addEventListener('pointerup', (event) => this.onPointer(event, false));
    window.addEventListener('pointercancel', (event) => this.onPointer(event, false));
    window.addEventListener('pointermove', (event) => this.onMove(event));
  }

  releaseInput() {
    this.keys.clear();
    this.dragging = false;
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) {
      this.releaseInput();
    }
  }

  onKey(event, down) {
    if (!down) {
      this.keys.delete(event.code);
      if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
        this.keys.clear();
      }
      return;
    }
    if (!this.enabled || isEditable(event.target) || event.metaKey || event.ctrlKey) {
      return;
    }
    this.keys.add(event.code);
    if (!event.repeat && event.code === 'KeyC') {
      this.setCruise(!this.cruiseOn);
    }
    if (!event.repeat && event.code === 'KeyX') {
      this.speedIndex = (this.speedIndex + 1) % CRUISE_SPEEDS_KMH.length;
    }
  }

  onPointer(event, down) {
    if (down) {
      if (event.button !== 0 || !this.enabled) {
        return;
      }
      this.dragging = true;
      this.lastPointer.x = event.clientX;
      this.lastPointer.y = event.clientY;
      if (typeof this.domElement.setPointerCapture === 'function') {
        this.domElement.setPointerCapture(event.pointerId);
      }
    } else {
      this.dragging = false;
    }
  }

  onMove(event) {
    if (!this.dragging) {
      return;
    }
    if ((event.buttons & 1) === 0) {
      this.dragging = false;
      return;
    }
    const dx = event.clientX - this.lastPointer.x;
    const dy = event.clientY - this.lastPointer.y;
    this.lastPointer.x = event.clientX;
    this.lastPointer.y = event.clientY;
    if (this.cruiseOn) {
      this.lookYaw -= dx * LOOK_SPEED;
      this.lookPitch = clampPitch(this.lookPitch - dy * LOOK_SPEED);
      return;
    }
    this.yaw -= dx * LOOK_SPEED;
    this.pitch = clampPitch(this.pitch - dy * LOOK_SPEED);
  }

  resetFly(x, z) {
    this.position.set(x, this.terrain.height(x, z) + this.agl, z);
    this.yaw = Math.atan2(-(ARARAT_LOCAL.x - x), -(ARARAT_LOCAL.z - z));
    this.pitch = 0;
  }

  setPose(x, y, z, yaw, pitch) {
    this.cruiseOn = false;
    this.position.set(x, y, z);
    this.agl = Math.max(MIN_AGL, y - this.terrain.height(x, z));
    this.yaw = yaw;
    this.pitch = clampPitch(pitch);
  }

  setCruise(on, kmh) {
    if (on && !this.cruiseOn) {
      this.cruise.s = 0;
      this.cruise.dir = 1;
      this.lookYaw = 0;
      this.lookPitch = 0;
    }
    if (kmh !== undefined) {
      this.speedIndex = CRUISE_SPEEDS_KMH.indexOf(kmh) >= 0 ? CRUISE_SPEEDS_KMH.indexOf(kmh) : this.speedIndex;
    }
    if (!on && this.cruiseOn) {
      this.agl = Math.max(MIN_AGL, this.position.y - this.terrain.height(this.position.x, this.position.z));
      this.yaw = this.camera.rotation.y;
      this.pitch = 0;
    }
    this.cruiseOn = on;
  }

  update(dt) {
    if (this.cruiseOn) {
      this.updateCruise(dt);
    } else {
      this.updateFly(dt);
    }
    this.camera.position.copy(this.position);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.cruiseOn ? this.cruisePitch() : this.pitch, this.cruiseOn ? this.cruiseYaw() : this.yaw, 0);
  }

  updateFly(dt) {
    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? SPRINT_FACTOR : 1;
    const step = FLY_SPEED * sprint * dt;
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    let mx = 0;
    let mz = 0;
    if (this.keys.has('KeyW')) { mx += fx; mz += fz; }
    if (this.keys.has('KeyS')) { mx -= fx; mz -= fz; }
    if (this.keys.has('KeyD')) { mx += rx; mz += rz; }
    if (this.keys.has('KeyA')) { mx -= rx; mz -= rz; }
    const len = Math.hypot(mx, mz);
    if (len > 0) {
      this.position.x += (mx / len) * step;
      this.position.z += (mz / len) * step;
    }
    if (this.keys.has('KeyQ')) {
      this.agl = Math.min(MAX_AGL, this.agl + VERTICAL_SPEED * sprint * dt);
    }
    if (this.keys.has('KeyE')) {
      this.agl = Math.max(MIN_AGL, this.agl - VERTICAL_SPEED * sprint * dt);
    }
    this.position.y = this.terrain.height(this.position.x, this.position.z) + this.agl;
  }

  updateCruise(dt) {
    const speed = CRUISE_SPEEDS_KMH[this.speedIndex] / 3.6;
    const length = this.route.length;
    this.cruise.s += this.cruise.dir * speed * dt;
    if (this.route.twoWay === true) {
      if (this.cruise.s >= length) {
        this.cruise.s = 2 * length - this.cruise.s;
        this.cruise.dir = -1;
      } else if (this.cruise.s <= 0) {
        this.cruise.s = -this.cruise.s;
        this.cruise.dir = 1;
      }
    } else {
      this.cruise.dir = 1;
      this.cruise.s = ((this.cruise.s % length) + length) % length;
    }
    const s = Math.min(length, Math.max(0, this.cruise.s));
    const arc = this.route.arc;
    const i = bracket(arc, s);
    const t = (s - arc[i]) / (arc[i + 1] - arc[i]);
    const a = this.route.points[i];
    const b = this.route.points[i + 1];
    const n = this.route.normals;
    const nx = n.nx[i] + (n.nx[i + 1] - n.nx[i]) * t;
    const nz = n.nz[i] + (n.nz[i + 1] - n.nz[i]) * t;
    const side = this.cruise.dir * LANE_OFFSET;
    const x = a.x + (b.x - a.x) * t + nx * side;
    const z = a.z + (b.z - a.z) * t + nz * side;
    const ground = this.surface ? this.surface.heightAt(x, z, this.position.y - DRIVER_EYE) : this.terrain.height(x, z);
    this.position.set(x, ground + DRIVER_EYE, z);
    this.cruiseTangentX = this.cruise.dir * nz;
    this.cruiseTangentZ = -this.cruise.dir * nx;
  }

  cruiseYaw() {
    return Math.atan2(-this.cruiseTangentX, -this.cruiseTangentZ) + this.lookYaw;
  }

  cruisePitch() {
    return this.lookPitch;
  }

  stateLabel() {
    if (this.cruiseOn) {
      return `Cruise ${CRUISE_SPEEDS_KMH[this.speedIndex]} km/h`;
    }
    return 'Fly';
  }
}

function isEditable(target) {
  if (!target) {
    return false;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
}

function clampPitch(value) {
  return Math.max(-MAX_PITCH, Math.min(MAX_PITCH, value));
}
