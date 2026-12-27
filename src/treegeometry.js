import { BufferAttribute, BufferGeometry, CylinderGeometry, IcosahedronGeometry, Vector3 } from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { hashUnit } from './rng.js';

const BARK = [0.105, 0.07, 0.048];
const LEAF_INNER = [0.052, 0.056, 0.024];
const LEAF_LOW = [0.09, 0.094, 0.036];
const LEAF_HIGH = [0.17, 0.172, 0.064];
const CENTER = new Vector3(0, 0.93, 0);
const RADIUS = new Vector3(0.48, 0.42, 0.48);
const CARD_COUNT = 13;
const CARD_SIZE = 0.44;
const BARK_UV = [0.955, 0.955];
const MASS_UV = { u0: 0.52, v0: 0.52, span: 0.36 };
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const scratch = { n: new Vector3(), t1: new Vector3(), t2: new Vector3(), up: new Vector3(0, 1, 0), p: new Vector3(), q: new Vector3() };

function solidUv(geometry, uv) {
  const count = geometry.attributes.position.count;
  const data = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    data[i * 2] = uv[0];
    data[i * 2 + 1] = uv[1];
  }
  geometry.setAttribute('uv', new BufferAttribute(data, 2));
  return geometry;
}

function paintSolid(geometry, rgb) {
  const count = geometry.attributes.position.count;
  const data = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    data.set(rgb, i * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(data, 3));
  return geometry;
}

function shadeAt(y, jitter) {
  const t = Math.min(1, Math.max(0, (y - (CENTER.y - RADIUS.y)) / (2 * RADIUS.y)));
  const s = t * t * (3 - 2 * t);
  return [0, 1, 2].map((c) => (LEAF_LOW[c] + (LEAF_HIGH[c] - LEAF_LOW[c]) * s) * jitter);
}

function trunk(segments) {
  const geometry = new CylinderGeometry(0.018, 0.034, 0.66, segments, 1, true).toNonIndexed();
  geometry.translate(0, 0.33, 0);
  return paintSolid(solidUv(geometry, BARK_UV), BARK);
}

function branch(angle, tilt, length) {
  const geometry = new CylinderGeometry(0.006, 0.013, length, 4, 1, true).toNonIndexed();
  geometry.translate(0, length / 2, 0);
  geometry.rotateZ(-tilt);
  geometry.rotateY(angle);
  geometry.translate(0, 0.5, 0);
  return paintSolid(solidUv(geometry, BARK_UV), BARK);
}

function hull(detail, scale, inner, seed) {
  const raw = new IcosahedronGeometry(1, detail);
  raw.deleteAttribute('normal');
  raw.deleteAttribute('uv');
  const geometry = mergeVertices(raw);
  raw.dispose();
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const k = 1 + 0.2 * (hashUnit(Math.round(x * 97 + 400), Math.round(y * 89 + z * 61 + 400), seed) - 0.5);
    position.setXYZ(i, CENTER.x + x * RADIUS.x * scale * k, CENTER.y + y * RADIUS.y * scale * k, CENTER.z + z * RADIUS.z * scale * k);
  }
  geometry.computeVertexNormals();
  const flat = geometry.toNonIndexed();
  geometry.dispose();
  const p = flat.attributes.position;
  const uv = new Float32Array(p.count * 2);
  const colors = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const dx = (p.getX(i) - CENTER.x) / RADIUS.x;
    const dy = (p.getY(i) - CENTER.y) / RADIUS.y;
    const dz = (p.getZ(i) - CENTER.z) / RADIUS.z;
    const a = Math.atan2(dz, dx) / (Math.PI * 2) + 0.5;
    const b = Math.acos(Math.max(-1, Math.min(1, dy / Math.hypot(dx, dy, dz)))) / Math.PI;
    uv[i * 2] = MASS_UV.u0 + MASS_UV.span * a;
    uv[i * 2 + 1] = MASS_UV.v0 + MASS_UV.span * b;
    const jitter = 0.9 + 0.2 * hashUnit(i, 11, seed);
    const c = shadeAt(p.getY(i), jitter);
    for (let k = 0; k < 3; k++) {
      colors[i * 3 + k] = inner ? LEAF_INNER[k] + (c[k] - LEAF_INNER[k]) * 0.35 : c[k];
    }
  }
  flat.setAttribute('uv', new BufferAttribute(uv, 2));
  flat.setAttribute('color', new BufferAttribute(colors, 3));
  return flat;
}

