const MIN_MITER_COS = 0.5;
const CLOSED_EPS = 1e-3;
const normalCache = new WeakMap();

export function isClosedPolyline(pts) {
  const count = pts.length;
  if (count < 4) {
    return false;
  }
  const first = pts[0];
  const last = pts[count - 1];
  return Math.abs(first.x - last.x) < CLOSED_EPS && Math.abs(first.z - last.z) < CLOSED_EPS;
}

export function pointNormals(pts) {
  const count = pts.length;
  const nx = new Float64Array(count);
  const nz = new Float64Array(count);
  const miter = new Float64Array(count).fill(1);
  const reach = new Float64Array(count).fill(Infinity);
  const turn = new Float64Array(count);
  const closed = isClosedPolyline(pts);
  for (let k = 0; k < count; k++) {
    let prev = k - 1;
    let next = k + 1 < count ? k + 1 : -1;
    if (closed && k === 0) {
      prev = count - 2;
    }
    if (closed && k === count - 1) {
      next = 1;
    }
    const base = closed && k === count - 1 ? pts[0] : pts[k];
    let ix = 0;
    let iz = 0;
    let il = 0;
    if (prev >= 0) {
      ix = base.x - pts[prev].x;
      iz = base.z - pts[prev].z;
      il = Math.hypot(ix, iz);
      if (il > 1e-9) {
        ix /= il;
        iz /= il;
      } else {
        il = 0;
      }
    }
    let ox = 0;
    let oz = 0;
    let ol = 0;
    if (next >= 0) {
      ox = pts[next].x - base.x;
      oz = pts[next].z - base.z;
      ol = Math.hypot(ox, oz);
      if (ol > 1e-9) {
        ox /= ol;
        oz /= ol;
      } else {
        ol = 0;
      }
    }
    let tx = ix + ox;
    let tz = iz + oz;
    let len = Math.hypot(tx, tz);
    if (len < 1e-6) {
      tx = il > 0 ? ix : ol > 0 ? ox : 1;
      tz = il > 0 ? iz : ol > 0 ? oz : 0;
      len = 1;
    }
    nx[k] = -tz / len;
    nz[k] = tx / len;
    if (il > 0 && ol > 0) {
      const dot = ix * ox + iz * oz;
      const cross = ix * oz - iz * ox;
      if (dot < 1 - 1e-9) {
        miter[k] = 1 / Math.max(MIN_MITER_COS, -nx[k] * iz + nz[k] * ix);
        turn[k] = Math.sign(cross);
        reach[k] = Math.abs(cross) > 1e-12 ? (0.5 * Math.min(il, ol) * (1 + dot)) / Math.abs(cross) : 0;
      }
    }
  }
  return { nx, nz, miter, reach, turn };
}

function cachedNormals(pts) {
  let normals = normalCache.get(pts);
  if (!normals) {
    normals = pointNormals(pts);
    normalCache.set(pts, normals);
  }
  return normals;
}

export function offsetDistance(normals, k, offset) {
  let distance = offset;
  if (normals.miter && offset * normals.turn[k] > 0 && Math.abs(offset) > normals.reach[k]) {
    distance = Math.sign(offset) * normals.reach[k];
  }
  return distance * (normals.miter ? normals.miter[k] : 1);
}

export function offsetPoint(pts, normals, k, offset) {
  const p = pts[k];
  const d = offsetDistance(normals, k, offset);
  return { x: p.x + normals.nx[k] * d, z: p.z + normals.nz[k] * d };
}

function baseHeight(pts, k, x, z, options) {
  if (options.heights) {
    return options.heights[k];
  }
  if (options.drape) {
    return options.drape.height(pts[k].s, x, z);
  }
  return options.surface.height(x, z);
}

function stripVertex(builder, pts, normals, k, offset, options) {
  const p = pts[k];
  const d = offsetDistance(normals, k, offset);
  const x = p.x + normals.nx[k] * d;
  const z = p.z + normals.nz[k] * d;
  const y = baseHeight(pts, k, x, z, options) + (options.lift || 0);
  return builder.vertex(x, y, z, 0, options.facing === -1 ? -1 : 1, 0, p.s / (options.tile || 4), offset / (options.tile || 4));
}

