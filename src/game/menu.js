import { t, getLang, setLang, onLangChange, formatAmd, formatKm, routeEnds, routeMode } from './i18n.js';
import { ensureUiStyles } from './hud.js';
import { FARE_AMD } from './transit.js';

const STORAGE_KEY = 'yerevan-transit.menu';
const TIMES = [
  { key: 'morning', hour: 7 },
  { key: 'midday', hour: 13 },
  { key: 'evening', hour: 19 },
  { key: 'night', hour: 22 }
];
const TRAFFIC = ['low', 'normal', 'heavy'];
const QUALITY = ['low', 'medium', 'high'];
const MODE_ORDER = { bus: 0, trolleybus: 1, minibus: 2 };
const FILTERS = ['all', 'bus', 'trolleybus', 'minibus'];
const CONTROLS = [
  [['W', '↑'], 'ctl.throttle'],
  [['S', '↓'], 'ctl.brake'],
  [['A', 'D', '←', '→'], 'ctl.steer'],
  [['Space'], 'ctl.handbrake'],
  [['R', 'N', 'D'], 'ctl.gears'],
  [['O'], 'ctl.doors'],
  [['H'], 'ctl.horn'],
  [['Q', 'E'], 'ctl.indicators'],
  [['F'], 'ctl.hazard'],
  [['L'], 'ctl.lights'],
  [['Shift'], 'ctl.fine'],
  [['C'], 'ctl.camera'],
  [['V'], 'ctl.resetLook'],
  [['K'], 'ctl.autopilot'],
  [['Esc'], 'ctl.pause']
];
const CREDITS = ['Map data © OpenStreetMap contributors (ODbL)', 'Terrain: AWS Terrain Tiles (Mapzen, SRTM)'];
const BUS_CAPACITY = 105;

const TIME_ICONS = {
  morning: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4 24h24v2H4zM16 13a7 7 0 0 1 7 7H9a7 7 0 0 1 7-7zM15 6h2v4h-2zM6.2 10.6l1.4-1.4 2.8 2.8-1.4 1.4zM21.6 12l2.8-2.8 1.4 1.4-2.8 2.8z"/></svg>',
  midday: '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="6"/><path d="M15 2h2v5h-2zM15 25h2v5h-2zM2 15h5v2H2zM25 15h5v2h-5zM5.4 6.8l1.4-1.4 3.5 3.5-1.4 1.4zM21.7 23.1l1.4-1.4 3.5 3.5-1.4 1.4zM5.4 25.2l3.5-3.5 1.4 1.4-3.5 3.5zM21.7 8.9l3.5-3.5 1.4 1.4-3.5 3.5z"/></svg>',
  evening: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4 22h24v2H4zM4 27h24v2H4zM16 12a8 8 0 0 1 8 8H8a8 8 0 0 1 8-8z"/></svg>',
  night: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M20 4a11 11 0 1 0 8 18A12 12 0 0 1 20 4z"/><circle cx="9" cy="7" r="1.3"/><circle cx="5" cy="14" r="1"/></svg>'
};

const SKYLINE = `<svg class="yt-skyline" viewBox="0 0 1200 220" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
<path class="yt-ararat-far" d="M0 220V170l120-10 140-48 70 22 60-26 90 40 120 10 200 2 400-10V220z"/>
<path class="yt-ararat" d="M520 170 700 48l40 18 30-14 140 92 70 26-90 10H470z"/>
<path class="yt-ararat-snow" d="M664 73 700 48l40 18 30-14 40 26-26-6-22 12-22-10-18 12-22-8z"/>
<path class="yt-ararat-small" d="M860 178 930 120l30 14 110 60H840z"/>
<path class="yt-city" d="M0 220V182h40v-22h30v14h26v-30h24v30h30v-12h40v24h22v-40h28v40h30v-20h36v8h40v-26h22v26h44v-16h30v24h50v-34h26v34h34v-18h40v20h36v-44l20-10 20 10v44h30v-22h44v18h40v-30h26v30h36v-14h40v20h44v-26h30v26h40v-36h22v36h34v-12h40v18h40v-24h30v24h46V220z"/>
</svg>`;

const LOGO = `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" class="yt-logo-ring"/><rect x="14" y="18" width="36" height="26" rx="5" class="yt-logo-bus"/><rect x="18" y="22" width="28" height="10" rx="2" class="yt-logo-glass"/><circle cx="22" cy="46" r="4" class="yt-logo-wheel"/><circle cx="42" cy="46" r="4" class="yt-logo-wheel"/><rect x="20" y="36" width="24" height="3" rx="1.5" class="yt-logo-stripe"/></svg>`;

