import * as THREE from 'three';

const MODES = ['cab', 'chase', 'top'];
const LOOK_SENSITIVITY = 0.0022;
const ORBIT_SENSITIVITY = 0.004;
const MAX_YAW = 2.6;
const MAX_PITCH = 1.0;
const CAB_NEAR = 0.08;
const CAB_FOV = 68;
const CAB_SHIFT_X = 0.1;
const CAB_SHIFT_Z = 0;
const TOP_FOV = 50;
const CHASE_DISTANCE = 17;
const CHASE_HEIGHT = 5.2;
const CHASE_STIFFNESS = 28;
const CLEARANCE = 1.4;
const ORBIT_RETURN_DELAY = 3;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function createCameras(world, bus, options = {}) {
  const camera = world.camera;
  const dom = world.renderer && world.renderer.domElement ? world.renderer.domElement : null;
  const doc = typeof document !== 'undefined' ? document : null;
  const original = { near: camera.near, fov: camera.fov };
  const look = { yaw: 0, pitch: -0.06, orbitYaw: 0, orbitPitch: 0, distance: CHASE_DISTANCE, topHeight: 70, idle: 0 };
  const head = { x: 0, z: 0, vx: 0, vz: 0 };
  const chasePos = new THREE.Vector3();
  const chaseVel = new THREE.Vector3();
  const target = new THREE.Vector3();
  const focus = new THREE.Vector3();
  const eye = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const lookQ = new THREE.Quaternion();
  const eyeQ = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const lookMatrix = new THREE.Matrix4();
  const up = new THREE.Vector3(0, 1, 0);
  let index = Math.max(0, MODES.indexOf(options.mode || 'chase'));
  let lockRefusedAt = -Infinity;
  let dragging = false;
  let pendingX = 0;
  let pendingY = 0;
  let snapChase = true;
  let disposed = false;

  const api = {
    mode: MODES[index],
    next,
    setMode,
    update,
    resetLook,
    dispose,
    get pointerLocked() {
      return !!(doc && dom && doc.pointerLockElement === dom);
    }
  };

  function groundAt(x, z, hint) {
    if (world.surface && typeof world.surface.heightAt === 'function') {
      const y = world.surface.heightAt(x, z, hint);
      if (y === y) {
        return y;
      }
    }
    if (typeof world.heightAt === 'function') {
      const y = world.heightAt(x, z);
      if (y === y) {
        return y;
      }
    }
    return hint === hint && typeof hint === 'number' ? hint : 0;
  }

  function applyLens() {
    const mode = MODES[index];
    const near = mode === 'cab' ? CAB_NEAR : original.near;
    const fov = mode === 'cab' ? CAB_FOV : mode === 'top' ? TOP_FOV : original.fov;
    if (camera.near !== near || camera.fov !== fov) {
      camera.near = near;
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }

  function setMode(mode) {
    const i = MODES.indexOf(mode);
    if (i < 0) {
      return api.mode;
    }
    index = i;
    api.mode = MODES[index];
    snapChase = true;
    if (api.mode !== 'cab' && api.pointerLocked && doc.exitPointerLock) {
      doc.exitPointerLock();
    }
    applyLens();
    return api.mode;
  }

  function next() {
    return setMode(MODES[(index + 1) % MODES.length]);
  }

  function resetLook() {
    look.yaw = 0;
    look.pitch = -0.06;
    look.orbitYaw = 0;
    look.orbitPitch = 0;
  }

  function addLook(dx, dy) {
    if (!dx && !dy) {
      return;
    }
    if (api.mode === 'cab') {
      look.yaw = clamp(look.yaw - dx * LOOK_SENSITIVITY, -MAX_YAW, MAX_YAW);
      look.pitch = clamp(look.pitch - dy * LOOK_SENSITIVITY, -MAX_PITCH, MAX_PITCH);
    } else {
      look.orbitYaw -= dx * ORBIT_SENSITIVITY;
      look.orbitPitch = clamp(look.orbitPitch - dy * ORBIT_SENSITIVITY, -0.25, 0.9);
      look.idle = 0;
    }
  }

  function requestLock() {
    if (!dom || !doc || performance.now() - lockRefusedAt < 1000 || typeof dom.requestPointerLock !== 'function' || api.pointerLocked) {
      return;
    }
    try {
      const result = dom.requestPointerLock();
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          lockRefusedAt = performance.now();
        });
      }
    } catch (error) {
      lockRefusedAt = performance.now();
    }
  }

  function onClick() {
    if (api.mode === 'cab') {
      requestLock();
    }
  }

  function onLockError() {
    lockRefusedAt = performance.now();
  }

  function onPointerDown(event) {
    if (event.button === 0 || event.button === 2) {
      dragging = true;
    }
  }

  function onPointerUp() {
    dragging = false;
  }

  function onPointerMove(event) {
    if (api.pointerLocked || dragging) {
      pendingX += event.movementX || 0;
      pendingY += event.movementY || 0;
    }
  }

  function onWheel(event) {
    if (api.mode === 'chase') {
      look.distance = clamp(look.distance * (event.deltaY > 0 ? 1.1 : 0.9), 7, 60);
    } else if (api.mode === 'top') {
      look.topHeight = clamp(look.topHeight * (event.deltaY > 0 ? 1.12 : 0.89), 20, 400);
    }
  }

  function onDoubleClick() {
    resetLook();
  }

  function onContextMenu(event) {
    event.preventDefault();
  }

  if (dom) {
    dom.addEventListener('click', onClick);
    dom.addEventListener('dblclick', onDoubleClick);
    dom.addEventListener('contextmenu', onContextMenu);
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('wheel', onWheel, { passive: true });
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('pointermove', onPointerMove);
  }
  if (doc) {
    doc.addEventListener('pointerlockerror', onLockError);
  }

  const pose = { h: 0, sin: 0, cos: 1, x: 0, y: 0, z: 0 };

  function busPose() {
    const o = bus.object3d;
    const h = -o.rotation.y;
    pose.h = h;
    pose.sin = Math.sin(h);
    pose.cos = Math.cos(h);
    pose.x = o.position.x;
    pose.y = o.position.y;
    pose.z = o.position.z;
    return pose;
  }

  function updateCab(dt) {
    const s = bus.state;
    const k = 60;
    const c = 2 * Math.sqrt(k) * 0.8;
    const tx = clamp(-s.latAccel * 0.012, -0.08, 0.08);
    const tz = clamp(s.accel * 0.014, -0.1, 0.1);
    head.vx += (k * (tx - head.x) - c * head.vx) * dt;
    head.vz += (k * (tz - head.z) - c * head.vz) * dt;
    head.x += head.vx * dt;
    head.z += head.vz * dt;
    const node = bus.driverEye;
    node.updateWorldMatrix(true, false);
    node.getWorldPosition(eye);
    node.getWorldQuaternion(eyeQ);
    offset.set(head.x + CAB_SHIFT_X, 0, head.z + CAB_SHIFT_Z).applyQuaternion(eyeQ);
    camera.position.copy(eye).add(offset);
    euler.set(look.pitch, look.yaw, 0, 'YXZ');
    lookQ.setFromEuler(euler);
    camera.quaternion.copy(eyeQ).multiply(lookQ);
  }

  function updateChase(dt, pose) {
    look.idle += dt;
    if (look.idle > ORBIT_RETURN_DELAY && !dragging) {
      const k = 1 - Math.exp(-dt * 1.5);
      look.orbitYaw += (Math.atan2(Math.sin(-look.orbitYaw), Math.cos(-look.orbitYaw))) * k;
      look.orbitPitch -= look.orbitPitch * k;
    }
    const angle = pose.h + look.orbitYaw;
    const sx = Math.sin(angle);
    const cz = Math.cos(angle);
    const dist = look.distance;
    const height = CHASE_HEIGHT * (dist / CHASE_DISTANCE) + look.orbitPitch * dist;
    target.set(pose.x - sx * dist, pose.y + height, pose.z + cz * dist);
    if (snapChase) {
      chasePos.copy(target);
      chaseVel.set(0, 0, 0);
      snapChase = false;
    } else {
      const k = CHASE_STIFFNESS;
      const c = 2 * Math.sqrt(k);
      chaseVel.x += (k * (target.x - chasePos.x) - c * chaseVel.x) * dt;
      chaseVel.y += (k * (target.y - chasePos.y) - c * chaseVel.y) * dt;
      chaseVel.z += (k * (target.z - chasePos.z) - c * chaseVel.z) * dt;
      chasePos.addScaledVector(chaseVel, dt);
    }
    const floor = groundAt(chasePos.x, chasePos.z, chasePos.y - 2) + CLEARANCE;
    if (chasePos.y < floor) {
      chasePos.y = floor;
      if (chaseVel.y < 0) {
        chaseVel.y = 0;
      }
    }
    camera.position.copy(chasePos);
    focus.set(pose.x + pose.sin * 3, pose.y + 2.2, pose.z - pose.cos * 3);
    lookMatrix.lookAt(camera.position, focus, up);
    camera.quaternion.setFromRotationMatrix(lookMatrix);
  }

  function updateTop(pose) {
    const hgt = look.topHeight;
    camera.position.set(pose.x - pose.sin * hgt * 0.18, pose.y + hgt, pose.z + pose.cos * hgt * 0.18);
    focus.set(pose.x + pose.sin * hgt * 0.08, pose.y, pose.z - pose.cos * hgt * 0.08);
    lookMatrix.lookAt(camera.position, focus, up);
    camera.quaternion.setFromRotationMatrix(lookMatrix);
  }

  function update(dt, pointer) {
    if (disposed) {
      return;
    }
    const step = clamp(dt || 0, 0, 0.1);
    if (pointer && (pointer.dx || pointer.dy)) {
      pendingX += pointer.dx || 0;
      pendingY += pointer.dy || 0;
    }
    addLook(pendingX, pendingY);
    pendingX = 0;
    pendingY = 0;
    applyLens();
    busPose();
    if (api.mode === 'cab') {
      updateCab(step);
    } else if (api.mode === 'chase') {
      updateChase(step, pose);
    } else {
      updateTop(pose);
    }
    camera.updateMatrixWorld();
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    if (dom) {
      dom.removeEventListener('click', onClick);
      dom.removeEventListener('dblclick', onDoubleClick);
      dom.removeEventListener('contextmenu', onContextMenu);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('wheel', onWheel);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('pointermove', onPointerMove);
    }
    if (doc) {
      doc.removeEventListener('pointerlockerror', onLockError);
      if (api.pointerLocked && doc.exitPointerLock) {
        doc.exitPointerLock();
      }
    }
    camera.near = original.near;
    camera.fov = original.fov;
    camera.updateProjectionMatrix();
  }

  applyLens();
  return api;
}
