export function wrapAngle(a) {
  while (a > Math.PI) {
    a -= Math.PI * 2;
  }
  while (a < -Math.PI) {
    a += Math.PI * 2;
  }
  return a;
}

export function headingOf(dx, dz) {
  return Math.atan2(dx, -dz);
}

export function nodeKey(x, z) {
  return (Math.round(x * 10) + 2097152) * 4194304 + (Math.round(z * 10) + 2097152);
}

export function createFloatPool(chunk) {
  let buffer = new Float32Array(chunk);
  let used = 0;
  return function take(n) {
    if (used + n > buffer.length) {
      buffer = new Float32Array(Math.max(chunk, n));
      used = 0;
    }
    const view = buffer.subarray(used, used + n);
    used += n;
    return view;
  };
}

export function cumulative(xs, zs) {
  const n = xs.length;
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    s[i] = s[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  }
  return s;
}

export function roundCorners(xs, zs, ws, radius) {
  const n = xs.length;
  if (n < 3) {
    return { xs: xs.slice(), zs: zs.slice(), ws: ws.slice() };
  }
  const ox = [xs[0]];
  const oz = [zs[0]];
  const ow = [ws[0]];
  for (let i = 1; i < n - 1; i++) {
    const ax = xs[i] - xs[i - 1];
    const az = zs[i] - zs[i - 1];
    const bx = xs[i + 1] - xs[i];
    const bz = zs[i + 1] - zs[i];
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (la < 1e-6 || lb < 1e-6) {
      continue;
    }
    const cos = (ax * bx + az * bz) / (la * lb);
    const phi = Math.acos(Math.max(-1, Math.min(1, cos)));
    if (phi < 0.04) {
      ox.push(xs[i]);
      oz.push(zs[i]);
      ow.push(ws[i]);
      continue;
    }
    const t = Math.min(radius * Math.tan(Math.min(phi, 2.6) * 0.5), la * 0.45, lb * 0.45);
    const pax = xs[i] - (ax / la) * t;
    const paz = zs[i] - (az / la) * t;
    const pbx = xs[i] + (bx / lb) * t;
    const pbz = zs[i] + (bz / lb) * t;
    const wa = ws[i] - t;
    const wb = ws[i] + t;
    const steps = Math.max(2, Math.ceil(phi / 0.18));
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const a = (1 - u) * (1 - u);
      const b = 2 * u * (1 - u);
      const c = u * u;
      ox.push(a * pax + b * xs[i] + c * pbx);
      oz.push(a * paz + b * zs[i] + c * pbz);
      ow.push(wa + (wb - wa) * u);
    }
  }
  ox.push(xs[n - 1]);
  oz.push(zs[n - 1]);
  ow.push(ws[n - 1]);
  return { xs: ox, zs: oz, ws: ow };
}

export function clipPolyline(xs, zs, ws, s, a, b) {
  const n = xs.length;
  const ox = [];
  const oz = [];
  const ow = [];
  if (b - a < 1e-4) {
    let k = 0;
    while (k < n - 2 && s[k + 1] < a) {
      k++;
    }
    const span = s[k + 1] - s[k];
    const t = span > 1e-9 ? Math.max(0, Math.min(1, (a - s[k]) / span)) : 0;
    const x = xs[k] + (xs[k + 1] - xs[k]) * t;
    const z = zs[k] + (zs[k + 1] - zs[k]) * t;
    const w = ws[k] + (ws[k + 1] - ws[k]) * t;
    const dx = xs[k + 1] - xs[k];
    const dz = zs[k + 1] - zs[k];
    const len = Math.hypot(dx, dz) || 1;
    return { xs: [x - (dx / len) * 0.05, x + (dx / len) * 0.05], zs: [z - (dz / len) * 0.05, z + (dz / len) * 0.05], ws: [w, w] };
  }
  const push = (k, t) => {
    ox.push(xs[k] + (xs[k + 1] - xs[k]) * t);
    oz.push(zs[k] + (zs[k + 1] - zs[k]) * t);
    ow.push(ws[k] + (ws[k + 1] - ws[k]) * t);
  };
  for (let k = 0; k < n - 1; k++) {
    const s0 = s[k];
    const s1 = s[k + 1];
    const span = s1 - s0;
    if (s1 < a || s0 > b || span < 1e-9) {
      continue;
    }
    if (ox.length === 0) {
      push(k, Math.max(0, (a - s0) / span));
    }
    if (s1 <= b) {
      ox.push(xs[k + 1]);
      oz.push(zs[k + 1]);
      ow.push(ws[k + 1]);
    } else {
      push(k, (b - s0) / span);
      break;
    }
  }
  const m = ox.length;
  if (m >= 2) {
    const last = Math.hypot(ox[m - 1] - ox[m - 2], oz[m - 1] - oz[m - 2]);
    if (last < 1e-3 && m > 2) {
      ox.splice(m - 2, 1);
      oz.splice(m - 2, 1);
      ow.splice(m - 2, 1);
    }
  }
  return { xs: ox, zs: oz, ws: ow };
}

