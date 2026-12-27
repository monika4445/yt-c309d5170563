import { createBusModel } from './busmodel.js';
import { createCollider, makeBox, setBox } from './collide.js';

export const PHYSICS_STEP = 1 / 120;
const MAX_STEPS = 24;
const G = 9.81;
const RPM = 60 / (2 * Math.PI);
const KMH = 3.6;
const BRAKE_DELAY_SLOTS = 24;
const ON_ROAD_PERIOD = 0.2;
const OBSTACLE_RADIUS = 16;
const COLLISION_HOLD = 0.35;
const COLLISION_GAP = 1.0;
const DOOR_MAX_SPEED = 0.3;
const KNEEL_TIME = 1.4;
const BLINK_HZ = 1.5;
const REVERSE_BEEP_PERIOD = 0.9;

export const VEHICLE_SPECS = {
  bus: {
    kind: 'bus',
    asset: 'bus',
    file: 'bus.glb',
    length: 12,
    width: 2.55,
    height: 3.21,
    groundClearance: 0.3,
    wheelbase: 5.9,
    trackFront: 2.14,
    trackRear: 1.86,
    wheelRadius: 0.478,
    bodyCentreZ: 0.35,
    capacity: 105,
    seats: 39,
    massEmpty: 12000,
    passengerMass: 70,
    wheelInertia: 22,
    wheelCount: 6,
    idleRpm: 600,
    limiterRpm: 2300,
    torqueRpm: [0, 500, 600, 800, 1000, 1100, 1500, 1750, 2000, 2200, 2300, 2450],
    torqueNm: [0, 520, 700, 920, 1120, 1200, 1200, 1170, 1050, 930, 850, 0],
    engineInertia: 3.2,
    frictionBase: 35,
    frictionPerRpm: 0.045,
    stallRpm: 1650,
    stallTorque: 1200,
    stallRatio: 1.9,
    couplingRatio: 0.86,
    gears: [3.36, 1.91, 1.42, 1.0, 0.72, 0.62],
    reverseRatio: 4.24,
    finalDrive: 5.74,
    efficiency: 0.94,
    gearTorqueLimit: [0.62, 0.85, 1, 1, 1, 1],
    accelLimit: 1.25,
    upLight: [12, 21, 31, 43, 55],
    upFull: [17, 29, 41, 55, 67],
    downLight: [7, 14, 22, 32, 43],
    downFull: [12, 22, 32, 44, 56],
    shiftTime: 0.5,
    shiftGap: 0.8,
    lockupMinRpm: 1000,
    unlockRpm: 880,
    governorKmh: 80,
    reverseKmh: 10,
    crr: 0.008,
    crrOffRoad: 0.022,
    cda: 6.0,
    airDensity: 1.1,
    brakeDecel: 6.5,
    brakeDelay: 0.2,
    brakeRise: 0.15,
    brakeFall: 0.25,
    retarderForce: 16000,
    retarderTime: 0.35,
    parkingDecel: 3.0,
    doorBrake: 0.35,
    doorTime: 2.4,
    steerLock: 40 * Math.PI / 180,
    steerRate: 38 * Math.PI / 180,
    steerTurns: 1.6,
    steerFadeSpeed: 9,
    understeer: 0.04,
    latLimit: 0.6 * G,
    yawLag: 0.12,
    pitchGain: 0.004,
    rollGain: 0.010,
    pitchHz: 1.2,
    rollHz: 0.85,
    suspensionDamping: 0.45,
    kneelRoll: 0.022,
    kneelDrop: 0.06,
    groundLag: 0.05,
    stepReject: 0.6,
    stepHold: 0.35
  }
};

