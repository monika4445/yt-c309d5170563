export const ORIGIN_LAT = 40.1772;
export const ORIGIN_LON = 44.5126;
export const METERS_PER_DEG_LAT = 110574;
export const METERS_PER_DEG_LON = 111320 * Math.cos(ORIGIN_LAT * Math.PI / 180);
export const ARARAT_SUMMIT = { lat: 39.7018, lon: 44.2986, height: 5137 };
export const TIMEZONE_HOURS = 4;

export function round1(value) {
  return Math.round(value * 10) / 10;
}

export function toLocal(lat, lon) {
  return {
    x: round1((lon - ORIGIN_LON) * METERS_PER_DEG_LON),
    z: round1((ORIGIN_LAT - lat) * METERS_PER_DEG_LAT)
  };
}

export const ARARAT_LOCAL = toLocal(ARARAT_SUMMIT.lat, ARARAT_SUMMIT.lon);
