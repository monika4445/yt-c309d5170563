const THROTTLE_UP = 1.4;
const THROTTLE_DOWN = 3.5;
const BRAKE_UP = 2.2;
const BRAKE_DOWN = 4.5;
const FINE_THROTTLE = 0.45;
const FINE_BRAKE = 0.35;
const PAD_DEADZONE = 0.12;
const TRIGGER_DEADZONE = 0.04;
const PAD_SMOOTH = 0.06;
const PAD_BUTTONS = 17;
const SCROLL_KEYS = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const FIELDS = ['throttle', 'brake', 'steer', 'handbrake', 'gearRequest', 'doorToggle', 'horn', 'indicator', 'hazard'];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function approach(value, target, up, down, dt) {
  if (target > value) {
    return Math.min(target, value + up * dt);
  }
  return Math.max(target, value - down * dt);
}

function isEditable(target) {
  if (!target) {
    return false;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
}

function shapeAxis(value, deadzone) {
  const a = Math.abs(value);
  if (a <= deadzone) {
    return 0;
  }
  const t = (a - deadzone) / (1 - deadzone);
  return Math.sign(value) * Math.pow(Math.min(1, t), 1.6);
}

export function createInput(dom) {
  const keys = new Set();
  const padPrev = new Uint8Array(PAD_BUTTONS);
  const controls = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    gearRequest: null,
    doorToggle: false,
    horn: false,
    indicator: 0,
    hazard: false,
    camera: false,
    pause: false,
    lights: false,
    resetLook: false,
    source: 'keyboard'
  };
  const kb = { throttle: 0, brake: 0, steer: 0 };
  const pad = { throttle: 0, brake: 0, steer: 0, horn: false, active: false };
  const toggles = { handbrake: false, hazard: false, indicator: 0, armed: false };
  const events = { gear: null, door: false, camera: false, pause: false, lights: false, resetLook: false };
  let autopilot = null;
  let speed = 0;
  let gear = 'N';
  let disposed = false;

  function indicatorToggle(dir) {
    toggles.indicator = toggles.indicator === dir ? 0 : dir;
    toggles.armed = false;
  }

  function press(code) {
    switch (code) {
      case 'KeyR':
        events.gear = 'R';
        break;
      case 'KeyN':
        events.gear = 'N';
        break;
      case 'KeyD':
        break;
      case 'KeyO':
        events.door = true;
        break;
      case 'KeyQ':
        indicatorToggle(-1);
        break;
      case 'KeyE':
        indicatorToggle(1);
        break;
      case 'KeyF':
        toggles.hazard = !toggles.hazard;
        break;
      case 'Space':
        toggles.handbrake = !toggles.handbrake;
        break;
      case 'KeyC':
        events.camera = true;
        break;
      case 'KeyL':
        events.lights = true;
        break;
      case 'KeyV':
        events.resetLook = true;
        break;
      case 'Escape':
        events.pause = true;
        break;
      default:
        break;
    }
  }

  function onKeyDown(event) {
    if (isEditable(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (SCROLL_KEYS.has(event.code)) {
      event.preventDefault();
    }
    keys.add(event.code);
    if (event.repeat) {
      return;
    }
    if (event.code === 'KeyD' && gear !== 'D' && (event.shiftKey || Math.abs(speed) < 0.5)) {
      events.gear = 'D';
    }
    press(event.code);
  }

  function onKeyUp(event) {
    keys.delete(event.code);
    if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
      keys.clear();
    }
  }

  function release() {
    keys.clear();
  }

  function onVisibility() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      release();
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  function held(a, b) {
    return keys.has(a) || keys.has(b);
  }

  function readKeyboard(dt) {
    const fine = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const throttleTarget = held('KeyW', 'ArrowUp') ? (fine ? FINE_THROTTLE : 1) : 0;
    const brakeTarget = held('KeyS', 'ArrowDown') ? (fine ? FINE_BRAKE : 1) : 0;
    kb.throttle = approach(kb.throttle, throttleTarget, THROTTLE_UP, THROTTLE_DOWN, dt);
    kb.brake = approach(kb.brake, brakeTarget, BRAKE_UP, BRAKE_DOWN, dt);
    const left = keys.has('KeyA') || keys.has('ArrowLeft');
    const right = (keys.has('KeyD') && !fine) || keys.has('ArrowRight');
    const steerTarget = (right ? 1 : 0) - (left ? 1 : 0);
    const v = Math.abs(speed);
    const rate = 1.5 / (1 + v / 7) + 0.3;
    const centre = 2.0 / (1 + v / 12) + 0.5;
    if (steerTarget === 0) {
      kb.steer = approach(kb.steer, 0, centre, centre, dt);
    } else if (Math.sign(steerTarget) !== Math.sign(kb.steer) && kb.steer !== 0) {
      kb.steer = approach(kb.steer, steerTarget, rate + centre, rate + centre, dt);
    } else {
      kb.steer = approach(kb.steer, steerTarget, rate, rate, dt);
    }
  }

  function gamepad() {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return null;
    }
    const list = navigator.getGamepads();
    if (!list) {
      return null;
    }
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      if (g && g.connected && g.buttons && g.buttons.length >= 10 && g.axes && g.axes.length >= 2) {
        return g;
      }
    }
    return null;
  }

  function button(g, i) {
    const b = g.buttons[i];
    return b ? (typeof b === 'object' ? b.value || (b.pressed ? 1 : 0) : b) : 0;
  }

  function edge(g, i) {
    const now = button(g, i) > 0.5 ? 1 : 0;
    const was = padPrev[i];
    padPrev[i] = now;
    return now === 1 && was === 0;
  }

  function readGamepad(dt) {
    const g = gamepad();
    if (!g) {
      pad.active = false;
      pad.throttle = 0;
      pad.brake = 0;
      pad.steer = 0;
      pad.horn = false;
      return;
    }
    const k = 1 - Math.exp(-dt / PAD_SMOOTH);
    const t = button(g, 7);
    const b = button(g, 6);
    const s = shapeAxis(g.axes[0] || 0, PAD_DEADZONE);
    pad.throttle += ((t > TRIGGER_DEADZONE ? t : 0) - pad.throttle) * k;
    pad.brake += ((b > TRIGGER_DEADZONE ? b : 0) - pad.brake) * k;
    pad.steer += (s - pad.steer) * k;
    pad.horn = button(g, 1) > 0.5;
    pad.active = pad.throttle > 0.01 || pad.brake > 0.01 || Math.abs(pad.steer) > 0.01 || pad.horn;
    if (edge(g, 0)) events.door = true;
    if (edge(g, 2)) toggles.handbrake = !toggles.handbrake;
    if (edge(g, 3)) events.camera = true;
    if (edge(g, 4)) indicatorToggle(-1);
    if (edge(g, 5)) indicatorToggle(1);
    if (edge(g, 8)) toggles.hazard = !toggles.hazard;
    if (edge(g, 9)) events.pause = true;
    if (edge(g, 10)) events.resetLook = true;
    if (g.buttons.length > 15) {
      if (edge(g, 12)) events.gear = 'D';
      if (edge(g, 13)) events.gear = 'R';
      if (edge(g, 14)) events.gear = 'N';
      if (edge(g, 15)) events.lights = true;
    }
  }

  function selfCancel(steer) {
    const dir = toggles.indicator;
    if (dir === 0) {
      return;
    }
    if (steer * dir > 0.35) {
      toggles.armed = true;
    } else if (toggles.armed && steer * dir < 0.08) {
      toggles.indicator = 0;
      toggles.armed = false;
    }
  }

  function read(dt, state) {
    const step = clamp(typeof dt === 'number' && dt === dt ? dt : 0, 0, 0.1);
    if (state && typeof state.speed === 'number') {
      speed = state.speed;
    }
    if (state && typeof state.gear === 'string') {
      gear = state.gear;
    }
    readKeyboard(step);
    readGamepad(step);
    controls.throttle = clamp(Math.max(kb.throttle, pad.throttle), 0, 1);
    controls.brake = clamp(Math.max(kb.brake, pad.brake), 0, 1);
    controls.steer = clamp(Math.abs(pad.steer) > Math.abs(kb.steer) ? pad.steer : kb.steer, -1, 1);
    controls.horn = keys.has('KeyH') || pad.horn;
    selfCancel(controls.steer);
    controls.handbrake = toggles.handbrake;
    controls.hazard = toggles.hazard;
    controls.indicator = toggles.indicator;
    controls.gearRequest = events.gear;
    controls.doorToggle = events.door;
    controls.camera = events.camera;
    controls.pause = events.pause;
    controls.lights = events.lights;
    controls.resetLook = events.resetLook;
    controls.source = pad.active ? 'gamepad' : 'keyboard';
    events.gear = null;
    events.door = false;
    events.camera = false;
    events.pause = false;
    events.lights = false;
    events.resetLook = false;
    if (autopilot) {
      const result = autopilot(step, controls, state);
      if (result && typeof result === 'object') {
        for (let i = 0; i < FIELDS.length; i++) {
          const field = FIELDS[i];
          if (result[field] !== undefined) {
            controls[field] = result[field];
          }
        }
      }
      controls.throttle = clamp(Number(controls.throttle) || 0, 0, 1);
      controls.brake = clamp(Number(controls.brake) || 0, 0, 1);
      controls.steer = clamp(Number(controls.steer) || 0, -1, 1);
      controls.source = 'autopilot';
    }
    return controls;
  }

  function setAutopilot(fn) {
    autopilot = typeof fn === 'function' ? fn : null;
    if (!autopilot) {
      kb.throttle = 0;
      kb.brake = 0;
    }
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    release();
  }

  return {
    read,
    setAutopilot,
    setSpeed(v) {
      speed = Number(v) || 0;
    },
    setHandbrake(on) {
      toggles.handbrake = !!on;
    },
    setIndicator(dir) {
      toggles.indicator = dir === -1 || dir === 1 ? dir : 0;
      toggles.armed = false;
    },
    get autopilot() {
      return autopilot;
    },
    dom,
    dispose
  };
}
