import { BufferAttribute, BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, Mesh } from 'three';

const INITIAL_VERTICES = 256;
const CELL_BIAS = 32768;
const CELL_SPAN = 65536;

export class PartBuilder {
  constructor(layout) {
    this.hasUv1 = layout.uv1 === true;
    this.hasColor = layout.color === true;
    this.stride = 8 + (this.hasUv1 ? 2 : 0) + (this.hasColor ? 3 : 0);
    const capacity = Math.max(16, Math.ceil(layout.capacity || INITIAL_VERTICES));
    this.data = new Float32Array(this.stride * capacity);
    this.vertexCount = 0;
    this.indices = new Uint32Array(6 * capacity);
    this.indexCount = 0;
  }

  reserveVertex() {
    const need = (this.vertexCount + 1) * this.stride;
    if (need > this.data.length) {
      const next = new Float32Array(Math.max(need, this.data.length * 2));
      next.set(this.data.subarray(0, this.vertexCount * this.stride));
      this.data = next;
    }
  }

  reserveIndex() {
    if (this.indexCount + 3 > this.indices.length) {
      const next = new Uint32Array(this.indices.length * 2);
      next.set(this.indices.subarray(0, this.indexCount));
      this.indices = next;
    }
  }

  vertex(x, y, z, nx, ny, nz, u, v, u1 = 0, v1 = 0, r = 1, g = 1, b = 1) {
    this.reserveVertex();
    const d = this.data;
    let o = this.vertexCount * this.stride;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    d[o + 3] = nx;
    d[o + 4] = ny;
    d[o + 5] = nz;
    d[o + 6] = u;
    d[o + 7] = v;
    o += 8;
    if (this.hasUv1) {
      d[o] = u1;
      d[o + 1] = v1;
      o += 2;
    }
    if (this.hasColor) {
      d[o] = r;
      d[o + 1] = g;
      d[o + 2] = b;
    }
    return this.vertexCount++;
  }

  pushIndex(a, b, c) {
    this.reserveIndex();
    this.indices[this.indexCount++] = a;
    this.indices[this.indexCount++] = b;
    this.indices[this.indexCount++] = c;
  }

  orientedTriangle(a, b, c) {
    const d = this.data;
    const s = this.stride;
    const ia = a * s;
    const ib = b * s;
    const ic = c * s;
    const ux = d[ib] - d[ia];
    const uy = d[ib + 1] - d[ia + 1];
    const uz = d[ib + 2] - d[ia + 2];
    const vx = d[ic] - d[ia];
    const vy = d[ic + 1] - d[ia + 1];
    const vz = d[ic + 2] - d[ia + 2];
    const fx = uy * vz - uz * vy;
    const fy = uz * vx - ux * vz;
    const fz = ux * vy - uy * vx;
    const nx = d[ia + 3] + d[ib + 3] + d[ic + 3];
    const ny = d[ia + 4] + d[ib + 4] + d[ic + 4];
    const nz = d[ia + 5] + d[ib + 5] + d[ic + 5];
    const facing = fx * nx + fy * ny + fz * nz;
    if (facing < 0) {
      this.pushIndex(a, c, b);
    } else {
      this.pushIndex(a, b, c);
    }
  }

  quad(a, b, c, d) {
    this.orientedTriangle(a, b, c);
    this.orientedTriangle(a, c, d);
  }

  isEmpty() {
    return this.indexCount === 0;
  }

  toGeometry() {
    const geometry = new BufferGeometry();
    const buffer = new InterleavedBuffer(this.data.slice(0, this.vertexCount * this.stride), this.stride);
    geometry.setAttribute('position', new InterleavedBufferAttribute(buffer, 3, 0));
    geometry.setAttribute('normal', new InterleavedBufferAttribute(buffer, 3, 3));
    geometry.setAttribute('uv', new InterleavedBufferAttribute(buffer, 2, 6));
    let offset = 8;
    if (this.hasUv1) {
      geometry.setAttribute('uv1', new InterleavedBufferAttribute(buffer, 2, offset));
      offset += 2;
    }
    if (this.hasColor) {
      geometry.setAttribute('color', new InterleavedBufferAttribute(buffer, 3, offset));
    }
    const used = this.indices.subarray(0, this.indexCount);
    const index = this.vertexCount <= 65536 ? Uint16Array.from(used) : used.slice();
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}

export class GeometryBucket {
  constructor(options) {
    this.chunkSize = options.chunkSize;
    this.originX = options.originX;
    this.originZ = options.originZ;
    this.layouts = options.layouts;
    this.parts = new Map();
    this.byMaterial = new Map();
  }

  chunkIndex(x, z) {
    return {
      cx: Math.floor((x - this.originX) / this.chunkSize),
      cz: Math.floor((z - this.originZ) / this.chunkSize)
    };
  }

  part(material, x, z) {
    const { cx, cz } = this.chunkIndex(x, z);
    return this.partFor(material, cx, cz);
  }

  partFor(material, cx, cz) {
    let cells = this.byMaterial.get(material);
    if (!cells) {
      cells = new Map();
      this.byMaterial.set(material, cells);
    }
    const key = (cx + CELL_BIAS) * CELL_SPAN + (cz + CELL_BIAS);
    let entry = cells.get(key);
    if (!entry) {
      entry = { material, cx, cz, builder: new PartBuilder(this.layouts[material] || {}) };
      cells.set(key, entry);
      this.parts.set(`${material}|${cx}|${cz}`, entry);
    }
    return entry.builder;
  }

  flush(registry, layer, materials) {
    let meshes = 0;
    let triangles = 0;
    for (const entry of this.parts.values()) {
      const builder = entry.builder;
      entry.builder = null;
      if (builder.isEmpty()) {
        continue;
      }
      const triangleCount = builder.indexCount / 3;
      const mesh = new Mesh(builder.toGeometry(), materials[entry.material]);
      const flags = materials[entry.material].userData;
      mesh.castShadow = flags.castShadow === true;
      mesh.receiveShadow = flags.receiveShadow !== false;
      mesh.name = entry.material;
      registry.add(layer, entry.cx, entry.cz, mesh);
      meshes++;
      triangles += triangleCount;
    }
    this.parts.clear();
    this.byMaterial.clear();
    return { meshes, triangles };
  }
}

export function makeMesh(builder, material) {
  const mesh = new Mesh(builder.toGeometry(), material);
  mesh.castShadow = material.userData.castShadow === true;
  mesh.receiveShadow = material.userData.receiveShadow !== false;
  return mesh;
}
