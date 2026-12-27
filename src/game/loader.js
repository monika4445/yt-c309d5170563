import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const ASSET_DIR = 'assets/';
const DATA_DIR = 'data/';
const GAME_ASSET_KINDS = new Set(['bus', 'car', 'human', 'shelter', 'traffic_light']);

export function createProgress(onUpdate) {
  const entries = new Map();
  let lastReport = 0;

  function totals() {
    let loaded = 0;
    let total = 0;
    for (const entry of entries.values()) {
      loaded += entry.loaded;
      total += Math.max(entry.total, entry.loaded);
    }
    return { loaded, total, files: entries.size };
  }

  function report(force) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastReport < 80) {
      return;
    }
    lastReport = now;
    if (typeof onUpdate === 'function') {
      const t = totals();
      onUpdate(t.loaded, t.total, t.files);
    }
  }

  async function fetchTracked(url) {
    const entry = { loaded: 0, total: 0 };
    entries.set(url, entry);
    const response = await fetch(url);
    if (!response.ok) {
      return response;
    }
    const length = Number(response.headers.get('content-length')) || 0;
    const encoded = response.headers.get('content-encoding');
    if (length > 0 && (!encoded || encoded === 'identity')) {
      entry.total = length;
    }
    report(true);
    if (!response.body || typeof response.body.getReader !== 'function') {
      const buffer = await response.arrayBuffer();
      entry.loaded = buffer.byteLength;
      entry.total = buffer.byteLength;
      report(true);
      return new Response(buffer, { status: response.status, statusText: response.statusText, headers: response.headers });
    }
    const reader = response.body.getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      entry.loaded += value.byteLength;
      report(false);
    }
    entry.total = entry.loaded;
    report(true);
    return new Response(new Blob(chunks), { status: response.status, statusText: response.statusText, headers: response.headers });
  }

  return { fetch: fetchTracked, totals, report };
}

async function fetchJsonWith(fetcher, url) {
  const response = await fetcher(url);
  if (!response.ok) {
    throw new Error(`Failed to load ${url} (HTTP ${response.status})`);
  }
  return response.json();
}

function parseGltf(buffer) {
  const loader = new GLTFLoader();
  return new Promise((resolve, reject) => {
    loader.parse(buffer, ASSET_DIR, resolve, reject);
  });
}

async function loadGlb(fetcher, file) {
  try {
    const response = await fetcher(ASSET_DIR + file);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const buffer = await response.arrayBuffer();
    return await parseGltf(buffer);
  } catch (error) {
    console.warn(`Asset ${file} unavailable, using a procedural fallback`, error);
    return null;
  }
}

function assetList(manifest) {
  const list = manifest && Array.isArray(manifest.assets) ? manifest.assets : [];
  return list.filter((entry) => entry && typeof entry.file === 'string' && !entry.lodOf && GAME_ASSET_KINDS.has(entry.kind));
}

export async function loadGameData(progress) {
  const fetcher = progress && typeof progress.fetch === 'function' ? progress.fetch : (url) => fetch(url);
  const [routes, signalsData, assetsManifest] = await Promise.all([
    fetchJsonWith(fetcher, `${DATA_DIR}routes.json`),
    fetchJsonWith(fetcher, `${DATA_DIR}signals.json`),
    fetchJsonWith(fetcher, `${ASSET_DIR}assets.json`).catch((error) => {
      console.warn('Asset manifest unavailable', error);
      return { assets: [] };
    })
  ]);
  const entries = assetList(assetsManifest);
  const loaded = await Promise.all(entries.map((entry) => loadGlb(fetcher, entry.file)));
  const assets = {};
  entries.forEach((entry, i) => {
    assets[entry.file.replace(/\.glb$/i, '')] = loaded[i];
  });
  return { routes, signalsData, assetsManifest, assets };
}

export function formatBytes(bytes) {
  if (!(bytes > 0)) {
    return '0 MB';
  }
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
