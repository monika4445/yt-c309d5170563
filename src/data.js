export const DATA_DIR = 'data/';

let fetcher = (url) => fetch(url);

export function setDataFetcher(fn) {
  fetcher = typeof fn === 'function' ? fn : (url) => fetch(url);
}

async function fetchResponse(url) {
  const response = await fetcher(url);
  if (!response.ok) {
    throw new Error(`Failed to load ${url} (HTTP ${response.status})`);
  }
  return response;
}

async function fetchJson(name) {
  const response = await fetchResponse(DATA_DIR + name);
  return response.json();
}

async function fetchFloat32(name, meta) {
  const response = await fetchResponse(DATA_DIR + name);
  const buffer = await response.arrayBuffer();
  const expected = meta.cols * meta.rows;
  if (buffer.byteLength !== expected * 4) {
    throw new Error(`${name} has ${buffer.byteLength} bytes, expected ${expected * 4}`);
  }
  return new Float32Array(buffer);
}

function demRaw(meta, values) {
  return { minX: meta.minX, minZ: meta.minZ, cell: meta.cell, cols: meta.cols, rows: meta.rows, values };
}

async function fetchDem(name) {
  const meta = await fetchJson(`${name}.json`);
  const values = await fetchFloat32(`${name}.bin`, meta);
  return demRaw(meta, values);
}

async function fetchOptionalBuffer(name) {
  try {
    const response = await fetcher(DATA_DIR + name);
    return response.ok ? await response.arrayBuffer() : null;
  } catch (error) {
    console.warn(`Skipping ${name}: ${error.message}`);
    return null;
  }
}

export async function loadWorldData() {
  const [city, coreRaw, farRaw, outer] = await Promise.all([
    fetchJson('city-core.json'),
    fetchDem('dem-core'),
    fetchDem('dem-far'),
    fetchOptionalBuffer('city-outer.bin')
  ]);
  return { city, coreRaw, farRaw, outer };
}