function busSvg(ref) {
  return `<svg class="yt-bus-art" viewBox="0 0 300 96" role="img" aria-hidden="true">
<rect x="6" y="10" width="284" height="70" rx="12" class="yt-bus-body"/>
<rect x="6" y="24" width="276" height="26" rx="4" class="yt-bus-glass"/>
<rect x="250" y="14" width="34" height="8" rx="2" class="yt-bus-led-bg"/>
<text x="267" y="21" class="yt-bus-led">${ref}</text>
<rect x="6" y="62" width="284" height="8" class="yt-bus-skirt"/>
<rect x="6" y="54" width="284" height="2.5" class="yt-bus-pin"/>
<rect x="232" y="24" width="16" height="50" rx="2" class="yt-bus-door"/>
<rect x="140" y="24" width="16" height="50" rx="2" class="yt-bus-door"/>
<rect x="44" y="24" width="16" height="50" rx="2" class="yt-bus-door"/>
<circle cx="80" cy="80" r="12" class="yt-bus-tyre"/><circle cx="80" cy="80" r="5" class="yt-bus-hub"/>
<circle cx="218" cy="80" r="12" class="yt-bus-tyre"/><circle cx="218" cy="80" r="5" class="yt-bus-hub"/>
<rect x="282" y="58" width="8" height="6" rx="2" class="yt-bus-lamp"/>
</svg>`;
}

function readSaved() {
  try {
    const raw = globalThis.localStorage ? globalThis.localStorage.getItem(STORAGE_KEY) : null;
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' ? value : {};
  } catch (error) {
    return {};
  }
}

function writeSaved(value) {
  try {
    if (globalThis.localStorage) {
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    }
  } catch (error) {
    return false;
  }
  return true;
}

function refNumber(ref) {
  const m = /\d+/.exec(String(ref || ''));
  return m ? Number(m[0]) : 9999;
}

function routeList(routes) {
  const list = Array.isArray(routes) ? routes : routes && Array.isArray(routes.routes) ? routes.routes : [];
  return list
    .filter((r) => r && Array.isArray(r.path) && r.path.length > 1 && Array.isArray(r.stops) && r.stops.length > 0)
    .slice()
    .sort((a, b) => {
      const ma = MODE_ORDER[routeMode(a)];
      const mb = MODE_ORDER[routeMode(b)];
      if (ma !== mb) {
        return ma - mb;
      }
      const na = refNumber(a.ref);
      const nb = refNumber(b.ref);
      if (na !== nb) {
        return na - nb;
      }
      return String(a.from || '').localeCompare(String(b.from || ''));
    });
}

