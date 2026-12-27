import * as THREE from 'three';
import { assetRoot, cleanGeometry, mergeList } from './net-carmodels.js';

const LAMP_NODES = ['lamp_red', 'lamp_yellow', 'lamp_green', 'ped_red', 'ped_green'];
const LAMP_BITS = [1, 2, 4, 8, 16];
const RADIUS = { low: 320, medium: 480, high: 680 };
const MAX_VISIBLE = 420;
const REBUILD_MOVE = 30;
const KERB_GAP = 1.15;
const LIT_INTENSITY = 4.5;
const PED_INTENSITY = 2.6;

const position = new THREE.Vector3();
const scale = new THREE.Vector3(1, 1, 1);
const quaternion = new THREE.Quaternion();
const euler = new THREE.Euler();
const matrix = new THREE.Matrix4();
const zero = new THREE.Matrix4().makeScale(0, 0, 0);

function sample(world, x, z, hint) {
  if (world.surface && typeof world.surface.heightAt === 'function') {
    const y = world.surface.heightAt(x, z, hint);
    if (y === y) {
      return y;
    }
  }
  if (typeof world.heightAt === 'function') {
    return world.heightAt(x, z);
  }
  return hint;
}

export function placeSignalLights(world, net) {
  const out = [];
  const p = { x: 0, z: 0, heading: 0, y: 0 };
  const add = (lane, side, ctrl, group) => {
    net.pointAt(lane, Math.max(0, lane.stopS - 0.6), p);
    const h = p.heading;
    const rx = Math.cos(h);
    const rz = Math.sin(h);
    const reach = lane.width * 0.5 + KERB_GAP;
    const x = p.x + rx * reach * side;
    const z = p.z + rz * reach * side;
    out.push({ x, z, y: sample(world, x, z, p.y + 0.15), heading: h, ctrl, group, laneId: lane.id });
  };
  for (const ctrl of net.signals) {
    for (const ap of ctrl.approaches) {
      const ids = ap.laneIds;
      if (!ids || ids.length === 0) {
        continue;
      }
      const right = net.lanes[ids[0]];
      add(right, 1, ctrl.id, ap.group);
      const left = net.lanes[ids[ids.length - 1]];
      if (ids.length >= 3 && right.oneway) {
        add(left, -1, ctrl.id, ap.group);
      }
    }
  }
  return out;
}

function pictogram(walk) {
  if (typeof document === 'undefined') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const g = canvas.getContext('2d');
  if (!g) {
    return null;
  }
  g.fillStyle = '#000';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#fff';
  g.strokeStyle = '#fff';
  g.lineCap = 'round';
  g.lineWidth = 7;
  g.beginPath();
  g.arc(32, 12, 6, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  if (walk) {
    g.moveTo(32, 22);
    g.lineTo(30, 40);
    g.moveTo(30, 40);
    g.lineTo(20, 56);
    g.moveTo(30, 40);
    g.lineTo(42, 56);
    g.moveTo(31, 26);
    g.lineTo(20, 36);
    g.moveTo(31, 26);
    g.lineTo(44, 34);
  } else {
    g.moveTo(32, 22);
    g.lineTo(32, 42);
    g.moveTo(32, 42);
    g.lineTo(26, 58);
    g.moveTo(32, 42);
    g.lineTo(38, 58);
    g.moveTo(32, 26);
    g.lineTo(23, 40);
    g.moveTo(32, 26);
    g.lineTo(41, 40);
  }
  g.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function proceduralLight() {
  const root = new THREE.Group();
  const mat = (name, color, extra = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.2, ...extra });
    m.name = name;
    return m;
  };
  const body = new THREE.Group();
  body.name = 'signal_body';
  root.add(body);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 3.45, 10), mat('Pole', 0x4a4d50, { metalness: 0.6 }));
  pole.position.set(0, 1.725, 0);
  body.add(pole);
  const housing = new THREE.Mesh(new THREE.BoxGeometry(0.34, 1.0, 0.24), mat('Housing', 0x16181a));
  housing.position.set(0, 2.82, -0.17);
  body.add(housing);
  const lens = new THREE.SphereGeometry(0.1, 12, 8);
  const lamps = [['lamp_red', 0xff2a1a, 3.12], ['lamp_yellow', 0xffb020, 2.82], ['lamp_green', 0x20ff70, 2.52]];
  for (const [name, color, y] of lamps) {
    const m = new THREE.Mesh(lens, mat(name, color, { emissive: color, emissiveIntensity: 1 }));
    m.name = name;
    m.position.set(0, y, -0.31);
    root.add(m);
  }
  const ped = new THREE.Group();
  ped.name = 'ped_body';
  root.add(ped);
  const pedBox = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.5, 0.24), mat('Housing', 0x16181a));
  pedBox.position.set(0.16, 2.02, 0);
  ped.add(pedBox);
  const quad = new THREE.PlaneGeometry(0.2, 0.2).rotateY(Math.PI / 2);
  for (const [name, color, y] of [['ped_red', 0xff3020, 2.145], ['ped_green', 0x30ff80, 1.895]]) {
    const m = new THREE.Mesh(quad, mat(name, color, { emissive: color, emissiveIntensity: 1 }));
    m.name = name;
    m.position.set(0.281, y, 0);
    root.add(m);
  }
  return root;
}