export function emitStrip(bucket, material, pts, offA, offB, options) {
  if (pts.length < 2) {
    return 0;
  }
  const normals = options.normals || cachedNormals(pts);
  let emitted = 0;
  let run = null;
  for (let k = 0; k < pts.length - 1; k++) {
    if (options.filter && !options.filter(k)) {
      run = null;
      continue;
    }
    const p0 = pts[k];
    const p1 = pts[k + 1];
    const builder = bucket.part(material, (p0.x + p1.x) * 0.5, (p0.z + p1.z) * 0.5);
    if (!run || run.builder !== builder) {
      run = {
        builder,
        a: stripVertex(builder, pts, normals, k, offA, options),
        b: stripVertex(builder, pts, normals, k, offB, options)
      };
    }
    const a1 = stripVertex(builder, pts, normals, k + 1, offA, options);
    const b1 = stripVertex(builder, pts, normals, k + 1, offB, options);
    builder.quad(run.a, run.b, b1, a1);
    run.a = a1;
    run.b = b1;
    emitted++;
  }
  return emitted;
}

function faceVertices(builder, pts, normals, k, offset, sideSign, lowAt, highAt) {
  const p = pts[k];
  const d = offsetDistance(normals, k, offset);
  const x = p.x + normals.nx[k] * d;
  const z = p.z + normals.nz[k] * d;
  const nx = sideSign * normals.nx[k];
  const nz = sideSign * normals.nz[k];
  return {
    bottom: builder.vertex(x, lowAt(p, x, z), z, nx, 0, nz, p.s / 4, 0),
    top: builder.vertex(x, highAt(p, x, z), z, nx, 0, nz, p.s / 4, 1)
  };
}

export function emitFace(bucket, material, pts, offset, sideSign, lowAt, highAt, filter) {
  if (pts.length < 2) {
    return 0;
  }
  const normals = cachedNormals(pts);
  let emitted = 0;
  let run = null;
  for (let k = 0; k < pts.length - 1; k++) {
    if (filter && !filter(k)) {
      run = null;
      continue;
    }
    const p0 = pts[k];
    const p1 = pts[k + 1];
    const builder = bucket.part(material, (p0.x + p1.x) * 0.5, (p0.z + p1.z) * 0.5);
    if (!run || run.builder !== builder) {
      run = { builder, last: faceVertices(builder, pts, normals, k, offset, sideSign, lowAt, highAt) };
    }
    const next = faceVertices(builder, pts, normals, k + 1, offset, sideSign, lowAt, highAt);
    builder.quad(run.last.bottom, next.bottom, next.top, run.last.top);
    run.last = next;
    emitted++;
  }
  return emitted;
}

export function emitWall(bucket, material, pts, offset, lowLift, highLift, sideSign, surface, filter, drape) {
  const base = drape ? (p, x, z) => drape.height(p.s, x, z) : (p, x, z) => surface.height(x, z);
  return emitFace(bucket, material, pts, offset, sideSign, (p, x, z) => base(p, x, z) + lowLift, (p, x, z) => base(p, x, z) + highLift, filter);
}

export function emitSkirt(bucket, material, pts, offset, sideSign, drape, lift, minGap, depth, filter) {
  if (pts.length < 2) {
    return 0;
  }
  const normals = cachedNormals(pts);
  const open = new Uint8Array(pts.length);
  let any = false;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    const d = offsetDistance(normals, k, offset);
    const x = p.x + normals.nx[k] * d;
    const z = p.z + normals.nz[k] * d;
    if (drape.height(p.s, x, z) + lift - drape.ground(x, z) > minGap) {
      open[k] = 1;
      any = true;
    }
  }
  if (!any) {
    return 0;
  }
  return emitFace(
    bucket,
    material,
    pts,
    offset,
    sideSign,
    (p, x, z) => Math.min(drape.ground(x, z), drape.height(p.s, x, z)) - depth,
    (p, x, z) => drape.height(p.s, x, z) + lift,
    (k) => (open[k] === 1 || open[k + 1] === 1) && (!filter || filter(k))
  );
}