function routeLength(route) {
  if (Number.isFinite(route.lengthM)) {
    return route.lengthM;
  }
  let len = 0;
  for (let i = 1; i < route.path.length; i++) {
    len += Math.hypot(route.path[i][0] - route.path[i - 1][0], route.path[i][1] - route.path[i - 1][1]);
  }
  return len;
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

function normalise(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ');
}

export function createMenu(root, options = {}) {
  ensureUiStyles();
  const host = root || document.body;
  const routes = routeList(options.routes);
  const saved = Object.assign({}, readSaved(), options.initial && typeof options.initial === 'object' ? options.initial : {});
  const uid = `yt${Math.floor(Math.random() * 1e6)}`;
  const config = {
    routeId: routes.some((r) => r.id === saved.routeId) ? saved.routeId : routes.length > 0 ? routes[0].id : null,
    vehicle: 'bus',
    hour: TIMES.some((x) => x.hour === saved.hour) ? saved.hour : 13,
    traffic: TRAFFIC.includes(saved.traffic) ? saved.traffic : 'normal',
    quality: QUALITY.includes(saved.quality) ? saved.quality : QUALITY.includes(options.quality) ? options.quality : 'medium'
  };
  let filter = 'all';
  let query = '';
  let disposed = false;

  const menu = el('div', 'yt-menu', host);
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-modal', 'true');
  menu.setAttribute('aria-labelledby', `${uid}-title`);
  menu.hidden = true;
  el('div', 'yt-menu-sky', menu, SKYLINE);
  const inner = el('div', 'yt-menu-inner', menu);

  const head = el('header', 'yt-menu-head', inner);
  const brand = el('div', 'yt-brand', head);
  el('div', 'yt-logo', brand, LOGO);
  const brandText = el('div', 'yt-brand-text', brand);
  const title = el('h1', 'yt-title', brandText);
  title.id = `${uid}-title`;
  const subtitle = el('p', 'yt-subtitle', brandText);
  const langBtn = el('button', 'yt-btn yt-btn-chip yt-lang', head);
  langBtn.type = 'button';
  const tagline = el('p', 'yt-tagline', inner);

  const grid = el('div', 'yt-menu-grid', inner);

  const routesCard = el('section', 'yt-card yt-routes', grid);
  routesCard.setAttribute('aria-labelledby', `${uid}-routes`);
  const routesTitle = el('h2', '', routesCard);
  routesTitle.id = `${uid}-routes`;
  const tools = el('div', 'yt-route-tools', routesCard);
  const searchLabel = el('label', 'yt-search', tools);
  const searchText = el('span', 'yt-sr', searchLabel);
  const search = el('input', '', searchLabel);
  search.type = 'search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  const filters = el('div', 'yt-filters', tools);
  filters.setAttribute('role', 'radiogroup');
  const filterInputs = FILTERS.map((name) => {
    const label = el('label', 'yt-chip', filters);
    const input = el('input', '', label);
    input.type = 'radio';
    input.name = `${uid}-filter`;
    input.value = name;
    input.checked = name === filter;
    const span = el('span', '', label);
    input.addEventListener('change', () => {
      if (input.checked) {
        filter = name;
        applyFilter();
      }
    });
    return { name, input, span };
  });
  const busOnly = el('p', 'yt-note', routesCard);
  const list = el('div', 'yt-route-list', routesCard);
  list.setAttribute('role', 'radiogroup');
  list.setAttribute('aria-labelledby', `${uid}-routes`);
  const empty = el('p', 'yt-empty', routesCard);
  empty.hidden = true;

  const items = routes.map((route) => {
    const mode = routeMode(route);
    const label = el('label', 'yt-route', list);
    const input = el('input', '', label);
    input.type = 'radio';
    input.name = `${uid}-route`;
    input.value = String(route.id);
    input.checked = route.id === config.routeId;
    const ref = el('span', 'yt-ref', label);
    ref.dataset.mode = mode;
    ref.textContent = route.ref;
    const main = el('span', 'yt-route-main', label);
    const hy = el('b', '', main);
    const en = el('small', '', main);
    const meta = el('span', 'yt-route-meta', label);
    input.addEventListener('change', () => {
      if (input.checked) {
        config.routeId = route.id;
        persist();
        renderSelected();
      }
    });
    const ends = routeEnds(route);
    const haystack = normalise(`${route.ref} ${ends.from} ${ends.to} ${ends.fromEn} ${ends.toEn} ${route.nameEn || ''}`);
    return { route, mode, label, input, hy, en, meta, ends, haystack };
  });

  const setup = el('section', 'yt-card yt-setup', grid);
  const vehicle = el('div', 'yt-vehicle', setup);
  const vehicleTitle = el('h2', '', vehicle);
  const vehicleArt = el('div', 'yt-vehicle-art', vehicle);
  const vehicleName = el('b', 'yt-vehicle-name', vehicle);
  const vehicleSpec = el('span', 'yt-vehicle-spec', vehicle);
  const vehicleMore = el('span', 'yt-vehicle-more', vehicle);

  function segmented(name, values, current, labelKey, icon) {
    const field = el('fieldset', 'yt-seg', setup);
    const legend = el('legend', '', field);
    const row = el('div', 'yt-seg-row', field);
    const entries = values.map((value) => {
      const label = el('label', 'yt-seg-item', row);
      const input = el('input', '', label);
      input.type = 'radio';
      input.name = `${uid}-${name}`;
      input.value = String(value.key || value);
      input.checked = (value.hour !== undefined ? value.hour : value) === current;
      if (icon) {
        el('i', 'yt-seg-icon', label, TIME_ICONS[value.key]);
      }
      const span = el('span', '', label);
      return { value, input, span };
    });
    return { field, legend, entries, labelKey };
  }

  const timeSeg = segmented('time', TIMES, config.hour, 'menu.time', true);
  const trafficSeg = segmented('traffic', TRAFFIC, config.traffic, 'menu.traffic', false);
  const qualitySeg = segmented('quality', QUALITY, config.quality, 'menu.quality', false);
  for (const entry of timeSeg.entries) {
    entry.input.addEventListener('change', () => {
      if (entry.input.checked) {
        config.hour = entry.value.hour;
        persist();
      }
    });
  }
  for (const entry of trafficSeg.entries) {
    entry.input.addEventListener('change', () => {
      if (entry.input.checked) {
        config.traffic = entry.value;
        persist();
      }
    });
  }
  for (const entry of qualitySeg.entries) {
    entry.input.addEventListener('change', () => {
      if (entry.input.checked) {
        config.quality = entry.value;
        persist();
      }
    });
  }

  const selected = el('div', 'yt-selected', setup);
  const selectedLabel = el('span', 'yt-label', selected);
  const selectedRow = el('div', 'yt-selected-row', selected);
  const selectedRef = el('span', 'yt-ref', selectedRow);
  const selectedMain = el('span', 'yt-route-main', selectedRow);
  const selectedHy = el('b', '', selectedMain);
  const selectedEn = el('small', '', selectedMain);
  const selectedMeta = el('span', 'yt-selected-meta', selected);
  const actions = el('div', 'yt-actions yt-menu-actions', setup);
  const startBtn = el('button', 'yt-btn yt-btn-primary yt-start', actions);
  startBtn.type = 'button';
  const exploreBtn = el('button', 'yt-btn yt-btn-ghost yt-explore-btn', actions);
  exploreBtn.type = 'button';
  const exploreLabel = el('span', '', exploreBtn);
  const exploreHint = el('small', '', exploreBtn);
  const demoBtn = el('button', 'yt-btn yt-btn-ghost yt-demo-btn', actions);
  demoBtn.type = 'button';
  const demoLabel = el('span', '', demoBtn);
  const demoHint = el('small', '', demoBtn);

  const controlsCard = el('section', 'yt-card yt-controls', grid);
  controlsCard.setAttribute('aria-labelledby', `${uid}-controls`);
  const controlsTitle = el('h2', '', controlsCard);
  controlsTitle.id = `${uid}-controls`;
  const keys = el('dl', 'yt-keys', controlsCard);
  const keyLabels = CONTROLS.map(([combo, key]) => {
    const dt = el('dt', '', keys);
    for (const k of combo) {
      const kbd = el('kbd', '', dt);
      kbd.textContent = k;
    }
    const dd = el('dd', '', keys);
    return { dd, key };
  });
  const cabMouse = el('p', 'yt-note', controlsCard);
  const gamepad = el('p', 'yt-note', controlsCard);
  const coarse = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;
  const keyboardNote = coarse ? el('p', 'yt-note yt-keyboard-note', setup) : null;

  const footer = el('footer', 'yt-credits', inner);
  for (const line of CREDITS) {
    const span = el('span', '', footer);
    span.textContent = line;
  }

  function persist() {
    writeSaved({ routeId: config.routeId, hour: config.hour, traffic: config.traffic, quality: config.quality });
  }

  function currentRoute() {
    return routes.find((r) => r.id === config.routeId) || null;
  }

  function metaText(item) {
    const len = t('menu.km', { km: formatKm(routeLength(item.route)) });
    const stops = t('menu.stops', { n: item.route.stops.length });
    return `${len} · ${stops} · ${t(`mode.${item.mode}`)}`;
  }

  function renderSelected() {
    const route = currentRoute();
    const item = items.find((x) => x.route === route);
    if (!route || !item) {
      selected.hidden = true;
      startBtn.disabled = true;
      demoBtn.disabled = true;
      vehicleArt.innerHTML = busSvg('');
      return;
    }
    selected.hidden = false;
    startBtn.disabled = false;
    demoBtn.disabled = false;
    selectedRef.textContent = route.ref;
    selectedRef.dataset.mode = item.mode;
    selectedHy.textContent = `${item.ends.from} → ${item.ends.to}`;
    selectedEn.textContent = `${item.ends.fromEn} → ${item.ends.toEn}`;
    selectedMeta.textContent = `${metaText(item)} · ${t('menu.fare', { fare: formatAmd(FARE_AMD) })}`;
    vehicleArt.innerHTML = busSvg(String(route.ref).replace(/[<>&"]/g, ''));
  }

  function applyFilter() {
    const q = normalise(query.trim());
    let shown = 0;
    for (const item of items) {
      const okMode = filter === 'all' || item.mode === filter;
      const okText = q === '' || item.haystack.includes(q);
      const show = okMode && okText;
      item.label.hidden = !show;
      if (show) {
        shown++;
      }
    }
    empty.hidden = shown > 0;
  }

  function relabel() {
    menu.setAttribute('lang', getLang());
    title.textContent = t('app.title');
    subtitle.textContent = t('app.subtitle');
    tagline.textContent = t('app.tagline');
    langBtn.textContent = t('lang.switch');
    langBtn.setAttribute('aria-label', `${t('lang.label')}: ${t('lang.switch')}`);
    routesTitle.textContent = t('menu.routes');
    searchText.textContent = t('menu.searchLabel');
    search.placeholder = t('menu.search');
    for (const f of filterInputs) {
      f.span.textContent = f.name === 'all' ? t('menu.filterAll') : t(`mode.${f.name}`);
    }
    busOnly.textContent = t('menu.busOnly');
    empty.textContent = t('menu.noRoutes');
    for (const item of items) {
      item.hy.textContent = `${item.ends.from} → ${item.ends.to}`;
      item.en.textContent = `${item.ends.fromEn} → ${item.ends.toEn}`;
      item.meta.textContent = metaText(item);
      item.input.setAttribute('aria-label', `${t('menu.route')} ${item.route.ref}: ${item.ends.from} → ${item.ends.to}`);
    }
    vehicleTitle.textContent = t('menu.vehicle');
    vehicleName.textContent = t('menu.vehicleName');
    vehicleSpec.textContent = t('menu.vehicleSpec', { cap: BUS_CAPACITY });
    vehicleMore.textContent = t('menu.vehicleMore');
    timeSeg.legend.textContent = t('menu.time');
    for (const e of timeSeg.entries) {
      e.span.textContent = t(`time.${e.value.key}`);
    }
    trafficSeg.legend.textContent = t('menu.traffic');
    for (const e of trafficSeg.entries) {
      e.span.textContent = t(`traffic.${e.value}`);
    }
    qualitySeg.legend.textContent = t('menu.quality');
    for (const e of qualitySeg.entries) {
      e.span.textContent = t(`quality.${e.value}`);
    }
    selectedLabel.textContent = t('menu.selected');
    startBtn.textContent = t('menu.start');
    exploreLabel.textContent = t('menu.explore');
    exploreHint.textContent = t('menu.exploreHint');
    demoLabel.textContent = t('menu.demo');
    demoHint.textContent = t('menu.demoHint');
    controlsTitle.textContent = t('menu.controls');
    for (const k of keyLabels) {
      k.dd.textContent = t(k.key);
    }
    gamepad.textContent = t('menu.gamepad');
    cabMouse.textContent = t('ctl.cabMouse');
    if (keyboardNote) {
      keyboardNote.textContent = t('menu.keyboardNeeded');
    }
    renderSelected();
  }

  function onSearch() {
    query = search.value;
    applyFilter();
  }

  function onLang() {
    setLang(getLang() === 'hy' ? 'en' : 'hy');
  }

  function onStartClick() {
    const route = currentRoute();
    if (!route) {
      return;
    }
    persist();
    if (typeof options.onStart === 'function') {
      options.onStart({ routeId: route.id, vehicle: 'bus', hour: config.hour, traffic: config.traffic, quality: config.quality });
    }
  }

  function onDemoClick() {
    const route = currentRoute();
    if (!route) {
      return;
    }
    persist();
    if (typeof options.onDemo === 'function') {
      options.onDemo({ routeId: route.id, vehicle: 'bus', hour: config.hour, traffic: config.traffic, quality: config.quality, autopilot: true });
    }
  }

  function onExploreClick() {
    persist();
    if (typeof options.onExplore === 'function') {
      options.onExplore({ hour: config.hour, traffic: config.traffic, quality: config.quality });
    }
  }

  function onKey(event) {
    if (event.key === 'Enter' && event.target && event.target.name === `${uid}-route`) {
      event.preventDefault();
      onStartClick();
    }
  }

  search.addEventListener('input', onSearch);
  langBtn.addEventListener('click', onLang);
  startBtn.addEventListener('click', onStartClick);
  exploreBtn.addEventListener('click', onExploreClick);
  demoBtn.addEventListener('click', onDemoClick);
  menu.addEventListener('keydown', onKey);
  const offLang = onLangChange(relabel);
  relabel();
  applyFilter();

  function show() {
    if (disposed) {
      return;
    }
    menu.hidden = false;
    const item = items.find((x) => x.route.id === config.routeId);
    if (item) {
      item.label.scrollIntoView({ block: 'nearest' });
    }
    startBtn.focus({ preventScroll: true });
  }

  function hide() {
    menu.hidden = true;
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    offLang();
    search.removeEventListener('input', onSearch);
    langBtn.removeEventListener('click', onLang);
    startBtn.removeEventListener('click', onStartClick);
    exploreBtn.removeEventListener('click', onExploreClick);
    demoBtn.removeEventListener('click', onDemoClick);
    menu.removeEventListener('keydown', onKey);
    if (menu.parentNode) {
      menu.parentNode.removeChild(menu);
    }
  }

  return {
    root: menu,
    show,
    hide,
    dispose,
    get config() {
      return { ...config };
    },
    get visible() {
      return !menu.hidden;
    }
  };
}