function extractLight(root, world) {
  root.updateMatrixWorld(true);
  const inverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const rel = new THREE.Matrix4();
  const statics = new Map();
  const lamps = new Map();
  root.traverse((object) => {
    if (!object.isMesh || !object.geometry) {
      return;
    }
    rel.multiplyMatrices(inverse, object.matrixWorld);
    let lampName = null;
    for (let o = object; o && o !== root; o = o.parent) {
      if (LAMP_NODES.includes(o.name)) {
        lampName = o.name;
        break;
      }
    }
    if (lampName) {
      const g = cleanGeometry(object.geometry, rel, lampName.startsWith('ped'));
      if (!g) {
        return;
      }
      let entry = lamps.get(lampName);
      if (!entry) {
        entry = { list: [], material: object.material };
        lamps.set(lampName, entry);
      }
      entry.list.push(g);
      return;
    }
    const g = cleanGeometry(object.geometry, rel, false);
    if (!g) {
      return;
    }
    const key = object.material.name || 'static';
    let entry = statics.get(key);
    if (!entry) {
      entry = { list: [], material: object.material };
      statics.set(key, entry);
    }
    entry.list.push(g);
  });
  const apply = (m) => {
    if (world.atmosphere && typeof world.atmosphere.applyTo === 'function') {
      world.atmosphere.applyTo(m);
    }
    return m;
  };
  const out = { statics: [], lamps: [] };
  for (const [, entry] of statics) {
    out.statics.push({ geometry: mergeList(entry.list), material: apply(entry.material.clone()) });
  }
  LAMP_NODES.forEach((name, k) => {
    const entry = lamps.get(name);
    if (!entry) {
      out.lamps.push(null);
      return;
    }
    const geometry = mergeList(entry.list);
    const ped = name.startsWith('ped');
    const lit = apply(entry.material.clone());
    const unlit = apply(entry.material.clone());
    lit.emissiveIntensity = ped ? PED_INTENSITY : LIT_INTENSITY;
    unlit.emissiveIntensity = 0;
    if (unlit.color) {
      unlit.color.multiplyScalar(ped ? 0.15 : 0.3);
    }
    if (ped) {
      const tex = pictogram(name === 'ped_green');
      if (tex) {
        lit.map = tex;
        lit.emissiveMap = tex;
        unlit.map = tex;
        lit.needsUpdate = true;
        unlit.needsUpdate = true;
      }
    }
    out.lamps.push({ geometry, lit, unlit, bit: LAMP_BITS[k] });
  });
  return out;
}

