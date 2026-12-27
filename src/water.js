import { triangulatePolygon } from './polygon.js';
import { pointNormals, offsetPoint } from './strips.js';

export function addWaterways(terrain, bucket) {
  let ways = 0;
  for (const way of terrain.waterways) {
    const pts = way.pts;
    const half = way.width * 0.5;
    const count = emitWaterStrip(bucket, pts, -half, half);
    ways += count > 0 ? 1 : 0;
  }
  return ways;
}

function emitWaterStrip(bucket, pts, offA, offB) {
  if (pts.length < 2) {
    return 0;
  }
  const normals = pointNormals(pts);
  let emitted = 0;
  let run = null;
  const vertexAt = (builder, k, offset, u) => {
    const p = pts[k];
    const q = offsetPoint(pts, normals, k, offset);
    return builder.vertex(q.x, p.level, q.z, 0, 1, 0, u, p.s || 0);
  };
  for (let k = 0; k < pts.length - 1; k++) {
    const p0 = pts[k];
    const p1 = pts[k + 1];
    if (Math.hypot(p1.x - p0.x, p1.z - p0.z) < 1e-6) {
      continue;
    }
    const builder = bucket.part('water', (p0.x + p1.x) * 0.5, (p0.z + p1.z) * 0.5);
    if (!run || run.builder !== builder) {
      run = { builder, a: vertexAt(builder, k, offA, 0), b: vertexAt(builder, k, offB, 1) };
    }
    const a1 = vertexAt(builder, k + 1, offA, 0);
    const b1 = vertexAt(builder, k + 1, offB, 1);
    builder.quad(run.a, run.b, b1, a1);
    run.a = a1;
    run.b = b1;
    emitted++;
  }
  return emitted;
}

export function addWaterAreas(terrain, bucket) {
  let areas = 0;
  for (const area of terrain.waterAreas) {
    const tri = triangulatePolygon(area.outer, area.holes);
    const cx = area.bounds.minX * 0.5 + area.bounds.maxX * 0.5;
    const cz = area.bounds.minZ * 0.5 + area.bounds.maxZ * 0.5;
    const builder = bucket.part('water', cx, cz);
    const ids = tri.points.map((p) => builder.vertex(p.x, area.level, p.z, 0, 1, 0, 0, 0));
    for (let f = 0; f + 2 < tri.faces.length; f += 3) {
      builder.orientedTriangle(ids[tri.faces[f]], ids[tri.faces[f + 1]], ids[tri.faces[f + 2]]);
    }
    areas++;
  }
  return areas;
}
