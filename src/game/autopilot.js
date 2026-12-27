import { CONFLICT_STRIDE, CONFLICT_DIVERGE, CONFLICT_CROSS } from './roadnet.js';
import { SIGNAL_RED, SIGNAL_YELLOW } from './net-signals.js';

const SAMPLE_STEP = 2;
const SAMPLE_COUNT = 48;
const CAR_BUF = 96;
const PED_BUF = 160;
const GATE_BUF = 96;
const MAX_SPEED = 50 / 3.6;
const B_COMFORT = 1.1;
const B_STOP = 0.85;
const B_SIGNAL = 1.5;
const B_PED = 2.4;
const S0_CAR = 4;
const S0_PED = 3;
const HEADWAY = 1.4;
const KV = 1.4;
const LOOK_MIN = 45;
const LOOK_MAX = 150;
const LANE_CHANGE = 22;
const STOP_IN = 60;
const STOP_FLAT = 16;
const STOP_HOLD = 4;
const STOP_OUT = 38;
const STOP_LAT_MAX = 5;
const MIN_DWELL = 3;
const MAX_EARLY_WAIT = 60;
const CAR_WAIT_RELEASE = 30;
const OPEN_TIMEOUT = 7;
const GATE_PERIOD = 0.1;
const GATE_GIVEUP = 14;
const CLEAR_A = 1.0;
const HOLD_BRAKE = 0.62;
const LOST_DIST = 14;
const OUT_FIELDS = ['throttle', 'brake', 'steer', 'handbrake', 'gearRequest', 'doorToggle', 'horn', 'indicator', 'hazard'];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrap(a) {
  let x = a;
  while (x > Math.PI) {
    x -= Math.PI * 2;
  }
  while (x < -Math.PI) {
    x += Math.PI * 2;
  }
  return x;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function createAutopilot(options = {}) {
  const { net, traffic, crowd, bus, session, route } = options;
  const lanes = net.lanes;
  const spec = bus.physics && bus.physics.spec ? bus.physics.spec : {};
  const wheelbase = spec.wheelbase || bus.spec.wheelbase || 5.9;
  const halfWB = wheelbase * 0.5;
  const steerLock = spec.steerLock || (40 * Math.PI) / 180;
  const steerFade = spec.steerFadeSpeed || 9;
  const busLength = bus.spec.length || 12;
  const busHalfW = (bus.spec.width || 2.55) * 0.5;
  const bodyShift = Number.isFinite(bus.spec.bodyCentreZ) ? bus.spec.bodyCentreZ : 0;
  const frontOffset = busLength * 0.5 - bodyShift;
  const doorLocal = Array.isArray(bus.spec.doorLocal) && bus.spec.doorLocal.length > 0 ? bus.spec.doorLocal : [{ z: 0 }];
  let doorMid = 0;
  for (const d of doorLocal) {
    doorMid += d.z;
  }
  doorMid /= doorLocal.length;

  const ids = net.routeToLanes(route);
  const routeInfo = Object.assign({}, net.routeToLanes.last || {});
  const laneCount = ids.length;
  const l0 = new Float64Array(laneCount);
  const l1 = new Float64Array(laneCount);
  let laneChanges = 0;
  for (let i = 0; i < laneCount; i++) {
    l1[i] = lanes[ids[i]].length;
  }
  for (let i = 0; i + 1 < laneCount; i++) {
    const a = lanes[ids[i]];
    const b = lanes[ids[i + 1]];
    if (!a.isConnector && !b.isConnector && a.linkId >= 0 && a.linkId === b.linkId) {
      const lc = clamp(Math.min(a.length, b.length) * 0.35, 6, LANE_CHANGE);
      const hi = Math.max(l0[i], a.length - lc - 4);
      const start = clamp(Math.max(l0[i], a.length * 0.3), l0[i], hi);
      l1[i] = start;
      l0[i + 1] = Math.min(b.length, (start * b.length) / Math.max(a.length, 0.01) + lc);
      laneChanges++;
    }
  }

  let capacity = 4;
  for (let i = 0; i < laneCount; i++) {
    capacity += lanes[ids[i]].pts.length / 2 + 2;
  }
  const px = new Float64Array(capacity);
  const pz = new Float64Array(capacity);
  const ps = new Float64Array(capacity);
  const vPiece = new Int32Array(capacity);
  const pLane = new Int32Array(laneCount);
  const pS0 = new Float64Array(laneCount);
  const pL0 = new Float64Array(laneCount);
  const pL1 = new Float64Array(laneCount);
  let m = 0;
  let pieceCount = 0;
  const tmp = { x: 0, y: 0, z: 0, heading: 0 };

  function pushPoint(x, z, piece) {
    if (m > 0) {
      const dx = x - px[m - 1];
      const dz = z - pz[m - 1];
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < 0.05) {
        return;
      }
      ps[m] = ps[m - 1] + d;
    } else {
      ps[0] = 0;
    }
    px[m] = x;
    pz[m] = z;
    vPiece[m] = piece;
    m++;
  }

  for (let i = 0; i < laneCount; i++) {
    if (l1[i] - l0[i] < 0.05) {
      continue;
    }
    const lane = lanes[ids[i]];
    const p = pieceCount++;
    net.pointAt(lane, l0[i], tmp);
    pushPoint(tmp.x, tmp.z, p);
    vPiece[m - 1] = p;
    pLane[p] = lane.id;
    pL0[p] = l0[i];
    pL1[p] = l1[i];
    pS0[p] = ps[m - 1];
    const pts = lane.pts;
    const sArr = lane.s;
    for (let k = 0; k < sArr.length; k++) {
      if (sArr[k] > l0[i] + 0.05 && sArr[k] < l1[i] - 0.05) {
        pushPoint(pts[k * 2], pts[k * 2 + 1], p);
      }
    }
    net.pointAt(lane, l1[i], tmp);
    pushPoint(tmp.x, tmp.z, p);
  }
  const pathLength = m > 0 ? ps[m - 1] : 0;

  const stopCount = session.state.stopCount || 0;
  const stopS = new Float64Array(stopCount);
  const stopLat = new Float64Array(stopCount);
  const stopDist = new Float64Array(stopCount);
  const proj = { s: 0, lat: 0, d: 0, seg: 0 };
  const point = { x: 0, z: 0, h: 0, i: 0 };

  function segmentProject(i, x, z, out) {
    const ax = px[i];
    const az = pz[i];
    const dx = px[i + 1] - ax;
    const dz = pz[i + 1] - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + dx * t - x;
    const qz = az + dz * t - z;
    out.d = qx * qx + qz * qz;
    out.t = t;
    const len = Math.sqrt(l2) || 1;
    out.side = ((x - ax) * dz - (z - az) * dx) / len;
    out.hcos = len;
    out.dx = dx / len;
    out.dz = dz / len;
  }

  const segOut = { d: 0, t: 0, side: 0, hcos: 0, dx: 0, dz: 0 };

  function project(x, z, i0, i1, headingFilter, out) {
    let best = Infinity;
    let bestI = -1;
    let bestT = 0;
    let bestSide = 0;
    const hx = headingFilter === headingFilter ? Math.sin(headingFilter) : 0;
    const hz = headingFilter === headingFilter ? -Math.cos(headingFilter) : 0;
    for (let i = i0; i <= i1; i++) {
      segmentProject(i, x, z, segOut);
      if (headingFilter === headingFilter && segOut.dx * hx + segOut.dz * hz < 0.2) {
        continue;
      }
      if (segOut.d < best) {
        best = segOut.d;
        bestI = i;
        bestT = segOut.t;
        bestSide = segOut.side;
      }
    }
    if (bestI < 0) {
      return false;
    }
    out.seg = bestI;
    out.s = ps[bestI] + (ps[bestI + 1] - ps[bestI]) * bestT;
    out.d = Math.sqrt(best);
    out.lat = -bestSide;
    return true;
  }

  function locate(s, hint) {
    let i = hint < 0 ? 0 : hint > m - 2 ? m - 2 : hint;
    while (i > 0 && ps[i] > s) {
      i--;
    }
    while (i < m - 2 && ps[i + 1] < s) {
      i++;
    }
    return i;
  }

  function pathPoint(s, hint) {
    const i = locate(s, hint);
    const span = ps[i + 1] - ps[i];
    const t = span > 1e-9 ? clamp((s - ps[i]) / span, 0, 1) : 0;
    const dx = px[i + 1] - px[i];
    const dz = pz[i + 1] - pz[i];
    point.x = px[i] + dx * t;
    point.z = pz[i] + dz * t;
    point.h = Math.atan2(dx, -dz);
    point.i = i;
    if (s > pathLength) {
      const extra = s - pathLength;
      point.x += Math.sin(point.h) * extra;
      point.z -= Math.cos(point.h) * extra;
    }
    return point;
  }

  if (m >= 2) {
    const pose = { x: 0, z: 0, heading: 0, s: 0 };
    let fromSeg = 0;
    let prevRouteS = 0;
    for (let i = 0; i < stopCount; i++) {
      session.stopPose(i, pose);
      const window = Math.max(250, (pose.s - prevRouteS) * 1.4 + 200);
      let i1 = fromSeg;
      while (i1 < m - 2 && ps[i1] < ps[fromSeg] + window) {
        i1++;
      }
      const ok = project(pose.x, pose.z, fromSeg, i1, pose.heading, proj) || project(pose.x, pose.z, 0, m - 2, pose.heading, proj);
      if (ok) {
        stopS[i] = proj.s;
        stopLat[i] = clamp(proj.lat, -STOP_LAT_MAX, STOP_LAT_MAX);
        stopDist[i] = proj.d;
        if (proj.d < 20) {
          fromSeg = proj.seg;
        }
      } else {
        stopS[i] = i > 0 ? stopS[i - 1] : 0;
        stopDist[i] = Infinity;
      }
      prevRouteS = pose.s;
    }
  }

  const carBuf = [];
  for (let i = 0; i < CAR_BUF; i++) {
    carBuf.push({ x: 0, z: 0, heading: 0, speed: 0, radius: 1, length: 4.5, width: 1.8, kind: '', id: -1 });
  }
  const gateBuf = [];
  for (let i = 0; i < GATE_BUF; i++) {
    gateBuf.push({ x: 0, z: 0, heading: 0, speed: 0, radius: 1, length: 4.5, width: 1.8, kind: '', id: -1 });
  }
  const pedBuf = [];
  for (let i = 0; i < PED_BUF; i++) {
    pedBuf.push({ x: 0, z: 0, heading: 0, speed: 0, radius: 0.3, length: 0.5, width: 0.5, crossing: -1 });
  }
  const gateLane = new Int32Array(GATE_BUF);
  const gateS = new Float64Array(GATE_BUF);
  const laneHit = { lane: null, laneId: -1, s: 0, offset: 0, dist: 0 };
  const sx = new Float64Array(SAMPLE_COUNT);
  const sz = new Float64Array(SAMPLE_COUNT);
  const sh = new Float64Array(SAMPLE_COUNT);

  const out = { throttle: 0, brake: 0, steer: 0, handbrake: false, gearRequest: null, doorToggle: false, horn: false, indicator: 0, hazard: false };
  const diag = {
    phase: 'drive',
    vTarget: 0,
    binding: 'free',
    bindingD: 0,
    s: 0,
    lateral: 0,
    pathLength,
    lanes: laneCount,
    laneChanges,
    gaps: routeInfo.gaps || 0,
    matched: routeInfo.matched || 0,
    pairs: routeInfo.pairs || 0,
    stopsServed: 0,
    stopsGivenUp: 0,
    redStops: 0,
    released: 0,
    gateWaits: 0,
    nextStopDistance: 0,
    lost: 0,
    stopMapMaxDist: 0
  };
  for (let i = 0; i < stopCount; i++) {
    if (Number.isFinite(stopDist[i]) && stopDist[i] > diag.stopMapMaxDist) {
      diag.stopMapMaxDist = stopDist[i];
    }
  }

  let seg = 0;
  let time = 0;
  let phase = 'drive';
  let phaseT = 0;
  let earlyWait = 0;
  let handledStop = -1;
  let pulloutS = 0;
  let aI = 0;
  let throttleOut = 0;
  let brakeOut = 0;
  let vT = 0;
  let binding = 'free';
  let bindingD = 0;
  let commitLine = -1;
  let commitGate = -1;
  let stopDone = -1;
  let stopTimer = 0;
  let gateId = -1;
  let gateT = -1;
  let gateRes = false;
  let gateWait = 0;
  let gateWaitId = -1;
  let lineAheadD = Infinity;
  let leaderGap = Infinity;
  let leaderV = 0;
  let leaderId = -1;
  let carWait = 0;
  let pinned = 0;
  let sBus = 0;
  let sFront = 0;
  let busV = 0;
  let busY = 0;
  let disposed = false;

  function constrain(v, d, why) {
    if (v < vT) {
      vT = v;
      binding = why;
      bindingD = d;
    }
  }

  function stopAt(d, b, why) {
    const v = Math.sqrt(2 * b * Math.max(0, d));
    constrain(v, d, why);
  }

  function capAt(cap, d, b) {
    return Math.sqrt(cap * cap + 2 * b * Math.max(0, d));
  }

  function clearTime(d, v) {
    if (d <= 0) {
      return 0;
    }
    return (-v + Math.sqrt(v * v + 2 * CLEAR_A * d)) / CLEAR_A;
  }

  function lateralTarget(s, k) {
    let off = 0;
    let weight = 0;
    for (let q = 0; q < 2; q++) {
      const i = q === 0 ? k : handledStop;
      if (i < 0 || i >= stopCount || !Number.isFinite(stopDist[i]) || stopDist[i] > 25) {
        continue;
      }
      const d = s - stopS[i];
      const w = d < 0 ? smoothstep(-STOP_IN, -STOP_FLAT, d) : 1 - smoothstep(STOP_HOLD, STOP_OUT, d);
      if (w > weight) {
        weight = w;
        off = stopLat[i] * w;
      }
    }
    return off;
  }

  function gateBlocked(C, dLine, bs) {
    if (gateId === C.id && time - gateT < GATE_PERIOD) {
      return gateRes;
    }
    gateId = C.id;
    gateT = time;
    gateRes = false;
    const conf = net.conflictsOf(C.id);
    if (!conf || conf.length === 0) {
      return false;
    }
    const n = Math.min(traffic.obstacles(C.pts[0], C.pts[1], 75, gateBuf, busY) | 0, GATE_BUF);
    if (n === 0) {
      return false;
    }
    for (let j = 0; j < n; j++) {
      const o = gateBuf[j];
      const hit = net.nearestLane(o.x, o.z, o.heading, laneHit, 4);
      gateLane[j] = hit ? hit.laneId : -1;
      gateS[j] = hit ? hit.s : 0;
    }
    const v = Math.max(0, busV);
    for (let q = 0; q < conf.length; q += CONFLICT_STRIDE) {
      const b = conf[q];
      const type = conf[q + 1];
      if (type === CONFLICT_DIVERGE || conf[q + 4] !== 1) {
        continue;
      }
      const sa = conf[q + 2];
      const sb = conf[q + 3];
      const eb = type === CONFLICT_CROSS ? conf[q + 5] : sb + 4;
      const ea = type === CONFLICT_CROSS ? conf[q + 6] : sa;
      const B = lanes[b];
      const inB = B.inLane;
      if (inB >= 0 && lanes[inB].control === 'signal' && net.signalCode(inB) === SIGNAL_RED) {
        continue;
      }
      const need = clearTime(Math.max(0, dLine) + ea + busLength * 0.5 + 2, v) + 1.2;
      for (let j = 0; j < n; j++) {
        const o = gateBuf[j];
        const half = o.length * 0.5;
        let dO;
        if (gateLane[j] === b) {
          const sc = gateS[j];
          if (sc + half > sb - 1 && sc - half < eb + 1) {
            gateRes = true;
            return true;
          }
          if (sc - half >= eb) {
            continue;
          }
          dO = sb - (sc + half);
        } else if (inB >= 0 && gateLane[j] === inB) {
          dO = lanes[inB].length - (gateS[j] + half) + sb;
        } else {
          continue;
        }
        if (o.speed < 0.6) {
          continue;
        }
        if (dO / o.speed < need) {
          gateRes = true;
          return true;
        }
      }
    }
    return false;
  }

  function evaluateLine(L, C, dLine, bs, dt) {
    if (dLine < lineAheadD && dLine > -0.3) {
      lineAheadD = dLine;
    }
    const v = Math.max(0, busV);
    if (L.control === 'signal' && L.signalId >= 0 && commitLine !== L.id) {
      const code = net.signalCode(L.id);
      if (dLine < -0.3) {
        if (code === SIGNAL_RED && dLine > -3 && v < 4) {
          stopAt(0, B_SIGNAL, 'red');
          return;
        }
        commitLine = L.id;
      } else {
        if (code === SIGNAL_RED) {
          stopAt(dLine - 0.8, B_SIGNAL, 'red');
          if (v < 0.3 && dLine < 6) {
            diag.redStops += dt;
          }
          return;
        }
        if (code === SIGNAL_YELLOW) {
          const needDecel = (v * v) / (2 * Math.max(dLine - 0.8, 0.1));
          if (needDecel > 2.8 || dLine < 0.4) {
            commitLine = L.id;
          } else {
            stopAt(dLine - 0.8, B_SIGNAL, 'yellow');
            return;
          }
        }
      }
    }
    if (L.control === 'stop' && stopDone !== L.id) {
      if (dLine < -1.5) {
        stopDone = L.id;
      } else {
        if (v < 0.3 && dLine < 3.5) {
          stopTimer += dt;
          if (stopTimer > 1.2) {
            stopDone = L.id;
            stopTimer = 0;
          }
        }
        if (stopDone !== L.id) {
          stopAt(dLine - 0.6, B_COMFORT, 'stopSign');
          return;
        }
      }
    }
    if (commitGate === C.id) {
      return;
    }
    if (dLine < -0.3) {
      commitGate = C.id;
      return;
    }
    const decide = Math.max(14, (v * v) / 3 + 10);
    if (dLine > decide) {
      return;
    }
    if (gateBlocked(C, dLine, bs)) {
      if (gateWaitId !== C.id) {
        gateWaitId = C.id;
        gateWait = 0;
        diag.gateWaits++;
      }
      if (v < 0.4) {
        gateWait += dt;
      }
      if (gateWait < GATE_GIVEUP) {
        stopAt(dLine - 0.6, B_SIGNAL, 'giveWay');
      }
    }
  }

  function planPieces(bs, dt, look) {
    const start = vPiece[seg];
    for (let p = start; p < pieceCount; p++) {
      const L = lanes[pLane[p]];
      const startD = pS0[p] - sFront;
      if (startD > look) {
        break;
      }
      const base = startD - pL0[p];
      if (p === start) {
        constrain(L.limit, 0, 'limit');
      } else {
        constrain(capAt(L.limit, startD, B_COMFORT), startD, 'limit');
      }
      const caps = L.vcap;
      if (caps) {
        const sArr = L.s;
        for (let i = 0; i < caps.length; i++) {
          const sl = sArr[i];
          if (sl < pL0[p] - 0.01 || sl > pL1[p] + 0.01) {
            continue;
          }
          const d = base + sl;
          if (d < -halfWB) {
            continue;
          }
          if (d > look) {
            break;
          }
          constrain(capAt(caps[i] * 0.88, d, B_COMFORT), d, 'curve');
        }
      }
      if (!L.isConnector && p + 1 < pieceCount && lanes[pLane[p + 1]].isConnector) {
        const lineS = L.stopS - L.stopBack;
        if (lineS >= pL0[p] - 1 && lineS <= pL1[p] + 1) {
          const dLine = base + lineS;
          if (dLine > -3.5 && dLine < look) {
            evaluateLine(L, lanes[pLane[p + 1]], dLine, bs, dt);
          }
        }
      }
      const cr = L.crossings;
      if (cr) {
        for (let q = 0; q + 2 < cr.length; q += 3) {
          const ci = cr[q];
          const cs = cr[q + 1];
          if (cs < pL0[p] || cs > pL1[p]) {
            continue;
          }
          const c = net.crossings[ci];
          if (!c) {
            continue;
          }
          const dStop = base + cs - c.width * 0.5 - 1.8;
          if (dStop < -0.3 || dStop > look) {
            continue;
          }
          const band = c.priority === 'vehicle' ? 2.4 : 4.4;
          if (net.crossingOccupied(ci, cr[q + 2] - band, cr[q + 2] + band)) {
            stopAt(dStop, B_PED, 'crossing');
          }
        }
      }
    }
    stopAt(pathLength - sFront - 1, B_COMFORT, 'end');
  }

  function sampleAhead(k) {
    let hint = seg;
    for (let j = 0; j < SAMPLE_COUNT; j++) {
      const s = sFront + j * SAMPLE_STEP;
      pathPoint(s, hint);
      hint = point.i;
      const off = lateralTarget(s - frontOffset, k);
      sx[j] = point.x + Math.cos(point.h) * off;
      sz[j] = point.z + Math.sin(point.h) * off;
      sh[j] = point.h;
    }
  }

  function scanCars(bs, look) {
    leaderGap = Infinity;
    leaderV = 0;
    leaderId = -1;
    const fx = Math.sin(bs.heading);
    const fz = -Math.cos(bs.heading);
    const n = Math.min(traffic.obstacles(bs.x + fx * frontOffset, bs.z + fz * frontOffset, Math.min(look, SAMPLE_COUNT * SAMPLE_STEP), carBuf, busY) | 0, CAR_BUF);
    for (let i = 0; i < n; i++) {
      const o = carBuf[i];
      let best = Infinity;
      let bj = -1;
      for (let j = 0; j < SAMPLE_COUNT; j++) {
        const dx = o.x - sx[j];
        const dz = o.z - sz[j];
        const d2 = dx * dx + dz * dz;
        if (d2 < best) {
          best = d2;
          bj = j;
        }
      }
      if (bj < 0) {
        continue;
      }
      const rel = wrap(o.heading - sh[bj]);
      const c = Math.abs(Math.cos(rel));
      const sn = Math.abs(Math.sin(rel));
      const corridor = busHalfW + sn * o.length * 0.5 + c * o.width * 0.5 + 0.45;
      const hx = Math.cos(sh[bj]);
      const hz = Math.sin(sh[bj]);
      const lat = Math.abs((o.x - sx[bj]) * hx + (o.z - sz[bj]) * hz);
      if (lat > corridor) {
        continue;
      }
      const along = (o.x - sx[bj]) * Math.sin(sh[bj]) - (o.z - sz[bj]) * Math.cos(sh[bj]);
      const gap = bj * SAMPLE_STEP + along - (c * o.length * 0.5 + sn * o.width * 0.5);
      if (gap < -2.5) {
        continue;
      }
      let vL = o.speed * Math.cos(rel);
      if (vL < 0) {
        vL = 0;
      }
      if (gap < leaderGap) {
        leaderGap = gap;
        leaderV = vL;
        leaderId = Number.isFinite(o.id) ? o.id : -1;
      }
      const free = Math.max(0, gap - S0_CAR);
      const v = Math.min(Math.sqrt(vL * vL + 2 * B_COMFORT * free), vL + free / HEADWAY);
      constrain(v, gap, 'car');
    }
  }

  function scanPedestrians(bs) {
    if (!crowd || typeof crowd.obstacles !== 'function') {
      return;
    }
    const fx = Math.sin(bs.heading);
    const fz = -Math.cos(bs.heading);
    const reach = 34;
    const n = Math.min(crowd.obstacles(bs.x + fx * (frontOffset + 14), bs.z + fz * (frontOffset + 14), reach, pedBuf) | 0, PED_BUF);
    const lastJ = Math.min(SAMPLE_COUNT, 16);
    for (let i = 0; i < n; i++) {
      const o = pedBuf[i];
      let best = Infinity;
      let bj = -1;
      for (let j = 0; j < lastJ; j++) {
        const dx = o.x - sx[j];
        const dz = o.z - sz[j];
        const d2 = dx * dx + dz * dz;
        if (d2 < best) {
          best = d2;
          bj = j;
        }
      }
      if (bj < 0) {
        continue;
      }
      const hx = Math.cos(sh[bj]);
      const hz = Math.sin(sh[bj]);
      const lat = Math.abs((o.x - sx[bj]) * hx + (o.z - sz[bj]) * hz);
      const reachLat = busHalfW + (o.crossing >= 0 ? 1.6 : 0.35);
      if (lat > reachLat) {
        continue;
      }
      const along = (o.x - sx[bj]) * Math.sin(sh[bj]) - (o.z - sz[bj]) * Math.cos(sh[bj]);
      const gap = bj * SAMPLE_STEP + along - 0.4;
      if (gap < -1.5) {
        continue;
      }
      stopAt(gap - S0_PED, B_PED, 'pedestrian');
    }
  }

  function leaderAtSignal(id) {
    const laneArr = traffic.debug && traffic.debug.laneA;
    const li = laneArr ? laneArr[id] : -1;
    const L = li >= 0 ? lanes[li] : null;
    if (!L || L.control !== 'signal') {
      return false;
    }
    const code = net.signalCode(li);
    return code === SIGNAL_RED || code === SIGNAL_YELLOW;
  }

  function releaseStuckLeader(step, speed) {
    if (binding !== 'car' || leaderId < 0 || leaderV > 0.1 || speed > 0.3 || leaderAtSignal(leaderId)) {
      carWait = 0;
      return;
    }
    carWait += step;
    if (carWait > CAR_WAIT_RELEASE && typeof traffic.release === 'function') {
      if (traffic.release(leaderId)) {
        diag.released++;
      }
      carWait = 0;
    }
  }

  function brakeFor(need, v) {
    const ret = 1.3 * Math.min(1, Math.abs(v) / 6);
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 14; i++) {
      const p = (lo + hi) * 0.5;
      const decel = ret * Math.min(1, p / 0.15) + 6.5 * Math.max(0, (p - 0.1) / 0.9);
      if (decel < need) {
        lo = p;
      } else {
        hi = p;
      }
    }
    return (lo + hi) * 0.5;
  }

  function setPhase(next) {
    phase = next;
    phaseT = 0;
    diag.phase = next;
  }

  function stopLogic(bs, st, dt) {
    const k = st.nextStop;
    const rec = k >= 0 && st.records ? st.records[k] : null;
    const pending = !!rec && rec.status === 'pending' && k !== handledStop;
    let dStop = Infinity;
    if (pending) {
      dStop = st.offRoute ? stopS[k] - sBus : rec.s + doorMid - st.progress;
    }
    diag.nextStopDistance = dStop;
    const still = Math.abs(busV) < 0.25;
    if (phase === 'drive' || phase === 'pullout') {
      if (phase === 'pullout' && (phaseT > 5 || sBus - pulloutS > 22)) {
        setPhase('drive');
      }
      if (bs.doorTarget || bs.doorProgress > 0) {
        if (rec && rec.status === 'serving') {
          handledStop = k;
          setPhase('serving');
        } else {
          bus.setDoors(false);
          setPhase('closing');
        }
        return true;
      }
      if (pending && still && ((dStop < 2.6 && dStop > -3.5) || (st.atStop && dStop < 6 && dStop > -6))) {
        handledStop = k;
        bus.setDoors(true);
        setPhase('opening');
        return true;
      }
      if (pending && dStop > -4) {
        stopAt(dStop - 0.25, B_STOP, 'busStop');
      }
      return false;
    }
    if (phase === 'opening') {
      if (st.phase === 'alighting' || st.phase === 'boarding' || st.phase === 'ready' || st.finished) {
        setPhase('serving');
      } else if (phaseT > OPEN_TIMEOUT) {
        diag.stopsGivenUp++;
        bus.setDoors(false);
        setPhase('closing');
      }
      return true;
    }
    if (phase === 'serving') {
      if (st.finished) {
        return true;
      }
      const ready = st.phase === 'ready' || st.nextStop !== handledStop;
      if (ready && phaseT >= MIN_DWELL) {
        if (Number.isFinite(st.departAt) && st.time < st.departAt - 3 && earlyWait < MAX_EARLY_WAIT) {
          earlyWait += dt;
          return true;
        }
        earlyWait = 0;
        diag.stopsServed++;
        bus.setDoors(false);
        setPhase('closing');
      }
      return true;
    }
    if (phase === 'closing') {
      if (bs.doorProgress <= 0 && !bs.doorTarget) {
        pulloutS = sBus;
        setPhase('pullout');
        return false;
      }
      return true;
    }
    return false;
  }

  function relocate(bs, wide) {
    if (m < 2) {
      return false;
    }
    let i0 = 0;
    let i1 = m - 2;
    if (!wide) {
      i0 = locate(sBus - 300, seg);
      i1 = locate(sBus + 300, seg);
    }
    if (project(bs.x, bs.z, i0, i1, bs.heading, proj)) {
      seg = proj.seg;
      return true;
    }
    return false;
  }

  function control(dt, controls, bs) {
    if (disposed || !bs) {
      return null;
    }
    const step = dt > 0 ? Math.min(dt, 0.1) : 0;
    time += step;
    phaseT += step;
    for (let i = 0; i < OUT_FIELDS.length; i++) {
      const f = OUT_FIELDS[i];
      if (f !== 'steer') {
        out[f] = f === 'gearRequest' ? null : typeof out[f] === 'boolean' ? false : 0;
      }
    }
    const st = session.state;
    busV = Number.isFinite(bs.velocity) ? bs.velocity : bs.speed || 0;
    busY = Number.isFinite(bs.y) ? bs.y : 0;
    if (m < 2) {
      out.brake = HOLD_BRAKE;
      return out;
    }
    const i0 = Math.max(0, seg - 3);
    const i1 = Math.min(m - 2, seg + 48);
    if (!project(bs.x, bs.z, i0, i1, NaN, proj) || proj.d > LOST_DIST) {
      diag.lost++;
      if (!relocate(bs, false)) {
        relocate(bs, true);
      }
      project(bs.x, bs.z, Math.max(0, seg - 3), Math.min(m - 2, seg + 48), NaN, proj);
    }
    seg = proj.seg;
    sBus = proj.s;
    sFront = sBus + frontOffset;
    diag.s = sBus;
    diag.lateral = proj.lat;
    if (bs.gear !== 'D' && Math.abs(busV) < 0.5) {
      out.gearRequest = 'D';
    }
    const k = st.nextStop;
    const heading = bs.heading;
    const fx = Math.sin(heading);
    const fz = -Math.cos(heading);
    const rearX = bs.x - fx * halfWB;
    const rearZ = bs.z - fz * halfWB;
    const speed = Math.abs(busV);
    const ld = clamp(5.5 + 0.8 * speed, 6.5, 22);
    const sT = sBus - halfWB + ld;
    pathPoint(sT, seg);
    const off = lateralTarget(sT, k);
    const tx = point.x + Math.cos(point.h) * off;
    const tz = point.z + Math.sin(point.h) * off;
    const dx = tx - rearX;
    const dz = tz - rearZ;
    const dist = Math.sqrt(dx * dx + dz * dz) || 1;
    const alpha = wrap(Math.atan2(dx, -dz) - heading);
    const delta = Math.atan2(2 * wheelbase * Math.sin(alpha), dist);
    const fade = speed / steerFade;
    const lock = steerLock * (0.25 + 0.75 / (1 + fade * fade));
    out.steer = clamp(delta / lock, -1, 1);

    if (st.finished) {
      setPhase('finished');
      out.brake = HOLD_BRAKE;
      throttleOut = 0;
      brakeOut = HOLD_BRAKE;
      vT = 0;
      diag.vTarget = 0;
      return out;
    }

    vT = MAX_SPEED;
    binding = 'free';
    bindingD = 0;
    lineAheadD = Infinity;
    if (st.limit > 0) {
      constrain(st.limit / 3.6 - 0.4, 0, 'limit');
    }
    const hold = stopLogic(bs, st, step);
    if (phase === 'pullout') {
      out.indicator = -1;
    }
    const look = clamp((speed * speed) / (2 * B_COMFORT) + 40, LOOK_MIN, LOOK_MAX);
    if (!hold) {
      planPieces(bs, step, look);
      sampleAhead(k);
      scanCars(bs, look);
      scanPedestrians(bs);
      releaseStuckLeader(step, speed);
      if (lineAheadD < Infinity && leaderGap - lineAheadD < busLength + 3 && leaderV < 1.5 && lineAheadD > 0.5) {
        stopAt(lineAheadD - 0.8, B_COMFORT, 'box');
      }
      if (phase === 'drive' && binding === 'busStop' && bindingD < 70) {
        out.indicator = 1;
      } else if (phase === 'drive') {
        pathPoint(sFront + 30, seg);
        const turn = wrap(point.h - pathPoint(sFront, seg).h);
        if (Math.abs(turn) > 0.6) {
          out.indicator = turn > 0 ? 1 : -1;
        }
      }
    } else {
      vT = 0;
      binding = 'hold';
    }
    diag.vTarget = vT;
    diag.binding = binding;
    diag.bindingD = bindingD;

    let throttle = 0;
    let brake = 0;
    if (hold || (vT < 0.12 && speed < 0.45)) {
      brake = HOLD_BRAKE;
      aI = 0;
    } else {
      let aDes = clamp(KV * (vT - busV), -3.5, 1.05);
      if (binding === 'red' || binding === 'yellow' || binding === 'crossing' || binding === 'stopSign') {
        const aReq = (busV * busV) / (2 * Math.max(bindingD - 1.5, 0.5));
        if (aReq > 0.4) {
          aDes = Math.min(aDes, -Math.min(aReq, 6));
        }
      }
      aI = clamp(aI + (aDes - (Number.isFinite(bs.accel) ? bs.accel : 0)) * step * 0.6, -1, 1);
      const aCmd = aDes + aI;
      if (aCmd > 0.04) {
        throttle = clamp(0.06 + aCmd / 1.2, 0, 0.92);
      } else if (aCmd < -0.22) {
        brake = clamp(brakeFor(-aCmd - 0.12, busV), 0, 1);
      }
      if (vT < 0.12) {
        brake = Math.max(brake, 0.3);
        throttle = 0;
      }
    }
    if (!hold && vT > 2 && speed < 0.3 && bs.collided) {
      pinned += step;
      if (pinned > 4) {
        pinned = 0;
        if (bs.lastImpactKind === 'vehicle' && typeof traffic.clearArea === 'function') {
          diag.released += traffic.clearArea(bs.x + fx * frontOffset, bs.z + fz * frontOffset, 3);
        }
      }
    } else {
      pinned = 0;
    }
    const up = 1.6 * step;
    const urgent = binding === 'pedestrian' || binding === 'car' || binding === 'red' || binding === 'yellow' || binding === 'giveWay' || binding === 'crossing';
    throttleOut = throttle > throttleOut ? Math.min(throttle, throttleOut + up) : throttle;
    brakeOut = brake > brakeOut ? (urgent ? brake : Math.min(brake, brakeOut + 2.4 * step)) : Math.max(brake, brakeOut - 3 * step);
    out.throttle = brakeOut > 0.02 ? 0 : throttleOut;
    out.brake = brakeOut;
    out.handbrake = false;
    return out;
  }

  function reset() {
    phase = 'drive';
    phaseT = 0;
    diag.phase = 'drive';
    handledStop = -1;
    earlyWait = 0;
    commitLine = -1;
    commitGate = -1;
    stopDone = -1;
    gateWait = 0;
    gateWaitId = -1;
    aI = 0;
    throttleOut = 0;
    brakeOut = 0;
    carWait = 0;
    const bs = bus.state;
    const k = session.state.nextStop;
    if (bs.doorTarget || bs.doorProgress > 0) {
      const rec = session.state.records ? session.state.records[k] : null;
      if (rec && rec.status === 'serving') {
        handledStop = k;
        setPhase('serving');
      } else {
        bus.setDoors(false);
        setPhase('closing');
      }
    }
    if (m >= 2) {
      let i0 = 0;
      let i1 = m - 2;
      if (k >= 0 && k < stopCount && Number.isFinite(stopDist[k])) {
        i0 = locate(stopS[k] - 120, 0);
        i1 = locate(stopS[k] + 120, 0);
      }
      if (project(bs.x, bs.z, i0, i1, bs.heading, proj) || project(bs.x, bs.z, 0, m - 2, NaN, proj)) {
        seg = proj.seg;
        sBus = proj.s;
      }
    }
  }

  reset();

  return {
    control,
    reset,
    state: diag,
    path: { length: pathLength, points: m, pieces: pieceCount },
    stopTargets: stopS,
    dispose() {
      disposed = true;
    }
  };
}