export function resample(xs, zs, ws, step) {
  const ox = [xs[0]];
  const oz = [zs[0]];
  const ow = [ws[0]];
  for (let i = 1; i < xs.length; i++) {
    const len = Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    if (len < 1e-4) {
      continue;
    }
    const pieces = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces;
      ox.push(xs[i - 1] + (xs[i] - xs[i - 1]) * t);
      oz.push(zs[i - 1] + (zs[i] - zs[i - 1]) * t);
      ow.push(ws[i - 1] + (ws[i] - ws[i - 1]) * t);
    }
  }
  if (ox.length === 1) {
    ox.push(xs[xs.length - 1] + 0.01);
    oz.push(zs[zs.length - 1]);
    ow.push(ws[ws.length - 1]);
  }
  return { xs: ox, zs: oz, ws: ow };
}

const scratchX = [];
const scratchZ = [];
export const offsetKept = [];

export function offsetPolyline(xs, zs, offset, reverse, alloc) {
  const n = xs.length;
  scratchX.length = 0;
  scratchZ.length = 0;
  offsetKept.length = 0;
  let lastCx = 0;
  let lastCz = 0;
  for (let i = 0; i < n; i++) {
    const k = reverse ? n - 1 - i : i;
    const kp = i > 0 ? (reverse ? k + 1 : k - 1) : k;
    const kn = i < n - 1 ? (reverse ? k - 1 : k + 1) : k;
    let ix = 0;
    let iz = 0;
    if (i > 0) {
      ix = xs[k] - xs[kp];
      iz = zs[k] - zs[kp];
      const l = Math.hypot(ix, iz);
      if (l > 1e-9) {
        ix /= l;
        iz /= l;
      }
    }
    let ox = 0;
    let oz = 0;
    if (i < n - 1) {
      ox = xs[kn] - xs[k];
      oz = zs[kn] - zs[k];
      const l = Math.hypot(ox, oz);
      if (l > 1e-9) {
        ox /= l;
        oz /= l;
      }
    }
    let tx = ix + ox;
    let tz = iz + oz;
    let tl = Math.hypot(tx, tz);
    if (tl < 1e-6) {
      tx = ox || ix || 1;
      tz = oz || iz || 0;
      tl = Math.hypot(tx, tz) || 1;
    }
    tx /= tl;
    tz /= tl;
    let miter = 1;
    if (i > 0 && i < n - 1) {
      miter = 1 / Math.max(0.6, tx * ix + tz * iz);
    }
    const off = typeof offset === 'number' ? offset : offset[k];
    const px = xs[k] - tz * off * miter;
    const pz = zs[k] + tx * off * miter;
    const m = scratchX.length;
    if (m > 0) {
      const dx = px - scratchX[m - 1];
      const dz = pz - scratchZ[m - 1];
      const cx = xs[k] - lastCx;
      const cz = zs[k] - lastCz;
      if (dx * cx + dz * cz <= 0 || dx * dx + dz * dz < 0.0025) {
        if (i === n - 1 && m > 1) {
          scratchX[m - 1] = px;
          scratchZ[m - 1] = pz;
          offsetKept[m - 1] = k;
          lastCx = xs[k];
          lastCz = zs[k];
        }
        continue;
      }
    }
    scratchX.push(px);
    scratchZ.push(pz);
    offsetKept.push(k);
    lastCx = xs[k];
    lastCz = zs[k];
  }
  if (scratchX.length < 2) {
    const k0 = reverse ? n - 1 : 0;
    const k1 = reverse ? 0 : n - 1;
    let dx = xs[k1] - xs[k0];
    let dz = zs[k1] - zs[k0];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    scratchX.length = 0;
    scratchZ.length = 0;
    offsetKept.length = 0;
    offsetKept.push(k0, k1);
    const off = typeof offset === 'number' ? offset : offset[k0];
    scratchX.push(xs[k0] - dz * off, xs[k0] - dz * off + dx * Math.max(l, 0.05));
    scratchZ.push(zs[k0] + dx * off, zs[k0] + dx * off + dz * Math.max(l, 0.05));
  }
  const count = scratchX.length;
  const out = alloc ? alloc(count * 2) : new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    out[i * 2] = scratchX[i];
    out[i * 2 + 1] = scratchZ[i];
  }
  return out;
}

