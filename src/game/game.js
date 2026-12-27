import { buildRoadNet } from './roadnet.js';
import { createTraffic } from './traffic.js';
import { createCrowd } from './crowd.js';
import { createPlayerVehicle } from './vehicle.js';
import { createInput } from './input.js';
import { createCameras } from './cameras.js';
import { createAudio } from './audio.js';
import { createSession } from './transit.js';
import { createHud } from './hud.js';
import { createMenu } from './menu.js';
import { createMinimap } from './minimap.js';
import { createAutopilot } from './autopilot.js';
import { t, getLang, setLang } from './i18n.js';

const CONTROL_FIELDS = ['throttle', 'brake', 'steer', 'handbrake', 'gearRequest', 'doorToggle', 'horn', 'indicator', 'hazard'];
const TAKEOVER_KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const QUALITY_PIXEL = { low: 0.75, medium: 1, high: 1.5 };
const QUALITIES = ['low', 'medium', 'high'];
const TRAFFIC_LEVELS = ['low', 'normal', 'heavy'];
const SKY_PERIOD = 90;
const FRAME_AVG = 0.05;
const atmPatched = new WeakSet();

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function routeArray(routes) {
  return Array.isArray(routes) ? routes : routes && Array.isArray(routes.routes) ? routes.routes : [];
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function createGame(app, options = {}) {
  const world = app.world;
  const status = options.status || { show() {}, hide() {} };
  const setHour = typeof options.setHour === 'function' ? options.setHour : () => {};
  const uiRoot = options.uiRoot || document.body;
  const saved = options.saved && typeof options.saved === 'object' ? options.saved : {};
  const routes = routeArray(world.routes);
  const player = { x: 0, y: 0, z: 0, heading: 0, speed: 0, length: 12, width: 2.55, doorsOpen: false, indicator: 0 };
  const settings = {
    hour: 13,
    traffic: 'normal',
    quality: 'medium'
  };
  if (saved.settings && typeof saved.settings === 'object') {
    if (Number.isFinite(saved.settings.hour) && saved.settings.hour >= 0 && saved.settings.hour < 24) settings.hour = saved.settings.hour;
    if (TRAFFIC_LEVELS.includes(saved.settings.traffic)) settings.traffic = saved.settings.traffic;
    if (QUALITIES.includes(saved.settings.quality)) settings.quality = saved.settings.quality;
    if (saved.settings.lang === 'hy' || saved.settings.lang === 'en') setLang(saved.settings.lang);
  }

  let mode = 'menu';
  let paused = false;
  let summaryOpen = false;
  let autoPark = false;
  let busy = false;
  let net = null;
  let traffic = null;
  let crowd = null;
  let systemsQuality = null;
  let minimap = null;
  const audio = createAudio({ muted: false });
  let audioStarted = false;
  let bus = null;
  let input = null;
  let cams = null;
  let session = null;
  let autopilot = null;
  let autopilotOn = false;
  let route = null;
  let override = null;
  let flushInput = false;
  let skyTimer = 0;
  let frameMs = 0;
  let blurBeforeCab = null;
  let restoreMoney = null;
  let lastError = null;

  const hud = createHud(uiRoot);
  const menu = createMenu(uiRoot, {
    routes: world.routes,
    initial: { routeId: saved.routeId, hour: settings.hour, traffic: settings.traffic, quality: settings.quality },
    onStart: (config) => startFromMenu(config, false),
    onDemo: (config) => startFromMenu(config, true),
    onExplore: (config) => exploreFromMenu(config)
  });
  hud.setHandlers({ onResume: resume, onQuit: quitToSummary, onPause: pause, onMenu: toMenu });

  function startAudio() {
    if (audioStarted) {
      return;
    }
    try {
      audio.start().then((ok) => {
        audioStarted = ok === true;
      }, () => {
        audioStarted = false;
      });
    } catch (error) {
      audioStarted = false;
    }
  }

  function onFirstGesture() {
    if (mode === 'drive' && !audioStarted) {
      startAudio();
    }
  }

  function parkBus() {
    if (!input || autopilotOn) {
      return;
    }
    input.setHandbrake(true);
    autoPark = true;
  }

  function applyQuality(quality) {
    const q = QUALITIES.includes(quality) ? quality : 'medium';
    world.quality = q;
    const cap = QUALITY_PIXEL[q];
    const ratio = Math.min(window.devicePixelRatio || 1, cap);
    if (Math.abs(app.renderer.getPixelRatio() - ratio) > 1e-3) {
      app.renderer.setPixelRatio(ratio);
      app.renderer.setSize(window.innerWidth, window.innerHeight);
      app.post.setSize(window.innerWidth, window.innerHeight);
    }
  }

  function applyHour(hour) {
    settings.hour = hour;
    world.clock.hours = hour;
    setHour(hour);
    skyTimer = 0;
  }

  async function ensureSystems(quality) {
    if (!net) {
      status.show(t('load.city'));
      await nextFrame();
      net = buildRoadNet(world);
      world.net = net;
    }
    if (traffic && systemsQuality !== quality) {
      traffic.dispose();
      crowd.dispose();
      traffic = null;
      crowd = null;
      world.traffic = null;
    }
    if (!traffic) {
      status.show(t('load.city'));
      await nextFrame();
      world.quality = quality;
      traffic = createTraffic(world, net, { seed: 4242 });
      world.traffic = traffic;
      crowd = createCrowd(world, net);
      traffic.setPedestrianSource(crowd);
      systemsQuality = quality;
    }
    if (!minimap) {
      minimap = createMinimap(hud.minimapCanvas, world, net);
    }
  }

  function findRoute(config) {
    if (config.routeId !== undefined && config.routeId !== null) {
      const hit = routes.find((r) => String(r.id) === String(config.routeId));
      if (hit) {
        return hit;
      }
    }
    if (config.routeRef !== undefined) {
      const hit = routes.find((r) => String(r.ref) === String(config.routeRef));
      if (hit) {
        return hit;
      }
    }
    const listed = menu.config.routeId;
    return routes.find((r) => r.id === listed) || routes[0] || null;
  }

  function normalise(config) {
    const c = config && typeof config === 'object' ? config : {};
    return {
      routeId: c.routeId,
      routeRef: c.routeRef,
      hour: [7, 13, 19, 22].includes(c.hour) ? c.hour : finiteOr(c.hour, settings.hour),
      traffic: TRAFFIC_LEVELS.includes(c.traffic) || typeof c.traffic === 'number' ? c.traffic : settings.traffic,
      quality: QUALITIES.includes(c.quality) ? c.quality : settings.quality,
      autopilot: c.autopilot === true
    };
  }

  function startFromMenu(config, demo) {
    if (busy) {
      return;
    }
    startAudio();
    start({ ...config, autopilot: demo }).catch(fail);
  }

  function exploreFromMenu(config) {
    if (busy) {
      return;
    }
    explore(config).catch(fail);
  }

  function fail(error) {
    lastError = error && error.message ? error.message : String(error);
    console.error(error);
    busy = false;
    status.hide();
    teardownDrive();
    mode = 'menu';
    hud.show('hidden');
    menu.show();
  }

  function teardownDrive() {
    if (session) {
      session.dispose();
      session = null;
    }
    if (autopilot) {
      autopilot.dispose();
      autopilot = null;
    }
    autopilotOn = false;
    if (input) {
      input.dispose();
      input = null;
    }
    if (cams) {
      cams.dispose();
      cams = null;
    }
    if (bus) {
      bus.dispose();
      bus = null;
      world.bus = null;
    }
    if (blurBeforeCab !== null) {
      app.post.setToggle('motionBlur', blurBeforeCab);
      blurBeforeCab = null;
    }
    route = null;
    override = null;
    paused = false;
    summaryOpen = false;
    autoPark = false;
  }

  async function start(config) {
    if (busy) {
      throw new Error('The game is busy');
    }
    busy = true;
    const c = normalise(config);
    const nextRoute = findRoute(c);
    if (!nextRoute) {
      busy = false;
      throw new Error('No route to drive');
    }
    teardownDrive();
    mode = 'loading';
    menu.hide();
    hud.show('hidden');
    app.controls.setEnabled(false);
    status.show(t('load.preparing'));
    await nextFrame();
    settings.traffic = c.traffic;
    settings.quality = c.quality;
    applyQuality(c.quality);
    applyHour(c.hour);
    await ensureSystems(c.quality);
    status.show(t('load.preparing'));
    await nextFrame();
    traffic.setDensity(c.traffic);
    route = nextRoute;
    bus = await createPlayerVehicle(world, 'bus');
    if (world.atmosphere && Array.isArray(bus.materials)) {
      for (const material of bus.materials) {
        if (material && material.isMaterial && !material.isShaderMaterial && !atmPatched.has(material)) {
          atmPatched.add(material);
          world.atmosphere.applyTo(material);
        }
      }
    }
    world.scene.add(bus.object3d);
    bus.attach({ net, traffic });
    world.bus = bus;
    player.length = bus.spec.length;
    player.width = bus.spec.width;
    input = createInput(app.renderer.domElement);
    cams = createCameras(world, bus, { mode: 'chase' });
    session = createSession(world, { route, bus, crowd, net, traffic, hud, audio, hour: c.hour, onClose: toMenu, onFinish: openSummary });
    autopilot = createAutopilot({ net, traffic, crowd, bus, session, route, world });
    setAutopilot(c.autopilot, true);
    parkBus();
    audio.setMuted(false);
    audio.setView(cams.mode);
    mode = 'drive';
    paused = false;
    summaryOpen = false;
    app.cameraCut();
    bus.player(player);
    traffic.update(0, player, crowd);
    cams.update(0);
    hud.show('drive');
    hud.update(session, bus.state, route);
    if (minimap) {
      minimap.update(bus.state, route, session.state.nextStop);
    }
    hud.show('hidden');
    try {
      if (typeof app.renderer.compileAsync === 'function') {
        await app.renderer.compileAsync(world.scene, app.camera);
      }
    } catch (error) {
      lastError = String(error);
    }
    await nextFrame();
    await nextFrame();
    status.hide();
    hud.show('drive');
    busy = false;
    if (!autopilotOn) {
      hud.toast(t('toast.parked'), 'info');
    }
    return snapshot();
  }

  async function explore(config) {
    if (busy) {
      return;
    }
    busy = true;
    try {
      await enterExplore(config);
    } finally {
      busy = false;
    }
  }

  async function enterExplore(config) {
    const c = normalise(config);
    teardownDrive();
    mode = 'loading';
    menu.hide();
    settings.traffic = c.traffic;
    settings.quality = c.quality;
    applyQuality(c.quality);
    applyHour(c.hour);
    await ensureSystems(c.quality);
    traffic.setDensity(c.traffic);
    status.hide();
    hud.show('explore');
    app.controls.setEnabled(true);
    app.cameraCut();
    mode = 'explore';
  }

  function toMenu() {
    teardownDrive();
    audio.setMuted(true);
    app.controls.setEnabled(false);
    hud.show('hidden');
    status.hide();
    mode = 'menu';
    menu.show();
  }

  function pause() {
    if (mode !== 'drive' || paused || summaryOpen || busy) {
      return;
    }
    paused = true;
    audio.setMuted(true);
    if (document.pointerLockElement && document.exitPointerLock) {
      try {
        document.exitPointerLock();
      } catch (error) {
        lastError = String(error);
      }
    }
    hud.show('pause');
  }

  function resume() {
    if (mode !== 'drive' || !paused) {
      return;
    }
    paused = false;
    flushInput = true;
    audio.setMuted(false);
    hud.show('drive');
  }

  function quitToSummary() {
    if (mode !== 'drive' || !session) {
      toMenu();
      return;
    }
    const data = session.abort('quit');
    paused = false;
    openSummary(data);
  }

  function openSummary(data) {
    summaryOpen = true;
    audio.setMuted(true);
    if (document.pointerLockElement && document.exitPointerLock) {
      try {
        document.exitPointerLock();
      } catch (error) {
        lastError = String(error);
      }
    }
    hud.showSummary(data, toMenu);
  }

  function setAutopilot(on, silent) {
    if (!input || !autopilot) {
      return false;
    }
    autopilotOn = on === true;
    input.setAutopilot(autopilotOn ? autopilot.control : null);
    if (autopilotOn) {
      autopilot.reset();
    } else if (bus) {
      input.setHandbrake(false);
    }
    if (!silent) {
      hud.toast(t(autopilotOn ? 'toast.autopilotOn' : 'toast.autopilotOff'), 'info');
    }
    return autopilotOn;
  }

  function onKeyDown(event) {
    if (event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA')) {
      return;
    }
    if (mode === 'explore' && event.code === 'Escape') {
      event.preventDefault();
      toMenu();
      return;
    }
    if (mode !== 'drive') {
      return;
    }
    if (summaryOpen) {
      return;
    }
    if (paused && event.code === 'Escape' && !event.repeat) {
      resume();
      return;
    }
    if (paused || event.repeat) {
      return;
    }
    if (event.code === 'KeyK') {
      setAutopilot(!autopilotOn, false);
    } else if (autopilotOn && TAKEOVER_KEYS.has(event.code)) {
      setAutopilot(false, false);
    }
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden' && mode === 'drive' && !autopilotOn) {
      pause();
    }
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('pointerdown', onFirstGesture);
  window.addEventListener('keydown', onFirstGesture);
  document.addEventListener('visibilitychange', onVisibility);

  function onCameraChanged() {
    if (!cams) {
      return;
    }
    audio.setView(cams.mode);
    if (cams.mode === 'cab') {
      if (blurBeforeCab === null) {
        blurBeforeCab = app.post.toggles.motionBlur;
        app.post.setToggle('motionBlur', false);
      }
    } else if (blurBeforeCab !== null) {
      app.post.setToggle('motionBlur', blurBeforeCab);
      blurBeforeCab = null;
    }
    app.cameraCut();
  }

  function applyOverride(c) {
    if (!override) {
      return;
    }
    for (let i = 0; i < CONTROL_FIELDS.length; i++) {
      const f = CONTROL_FIELDS[i];
      if (override[f] !== undefined) {
        c[f] = override[f];
      }
    }
    if (override.doorToggle === true) {
      override.doorToggle = false;
    }
    if (override.gearRequest) {
      override.gearRequest = null;
    }
  }

  function updateDrive(dt) {
    if (flushInput) {
      input.read(0, bus.state);
      flushInput = false;
    }
    const c = input.read(dt, bus.state);
    applyOverride(c);
    if (c.pause) {
      pause();
      return;
    }
    if (autoPark) {
      if (!c.handbrake || autopilotOn) {
        autoPark = false;
      } else if (c.throttle > 0.05 || c.gearRequest === 'D' || c.gearRequest === 'R') {
        input.setHandbrake(false);
        c.handbrake = false;
        autoPark = false;
      }
    }
    if (!autopilotOn && bus.state.gear === 'N' && c.throttle > 0.3 && Math.abs(bus.state.speed) < 0.5 && !c.gearRequest && !bus.state.doorTarget) {
      c.gearRequest = 'D';
    }
    if (c.camera) {
      cams.next();
      onCameraChanged();
    }
    if (c.resetLook) {
      cams.resetLook();
    }
    bus.update(dt, c);
    bus.player(player);
    net.update(dt);
    traffic.update(dt, player, crowd);
    cams.update(dt);
    crowd.update(dt, player, traffic);
    session.update(dt);
    audio.update(dt, bus.state);
    hud.update(session, bus.state, route);
    if (minimap) {
      minimap.update(bus.state, route, session.state.nextStop);
    }
    if (restoreMoney) {
      const st = session.state;
      st.earnings = restoreMoney.earnings;
      st.fines = restoreMoney.fines;
      st.money = st.earnings - st.fines;
      restoreMoney = null;
    }
    const hours = ((session.state.clock % 24) + 24) % 24;
    world.clock.hours = hours;
    skyTimer += dt;
    if (skyTimer > SKY_PERIOD) {
      skyTimer = 0;
      setHour(hours);
    }
  }

  function updateExplore(dt) {
    if (!net) {
      return;
    }
    net.update(dt);
    traffic.update(dt, null, crowd);
    crowd.update(dt, null, traffic);
  }

  function frame(dt) {
    const t0 = performance.now();
    if (mode === 'drive') {
      if (!paused && !summaryOpen) {
        updateDrive(dt);
      } else {
        cams.update(0);
      }
    } else if (mode === 'explore') {
      updateExplore(dt);
    }
    frameMs += (performance.now() - t0 - frameMs) * FRAME_AVG;
    if (mode === 'drive') {
      return 'vehicle';
    }
    if (mode === 'explore') {
      return 'free';
    }
    return 'idle';
  }

  function snapshot() {
    const st = session ? session.state : null;
    return {
      v: 1,
      mode: mode === 'loading' ? 'menu' : mode,
      routeId: route ? route.id : menu.config.routeId,
      stopIndex: st ? Math.max(0, st.nextStop) : 0,
      finished: st ? st.finished === true : false,
      money: st ? st.money : 0,
      earnings: st ? st.earnings : 0,
      fines: st ? st.fines : 0,
      timeOfDay: world.clock.hours,
      autopilot: autopilotOn,
      settings: { hour: settings.hour, traffic: settings.traffic, quality: settings.quality, lang: getLang() }
    };
  }

  function teleportToStop(index) {
    if (mode !== 'drive' || !session) {
      return null;
    }
    const pose = session.jumpToStop(Number(index) || 0);
    if (autopilot) {
      autopilot.reset();
    }
    parkBus();
    if (cams) {
      cams.setMode(cams.mode);
    }
    app.cameraCut();
    return pose ? { x: pose.x, z: pose.z, heading: pose.heading, stop: session.state.nextStop } : null;
  }

  function state() {
    const st = session ? session.state : null;
    const bs = bus ? bus.state : null;
    return {
      mode,
      paused,
      summaryOpen,
      busy,
      autopilot: autopilotOn,
      lastError,
      route: route ? { id: route.id, ref: route.ref, from: route.from, to: route.to, stops: route.stops.length } : null,
      settings: { ...settings },
      clock: world.clock.hours,
      session: st
        ? {
            phase: st.phase,
            nextStop: st.nextStop,
            stopCount: st.stopCount,
            servedCount: st.servedCount,
            skippedCount: st.skippedCount,
            onBoard: st.onBoard,
            carried: st.carried,
            earnings: st.earnings,
            fines: st.fines,
            money: st.money,
            progress: st.progress,
            routeLength: st.routeLength,
            offRoute: st.offRoute,
            finished: st.finished,
            result: st.result,
            time: st.time,
            prompt: st.prompt,
            limit: st.limit,
            violations: st.violations.map((v) => ({ kind: v.kind, fine: v.fine, time: v.time })),
            records: st.records.map((r) => ({ index: r.index, status: r.status, boarded: r.boarded, alighted: r.alighted }))
          }
        : null,
      bus: bs
        ? {
            x: bs.x,
            y: bs.y,
            z: bs.z,
            heading: bs.heading,
            speed: bs.speed,
            gear: bs.gear,
            doorsOpen: bs.doorsOpen,
            doorProgress: bs.doorProgress,
            collisionCount: bs.collisionCount,
            onRoad: bs.onRoad,
            odometer: bs.odometer
          }
        : null,
      camera: cams ? cams.mode : null,
      autopilotState: autopilot ? { ...autopilot.state } : null
    };
  }

  function stats() {
    return {
      mode,
      fps: app.fps,
      frameMs: Math.round(frameMs * 100) / 100,
      drawCalls: app.post.stats.drawCalls,
      triangles: app.post.stats.triangles,
      cars: traffic ? traffic.count() : 0,
      walkers: crowd && crowd.stats ? crowd.stats().walkers : 0,
      lanes: net ? net.lanes.length : 0,
      pixelRatio: app.renderer.getPixelRatio()
    };
  }

  async function restore(data) {
    if (!data || typeof data !== 'object') {
      menu.show();
      return;
    }
    if (data.mode === 'drive' && data.routeId !== undefined && data.finished !== true) {
      await start({ ...settings, hour: finiteOr(data.timeOfDay, settings.hour), routeId: data.routeId, autopilot: data.autopilot === true });
      const index = Number(data.stopIndex) || 0;
      if (index > 0) {
        teleportToStop(index);
      }
      if (Number.isFinite(data.earnings) && Number.isFinite(data.fines)) {
        restoreMoney = { earnings: data.earnings, fines: data.fines };
      }
      return;
    }
    if (data.mode === 'explore') {
      await explore({ ...settings });
      return;
    }
    menu.show();
  }

  const api = {
    frame,
    snapshot,
    restore,
    notify(text) {
      if (mode === 'drive' || mode === 'explore') {
        hud.toast(String(text), 'fine');
      }
    },
    get mode() {
      return mode;
    },
    get paused() {
      return paused;
    },
    hooks: {
      start(config) {
        return start(config || {});
      },
      state,
      setAutopilot(on) {
        return setAutopilot(on !== false, true);
      },
      teleportToStop,
      setInput(controls) {
        override = controls && typeof controls === 'object' ? { ...controls } : null;
        return override !== null;
      },
      stats,
      pause,
      resume,
      menu: toMenu,
      explore(config) {
        return explore(config || {});
      }
    }
  };
  return api;
}
