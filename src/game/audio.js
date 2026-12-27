const CYLINDERS = 6;
const HARMONICS = 64;
const MASTER_LEVEL = 0.8;
const SMOOTH = 0.05;
const HISS_GAP = 2.5;
const BEEP_PERIOD = 0.9;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function engineWave(ctx, harsh) {
  const real = new Float32Array(HARMONICS + 1);
  const imag = new Float32Array(HARMONICS + 1);
  for (let n = 1; n <= HARMONICS; n++) {
    const order = n / CYLINDERS;
    const main = n % CYLINDERS === 0 ? 1 / Math.pow(order, harsh ? 0.55 : 0.95) : 0;
    const half = n % (CYLINDERS / 2) === 0 ? (harsh ? 0.25 : 0.15) / order : 0;
    const uneven = (harsh ? 0.16 : 0.09) / Math.pow(n, harsh ? 0.5 : 0.8);
    const formant = harsh ? 0.3 * Math.exp(-Math.pow((n - 30) / 9, 2)) : 0.1 * Math.exp(-Math.pow((n - 16) / 6, 2));
    const amp = main + half + uneven + formant;
    const phase = (n * 2.399) % (Math.PI * 2);
    real[n] = amp * Math.cos(phase);
    imag[n] = amp * Math.sin(phase);
  }
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

function noiseBuffer(ctx, seconds, brown) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let seed = 0x2f6b1d;
  let last = 0;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = seed / 2147483648 - 1;
    if (brown) {
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.5;
    } else {
      data[i] = white;
    }
  }
  return buffer;
}

function shaperCurve(amount) {
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
  }
  return curve;
}