export function arcLengths(pts, out) {
  const n = pts.length / 2;
  const s = out || new Float32Array(n);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    acc += Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
    s[i] = acc;
  }
  return s;
}

export function bezierConnector(p0x, p0z, t0x, t0z, p3x, p3z, t3x, t3z, alloc) {
  const chord = Math.hypot(p3x - p0x, p3z - p0z);
  if (chord < 0.05) {
    const pts = alloc ? alloc(4) : new Float32Array(4);
    pts[0] = p0x;
    pts[1] = p0z;
    pts[2] = p0x + t0x * 0.05;
    pts[3] = p0z + t0z * 0.05;
    return pts;
  }
  const phi = Math.acos(Math.max(-1, Math.min(1, t0x * t3x + t0z * t3z)));
  const ph = Math.min(phi, Math.PI * 0.95);
  const ratio = ph < 1e-3 ? 1 / 3 : ((2 / 3) * Math.tan(ph / 4)) / Math.sin(ph / 2);
  const k = chord * Math.min(0.75, ratio);
  const p1x = p0x + t0x * k;
  const p1z = p0z + t0z * k;
  const p2x = p3x - t3x * k;
  const p2z = p3z - t3z * k;
  const approx = chord * (1 + ph * 0.25);
  const steps = Math.max(3, Math.min(28, Math.ceil(approx / 1.4)));
  const pts = alloc ? alloc((steps + 1) * 2) : new Float32Array((steps + 1) * 2);
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const v = 1 - u;
    const a = v * v * v;
    const b = 3 * v * v * u;
    const c = 3 * v * u * u;
    const d = u * u * u;
    pts[i * 2] = a * p0x + b * p1x + c * p2x + d * p3x;
    pts[i * 2 + 1] = a * p0z + b * p1z + c * p2z + d * p3z;
  }
  return pts;
}

export function minRadius(pts) {
  const n = pts.length / 2;
  let best = Infinity;
  for (let i = 1; i < n - 1; i++) {
    const ax = pts[i * 2 - 2];
    const az = pts[i * 2 - 1];
    const bx = pts[i * 2];
    const bz = pts[i * 2 + 1];
    const cx = pts[i * 2 + 2];
    const cz = pts[i * 2 + 3];
    const r = circumRadius(ax, az, bx, bz, cx, cz);
    if (r < best) {
      best = r;
    }
  }
  return best;
}

export function circumRadius(ax, az, bx, bz, cx, cz) {
  const a = Math.hypot(bx - cx, bz - cz);
  const b = Math.hypot(ax - cx, az - cz);
  const c = Math.hypot(ax - bx, az - bz);
  const area2 = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax));
  if (area2 < 1e-9) {
    return Infinity;
  }
  return (a * b * c) / (2 * area2);
}

export function segmentIntersect(ax, az, bx, bz, cx, cz, dx, dz, out) {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) {
    return false;
  }
  const qx = cx - ax;
  const qz = cz - az;
  const t = (qx * sz - qz * sx) / den;
  const u = (qx * rz - qz * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) {
    return false;
  }
  out.t = t;
  out.u = u;
  return true;
}

export function pointSegment(px, pz, ax, az, bx, bz, out) {
  const vx = bx - ax;
  const vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 1e-12 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + vx * t;
  const qz = az + vz * t;
  const dx = px - qx;
  const dz = pz - qz;
  out.t = t;
  out.d2 = dx * dx + dz * dz;
  out.side = vx * (pz - az) - vz * (px - ax);
  return out;
}

const hit = { t: 0, u: 0, d2: 0, side: 0 };

