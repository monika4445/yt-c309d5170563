export const SIGNAL_GREEN = 0;
export const SIGNAL_YELLOW = 1;
export const SIGNAL_RED = 2;
export const LAMP_RED = 1;
export const LAMP_YELLOW = 2;
export const LAMP_GREEN = 4;

const YELLOW = 3;
const ALL_RED = 2;
const FLASH = 3;
const PED_CLEAR = 4;
const PED_LEAD = 1;
const STATE_NAMES = ['green', 'yellow', 'red'];

export function signalStateName(code) {
  return code >= 0 ? STATE_NAMES[code] : null;
}

export function createSignalEngine(specs) {
  const count = specs.length;
  const g0 = new Float32Array(count);
  const g1 = new Float32Array(count);
  const cycle = new Float32Array(count);
  const offset = new Float32Array(count);
  specs.forEach((spec, c) => {
    g0[c] = spec.g0;
    g1[c] = spec.g1;
    cycle[c] = spec.g0 + spec.g1 + 2 * (YELLOW + ALL_RED);
    offset[c] = ((spec.offset % cycle[c]) + cycle[c]) % cycle[c];
  });
  const engine = { count, g0, g1, cycle, offset, time: 0 };

  function phaseTime(c) {
    const t = (engine.time + offset[c]) % cycle[c];
    return t < 0 ? t + cycle[c] : t;
  }

  function state(c, g) {
    const t = phaseTime(c);
    const b0 = g0[c];
    const b1 = b0 + YELLOW;
    const b2 = b1 + ALL_RED;
    const b3 = b2 + g1[c];
    const b4 = b3 + YELLOW;
    if (g === 0) {
      return t < b0 ? SIGNAL_GREEN : t < b1 ? SIGNAL_YELLOW : SIGNAL_RED;
    }
    if (t >= b2 && t < b3) {
      return SIGNAL_GREEN;
    }
    return t >= b3 && t < b4 ? SIGNAL_YELLOW : SIGNAL_RED;
  }

  function remaining(c, g) {
    const t = phaseTime(c);
    const C = cycle[c];
    const b0 = g0[c];
    const b1 = b0 + YELLOW;
    const b2 = b1 + ALL_RED;
    const b3 = b2 + g1[c];
    const b4 = b3 + YELLOW;
    if (g === 0) {
      if (t < b0) {
        return b0 - t;
      }
      if (t < b1) {
        return b1 - t;
      }
      return C - t;
    }
    if (t < b2) {
      return b2 - t;
    }
    if (t < b3) {
      return b3 - t;
    }
    if (t < b4) {
      return b4 - t;
    }
    return C - t + b2;
  }

  function lamp(c, g) {
    const t = phaseTime(c);
    const s = state(c, g);
    if (s === SIGNAL_GREEN) {
      const left = remaining(c, g);
      if (left < FLASH) {
        return left % 1 > 0.5 ? LAMP_GREEN : 0;
      }
      return LAMP_GREEN;
    }
    if (s === SIGNAL_YELLOW) {
      return LAMP_YELLOW;
    }
    const b1 = g0[c] + YELLOW;
    const b2 = b1 + ALL_RED;
    const b4 = b2 + g1[c] + YELLOW;
    if (g === 1 && t >= b1 && t < b2) {
      return LAMP_RED | LAMP_YELLOW;
    }
    if (g === 0 && t >= b4) {
      return LAMP_RED | LAMP_YELLOW;
    }
    return LAMP_RED;
  }

  function pedWalk(c, g) {
    const t = phaseTime(c);
    if (g === 1) {
      return t >= PED_LEAD && t < g0[c] - PED_CLEAR;
    }
    const start = g0[c] + YELLOW + ALL_RED;
    return t >= start + PED_LEAD && t < start + g1[c] - PED_CLEAR;
  }

  function pedRemaining(c, g) {
    const t = phaseTime(c);
    if (g === 1) {
      return Math.max(0, g0[c] - PED_CLEAR - t);
    }
    const start = g0[c] + YELLOW + ALL_RED;
    return Math.max(0, start + g1[c] - PED_CLEAR - t);
  }

  function advance(dt) {
    engine.time += dt;
  }

  return Object.assign(engine, { phaseTime, state, remaining, lamp, pedWalk, pedRemaining, advance });
}