export function createSignalLights(world, net, parent, quality) {
  const placements = placeSignalLights(world, net);
  const count = placements.length;
  const px = new Float32Array(count);
  const pz = new Float32Array(count);
  const matrices = new Float32Array(count * 16);
  const ctrlOf = new Int32Array(count);
  const groupOf = new Uint8Array(count);
  placements.forEach((pl, i) => {
    px[i] = pl.x;
    pz[i] = pl.z;
    ctrlOf[i] = pl.ctrl;
    groupOf[i] = pl.group;
    position.set(pl.x, pl.y, pl.z);
    euler.set(0, Math.PI - pl.heading, 0);
    quaternion.setFromEuler(euler);
    matrix.compose(position, quaternion, scale);
    matrix.toArray(matrices, i * 16);
  });
  let root = assetRoot(world.assets && world.assets.traffic_light);
  const procedural = !root;
  if (!root) {
    root = proceduralLight();
  }
  const parts = extractLight(root, world);
  const group = new THREE.Group();
  group.name = 'traffic-lights';
  parent.add(group);
  const cap = Math.min(MAX_VISIBLE, Math.max(1, count));
  const shared = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16);
  shared.setUsage(THREE.DynamicDrawUsage);
  const meshes = [];
  const castShadow = quality !== 'low';
  for (const part of parts.statics) {
    const mesh = new THREE.InstancedMesh(part.geometry, part.material, cap);
    mesh.instanceMatrix = shared;
    mesh.frustumCulled = false;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.count = 0;
    group.add(mesh);
    meshes.push(mesh);
  }
  const lampMeshes = [];
  for (const lamp of parts.lamps) {
    if (!lamp) {
      lampMeshes.push(null);
      continue;
    }
    const lit = new THREE.InstancedMesh(lamp.geometry, lamp.lit, cap);
    const unlit = new THREE.InstancedMesh(lamp.geometry, lamp.unlit, cap);
    for (const m of [lit, unlit]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      group.add(m);
    }
    lampMeshes.push({ lit, unlit, bit: lamp.bit });
  }
  const radius = RADIUS[quality] || RADIUS.medium;
  const visible = new Int32Array(cap);
  const lastCode = new Int32Array(cap).fill(-1);
  const order = [];
  let visibleCount = 0;
  let refX = Infinity;
  let refZ = Infinity;
  const ctrlFrame = new Int32Array(Math.max(1, net.signals.length)).fill(-1);
  const ctrlCode = new Int32Array(Math.max(1, net.signals.length) * 2);
  let frame = 0;

  function rebuild(x, z) {
    refX = x;
    refZ = z;
    order.length = 0;
    const r2 = radius * radius;
    for (let i = 0; i < count; i++) {
      const dx = px[i] - x;
      const dz = pz[i] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= r2) {
        order.push(i);
      }
    }
    if (order.length > cap) {
      order.sort((a, b) => (px[a] - x) ** 2 + (pz[a] - z) ** 2 - ((px[b] - x) ** 2 + (pz[b] - z) ** 2));
    }
    visibleCount = Math.min(cap, order.length);
    const arr = shared.array;
    for (let k = 0; k < visibleCount; k++) {
      const i = order[k];
      visible[k] = i;
      for (let q = 0; q < 16; q++) {
        arr[k * 16 + q] = matrices[i * 16 + q];
      }
      lastCode[k] = -1;
    }
    shared.needsUpdate = true;
    for (const m of meshes) {
      m.count = visibleCount;
    }
    for (const lm of lampMeshes) {
      if (lm) {
        lm.lit.count = visibleCount;
        lm.unlit.count = visibleCount;
      }
    }
  }

  function codeFor(ctrl, g) {
    if (ctrlFrame[ctrl] !== frame) {
      ctrlFrame[ctrl] = frame;
      ctrlCode[ctrl * 2] = net.lampState(ctrl, 0) | (net.pedLamp(ctrl, 0) ? 16 : 8);
      ctrlCode[ctrl * 2 + 1] = net.lampState(ctrl, 1) | (net.pedLamp(ctrl, 1) ? 16 : 8);
    }
    return ctrlCode[ctrl * 2 + g];
  }

  function update(x, z, force) {
    frame++;
    if (force || (x - refX) * (x - refX) + (z - refZ) * (z - refZ) > REBUILD_MOVE * REBUILD_MOVE) {
      rebuild(x, z);
    }
    let changed = false;
    for (let k = 0; k < visibleCount; k++) {
      const i = visible[k];
      const code = codeFor(ctrlOf[i], groupOf[i]);
      if (code === lastCode[k]) {
        continue;
      }
      lastCode[k] = code;
      changed = true;
      for (const lm of lampMeshes) {
        if (!lm) {
          continue;
        }
        const on = (code & lm.bit) !== 0;
        const litArr = lm.lit.instanceMatrix.array;
        const unlitArr = lm.unlit.instanceMatrix.array;
        for (let q = 0; q < 16; q++) {
          const v = matrices[i * 16 + q];
          const z0 = zero.elements[q];
          litArr[k * 16 + q] = on ? v : z0;
          unlitArr[k * 16 + q] = on ? z0 : v;
        }
      }
    }
    if (changed) {
      for (const lm of lampMeshes) {
        if (lm) {
          lm.lit.instanceMatrix.needsUpdate = true;
          lm.unlit.instanceMatrix.needsUpdate = true;
        }
      }
    }
  }

  function dispose() {
    parent.remove(group);
    for (const part of parts.statics) {
      part.geometry.dispose();
      part.material.dispose();
    }
    for (const lamp of parts.lamps) {
      if (lamp) {
        lamp.geometry.dispose();
        if (lamp.lit.map) {
          lamp.lit.map.dispose();
        }
        lamp.lit.dispose();
        lamp.unlit.dispose();
      }
    }
    for (const m of [...meshes, ...lampMeshes.flatMap((lm) => (lm ? [lm.lit, lm.unlit] : []))]) {
      m.dispose();
    }
  }

  return {
    count,
    placements,
    procedural,
    group,
    get visible() {
      return visibleCount;
    },
    update,
    dispose
  };
}