function lerpTable(xs, ys, x) {
  if (x <= xs[0]) {
    return ys[0];
  }
  const n = xs.length - 1;
  if (x >= xs[n]) {
    return ys[n];
  }
  let i = 1;
  while (xs[i] < x) {
    i++;
  }
  const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + (ys[i] - ys[i - 1]) * t;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function finite(v, fallback) {
  return typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity ? v : fallback;
}

function expBlend(h, tau) {
  return tau > 0 ? 1 - Math.exp(-h / tau) : 1;
}

export function specFromManifest(kind, manifest) {
  const base = VEHICLE_SPECS[kind] || VEHICLE_SPECS.bus;
  const spec = { ...base };
  const entry = manifest && Array.isArray(manifest.assets) ? manifest.assets.find((a) => a.kind === kind || a.file === base.file) : null;
  if (entry) {
    if (entry.wheelbase > 0) spec.wheelbase = entry.wheelbase;
    if (entry.wheelRadius > 0) spec.wheelRadius = entry.wheelRadius;
    if (entry.track && entry.track.front > 0) spec.trackFront = entry.track.front;
    if (entry.track && entry.track.rear > 0) spec.trackRear = entry.track.rear;
    if (Array.isArray(entry.bodyDims)) {
      spec.width = entry.bodyDims[0];
      spec.length = entry.bodyDims[2];
    }
    if (entry.bodyBounds) {
      spec.bodyCentreZ = (entry.bodyBounds.min[2] + entry.bodyBounds.max[2]) / 2;
      spec.groundClearance = entry.bodyBounds.min[1];
    }
    if (Array.isArray(entry.dims)) {
      spec.height = entry.dims[1];
    }
    if (Array.isArray(entry.doors)) {
      spec.doorDefs = entry.doors;
    }
  }
  spec.doorLocal = doorLocalFrom(spec.doorDefs, spec.width);
  return spec;
}

function doorLocalFrom(doors, width) {
  const groups = new Map();
  for (const d of doors || []) {
    const m = /^door_(\d+)/.exec(d.name || '');
    if (!m || !Array.isArray(d.pivot)) {
      continue;
    }
    const key = Number(m[1]);
    const g = groups.get(key) || { x: -Infinity, z: 0, n: 0 };
    g.x = Math.max(g.x, d.pivot[0]);
    g.z += d.pivot[2];
    g.n++;
    groups.set(key, g);
  }
  if (groups.size === 0) {
    const hx = width / 2 + 0.17;
    return [{ x: hx, z: -4.35 }, { x: hx, z: -0.5 }, { x: hx, z: 4.35 }];
  }
  return [...groups.keys()].sort((a, b) => a - b).map((k) => {
    const g = groups.get(k);
    return { x: Math.max(g.x, width / 2) + 0.17, z: g.z / g.n };
  });
}

export function createBusPhysics(spec, env = {}) {
  const S = spec;
  const gears = S.gears;
  const topGear = gears.length;
  const stallOmega = S.stallRpm / RPM;
  const capacity = S.stallTorque / (stallOmega * stallOmega);
  const idleOmega = S.idleRpm / RPM;
  const limiterOmega = S.limiterRpm / RPM;
  const halfL = S.wheelbase / 2;
  const wheelLocal = new Float64Array([
    -S.trackFront / 2, -halfL,
    S.trackFront / 2, -halfL,
    -S.trackRear / 2, halfL,
    S.trackRear / 2, halfL
  ]);
  const meanTrack = (S.trackFront + S.trackRear) / 2;
  const wheelInertiaMass = S.wheelCount * S.wheelInertia / (S.wheelRadius * S.wheelRadius);
  const brakeLine = new Float32Array(BRAKE_DELAY_SLOTS);
  const delaySlots = clamp(Math.round(S.brakeDelay / PHYSICS_STEP), 0, BRAKE_DELAY_SLOTS - 1);
  const wheelY = new Float64Array(4);
  const wheelHold = new Float64Array(4);
  const box = makeBox();
  let brakeHead = 0;
  let heightAt = env.heightAt || null;
  let collider = env.collider || null;
  let traffic = env.traffic || null;

  const state = {
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    pitch: 0,
    roll: 0,
    speed: 0,
    velocity: 0,
    accel: 0,
    latAccel: 0,
    jerk: 0,
    yawRate: 0,
    rpm: S.idleRpm,
    gear: 'N',
    gearIndex: 0,
    throttle: 0,
    brake: 0,
    steer: 0,
    steerAngle: 0,
    wheelAngle: 0,
    steeringWheelAngle: 0,
    doorsOpen: false,
    doorProgress: 0,
    doorTarget: false,
    doorBlocked: 0,
    gearDenied: 0,
    reverseBeep: false,
    collided: false,
    collisionCount: 0,
    lastImpactSpeed: 0,
    lastImpactKind: '',
    onRoad: true,
    laneId: -1,
    laneOffset: 0,
    roadCls: '',
    onBridge: false,
    inTunnel: false,
    mass: S.massEmpty,
    passengers: 0,
    groundPitch: 0,
    groundRoll: 0,
    bodyPitch: 0,
    bodyRoll: 0,
    kneel: 0,
    brakePressure: 0,
    retarder: 0,
    parkingBrake: false,
    doorBrake: false,
    held: false,
    shifting: false,
    lockup: false,
    torque: 0,
    load: 0,
    driveForce: 0,
    turbineRpm: 0,
    odometer: 0,
    horn: false,
    indicator: 0,
    hazard: false,
    indicatorLamp: false,
    headlights: false,
    brakeLamp: false,
    reversing: false,
    stopRequest: false,
    time: 0
  };

  const sim = {
    v: 0,
    omegaE: idleOmega,
    shiftTimer: 0,
    shiftCooldown: 0,
    retarder: 0,
    parking: 0,
    accelRaw: 0,
    accelFilt: 0,
    jerkFilt: 0,
    pitchVel: 0,
    rollVel: 0,
    contactTimer: 0,
    sinceContact: 1e9,
    throttleSmooth: 0,
    onRoad: true,
    ratio: 0,
    fromRatio: 0
  };

  function sampleHeight(x, z, hint) {
    const fallback = typeof hint === 'number' && hint === hint ? hint : 0;
    if (!heightAt) {
      return fallback;
    }
    return finite(heightAt(x, z, hint), fallback);
  }

  function sampleGround(fresh, hint, h) {
    const s = Math.sin(state.heading);
    const c = Math.cos(state.heading);
    for (let i = 0; i < 4; i++) {
      const lx = wheelLocal[i * 2];
      const lz = wheelLocal[i * 2 + 1];
      const wx = state.x + c * lx - s * lz;
      const wz = state.z + s * lx + c * lz;
      if (fresh) {
        wheelY[i] = sampleHeight(wx, wz, hint);
        wheelHold[i] = 0;
        continue;
      }
      const planeHint = state.y - Math.sin(state.groundPitch) * lz + Math.sin(state.groundRoll) * lx;
      const y = sampleHeight(wx, wz, planeHint);
      if (Math.abs(y - wheelY[i]) > S.stepReject && wheelHold[i] < S.stepHold) {
        wheelHold[i] += h;
      } else {
        wheelY[i] = y;
        wheelHold[i] = 0;
      }
    }
  }

  function groundTargets(out) {
    const front = (wheelY[0] + wheelY[1]) * 0.5;
    const rear = (wheelY[2] + wheelY[3]) * 0.5;
    const left = (wheelY[0] + wheelY[2]) * 0.5;
    const right = (wheelY[1] + wheelY[3]) * 0.5;
    out.y = (front + rear) * 0.5;
    out.pitch = Math.atan2(front - rear, S.wheelbase);
    out.roll = Math.atan2(right - left, meanTrack);
  }

  const ground = { y: 0, pitch: 0, roll: 0 };

  function place(x, z, heading, hintY) {
    state.x = finite(x, 0);
    state.z = finite(z, 0);
    state.heading = finite(heading, 0);
    sim.v = 0;
    sim.omegaE = idleOmega;
    sim.retarder = 0;
    sim.accelRaw = 0;
    sim.accelFilt = 0;
    sim.jerkFilt = 0;
    sim.pitchVel = 0;
    sim.rollVel = 0;
    sim.shiftTimer = 0;
    sim.contactTimer = 0;
    sim.ratio = overallRatio();
    sim.fromRatio = sim.ratio;
    state.yawRate = 0;
    state.steerAngle = 0;
    state.bodyPitch = 0;
    state.bodyRoll = 0;
    state.lockup = false;
    state.collided = false;
    state.brakePressure = 0;
    state.parkingBrake = true;
    sim.parking = 1;
    brakeLine.fill(0);
    sampleGround(true, typeof hintY === 'number' && hintY === hintY ? hintY : undefined);
    groundTargets(ground);
    state.y = ground.y;
    state.groundPitch = ground.pitch;
    state.groundRoll = ground.roll;
    state.pitch = ground.pitch;
    state.roll = ground.roll;
    state.speed = 0;
    state.velocity = 0;
    state.accel = 0;
    state.latAccel = 0;
    state.jerk = 0;
  }

  function engineTorqueMax(omega) {
    return lerpTable(S.torqueRpm, S.torqueNm, omega * RPM);
  }

  function engineFriction(omega) {
    return S.frictionBase + S.frictionPerRpm * Math.max(0, omega * RPM);
  }

  function overallRatio() {
    const gi = state.gearIndex;
    if (gi > 0) {
      return gears[gi - 1] * S.finalDrive;
    }
    if (gi < 0) {
      return -S.reverseRatio * S.finalDrive;
    }
    return 0;
  }

  function threshold(light, full, i, t) {
    return (light[i] + (full[i] - light[i]) * t) / KMH;
  }

  function autoShift(h) {
    if (state.gear !== 'D') {
      return;
    }
    sim.shiftCooldown = Math.max(0, sim.shiftCooldown - h);
    if (sim.shiftCooldown > 0 || sim.shiftTimer > 0) {
      return;
    }
    const v = sim.v;
    const t = clamp(sim.throttleSmooth, 0, 1);
    const gi = state.gearIndex;
    if (gi < topGear && v > threshold(S.upLight, S.upFull, gi - 1, t)) {
      shiftTo(gi + 1);
    } else if (gi > 1 && v < threshold(S.downLight, S.downFull, gi - 2, t)) {
      shiftTo(gi - 1);
    }
  }

  function beginShift() {
    sim.fromRatio = sim.ratio;
    sim.shiftTimer = S.shiftTime;
  }

  function shiftTo(gi) {
    if (gi === state.gearIndex) {
      return;
    }
    beginShift();
    state.gearIndex = gi;
    state.lockup = false;
    sim.shiftCooldown = S.shiftGap;
  }

  function requestGear(request) {
    const v = sim.v;
    if (request === 'N') {
      state.gear = 'N';
      state.gearIndex = 0;
      state.lockup = false;
      sim.shiftTimer = 0;
      return true;
    }
    if (request === 'R') {
      if (Math.abs(v) > 0.5 || state.gear === 'R') {
        return state.gear === 'R';
      }
      beginShift();
      state.gear = 'R';
      state.gearIndex = -1;
      state.lockup = false;
      return true;
    }
    if (request === 'D') {
      if (state.gear === 'D') {
        return true;
      }
      if (v < -0.5) {
        return false;
      }
      beginShift();
      state.gear = 'D';
      let gi = 1;
      while (gi < topGear && v > threshold(S.downLight, S.downFull, gi - 1, 0.5)) {
        gi++;
      }
      state.gearIndex = gi;
      state.lockup = false;
      sim.shiftCooldown = S.shiftGap;
      return true;
    }
    return false;
  }

  function pushBrake(demand) {
    brakeLine[brakeHead] = demand;
    const read = (brakeHead - delaySlots + BRAKE_DELAY_SLOTS) % BRAKE_DELAY_SLOTS;
    brakeHead = (brakeHead + 1) % BRAKE_DELAY_SLOTS;
    return brakeLine[read];
  }

  function step(h, input) {
    const m = S.massEmpty + state.passengers * S.passengerMass;
    state.mass = m;
    const v0 = sim.v;
    const speed0 = Math.abs(v0);
    const doorStep = h / S.doorTime;
    if (state.doorTarget) {
      state.doorProgress = Math.min(1, state.doorProgress + doorStep);
    } else {
      state.doorProgress = Math.max(0, state.doorProgress - doorStep);
    }
    state.doorsOpen = state.doorTarget && state.doorProgress >= 1;
    const doorsActive = state.doorTarget || state.doorProgress > 0;
    state.doorBrake = doorsActive;
    let throttle = clamp(finite(input.throttle, 0), 0, 1);
    const pedal = clamp(finite(input.brake, 0), 0, 1);
    if (doorsActive) {
      throttle = 0;
    }
    sim.throttleSmooth += (throttle - sim.throttleSmooth) * expBlend(h, 0.4);

    const serviceDemand = clamp((pedal - 0.1) / 0.9, 0, 1);
    const retarderDemand = throttle > 0.02 ? 0 : clamp(pedal / 0.15, 0, 1);
    const delayed = pushBrake(Math.max(serviceDemand, doorsActive ? S.doorBrake : 0));
    const p = state.brakePressure;
    state.brakePressure = p + (delayed - p) * expBlend(h, delayed > p ? S.brakeRise : S.brakeFall);
    sim.retarder += (retarderDemand - sim.retarder) * expBlend(h, S.retarderTime);
    state.retarder = sim.retarder;
    const parkTarget = state.parkingBrake ? 1 : 0;
    sim.parking += (parkTarget - sim.parking) * expBlend(h, parkTarget > sim.parking ? 0.25 : 0.4);

    autoShift(h);
    if (sim.shiftTimer > 0) {
      sim.shiftTimer = Math.max(0, sim.shiftTimer - h);
    }
    state.shifting = sim.shiftTimer > 0;

    let ratio = overallRatio();
    if (state.shifting) {
      const progress = 1 - sim.shiftTimer / S.shiftTime;
      ratio = sim.fromRatio + (ratio - sim.fromRatio) * progress * progress * (3 - 2 * progress);
    }
    sim.ratio = ratio;
    const r = S.wheelRadius;
    const omegaT = v0 / r * ratio;
    const omegaE = sim.omegaE;
    let fuel = throttle;
    const idleNeed = clamp((idleOmega - omegaE) / 8, 0, 1);
    fuel = Math.max(fuel, idleNeed);
    if (omegaE > limiterOmega) {
      fuel *= clamp(1 - (omegaE - limiterOmega) / 8, 0, 1);
    }
    const governor = (state.gearIndex < 0 ? S.reverseKmh : S.governorKmh) / KMH;
    if (state.gearIndex !== 0 && speed0 > governor - 1.5) {
      fuel = Math.min(fuel, Math.max(idleNeed, clamp((governor - speed0) / 1.2, 0, 1)));
    }
    if (state.shifting && state.gearIndex > 0) {
      fuel = Math.max(idleNeed, fuel * 0.5);
    }

    const sinGrade = Math.sin(state.groundPitch);
    const cosGrade = Math.cos(state.groundPitch);
    const crr = sim.onRoad ? S.crr : S.crrOffRoad;
    const rollForce = crr * m * G * cosGrade;
    const aero = 0.5 * S.airDensity * S.cda * v0 * Math.abs(v0);
    const gradeForce = -m * G * sinGrade;
    let mEq = m + wheelInertiaMass;
    let drive = 0;
    let turbineTorque = 0;
    let omegaNext = omegaE;
    const tMax = engineTorqueMax(omegaE);
    const friction = engineFriction(omegaE);
    const absRatio = Math.abs(ratio);

    if (ratio !== 0) {
      const gearLimit = state.gearIndex > 0 ? S.gearTorqueLimit[state.gearIndex - 1] : 0.8;
      const resist = Math.max(0, rollForce + aero * Math.sign(ratio) - gradeForce * Math.sign(ratio));
      const allowedForce = m * S.accelLimit + resist;
      const allowedTurbine = allowedForce * r / (absRatio * S.efficiency);
      let tr = 1;
      if (!state.lockup) {
        const sr = omegaE > 1 ? omegaT / omegaE : 0;
        tr = sr <= 0 ? S.stallRatio : sr < S.couplingRatio ? S.stallRatio - (S.stallRatio - 1) * sr / S.couplingRatio : 1;
      }
      const capTorque = Math.min(tMax * gearLimit, allowedTurbine / tr + friction);
      if (tMax > 1) {
        fuel = Math.max(idleNeed, Math.min(fuel, capTorque / tMax));
      }
    }
    const engineTorque = fuel * tMax - friction;

    if (ratio === 0) {
      const load = 0.00002 * omegaE * omegaE;
      omegaNext = omegaE + h * (engineTorque - load) / S.engineInertia;
    } else if (state.lockup) {
      drive = engineTorque * ratio * S.efficiency / r;
      mEq += S.engineInertia * ratio * ratio / (r * r);
      turbineTorque = engineTorque;
    } else {
      const sr = omegaE > 1 ? omegaT / omegaE : 0;
      let pump;
      if (sr < 1) {
        const srp = Math.max(0, sr);
        const p6 = srp * srp * srp * srp * srp * srp;
        pump = capacity * omegaE * omegaE * (1 - p6);
        const tr = sr <= 0 ? S.stallRatio : sr < S.couplingRatio ? S.stallRatio - (S.stallRatio - 1) * sr / S.couplingRatio : 1;
        turbineTorque = pump * tr;
      } else {
        const inv = omegaT > 1e-6 ? omegaE / omegaT : 1;
        const i6 = inv * inv * inv * inv * inv * inv;
        pump = -capacity * omegaT * omegaT * (1 - i6);
        turbineTorque = pump;
      }
      omegaNext = omegaE + h * (engineTorque - pump) / S.engineInertia;
      drive = turbineTorque * ratio * S.efficiency / r;
    }

    const brakeDecel = state.brakePressure * S.brakeDecel + sim.parking * S.parkingDecel;
    const holdForce = brakeDecel * m;
    const retarderForce = sim.retarder * S.retarderForce * clamp(speed0 / 6, 0, 1);
    const free = drive + gradeForce - aero;
    let v1;
    if (speed0 < 0.05) {
      const stat = holdForce + rollForce;
      if (Math.abs(free) <= stat) {
        v1 = 0;
        state.held = holdForce > 0 && free !== 0;
      } else {
        v1 = v0 + h * (free - Math.sign(free) * stat) / mEq;
        state.held = false;
      }
    } else {
      const dir = Math.sign(v0);
      const resist = holdForce + rollForce + retarderForce;
      v1 = v0 + h * (free - dir * resist) / mEq;
      if (v1 * v0 < 0 && Math.abs(free) <= resist) {
        v1 = 0;
      }
      state.held = false;
    }
    if (!(Math.abs(v1) < 80)) {
      v1 = clamp(finite(v1, 0), -80, 80);
    }

    if (ratio !== 0 && state.lockup) {
      omegaNext = Math.max(v1 / r * ratio, 0);
    }
    if (ratio !== 0 && !state.lockup && state.gearIndex >= 2 && !state.shifting && throttle < 0.95) {
      const tNext = v1 / r * ratio;
      if (omegaNext > 1 && tNext / omegaNext > 0.9 && tNext * RPM > S.lockupMinRpm) {
        state.lockup = true;
        omegaNext = tNext;
      }
    }
    if (state.lockup) {
      const tNext = v1 / r * ratio;
      if (tNext * RPM < S.unlockRpm || state.gearIndex < 2 || state.shifting) {
        state.lockup = false;
      }
    }
    sim.omegaE = clamp(finite(omegaNext, idleOmega), 0.5 * idleOmega, limiterOmega * 1.08);

    const lockScale = S.steerLock * (0.25 + 0.75 / (1 + (speed0 / S.steerFadeSpeed) * (speed0 / S.steerFadeSpeed)));
    const steerTarget = clamp(finite(input.steer, 0), -1, 1) * lockScale;
    const maxStep = S.steerRate * h;
    state.steerAngle += clamp(steerTarget - state.steerAngle, -maxStep, maxStep);
    const delta = state.steerAngle;
    const vm = (v0 + v1) * 0.5;
    const tanD = Math.tan(delta);
    const rKin = vm * tanD / (S.wheelbase + S.understeer * vm * vm / G);
    let rTarget = rKin;
    const ayKin = vm * rKin;
    if (Math.abs(vm) > 0.5) {
      const ay = S.latLimit * Math.tanh(ayKin / S.latLimit);
      rTarget = ay / vm;
    }
    state.yawRate += (rTarget - state.yawRate) * expBlend(h, S.yawLag);
    const beta = Math.abs(vm) > 0.5 ? Math.atan(halfL * state.yawRate / vm) : Math.atan(halfL * tanD / S.wheelbase);
    const travel = vm * h;
    const dirAngle = state.heading + beta;
    let nx = state.x + Math.sin(dirAngle) * travel;
    let nz = state.z - Math.cos(dirAngle) * travel;
    let nh = state.heading + state.yawRate * h;

    let impact = 0;
    let kind = '';
    let pushX = 0;
    let pushZ = 0;
    if (collider) {
      const bs = Math.sin(nh);
      const bc = Math.cos(nh);
      const ox = -bs * S.bodyCentreZ;
      const oz = bc * S.bodyCentreZ;
      setBox(box, nx + ox, nz + oz, nh, S.width / 2, S.length / 2);
      const hit = collider.resolveBuildings(box, state.y + S.groundClearance, state.y + S.height);
      if (hit.count > 0) {
        impact = Math.max(impact, Math.abs(vm));
        kind = 'building';
        pushX += hit.nx;
        pushZ += hit.nz;
      }
      const hitCar = collider.resolveObstacles(box);
      if (hitCar.count > 0) {
        impact = Math.max(impact, Math.abs(vm));
        kind = kind || 'vehicle';
        pushX += hitCar.nx;
        pushZ += hitCar.nz;
      }
      if (kind) {
        nx = box.cx - ox;
        nz = box.cz - oz;
      }
    }
    state.x = nx;
    state.z = nz;
    if (nh > Math.PI) {
      nh -= Math.PI * 2;
    } else if (nh < -Math.PI) {
      nh += Math.PI * 2;
    }
    state.heading = nh;

    if (kind) {
      const pushLen = Math.sqrt(pushX * pushX + pushZ * pushZ);
      const motion = Math.sign(vm) || 1;
      const into = pushLen > 1e-6 ? (Math.sin(dirAngle) * pushX - Math.cos(dirAngle) * pushZ) * motion / pushLen : -1;
      v1 = into < -0.5 ? 0 : v1 * Math.min(0.85, Math.max(0, 0.85 + into * 0.7));
      state.yawRate = 0;
      if (state.lockup) {
        state.lockup = false;
      }
      if (sim.contactTimer <= 0 && sim.sinceContact > COLLISION_GAP) {
        state.collisionCount++;
        state.lastImpactSpeed = impact;
        state.lastImpactKind = kind;
      }
      sim.contactTimer = COLLISION_HOLD;
      sim.sinceContact = 0;
    } else {
      sim.contactTimer = Math.max(0, sim.contactTimer - h);
      sim.sinceContact += h;
    }
    state.collided = sim.contactTimer > 0;

    sim.v = v1;
    const travelled = Math.abs((v0 + v1) * 0.5 * h);
    state.odometer += travelled;
    state.wheelAngle += (v0 + v1) * 0.5 * h / r;
    if (state.wheelAngle > 1000 || state.wheelAngle < -1000) {
      state.wheelAngle %= Math.PI * 2;
    }

    sampleGround(false, 0, h);
    groundTargets(ground);
    const gk = expBlend(h, S.groundLag);
    state.y += (ground.y - state.y) * gk;
    if (Math.abs(ground.y - state.y) > 20) {
      state.y = ground.y;
    }
    state.groundPitch += (ground.pitch - state.groundPitch) * gk;
    state.groundRoll += (ground.roll - state.groundRoll) * gk;

    sim.accelRaw = (v1 - v0) / h;
    const prevAccel = sim.accelFilt;
    sim.accelFilt += (clamp(sim.accelRaw, -30, 30) - sim.accelFilt) * expBlend(h, 0.08);
    const jerkRaw = (sim.accelFilt - prevAccel) / h;
    sim.jerkFilt += (jerkRaw - sim.jerkFilt) * expBlend(h, 0.12);
    const lat = Math.abs(vm) > 0.05 ? vm * state.yawRate : 0;
    state.latAccel += (lat - state.latAccel) * expBlend(h, 0.08);

    const wp = 2 * Math.PI * S.pitchHz;
    const wr = 2 * Math.PI * S.rollHz;
    const z2 = 2 * S.suspensionDamping;
    const pitchTarget = S.pitchGain * clamp(sim.accelFilt, -10, 10);
    const rollTarget = S.rollGain * clamp(state.latAccel, -10, 10);
    sim.pitchVel += h * (wp * wp * (pitchTarget - state.bodyPitch) - z2 * wp * sim.pitchVel);
    state.bodyPitch += h * sim.pitchVel;
    sim.rollVel += h * (wr * wr * (rollTarget - state.bodyRoll) - z2 * wr * sim.rollVel);
    state.bodyRoll += h * sim.rollVel;
    const kneelTarget = doorsActive && speed0 < 0.5 ? 1 : 0;
    state.kneel = clamp(state.kneel + Math.sign(kneelTarget - state.kneel) * h / KNEEL_TIME, 0, 1);
    if (Math.abs(kneelTarget - state.kneel) < h / KNEEL_TIME) {
      state.kneel = kneelTarget;
    }

    state.pitch = state.groundPitch + state.bodyPitch;
    state.roll = state.groundRoll + state.bodyRoll;
    state.velocity = v1;
    state.speed = Math.abs(v1);
    state.accel = sim.accelFilt;
    state.jerk = sim.jerkFilt;
    state.rpm = sim.omegaE * RPM;
    state.turbineRpm = Math.abs(v1 / r * ratio) * RPM;
    state.throttle = throttle;
    state.brake = pedal;
    state.steer = clamp(finite(input.steer, 0), -1, 1);
    state.torque = engineTorque;
    state.load = clamp(fuel, 0, 1);
    state.driveForce = drive;
    state.steeringWheelAngle = delta * (S.steerTurns * 2 * Math.PI / S.steerLock);
    state.reversing = state.gearIndex < 0;
    state.time += h;
  }

  return {
    state,
    sim,
    spec: S,
    place,
    step,
    requestGear,
    setHeightSampler(fn) {
      heightAt = fn;
    },
    setCollider(c) {
      collider = c;
    },
    setTraffic(t) {
      traffic = t;
    },
    get traffic() {
      return traffic;
    },
    setPassengers(n) {
      state.passengers = Math.max(0, Math.round(finite(n, 0)));
      state.mass = S.massEmpty + state.passengers * S.passengerMass;
    },
    setOnRoad(on) {
      sim.onRoad = on;
    }
  };
}

function surfaceSampler(world) {
  if (world && world.surface && typeof world.surface.heightAt === 'function') {
    const surface = world.surface;
    return (x, z, hint) => surface.heightAt(x, z, hint);
  }
  if (world && typeof world.heightAt === 'function') {
    const h = world.heightAt;
    return (x, z) => h(x, z);
  }
  return null;
}

function blankControls() {
  return { throttle: 0, brake: 0, steer: 0, handbrake: false, gearRequest: null, doorToggle: false, horn: false, indicator: 0, hazard: false };
}

export async function createPlayerVehicle(world, kind = 'bus') {
  const vehicleKind = VEHICLE_SPECS[kind] ? kind : 'bus';
  const spec = specFromManifest(vehicleKind, world && world.assetsManifest);
  const physics = createBusPhysics(spec, { heightAt: surfaceSampler(world) });
  const state = physics.state;
  let collider = null;
  try {
    collider = createCollider(world);
  } catch (error) {
    console.warn('Bus collider unavailable', error);
  }
  physics.setCollider(collider);
  const model = await createBusModel(world, vehicleKind, spec);
  const object3d = model.object3d;
  const idle = blankControls();
  const lightsManual = { head: null, brake: false, indL: false, indR: false, hazard: false };
  const doorOut = [];
  const lamps = { head: false, tail: false, brake: false, left: false, right: false, reverse: false, cabin: false };
  const prev = { x: 0, y: 0, z: 0, heading: 0 };
  const roadHit = { wayId: 0, cls: '', bridge: false, tunnel: false, y: 0 };
  let accumulator = 0;
  let roadTimer = 0;
  let blinkClock = 0;
  let lastIndicatorKey = 0;
  let beepClock = 0;
  let doorMask = 0;
  let net = world ? world.net || null : null;
  let traffic = world ? world.traffic || null : null;
  let disposed = false;

  const publicSpec = {
    kind: vehicleKind,
    length: spec.length,
    width: spec.width,
    height: spec.height,
    wheelbase: spec.wheelbase,
    wheelRadius: spec.wheelRadius,
    capacity: spec.capacity,
    seats: spec.seats,
    massEmpty: spec.massEmpty,
    doorLocal: spec.doorLocal.map((d) => ({ x: d.x, z: d.z })),
    bodyCentreZ: spec.bodyCentreZ
  };

  function snapshot() {
    prev.x = state.x;
    prev.y = state.y;
    prev.z = state.z;
    prev.heading = state.heading;
  }

  function place(x, z, heading, hintY) {
    physics.place(x, z, heading, hintY);
    accumulator = 0;
    snapshot();
    applyPose(1);
    updateRoad(true);
  }

  function setDoors(open, mask) {
    if (open) {
      if (state.speed > DOOR_MAX_SPEED) {
        state.doorBlocked = 1.5;
        return false;
      }
      doorMask = typeof mask === 'number' ? mask : Array.isArray(mask) ? mask.reduce((a, i) => a | (1 << i), 0) : 0;
      state.doorTarget = true;
    } else {
      state.doorTarget = false;
    }
    return true;
  }

  function updateTimers(dt) {
    if (state.doorBlocked > 0) {
      state.doorBlocked = Math.max(0, state.doorBlocked - dt);
    }
    if (state.gearDenied > 0) {
      state.gearDenied = Math.max(0, state.gearDenied - dt);
    }
    if (state.gearIndex < 0) {
      const was = state.reverseBeep;
      state.reverseBeep = beepClock % REVERSE_BEEP_PERIOD < REVERSE_BEEP_PERIOD * 0.5;
      beepClock += dt;
      if (state.reverseBeep && !was && typeof api.onReverseBeep === 'function') {
        api.onReverseBeep(state);
      }
    } else {
      beepClock = 0;
      state.reverseBeep = false;
    }
  }

  function headlightsAuto() {
    const hours = world && world.clock && typeof world.clock.hours === 'number' ? world.clock.hours : 12;
    const h = ((hours % 24) + 24) % 24;
    return h >= 20 || h < 6;
  }

  function updateLights(dt) {
    const indicator = state.hazard ? 0 : state.indicator;
    const key = state.hazard ? 2 : indicator;
    if (key !== lastIndicatorKey) {
      blinkClock = 0;
      lastIndicatorKey = key;
    }
    blinkClock += dt;
    const blinking = state.hazard || indicator !== 0 || lightsManual.hazard || lightsManual.indL || lightsManual.indR;
    const lampPhase = (blinkClock * BLINK_HZ) % 1 < 0.5;
    state.indicatorLamp = blinking && lampPhase;
    const hazard = state.hazard || lightsManual.hazard;
    const left = hazard || indicator < 0 || lightsManual.indL;
    const right = hazard || indicator > 0 || lightsManual.indR;
    state.headlights = lightsManual.head === null ? headlightsAuto() : !!lightsManual.head;
    state.brakeLamp = lightsManual.brake || state.brakePressure > 0.04 || state.retarder > 0.35 || (state.held && state.speed < 0.05 && state.brakePressure > 0.02);
    lamps.head = state.headlights;
    lamps.tail = state.headlights;
    lamps.brake = state.brakeLamp;
    lamps.left = left && state.indicatorLamp;
    lamps.right = right && state.indicatorLamp;
    lamps.reverse = state.gearIndex < 0;
    lamps.cabin = state.headlights || state.doorProgress > 0;
    model.setLamps(lamps);
  }

  function updateRoad(force) {
    if (world && world.surface && typeof world.surface.roadAt === 'function') {
      const hit = world.surface.roadAt(state.x, state.z, state.y, roadHit);
      state.roadCls = hit ? hit.cls : '';
      state.onBridge = !!(hit && hit.bridge);
      state.inTunnel = !!(hit && hit.tunnel);
    }
    const activeNet = net || (world && world.net) || null;
    let onLane = false;
    if (activeNet && typeof activeNet.nearestLane === 'function') {
      const found = activeNet.nearestLane(state.x, state.z, state.heading);
      if (found && found.lane) {
        state.laneId = found.lane.id;
        state.laneOffset = finite(found.offset, 0);
        const half = (finite(found.lane.width, 3.2)) * 0.5;
        onLane = Math.abs(state.laneOffset) <= half + spec.width * 0.5 + 0.6;
      } else {
        state.laneId = -1;
        state.laneOffset = 0;
      }
      state.onRoad = onLane || (state.roadCls !== '' && !FOOT.has(state.roadCls));
    } else if (world && world.surface) {
      state.onRoad = state.roadCls !== '' && !FOOT.has(state.roadCls);
    } else {
      state.onRoad = true;
    }
    physics.setOnRoad(state.onRoad || force === true);
  }

  function applyPose(alpha) {
    const a = clamp(alpha, 0, 1);
    const dh = Math.atan2(Math.sin(state.heading - prev.heading), Math.cos(state.heading - prev.heading));
    const x = prev.x + (state.x - prev.x) * a;
    const y = prev.y + (state.y - prev.y) * a;
    const z = prev.z + (state.z - prev.z) * a;
    const heading = prev.heading + dh * a;
    object3d.position.set(x, y, z);
    object3d.rotation.set(state.groundPitch, -heading, state.groundRoll, 'YXZ');
  }

  function handleEvents(controls) {
    if (controls.gearRequest === 'R' || controls.gearRequest === 'N' || controls.gearRequest === 'D') {
      if (!physics.requestGear(controls.gearRequest)) {
        state.gearDenied = 1.5;
      }
    }
    if (controls.doorToggle) {
      setDoors(!state.doorTarget);
    }
    state.indicator = controls.indicator === -1 || controls.indicator === 1 ? controls.indicator : 0;
    state.hazard = !!controls.hazard;
    state.horn = !!controls.horn;
    state.parkingBrake = !!controls.handbrake;
    if (controls.lights) {
      lightsManual.head = !state.headlights;
    }
  }

  function update(dt, controls) {
    if (disposed) {
      return;
    }
    const c = controls || idle;
    const frame = clamp(finite(dt, 0), 0, 0.25);
    handleEvents(c);
    if (!traffic && world && world.traffic) {
      traffic = world.traffic;
    }
    if (collider) {
      collider.gatherObstacles(traffic, state.x, state.z, OBSTACLE_RADIUS);
    }
    accumulator += frame;
    let steps = 0;
    while (accumulator >= PHYSICS_STEP - 1e-9 && steps < MAX_STEPS) {
      snapshot();
      physics.step(PHYSICS_STEP, c);
      accumulator -= PHYSICS_STEP;
      steps++;
    }
    if (steps === MAX_STEPS) {
      accumulator = Math.min(accumulator, PHYSICS_STEP);
    }
    if (accumulator < 0) {
      accumulator = 0;
    }
    updateTimers(frame);
    roadTimer -= frame;
    if (roadTimer <= 0) {
      roadTimer = ON_ROAD_PERIOD;
      updateRoad(false);
    }
    applyPose(accumulator / PHYSICS_STEP);
    updateLights(frame);
    model.update(frame, state, doorMask);
  }

  function doorWorldPositions(out) {
    const target = out || doorOut;
    const s = Math.sin(state.heading);
    const c = Math.cos(state.heading);
    const doors = spec.doorLocal;
    for (let i = 0; i < doors.length; i++) {
      if (!target[i]) {
        target[i] = { x: 0, z: 0 };
      }
      const lx = doors[i].x;
      const lz = doors[i].z;
      target[i].x = state.x + c * lx - s * lz;
      target[i].z = state.z + s * lx + c * lz;
    }
    target.length = doors.length;
    return target;
  }

  function setLights(lights) {
    if (!lights) {
      return;
    }
    if ('head' in lights) lightsManual.head = lights.head === null || lights.head === undefined ? null : !!lights.head;
    if ('brake' in lights) lightsManual.brake = !!lights.brake;
    if ('indL' in lights) lightsManual.indL = !!lights.indL;
    if ('indR' in lights) lightsManual.indR = !!lights.indR;
    if ('hazard' in lights) lightsManual.hazard = !!lights.hazard;
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    if (object3d.parent) {
      object3d.parent.remove(object3d);
    }
    model.dispose();
    if (collider) {
      collider.dispose();
    }
  }

  place(0, 0, 0);

  const api = {
    kind: vehicleKind,
    object3d,
    state,
    spec: publicSpec,
    physics,
    collider,
    model,
    driverEye: model.driverEye,
    dashboardCanvas: model.dashboardCanvas,
    destinationCanvases: model.destinationCanvases,
    headlight: model.headlight,
    materials: model.materials,
    update,
    setDoors,
    setDestination(ref, terminusHy, terminusEn) {
      model.setDestination(ref, terminusHy, terminusEn);
    },
    setLights,
    setPassengers(n) {
      physics.setPassengers(n);
      model.setPassengers(state.passengers);
    },
    setStopRequest(on) {
      state.stopRequest = !!on;
    },
    setGear(gear) {
      return physics.requestGear(gear);
    },
    attach({ net: nextNet, traffic: nextTraffic } = {}) {
      if (nextNet !== undefined) net = nextNet;
      if (nextTraffic !== undefined) traffic = nextTraffic;
      physics.setTraffic(traffic);
    },
    place,
    doorWorldPositions,
    onReverseBeep: null,
    player(out) {
      const o = out || {};
      o.x = state.x;
      o.y = state.y;
      o.z = state.z;
      o.heading = state.heading;
      o.speed = state.speed;
      o.length = spec.length;
      o.width = spec.width;
      o.doorsOpen = state.doorsOpen;
      o.indicator = state.hazard ? 0 : state.indicator;
      return o;
    },
    dispose
  };
  return api;
}

const FOOT = new Set(['footway', 'steps', 'path', 'pedestrian', 'track', 'cycleway', 'bridleway', 'corridor']);