function pushVertex(out, pos, normal, u, v, color) {
  out.position.push(pos.x, pos.y, pos.z);
  out.normal.push(normal.x, normal.y, normal.z);
  out.uv.push(u, v);
  out.color.push(color[0], color[1], color[2]);
}

function bentNormal(pos, cardNormal, out) {
  out.set((pos.x - CENTER.x) / (RADIUS.x * RADIUS.x), (pos.y - CENTER.y) / (RADIUS.y * RADIUS.y), (pos.z - CENTER.z) / (RADIUS.z * RADIUS.z)).normalize();
  return out.lerp(cardNormal, 0.25).normalize();
}

function quad(out, center, axisA, axisB, half, cell, color) {
  const n = scratch.q.crossVectors(axisA, axisB).normalize();
  const cu = (cell % 2) * 0.5;
  const cv = Math.floor(cell / 2) * 0.5;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  const normal = new Vector3();
  for (const [a, b] of corners) {
    const pos = scratch.p.copy(center).addScaledVector(axisA, a * half).addScaledVector(axisB, b * half);
    bentNormal(pos, n, normal);
    const shade = shadeAt(pos.y, 1).map((v, k) => v / Math.max(LEAF_HIGH[k], 1e-4));
    const tint = color.map((v, k) => v * (0.75 + 0.25 * shade[k]));
    pushVertex(out, pos, normal, cu + 0.5 * (0.02 + 0.96 * (a * 0.5 + 0.5)), cv + 0.5 * (0.02 + 0.96 * (b * 0.5 + 0.5)), tint);
  }
}

function leafCards() {
  const out = { position: [], normal: [], uv: [], color: [] };
  const { n, t1, t2, up } = scratch;
  for (let i = 0; i < CARD_COUNT; i++) {
    const y = 0.92 - 1.62 * (i + 0.5) / CARD_COUNT;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * GOLDEN + 0.4;
    n.set(Math.cos(phi) * r, y, Math.sin(phi) * r).normalize();
    const center = new Vector3(CENTER.x + n.x * RADIUS.x * 0.84, CENTER.y + n.y * RADIUS.y * 0.84, CENTER.z + n.z * RADIUS.z * 0.84);
    t1.crossVectors(Math.abs(n.y) > 0.9 ? new Vector3(1, 0, 0) : up, n).normalize();
    t2.crossVectors(n, t1).normalize();
    const spin = hashUnit(i, 3, 41) * Math.PI;
    const a = t1.clone().multiplyScalar(Math.cos(spin)).addScaledVector(t2, Math.sin(spin));
    const b = t1.clone().multiplyScalar(-Math.sin(spin)).addScaledVector(t2, Math.cos(spin));
    const half = CARD_SIZE * (0.42 + 0.16 * hashUnit(i, 5, 41));
    const jitter = 0.88 + 0.24 * hashUnit(i, 7, 41);
    const color = shadeAt(center.y, jitter);
    quad(out, center, a, b, half, i % 3, color);
    quad(out, center, n.clone(), b, half * 0.9, (i + 1) % 3, color.map((v) => v * 0.92));
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(out.position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(out.normal), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(out.uv), 2));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(out.color), 3));
  return geometry;
}

export function buildTreeGeometry() {
  const parts = [
    trunk(5),
    branch(0.3, 0.75, 0.34),
    branch(2.4, 0.65, 0.3),
    branch(4.4, 0.8, 0.32),
    hull(1, 0.8, true, 3),
    leafCards()
  ];
  const merged = mergeGeometries(parts);
  parts.forEach((part) => part.dispose());
  merged.computeBoundingSphere();
  return merged;
}

export function buildFarTreeGeometry() {
  const parts = [trunk(4), hull(1, 1, false, 5)];
  const merged = mergeGeometries(parts);
  parts.forEach((part) => part.dispose());
  merged.computeBoundingSphere();
  return merged;
}
