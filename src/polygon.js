import { ShapeUtils, Vector2 } from 'three';

export function cleanRing(ring) {
  const out = [];
  for (const point of ring) {
    const x = point[0];
    const z = point[1];
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - x) > 1e-6 || Math.abs(last.z - z) > 1e-6) {
      out.push({ x, z });
    }
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.abs(first.x - last.x) > 1e-6 || Math.abs(first.z - last.z) > 1e-6) {
      break;
    }
    out.pop();
  }
  return out;
}

export function signedArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return sum * 0.5;
}

export function boundsOf(rings) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
  }
  return { minX, maxX, minZ, maxZ };
}

export function pointInRing(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

export function pointInPolygon(outer, holes, x, z) {
  if (!pointInRing(outer, x, z)) {
    return false;
  }
  for (const hole of holes) {
    if (pointInRing(hole, x, z)) {
      return false;
    }
  }
  return true;
}

function openRing(ring) {
  let end = ring.length;
  while (end > 1 && ring[0].x === ring[end - 1].x && ring[0].z === ring[end - 1].z) {
    end--;
  }
  return end === ring.length ? ring : ring.slice(0, end);
}

export function triangulatePolygon(outer, holes) {
  const shell = openRing(outer);
  const cavities = holes.map(openRing).filter((hole) => hole.length >= 3);
  const points = [];
  for (const ring of [shell, ...cavities]) {
    for (const p of ring) {
      points.push(p);
    }
  }
  if (shell.length < 3) {
    return { points, faces: [] };
  }
  const contour = shell.map((p) => new Vector2(p.x, p.z));
  const holeContours = cavities.map((hole) => hole.map((p) => new Vector2(p.x, p.z)));
  const faces = ShapeUtils.triangulateShape(contour, holeContours).flat();
  if (faces.length % 3 !== 0) {
    throw new Error(`triangulatePolygon produced ${faces.length} indices, not a multiple of 3`);
  }
  return { points, faces };
}

export function resamplePolyline(points, step) {
  const out = [];
  if (points.length === 0) {
    return out;
  }
  out.push({ x: points[0].x, z: points[0].z, s: 0 });
  let s = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1e-6) {
      continue;
    }
    const pieces = Math.max(1, Math.ceil(length / step));
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, s: s + length * t });
    }
    s += length;
  }
  return out;
}

export function dedupePolyline(points) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 1e-4 || Math.abs(last.z - p.z) > 1e-4) {
      out.push(p);
    }
  }
  return out;
}

export function toPoints(pts) {
  return pts.map((p) => ({ x: p[0], z: p[1] }));
}
