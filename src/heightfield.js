function uniformStep(axis) {
  if (axis.length < 2) {
    return 0;
  }
  const step = axis[1] - axis[0];
  if (!(step > 0)) {
    return 0;
  }
  const tolerance = step * 1e-9;
  for (let i = 2; i < axis.length; i++) {
    if (Math.abs(axis[i] - axis[i - 1] - step) > tolerance) {
      return 0;
    }
  }
  return step;
}

function cellIndex(axis, step, count, v) {
  if (step > 0) {
    return Math.min(count - 2, Math.max(0, Math.floor((v - axis[0]) / step)));
  }
  return bracket(axis, v);
}

export class HeightField {
  constructor(xs, zs, values) {
    this.xs = xs;
    this.zs = zs;
    this.values = values;
    this.nx = xs.length;
    this.nz = zs.length;
    this.minX = xs[0];
    this.maxX = xs[this.nx - 1];
    this.minZ = zs[0];
    this.maxZ = zs[this.nz - 1];
    this.cellX = uniformStep(xs);
    this.cellZ = uniformStep(zs);
  }

  node(i, j) {
    return this.values[j * this.nx + i];
  }

  contains(x, z) {
    return x >= this.minX && x <= this.maxX && z >= this.minZ && z <= this.maxZ;
  }

  height(x, z) {
    const px = Math.min(this.maxX, Math.max(this.minX, x));
    const pz = Math.min(this.maxZ, Math.max(this.minZ, z));
    const i = cellIndex(this.xs, this.cellX, this.nx, px);
    const j = cellIndex(this.zs, this.cellZ, this.nz, pz);
    const x0 = this.xs[i];
    const z0 = this.zs[j];
    const a = (px - x0) / (this.xs[i + 1] - x0);
    const b = (pz - z0) / (this.zs[j + 1] - z0);
    const h00 = this.node(i, j);
    const h10 = this.node(i + 1, j);
    const h01 = this.node(i, j + 1);
    const h11 = this.node(i + 1, j + 1);
    if (b <= a) {
      return h00 + a * (h10 - h00) + b * (h11 - h10);
    }
    return h00 + b * (h01 - h00) + a * (h11 - h01);
  }

  normalAt(i, j) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(this.nx - 1, i + 1);
    const j0 = Math.max(0, j - 1);
    const j1 = Math.min(this.nz - 1, j + 1);
    const dhdx = (this.node(i1, j) - this.node(i0, j)) / (this.xs[i1] - this.xs[i0]);
    const dhdz = (this.node(i, j1) - this.node(i, j0)) / (this.zs[j1] - this.zs[j0]);
    const len = Math.hypot(dhdx, 1, dhdz);
    return { x: -dhdx / len, y: 1 / len, z: -dhdz / len };
  }
}

export function bracket(arr, v) {
  let lo = 0;
  let hi = arr.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= v) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

export function bilinearUniform(raw, x, z) {
  const fx = (x - raw.minX) / raw.cell;
  const fz = (z - raw.minZ) / raw.cell;
  const i = Math.min(raw.cols - 2, Math.max(0, Math.floor(fx)));
  const j = Math.min(raw.rows - 2, Math.max(0, Math.floor(fz)));
  const a = Math.min(1, Math.max(0, fx - i));
  const b = Math.min(1, Math.max(0, fz - j));
  const v = raw.values;
  const c = raw.cols;
  const h00 = v[j * c + i];
  const h10 = v[j * c + i + 1];
  const h01 = v[(j + 1) * c + i];
  const h11 = v[(j + 1) * c + i + 1];
  return (h00 * (1 - a) + h10 * a) * (1 - b) + (h01 * (1 - a) + h11 * a) * b;
}