export function firstCrossing(a, sa, b, sb) {
  const na = a.length / 2;
  const nb = b.length / 2;
  let best = null;
  for (let i = 0; i < na - 1; i++) {
    const ax = a[i * 2];
    const az = a[i * 2 + 1];
    const bx = a[i * 2 + 2];
    const bz = a[i * 2 + 3];
    for (let j = 0; j < nb - 1; j++) {
      if (segmentIntersect(ax, az, bx, bz, b[j * 2], b[j * 2 + 1], b[j * 2 + 2], b[j * 2 + 3], hit)) {
        const s1 = sa[i] + (sa[i + 1] - sa[i]) * hit.t;
        const s2 = sb[j] + (sb[j + 1] - sb[j]) * hit.u;
        if (!best || s1 < best.sa) {
          best = { sa: s1, sb: s2 };
        }
      }
    }
    if (best) {
      return best;
    }
  }
  return best;
}

export function distanceToPolyline(px, pz, b, sb, out) {
  const nb = b.length / 2;
  let bestD2 = Infinity;
  let bestS = 0;
  for (let j = 0; j < nb - 1; j++) {
    pointSegment(px, pz, b[j * 2], b[j * 2 + 1], b[j * 2 + 2], b[j * 2 + 3], hit);
    if (hit.d2 < bestD2) {
      bestD2 = hit.d2;
      bestS = sb[j] + (sb[j + 1] - sb[j]) * hit.t;
    }
  }
  out.d = Math.sqrt(bestD2);
  out.s = bestS;
  return out;
}

export function closestApproach(a, sa, b, sb) {
  const na = a.length / 2;
  const tmp = { d: 0, s: 0 };
  let best = { d: Infinity, sa: 0, sb: 0 };
  for (let i = 0; i < na; i++) {
    distanceToPolyline(a[i * 2], a[i * 2 + 1], b, sb, tmp);
    if (tmp.d < best.d) {
      best = { d: tmp.d, sa: sa[i], sb: tmp.s };
    }
  }
  return best;
}

function polylinePoint(a, as, s, out) {
  const n = as.length;
  let k = 0;
  while (k < n - 2 && as[k + 1] < s) {
    k++;
  }
  const span = as[k + 1] - as[k];
  const t = span > 1e-9 ? Math.min(1, Math.max(0, (s - as[k]) / span)) : 0;
  out.x = a[k * 2] + (a[k * 2 + 2] - a[k * 2]) * t;
  out.z = a[k * 2 + 1] + (a[k * 2 + 3] - a[k * 2 + 1]) * t;
  return out;
}

const zonePoint = { x: 0, z: 0 };
const zoneDist = { d: 0, s: 0 };

export function crossZone(a, as, b, bs, sCross, gap, out) {
  const len = as[as.length - 1];
  const step = 0.5;
  let enter = sCross;
  for (let s = sCross; s >= 0; s -= step) {
    polylinePoint(a, as, s, zonePoint);
    distanceToPolyline(zonePoint.x, zonePoint.z, b, bs, zoneDist);
    if (zoneDist.d >= gap) {
      break;
    }
    enter = s;
  }
  let exit = sCross;
  for (let s = sCross; s <= len; s += step) {
    polylinePoint(a, as, s, zonePoint);
    distanceToPolyline(zonePoint.x, zonePoint.z, b, bs, zoneDist);
    if (zoneDist.d >= gap) {
      break;
    }
    exit = s;
  }
  out.enter = Math.max(0, enter - step);
  out.exit = Math.min(len, exit + step);
  return out;
}

export function separationProfile(a, sa, b, sb, gap, fromStart) {
  const na = a.length / 2;
  const tmp = { d: 0, s: 0 };
  if (fromStart) {
    for (let i = 0; i < na; i++) {
      distanceToPolyline(a[i * 2], a[i * 2 + 1], b, sb, tmp);
      if (tmp.d > gap) {
        return { sa: sa[i], sb: tmp.s };
      }
    }
    return { sa: sa[na - 1], sb: sb[sb.length - 1] };
  }
  for (let i = na - 1; i >= 0; i--) {
    distanceToPolyline(a[i * 2], a[i * 2 + 1], b, sb, tmp);
    if (tmp.d > gap) {
      return { sa: sa[i], sb: tmp.s };
    }
  }
  return { sa: 0, sb: 0 };
}

export function bbox(pts) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i];
    const z = pts[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}