export function createAudio(options = {}) {
  let ctx = null;
  let nodes = null;
  let muted = !!options.muted;
  let view = 'chase';
  let disposed = false;
  const last = {
    door: null,
    doorAt: -10,
    lamp: false,
    tickAt: -10,
    horn: false,
    pressure: 0,
    hissAt: -10,
    parking: null,
    stop: false,
    collisions: 0,
    gear: 'N',
    beep: 0,
    boost: 0,
    throttle: 0,
    started: false
  };

  function now() {
    return ctx ? ctx.currentTime : 0;
  }

  function set(param, value, tau) {
    param.setTargetAtTime(value, ctx.currentTime, tau === undefined ? SMOOTH : tau);
  }

  function loopNoise(buffer) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = buffer.duration;
    src.start(0, Math.random() * buffer.duration);
    return src;
  }

  function filter(type, frequency, q) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.Q.value = q === undefined ? 0.7 : q;
    return f;
  }

  function gain(value) {
    const g = ctx.createGain();
    g.gain.value = value;
    return g;
  }

  function build() {
    const master = gain(muted ? 0 : MASTER_LEVEL);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 10;
    comp.ratio.value = 4;
    comp.attack.value = 0.005;
    comp.release.value = 0.2;
    master.connect(comp);
    comp.connect(ctx.destination);
    const white = noiseBuffer(ctx, 2.5, false);
    const brown = noiseBuffer(ctx, 4, true);

    const engineOut = gain(0.0);
    const engineBody = filter('lowpass', 900, 0.9);
    const cabMuffle = filter('lowpass', 8000, 0.5);
    engineOut.connect(engineBody);
    engineBody.connect(cabMuffle);
    cabMuffle.connect(master);
    const shaper = ctx.createWaveShaper();
    shaper.curve = shaperCurve(1.6);
    shaper.oversample = '2x';
    shaper.connect(engineOut);
    const idleOsc = ctx.createOscillator();
    idleOsc.setPeriodicWave(engineWave(ctx, false));
    const loadOsc = ctx.createOscillator();
    loadOsc.setPeriodicWave(engineWave(ctx, true));
    const idleGain = gain(0.6);
    const loadGain = gain(0.0);
    idleOsc.connect(idleGain);
    loadOsc.connect(loadGain);
    idleGain.connect(shaper);
    loadGain.connect(shaper);
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    const subGain = gain(0.25);
    sub.connect(subGain);
    subGain.connect(engineOut);

    const clatterSrc = loopNoise(white);
    const clatterBand = filter('bandpass', 2200, 0.9);
    const clatterGain = gain(0);
    const clatterLfo = ctx.createOscillator();
    clatterLfo.type = 'sawtooth';
    const clatterDepth = gain(0.0);
    clatterLfo.connect(clatterDepth);
    clatterDepth.connect(clatterGain.gain);
    clatterSrc.connect(clatterBand);
    clatterBand.connect(clatterGain);
    clatterGain.connect(cabMuffle);

    const roarSrc = loopNoise(brown);
    const roarFilter = filter('lowpass', 400, 0.8);
    const roarGain = gain(0);
    roarSrc.connect(roarFilter);
    roarFilter.connect(roarGain);
    roarGain.connect(cabMuffle);

    const turbo = ctx.createOscillator();
    turbo.type = 'sine';
    turbo.frequency.value = 2500;
    const turboGain = gain(0);
    turbo.connect(turboGain);
    turboGain.connect(cabMuffle);

    const rollSrc = loopNoise(brown);
    const rollFilter = filter('lowpass', 250, 0.6);
    const rollGain = gain(0);
    rollSrc.connect(rollFilter);
    rollFilter.connect(rollGain);
    rollGain.connect(master);
    const windSrc = loopNoise(white);
    const windFilter = filter('bandpass', 700, 0.5);
    const windGain = gain(0);
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);

    const retarderSrc = loopNoise(white);
    const retarderFilter = filter('bandpass', 400, 2.5);
    const retarderGain = gain(0);
    retarderSrc.connect(retarderFilter);
    retarderFilter.connect(retarderGain);
    retarderGain.connect(cabMuffle);

    const ambSrc = loopNoise(brown);
    const ambFilter = filter('lowpass', 380, 0.5);
    const ambGain = gain(0.05);
    ambSrc.connect(ambFilter);
    ambFilter.connect(ambGain);
    ambGain.connect(master);
    const hum = loopNoise(white);
    const humFilter = filter('bandpass', 1400, 0.4);
    const humGain = gain(0.006);
    hum.connect(humFilter);
    humFilter.connect(humGain);
    humGain.connect(master);

    const hornA = ctx.createOscillator();
    const hornB = ctx.createOscillator();
    hornA.type = 'sawtooth';
    hornB.type = 'sawtooth';
    hornA.frequency.value = 311;
    hornB.frequency.value = 392;
    const hornMix = gain(0.5);
    const hornShape = ctx.createWaveShaper();
    hornShape.curve = shaperCurve(2.5);
    const hornBand = filter('bandpass', 900, 0.8);
    const hornGain = gain(0);
    hornA.connect(hornMix);
    hornB.connect(hornMix);
    hornMix.connect(hornShape);
    hornShape.connect(hornBand);
    hornBand.connect(hornGain);
    hornGain.connect(master);

    const beeper = ctx.createOscillator();
    beeper.type = 'square';
    beeper.frequency.value = 1150;
    const beeperFilter = filter('bandpass', 1150, 3);
    const beeperGain = gain(0);
    beeper.connect(beeperFilter);
    beeperFilter.connect(beeperGain);
    beeperGain.connect(master);

    const oscillators = [idleOsc, loadOsc, sub, clatterLfo, turbo, hornA, hornB, beeper];
    for (const o of oscillators) {
      o.start();
    }
    return {
      master,
      comp,
      white,
      brown,
      engineOut,
      engineBody,
      cabMuffle,
      idleOsc,
      loadOsc,
      idleGain,
      loadGain,
      sub,
      subGain,
      clatterBand,
      clatterGain,
      clatterLfo,
      clatterDepth,
      roarFilter,
      roarGain,
      turbo,
      turboGain,
      rollFilter,
      rollGain,
      windGain,
      retarderFilter,
      retarderGain,
      ambGain,
      humGain,
      hornGain,
      beeperGain,
      sources: [clatterSrc, roarSrc, rollSrc, windSrc, retarderSrc, ambSrc, hum, ...oscillators]
    };
  }

  function start() {
    if (disposed) {
      return Promise.resolve(false);
    }
    try {
      if (!ctx) {
        const Ctor = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
        if (!Ctor) {
          return Promise.resolve(false);
        }
        ctx = new Ctor({ latencyHint: 'interactive' });
        nodes = build();
        last.started = true;
      }
      if (ctx.state === 'suspended') {
        return ctx.resume().then(() => true, () => false);
      }
      return Promise.resolve(true);
    } catch (error) {
      console.warn('Audio could not start', error);
      return Promise.resolve(false);
    }
  }

  function ready() {
    return !!(ctx && nodes && !disposed);
  }

  function burst(options) {
    const t0 = now() + (options.delay || 0);
    const src = ctx.createBufferSource();
    src.buffer = options.brown ? nodes.brown : nodes.white;
    src.loop = true;
    const f = filter(options.type || 'bandpass', options.frequency || 2000, options.q === undefined ? 0.7 : options.q);
    const g = gain(0);
    src.connect(f);
    f.connect(g);
    g.connect(options.muffled ? nodes.cabMuffle : nodes.master);
    const peak = options.level || 0.2;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + (options.attack || 0.005));
    g.gain.setTargetAtTime(0, t0 + (options.attack || 0.005) + (options.hold || 0), (options.decay || 0.2) / 3);
    if (options.sweepTo) {
      f.frequency.setValueAtTime(options.frequency, t0);
      f.frequency.exponentialRampToValueAtTime(options.sweepTo, t0 + (options.hold || 0) + (options.decay || 0.2));
    }
    const length = (options.attack || 0.005) + (options.hold || 0) + (options.decay || 0.2) * 1.5 + 0.05;
    src.start(t0, Math.random() * 1.5, length);
    src.onended = () => {
      src.disconnect();
      f.disconnect();
      g.disconnect();
    };
  }

  function tone(options) {
    const t0 = now() + (options.delay || 0);
    const o = ctx.createOscillator();
    o.type = options.wave || 'sine';
    o.frequency.setValueAtTime(options.frequency, t0);
    if (options.sweepTo) {
      o.frequency.exponentialRampToValueAtTime(options.sweepTo, t0 + (options.duration || 0.2));
    }
    const g = gain(0);
    o.connect(g);
    g.connect(nodes.master);
    const peak = options.level || 0.1;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + (options.attack || 0.004));
    if (options.hold) {
      g.gain.setValueAtTime(peak, t0 + (options.attack || 0.004) + options.hold);
    }
    g.gain.setTargetAtTime(0, t0 + (options.attack || 0.004) + (options.hold || 0), (options.decay || 0.3) / 4);
    const stop = t0 + (options.attack || 0.004) + (options.hold || 0) + (options.decay || 0.3) * 1.5 + 0.05;
    o.start(t0);
    o.stop(stop);
    o.onended = () => {
      o.disconnect();
      g.disconnect();
    };
  }

  function hiss(seconds = 0.7, level = 0.16) {
    if (!ready()) {
      return;
    }
    last.hissAt = now();
    burst({ type: 'highpass', frequency: 2600, q: 0.5, level, attack: 0.01, hold: seconds * 0.25, decay: seconds, muffled: false });
    burst({ type: 'bandpass', frequency: 5200, q: 0.8, level: level * 0.5, attack: 0.01, hold: seconds * 0.2, decay: seconds * 0.8 });
  }

  function thunk(delay) {
    tone({ frequency: 120, sweepTo: 45, level: 0.25, attack: 0.003, decay: 0.18, duration: 0.15, delay });
    burst({ type: 'lowpass', frequency: 600, level: 0.12, attack: 0.002, decay: 0.08, delay, brown: true });
  }

  function door(open) {
    if (!ready()) {
      return;
    }
    const t = now();
    if (last.door === !!open && t - last.doorAt < 1.0) {
      return;
    }
    last.door = !!open;
    last.doorAt = t;
    if (open) {
      tone({ frequency: 1318, level: 0.08, decay: 0.9 });
      tone({ frequency: 1046, level: 0.08, decay: 1.1, delay: 0.32 });
      burst({ type: 'bandpass', frequency: 1700, q: 0.6, level: 0.14, attack: 0.02, hold: 0.5, decay: 0.9, delay: 0.1 });
      thunk(2.3);
    } else {
      for (let i = 0; i < 3; i++) {
        tone({ frequency: 2200, wave: 'square', level: 0.035, attack: 0.002, hold: 0.1, decay: 0.03, delay: i * 0.28 });
      }
      burst({ type: 'bandpass', frequency: 1500, q: 0.6, level: 0.14, attack: 0.02, hold: 0.6, decay: 0.9, delay: 0.5 });
      thunk(2.4);
    }
  }

  function tick(on = true) {
    if (!ready()) {
      return;
    }
    const t = now();
    if (t - last.tickAt < 0.05) {
      return;
    }
    last.tickAt = t;
    burst({ type: 'bandpass', frequency: on ? 3200 : 2400, q: 2.5, level: 0.22, attack: 0.001, decay: 0.012 });
    tone({ frequency: on ? 900 : 700, level: 0.05, attack: 0.001, decay: 0.02 });
  }

  function horn(on) {
    if (!ready()) {
      return;
    }
    const flag = !!on;
    if (flag === last.horn) {
      return;
    }
    last.horn = flag;
    set(nodes.hornGain.gain, flag ? 0.22 : 0, flag ? 0.015 : 0.04);
  }

  function bell() {
    if (!ready()) {
      return;
    }
    tone({ frequency: 1567, level: 0.09, attack: 0.002, decay: 1.4 });
    tone({ frequency: 3134, level: 0.03, attack: 0.002, decay: 0.7 });
    tone({ frequency: 4700, level: 0.012, attack: 0.002, decay: 0.4 });
  }

  function crash(speed) {
    if (!ready()) {
      return;
    }
    const level = clamp(0.15 + speed * 0.05, 0.15, 0.6);
    burst({ type: 'lowpass', frequency: 900, level, attack: 0.002, decay: 0.5, brown: true });
    burst({ type: 'bandpass', frequency: 2500, q: 0.4, level: level * 0.6, attack: 0.002, decay: 0.35 });
    tone({ frequency: 80, sweepTo: 35, level: level * 0.8, attack: 0.002, decay: 0.3, duration: 0.25 });
  }

  function setMuted(m) {
    muted = !!m;
    if (ready()) {
      set(nodes.master.gain, muted ? 0 : MASTER_LEVEL, 0.03);
    }
  }

  function setView(mode) {
    view = mode;
  }

  function engine(dt, s) {
    const rpm = clamp(s.rpm || 600, 200, 2600);
    const load = clamp(s.load === undefined ? s.throttle || 0 : s.load, 0, 1);
    const cycle = rpm / 120;
    const firing = rpm / 20;
    nodes.idleOsc.frequency.setTargetAtTime(cycle, ctx.currentTime, 0.03);
    nodes.loadOsc.frequency.setTargetAtTime(cycle, ctx.currentTime, 0.03);
    nodes.sub.frequency.setTargetAtTime(firing, ctx.currentTime, 0.03);
    nodes.clatterLfo.frequency.setTargetAtTime(firing, ctx.currentTime, 0.03);
    const rpmN = clamp((rpm - 600) / 1700, 0, 1);
    const cab = view === 'cab';
    set(nodes.idleGain.gain, 0.55 * (1 - load * 0.6));
    set(nodes.loadGain.gain, 0.12 + 0.55 * load);
    set(nodes.subGain.gain, 0.18 + 0.12 * load);
    set(nodes.engineBody.frequency, 260 + rpmN * 900 + load * 1400);
    set(nodes.engineOut.gain, (0.16 + 0.1 * rpmN + 0.16 * load) * (cab ? 0.75 : 1));
    set(nodes.cabMuffle.frequency, cab ? 1100 : 9000, 0.1);
    set(nodes.clatterGain.gain, 0.012 + 0.02 * (1 - rpmN) + 0.015 * load);
    set(nodes.clatterDepth.gain, 0.02 + 0.02 * load);
    set(nodes.clatterBand.frequency, 1700 + rpmN * 1200);
    set(nodes.roarFilter.frequency, 220 + rpmN * 500 + load * 400);
    set(nodes.roarGain.gain, 0.04 + 0.22 * load * (0.4 + rpmN));
    const boostTarget = load * clamp((rpm - 900) / 1100, 0, 1);
    last.boost += (boostTarget - last.boost) * (1 - Math.exp(-dt / (boostTarget > last.boost ? 0.7 : 0.35)));
    set(nodes.turbo.frequency, 1800 + last.boost * 5200, 0.1);
    set(nodes.turboGain.gain, 0.004 + last.boost * last.boost * 0.022);
    if (last.throttle > 0.6 && (s.throttle || 0) < 0.1 && last.boost > 0.45) {
      burst({ type: 'bandpass', frequency: 3500, q: 0.7, level: 0.06 * last.boost, attack: 0.01, hold: 0.05, decay: 0.35, muffled: true });
    }
    last.throttle = s.throttle || 0;
  }

  function road(s) {
    const v = Math.abs(s.speed || 0);
    const cab = view === 'cab';
    set(nodes.rollFilter.frequency, 180 + v * 22);
    set(nodes.rollGain.gain, clamp(v / 16, 0, 1.4) * (cab ? 0.18 : 0.24));
    set(nodes.windGain.gain, clamp((v - 8) / 20, 0, 1) * 0.05);
    const ret = clamp(s.retarder || 0, 0, 1) * clamp(v / 8, 0, 1);
    set(nodes.retarderFilter.frequency, 250 + v * 18);
    set(nodes.retarderGain.gain, ret * 0.05);
    set(nodes.ambGain.gain, cab ? 0.03 : 0.055, 0.3);
    set(nodes.humGain.gain, cab ? 0.003 : 0.007, 0.3);
  }

  function events(dt, s) {
    const t = now();
    if (typeof s.doorTarget === 'boolean' && s.doorTarget !== last.door) {
      if (last.door !== null || s.doorTarget) {
        door(s.doorTarget);
      } else {
        last.door = s.doorTarget;
      }
    }
    const lamp = !!s.indicatorLamp;
    if (lamp !== last.lamp) {
      last.lamp = lamp;
      tick(lamp);
    }
    horn(!!s.horn);
    const pressure = s.brakePressure || 0;
    if (last.pressure > 0.3 && pressure < 0.12 && Math.abs(s.speed || 0) < 1.5 && t - last.hissAt > HISS_GAP) {
      hiss(0.55, 0.12);
    }
    last.pressure = pressure;
    if (typeof s.parkingBrake === 'boolean') {
      if (last.parking !== null && s.parkingBrake !== last.parking) {
        hiss(s.parkingBrake ? 1.1 : 0.5, s.parkingBrake ? 0.2 : 0.12);
      }
      last.parking = s.parkingBrake;
    }
    if (s.stopRequest && !last.stop) {
      bell();
    }
    last.stop = !!s.stopRequest;
    const hits = s.collisionCount || 0;
    if (hits > last.collisions) {
      crash(s.lastImpactSpeed || 2);
    }
    last.collisions = hits;
    if (s.gear !== last.gear) {
      if (s.gear === 'D' || s.gear === 'R') {
        thunk(0);
      }
      last.gear = s.gear;
      last.beep = 0;
    }
    if (s.gear === 'R') {
      last.beep -= dt;
      if (last.beep <= 0) {
        last.beep += BEEP_PERIOD;
        const g = nodes.beeperGain.gain;
        g.cancelScheduledValues(t);
        g.setValueAtTime(0, t);
        g.linearRampToValueAtTime(0.05, t + 0.01);
        g.setValueAtTime(0.05, t + 0.42);
        g.linearRampToValueAtTime(0, t + 0.45);
      }
    }
  }

  function update(dt, busState) {
    if (!ready() || !busState) {
      return;
    }
    const step = clamp(dt || 0, 0, 0.1);
    engine(step, busState);
    road(busState);
    events(step, busState);
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    if (nodes) {
      for (const src of nodes.sources) {
        try {
          src.stop();
        } catch (error) {
          continue;
        }
      }
    }
    if (ctx && typeof ctx.close === 'function') {
      ctx.close().catch(() => {});
    }
    ctx = null;
    nodes = null;
  }

  return {
    start,
    update,
    door,
    horn,
    tick,
    hiss,
    bell,
    crash,
    setMuted,
    setView,
    get muted() {
      return muted;
    },
    get context() {
      return ctx;
    },
    dispose
  };
}
