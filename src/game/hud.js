import { t, getLang, onLangChange, formatAmd, formatClock, formatDistance, formatDelta, formatMinutes, formatDuration, formatNumber, routeEnds } from './i18n.js';

const FONT_HREF = 'https://fonts.googleapis.com/css2?family=Noto+Sans+Armenian:wght@400;500;600;700;800&family=Noto+Serif+Armenian:wght@600;700&display=swap';
const UPDATE_MS = 80;
const TOAST_MS = 4200;
const TOAST_LIMIT = 4;
const GAUGE_ARC = 75;
const GAUGE_MAX_KMH = 100;
const RPM_MAX = 2400;
const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 5 3 12l7 7v-4.5h11v-5H10z"/></svg>',
  right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5 7 7-7 7v-4.5H3v-5h11z"/></svg>',
  hazard: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 20h20L12 3zm0 5.2 5.6 9.8H6.4L12 8.2z"/></svg>',
  head: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 5c4.4 0 8 3.1 8 7s-3.6 7-8 7V5zM2 7h8v2H2zm0 4h8v2H2zm0 4h8v2H2z"/></svg>',
  doors: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h16v18h-2V5h-5v16h-2V5H6v16H4z"/></svg>',
  person: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="3"/><path d="M8 10h8l1 7h-3l-.5 5h-3L10 17H7z"/></svg>',
  bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22a2.5 2.5 0 0 0 2.5-2.5h-5A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.8V3h-3v1.2A7 7 0 0 0 5 11v5l-2 2v1h18v-1z"/></svg>',
  turnRight: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M14 44V22a6 6 0 0 1 6-6h12V8l12 12-12 12v-8H22v20z"/></svg>',
  turnLeft: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M34 44V22a6 6 0 0 0-6-6H16V8L4 20l12 12v-8h10v20z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>'
};

export function ensureUiStyles() {
  const doc = globalThis.document;
  if (!doc || !doc.head || doc.getElementById('yt-ui-css')) {
    return;
  }
  const pre1 = doc.createElement('link');
  pre1.rel = 'preconnect';
  pre1.href = 'https://fonts.googleapis.com';
  const pre2 = doc.createElement('link');
  pre2.rel = 'preconnect';
  pre2.href = 'https://fonts.gstatic.com';
  pre2.crossOrigin = 'anonymous';
  const font = doc.createElement('link');
  font.rel = 'stylesheet';
  font.href = FONT_HREF;
  const css = doc.createElement('link');
  css.id = 'yt-ui-css';
  css.rel = 'stylesheet';
  css.href = new URL('./ui.css', import.meta.url).href;
  doc.head.append(pre1, pre2, font, css);
}

function el(tag, className, parent, html) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (html !== undefined) {
    node.innerHTML = html;
  }
  if (parent) {
    parent.appendChild(node);
  }
  return node;
}

function setText(node, text) {
  if (node.__v !== text) {
    node.__v = text;
    node.textContent = text;
  }
}

function setFlag(node, name, on) {
  const key = `__f_${name}`;
  const value = on === true;
  if (node[key] !== value) {
    node[key] = value;
    node.classList.toggle(name, value);
  }
}

function setHidden(node, hidden) {
  if (node.__h !== hidden) {
    node.__h = hidden;
    node.hidden = hidden;
  }
}

function setAttr(node, name, value) {
  const key = `__a_${name}`;
  if (node[key] !== value) {
    node[key] = value;
    node.setAttribute(name, value);
  }
}

function setStyle(node, name, value) {
  const key = `__s_${name}`;
  if (node[key] !== value) {
    node[key] = value;
    node.style[name] = value;
  }
}

function setData(node, name, value) {
  if (node.dataset[name] !== value) {
    node.dataset[name] = value;
  }
}

function nowMs() {
  return globalThis.performance && typeof globalThis.performance.now === 'function' ? globalThis.performance.now() : Date.now();
}

function readLights(bs) {
  const src = bs && bs.lights && typeof bs.lights === 'object' ? bs.lights : bs || {};
  const indicator = bs && Number.isFinite(bs.indicator) ? bs.indicator : 0;
  const hazard = src.hazard === true;
  return {
    left: hazard || src.indL === true || src.indicatorLeft === true || indicator < 0,
    right: hazard || src.indR === true || src.indicatorRight === true || indicator > 0,
    hazard,
    head: src.head === true || src.headlights === true
  };
}

function gaugeArc(radius, className) {
  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '60');
  circle.setAttribute('cy', '60');
  circle.setAttribute('r', String(radius));
  circle.setAttribute('pathLength', '100');
  circle.setAttribute('class', className);
  circle.setAttribute('stroke-dasharray', `${GAUGE_ARC} 100`);
  circle.setAttribute('transform', 'rotate(135 60 60)');
  return circle;
}

export function createHud(root) {
  ensureUiStyles();
  const host = root || document.body;
  const hud = el('div', 'yt-hud', host);
  hud.dataset.mode = 'hidden';
  hud.setAttribute('lang', 'hy');

  const drive = el('div', 'yt-drive', hud);
  const top = el('div', 'yt-top', drive);

  const routeChip = el('div', 'yt-route-chip yt-panel', top);
  const pauseBtn = el('button', 'yt-icon-btn yt-pause-btn', routeChip, ICONS.pause);
  pauseBtn.type = 'button';
  const led = el('div', 'yt-led', routeChip);
  const routeTo = el('div', 'yt-route-to', routeChip);
  const routeToHy = el('div', 'yt-hy', routeTo);
  const routeToEn = el('div', 'yt-en', routeTo);
  const clockBox = el('div', 'yt-clock', routeChip);
  const clockLabel = el('span', 'yt-label', clockBox);
  const clockValue = el('b', 'yt-num', clockBox);

  const next = el('section', 'yt-next yt-panel', top);
  const nextLabel = el('div', 'yt-label', next);
  const nextHy = el('div', 'yt-next-hy', next);
  const nextEn = el('div', 'yt-next-en', next);
  const nextMeta = el('div', 'yt-next-meta', next);
  const nextDist = el('span', 'yt-num', nextMeta);
  const nextEta = el('span', 'yt-num', nextMeta);
  const nextSched = el('span', 'yt-num', nextMeta);
  const delay = el('div', 'yt-delay', next);
  const delayLabel = el('span', '', delay);
  const delayValue = el('b', 'yt-num', delay);
  const waitRow = el('div', 'yt-next-flags', next);
  const waiting = el('span', 'yt-flag yt-waiting', waitRow);
  const waitingIcon = el('i', '', waiting, ICONS.person);
  const waitingText = el('span', '', waiting);
  const request = el('span', 'yt-flag yt-request', waitRow);
  el('i', '', request, ICONS.bell);
  const requestText = el('span', '', request);
  waitingIcon.setAttribute('aria-hidden', 'true');

  const mapWrap = el('div', 'yt-map yt-panel', top);
  const minimapCanvas = el('canvas', 'yt-minimap', mapWrap);
  minimapCanvas.setAttribute('role', 'img');

  const turn = el('div', 'yt-turn yt-panel', drive);
  const turnIcon = el('div', 'yt-turn-icon', turn);
  const turnText = el('div', 'yt-turn-text', turn);
  const turnLabel = el('b', '', turnText);
  const turnDist = el('span', 'yt-num', turnText);
  turn.hidden = true;

  const prompt = el('div', 'yt-prompt', drive);
  prompt.setAttribute('role', 'status');
  prompt.hidden = true;
  const offRoute = el('div', 'yt-offroute');
  next.insertBefore(offRoute, nextLabel);
  offRoute.setAttribute('role', 'alert');
  offRoute.hidden = true;

  const toasts = el('div', 'yt-toasts', hud);
  toasts.setAttribute('aria-live', 'polite');

  const left = el('div', 'yt-left yt-panel', drive);
  const paxRow = el('div', 'yt-row yt-pax', left);
  const paxLabel = el('span', 'yt-label', paxRow);
  const paxValue = el('b', 'yt-num', paxRow);
  const paxBar = el('div', 'yt-bar', left);
  const paxFill = el('i', '', paxBar);
  const earnRow = el('div', 'yt-row', left);
  const earnLabel = el('span', 'yt-label', earnRow);
  const earnValue = el('b', 'yt-num yt-money', earnRow);
  const fineRow = el('div', 'yt-row yt-fine-row', left);
  const fineLabel = el('span', 'yt-label', fineRow);
  const fineValue = el('b', 'yt-num yt-fines', fineRow);
  const comfortRow = el('div', 'yt-row', left);
  const comfortLabel = el('span', 'yt-label', comfortRow);
  const comfortValue = el('b', 'yt-num', comfortRow);
  const comfortBar = el('div', 'yt-bar yt-comfort', left);
  const comfortFill = el('i', '', comfortBar);
  const comfortNow = el('b', 'yt-comfort-now', comfortBar);

  const cluster = el('div', 'yt-cluster yt-panel', drive);
  const gauge = document.createElementNS(SVG_NS, 'svg');
  gauge.setAttribute('viewBox', '0 0 120 120');
  gauge.setAttribute('class', 'yt-gauge');
  gauge.setAttribute('aria-hidden', 'true');
  gauge.appendChild(gaugeArc(50, 'yt-gauge-track'));
  const speedArc = gaugeArc(50, 'yt-gauge-speed');
  gauge.appendChild(speedArc);
  gauge.appendChild(gaugeArc(41, 'yt-gauge-track yt-thin'));
  const rpmArc = gaugeArc(41, 'yt-gauge-rpm');
  gauge.appendChild(rpmArc);
  cluster.appendChild(gauge);
  const speedBox = el('div', 'yt-speed', cluster);
  const speedValue = el('b', 'yt-num', speedBox);
  const speedUnit = el('small', '', speedBox);
  const rpmValue = el('small', 'yt-rpm yt-num', speedBox);
  const limit = el('div', 'yt-limit', cluster);
  const limitValue = el('span', 'yt-num', limit);
  const gears = el('div', 'yt-gears', cluster);
  const gearR = el('span', '', gears);
  gearR.textContent = 'R';
  const gearN = el('span', '', gears);
  gearN.textContent = 'N';
  const gearD = el('span', '', gears);
  gearD.textContent = 'D';
  const gearIndex = el('sup', 'yt-num', gearD);
  const lamps = el('div', 'yt-lamps', cluster);
  const lampLeft = el('i', 'yt-lamp yt-lamp-ind', lamps, ICONS.left);
  const lampHead = el('i', 'yt-lamp yt-lamp-head', lamps, ICONS.head);
  const lampDoors = el('i', 'yt-lamp yt-lamp-doors', lamps, ICONS.doors);
  const lampHazard = el('i', 'yt-lamp yt-lamp-hazard', lamps, ICONS.hazard);
  const lampRight = el('i', 'yt-lamp yt-lamp-ind', lamps, ICONS.right);
  const doorText = el('div', 'yt-door-text', cluster);

  const explore = el('div', 'yt-explore yt-panel', hud);
  const exploreTitle = el('b', '', explore);
  const exploreHelp = el('span', '', explore);
  const exploreMenuBtn = el('button', 'yt-btn yt-btn-ghost yt-explore-menu', explore);
  exploreMenuBtn.type = 'button';

  const pause = el('div', 'yt-overlay yt-pause', hud);
  pause.setAttribute('role', 'dialog');
  pause.setAttribute('aria-modal', 'true');
  const pauseCard = el('div', 'yt-card', pause);
  const pauseTitle = el('h2', '', pauseCard);
  pauseTitle.id = 'yt-pause-title';
  pause.setAttribute('aria-labelledby', pauseTitle.id);
  const pauseActions = el('div', 'yt-actions', pauseCard);
  const resumeBtn = el('button', 'yt-btn yt-btn-primary', pauseActions);
  resumeBtn.type = 'button';
  const quitBtn = el('button', 'yt-btn yt-btn-ghost', pauseActions);
  quitBtn.type = 'button';
  const pauseHint = el('p', 'yt-hint', pauseCard);

  const summary = el('div', 'yt-overlay yt-summary', hud);
  summary.setAttribute('role', 'dialog');
  summary.setAttribute('aria-modal', 'true');
  const summaryCard = el('div', 'yt-card yt-summary-card', summary);

  let mode = 'hidden';
  let prevMode = 'drive';
  let last = 0;
  let handlers = {};
  let summaryClose = null;
  let lastSummary = null;
  let routeKey = null;
  let disposed = false;
  const timers = new Set();

  function relabel() {
    hud.setAttribute('lang', getLang());
    setText(clockLabel, t('hud.clock'));
    setText(nextLabel, t('hud.nextStop'));
    setText(paxLabel, t('hud.passengers'));
    setText(earnLabel, t('hud.earnings'));
    setText(fineLabel, t('hud.fines'));
    setText(comfortLabel, t('hud.comfort'));
    setText(speedUnit, t('hud.kmh'));
    setText(requestText, t('hud.stopRequested'));
    setText(exploreTitle, t('hud.explore'));
    setText(exploreHelp, t('hud.exploreHelp'));
    setText(pauseTitle, t('pause.title'));
    setText(resumeBtn, t('pause.resume'));
    setText(quitBtn, t('pause.quit'));
    setText(pauseHint, t('pause.hint'));
    setText(exploreMenuBtn, t('hud.menu'));
    pauseBtn.setAttribute('aria-label', t('hud.pause'));
    pauseBtn.title = t('hud.pause');
    lampLeft.title = t('hud.indicatorLeft');
    lampRight.title = t('hud.indicatorRight');
    lampHazard.title = t('hud.hazard');
    lampHead.title = t('hud.headlights');
    lampDoors.title = t('hud.doors');
    limit.title = t('hud.limit');
    speedBox.title = t('hud.speed');
    gears.title = t('hud.gear');
    nextDist.title = t('hud.distance');
    minimapCanvas.setAttribute('aria-label', t('hud.minimap'));
    routeKey = null;
    last = 0;
    if (lastSummary && mode === 'summary') {
      renderSummary(lastSummary);
    }
  }

  function emit(action) {
    hud.dispatchEvent(new CustomEvent('yt-hud', { bubbles: true, detail: { action } }));
  }

  resumeBtn.addEventListener('click', () => {
    emit('resume');
    if (typeof handlers.onResume === 'function') {
      handlers.onResume();
    } else {
      show(prevMode === 'pause' ? 'drive' : prevMode);
    }
  });
  pauseBtn.addEventListener('click', () => {
    emit('pause');
    if (typeof handlers.onPause === 'function') {
      handlers.onPause();
    }
  });
  exploreMenuBtn.addEventListener('click', () => {
    emit('menu');
    if (typeof handlers.onMenu === 'function') {
      handlers.onMenu();
    }
  });
  quitBtn.addEventListener('click', () => {
    emit('quit');
    if (typeof handlers.onQuit === 'function') {
      handlers.onQuit();
    }
  });

  function show(next) {
    const value = ['drive', 'explore', 'pause', 'summary', 'hidden'].includes(next) ? next : 'hidden';
    if (value !== mode) {
      prevMode = mode;
      mode = value;
    }
    hud.dataset.mode = mode;
    if (mode === 'pause') {
      resumeBtn.focus({ preventScroll: true });
    }
    last = 0;
  }

  function updateRoute(session, route) {
    const r = route || (session && session.route) || null;
    const key = r ? `${r.id}|${getLang()}` : '';
    if (key === routeKey) {
      return;
    }
    routeKey = key;
    if (!r) {
      setText(led, '');
      setText(routeToHy, '');
      setText(routeToEn, '');
      return;
    }
    const ends = routeEnds(r);
    setText(led, String(r.ref || ''));
    setText(routeToHy, ends.to);
    setText(routeToEn, ends.toEn);
    routeChip.title = `${t('hud.route')} ${r.ref}`;
  }

  function promptText(s) {
    if (!s.prompt) {
      return '';
    }
    if (s.prompt === 'prompt.waitDeparture') {
      return t(s.prompt, { time: formatClock(s.promptValue, true) });
    }
    if (s.prompt === 'prompt.stopAhead') {
      return t(s.prompt, { d: formatDistance(s.promptValue) });
    }
    return t(s.prompt);
  }

  function update(session, busState, route) {
    if (disposed || mode === 'hidden') {
      return;
    }
    const now = nowMs();
    if (now - last < UPDATE_MS) {
      return;
    }
    last = now;
    const bs = busState || {};
    const s = session && session.state ? session.state : null;
    updateRoute(session, route);

    const kmh = Math.abs(Number.isFinite(bs.speed) ? bs.speed : 0) * 3.6;
    setText(speedValue, String(Math.round(kmh)));
    setAttr(speedArc, 'stroke-dasharray', `${(GAUGE_ARC * Math.min(1, kmh / GAUGE_MAX_KMH)).toFixed(1)} 100`);
    const rpm = Number.isFinite(bs.rpm) ? bs.rpm : 0;
    setAttr(rpmArc, 'stroke-dasharray', `${(GAUGE_ARC * Math.min(1, rpm / RPM_MAX)).toFixed(1)} 100`);
    setText(rpmValue, `${Math.round(rpm / 50) * 50} ${t('hud.rpm')}`);
    setFlag(rpmArc, 'yt-red', rpm > 2100);
    const gear = bs.gear === 'R' || bs.gear === 'N' ? bs.gear : 'D';
    setFlag(gearR, 'yt-on', gear === 'R');
    setFlag(gearN, 'yt-on', gear === 'N');
    setFlag(gearD, 'yt-on', gear === 'D');
    setText(gearIndex, gear === 'D' && Number.isFinite(bs.gearIndex) && bs.gearIndex > 0 ? String(bs.gearIndex) : '');
    const lights = readLights(bs);
    setFlag(lampLeft, 'yt-blink', lights.left);
    setFlag(lampRight, 'yt-blink', lights.right);
    setFlag(lampHazard, 'yt-blink-red', lights.hazard);
    setFlag(lampHead, 'yt-on', lights.head);
    const doorsOpen = bs.doorsOpen === true || (Number.isFinite(bs.doorProgress) && bs.doorProgress > 0.05);
    setFlag(lampDoors, 'yt-warn', doorsOpen);
    setText(doorText, t('hud.doorsState', { state: doorsOpen ? t('hud.doorsOpen') : t('hud.doorsClosed') }));
    setFlag(doorText, 'yt-warn-text', doorsOpen);

    if (!s) {
      setHidden(next, true);
      setHidden(prompt, true);
      setHidden(turn, true);
      setHidden(offRoute, true);
      return;
    }
    setHidden(next, false);
    setText(clockValue, formatClock(s.clock));
    setText(limitValue, String(s.limit));
    setFlag(limit, 'yt-over', s.speeding === true);
    setFlag(speedBox, 'yt-over', s.speeding === true);

    const k = s.nextStop;
    const records = s.records || [];
    const rec = k >= 0 ? records[k] : null;
    if (rec) {
      const isLast = k === records.length - 1;
      setText(nextLabel, s.atStop ? t('hud.atStop') : isLast ? t('hud.terminus') : t('hud.nextStop'));
      setText(nextHy, rec.name);
      setText(nextEn, rec.nameEn);
      setText(nextDist, formatDistance(s.distanceToNext));
      setText(nextEta, `${t('hud.eta')} ~${formatMinutes(s.etaNext)}`);
      setText(nextSched, t('hud.scheduled', { time: formatClock(s.schedNext) }));
      const status = s.delayStatus || 'onTime';
      setData(delay, 'status', status);
      setText(delayLabel, status === 'late' ? t('hud.late') : status === 'early' ? t('hud.early') : t('hud.onTime'));
      setText(delayValue, formatDelta(s.scheduleDelta));
      setHidden(waiting, !(s.waitingNext > 0));
      setText(waitingText, t('hud.waiting', { n: s.waitingNext }));
      setHidden(request, s.stopRequested !== true);
    } else {
      setText(nextLabel, s.finished ? (s.result === 'completed' ? t('toast.routeDone') : t('toast.routeFailed')) : t('hud.nextStop'));
      setText(nextHy, '');
      setText(nextEn, '');
      setText(nextDist, '');
      setText(nextEta, '');
      setText(nextSched, '');
      setText(delayLabel, '');
      setText(delayValue, '');
      setHidden(waiting, true);
      setHidden(request, true);
    }

    setText(paxValue, `${s.onBoard} / ${s.capacity}`);
    setStyle(paxFill, 'transform', `scaleX(${Math.min(1, s.onBoard / Math.max(1, s.capacity)).toFixed(3)})`);
    setFlag(paxBar, 'yt-full', s.onBoard >= s.capacity * 0.9);
    setText(earnValue, formatAmd(s.earnings));
    setHidden(fineRow, !(s.fines > 0));
    setText(fineValue, formatAmd(-s.fines));
    setText(comfortValue, `${Math.round(s.comfort)}%`);
    setStyle(comfortFill, 'transform', `scaleX(${(Math.max(0, s.comfort) / 100).toFixed(3)})`);
    setData(comfortBar, 'level', s.comfort >= 75 ? 'good' : s.comfort >= 45 ? 'mid' : 'bad');
    setStyle(comfortNow, 'opacity', (s.comfortNow > 0.02 ? Math.min(1, 0.35 + s.comfortNow) : 0).toFixed(1));

    const ptext = promptText(s);
    setHidden(prompt, ptext === '');
    setText(prompt, ptext);
    setData(prompt, 'kind', s.prompt === 'prompt.openDoors' || s.prompt === 'prompt.closeDoors' || s.prompt === 'prompt.depart' ? 'action' : 'info');

    if (s.turnDir !== 0 && !s.offRoute) {
      setHidden(turn, false);
      const dir = s.turnDir > 0 ? 'right' : 'left';
      if (turn.dataset.dir !== dir) {
        turn.dataset.dir = dir;
        turnIcon.innerHTML = dir === 'right' ? ICONS.turnRight : ICONS.turnLeft;
      }
      setText(turnLabel, t(dir === 'right' ? 'turn.right' : 'turn.left'));
      setText(turnDist, t('turn.in', { d: formatDistance(s.turnDist) }));
    } else {
      setHidden(turn, true);
    }
    setHidden(offRoute, !s.offRoute);
    if (s.offRoute) {
      setText(offRoute, t('hud.offRoute', { d: formatDistance(s.offRouteLeft) }));
    }
  }

  function toast(text, kind) {
    if (disposed || !text) {
      return;
    }
    const node = el('div', `yt-toast yt-toast-${kind || 'info'}`, toasts);
    node.textContent = text;
    while (toasts.children.length > TOAST_LIMIT) {
      toasts.removeChild(toasts.firstChild);
    }
    const fade = setTimeout(() => {
      timers.delete(fade);
      node.classList.add('yt-out');
      const drop = setTimeout(() => {
        timers.delete(drop);
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      }, 400);
      timers.add(drop);
    }, kind === 'fine' ? TOAST_MS + 1500 : TOAST_MS);
    timers.add(fade);
  }

  function statCell(parent, label, value, extra) {
    const cell = el('div', `yt-stat${extra ? ` ${extra}` : ''}`, parent);
    const v = el('b', 'yt-num', cell);
    v.textContent = value;
    const l = el('span', '', cell);
    l.textContent = label;
    return cell;
  }

  function renderSummary(data) {
    summaryCard.innerHTML = '';
    const head = el('header', 'yt-sum-head', summaryCard);
    const chip = el('div', 'yt-led', head);
    chip.textContent = String(data.ref || '');
    const titles = el('div', 'yt-sum-titles', head);
    const h2 = el('h2', '', titles);
    h2.id = 'yt-summary-title';
    summary.setAttribute('aria-labelledby', h2.id);
    h2.textContent = t('sum.title');
    const sub = el('p', `yt-sum-result yt-${data.result === 'completed' ? 'good' : 'bad'}`, titles);
    sub.textContent = data.result === 'completed' ? t('sum.completed') : t('sum.failed');
    if (data.failReason) {
      const why = el('p', 'yt-sum-reason', titles);
      why.textContent = t(`sum.reason.${data.failReason}`);
    }
    const route = el('p', 'yt-sum-route', titles);
    route.textContent = `${data.from} → ${data.to}`;

    const stars = el('div', 'yt-stars', summaryCard);
    stars.setAttribute('role', 'img');
    stars.setAttribute('aria-label', t('sum.stars', { n: data.stars }));
    for (let i = 0; i < 5; i++) {
      el('i', i < data.stars ? 'yt-star yt-on' : 'yt-star', stars, ICONS.star);
    }
    const score = el('div', 'yt-score', summaryCard);
    score.textContent = t('sum.scoreLine', { score: data.score });

    const grid = el('div', 'yt-stat-grid', summaryCard);
    statCell(grid, t('sum.stops'), `${data.stopsServed} / ${data.stopsTotal}`);
    statCell(grid, t('sum.passengers'), formatNumber(data.passengersCarried));
    statCell(grid, t('sum.earnings'), formatAmd(data.earnings), 'yt-good');
    statCell(grid, t('sum.fines'), formatAmd(-data.fines), data.fines > 0 ? 'yt-bad' : '');
    statCell(grid, t('sum.net'), formatAmd(data.net), data.net >= 0 ? 'yt-good' : 'yt-bad');
    statCell(grid, t('sum.punctuality'), `${data.punctuality}%`);
    statCell(grid, t('sum.comfort'), `${data.comfort}%`);
    statCell(grid, t('sum.duration'), formatDuration(data.duration));
    statCell(grid, t('sum.distance'), formatDistance(data.distance));

    const vio = el('section', 'yt-sum-section', summaryCard);
    const vh = el('h3', '', vio);
    vh.textContent = t('sum.violations');
    if (!data.violations || data.violations.length === 0) {
      const none = el('p', 'yt-good', vio);
      none.textContent = t('sum.noViolations');
    } else {
      const list = el('ul', 'yt-vio-list', vio);
      for (const v of data.violations) {
        const li = el('li', '', list);
        const name = el('span', '', li);
        name.textContent = `${t(`v.${v.kind}`)} × ${v.count}`;
        const amount = el('b', 'yt-num yt-bad', li);
        amount.textContent = formatAmd(-v.fines);
      }
    }

    if (Array.isArray(data.stops) && data.stops.length > 0) {
      const sec = el('details', 'yt-sum-section yt-sum-stops', summaryCard);
      const sm = el('summary', '', sec);
      sm.textContent = `${t('sum.stopList')} (${data.stops.length})`;
      const table = el('ol', 'yt-stop-list', sec);
      for (const st of data.stops) {
        const li = el('li', `yt-st-${st.status}`, table);
        const nm = el('span', 'yt-st-name', li);
        nm.textContent = st.name;
        const nmEn = el('small', '', nm);
        nmEn.textContent = st.nameEn;
        const when = el('span', 'yt-num', li);
        when.textContent = formatClock(st.scheduled);
        const res = el('b', `yt-num yt-rate-${st.rating || st.status}`, li);
        if (st.delta !== null && st.delta !== undefined) {
          res.textContent = formatDelta(st.delta);
        } else {
          res.textContent = t(`status.${st.status === 'serving' ? 'served' : st.status}`);
        }
      }
    }

    const actions = el('div', 'yt-actions', summaryCard);
    const close = el('button', 'yt-btn yt-btn-primary', actions);
    close.type = 'button';
    close.textContent = t('sum.close');
    close.addEventListener('click', () => {
      emit('close-summary');
      const fn = summaryClose;
      summaryClose = null;
      if (typeof fn === 'function') {
        fn();
      }
    });
    return close;
  }

  function showSummary(data, onClose) {
    if (disposed || !data) {
      return;
    }
    lastSummary = data;
    summaryClose = onClose;
    show('summary');
    const close = renderSummary(data);
    close.focus({ preventScroll: true });
  }

  function setHandlers(next) {
    handlers = next || {};
  }

  const offLang = onLangChange(relabel);
  relabel();

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    offLang();
    for (const id of timers) {
      clearTimeout(id);
    }
    timers.clear();
    if (hud.parentNode) {
      hud.parentNode.removeChild(hud);
    }
  }

  return {
    root: hud,
    minimapCanvas,
    show,
    update,
    toast,
    showSummary,
    setHandlers,
    relabel,
    get mode() {
      return mode;
    },
    dispose
  };
}
