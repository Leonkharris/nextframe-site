// Shared world frame. Every module uses this and nothing else for geography.
//   x = metres EAST of the site     z = metres SOUTH of the site     y = metres above the house pad
// So north is -z, the city (LA basin) is +z, the canyon is -z, the pool side is +x.
export const SITE = { lat: 34.09881, lon: -118.37892, elevation: 283.44 }; // ridge above Sunset Strip
export const M_PER_DEG_LAT = 110540;
export const M_PER_DEG_LON = 111320 * Math.cos((SITE.lat * Math.PI) / 180);

export function llToXZ(lat, lon) {
  return [(lon - SITE.lon) * M_PER_DEG_LON, -(lat - SITE.lat) * M_PER_DEG_LAT];
}
export function xzToLL(x, z) {
  return [SITE.lat - z / M_PER_DEG_LAT, SITE.lon + x / M_PER_DEG_LON];
}
// Compass azimuth (degrees clockwise from north) + altitude (degrees above horizon) -> unit vector in world frame.
export function azAltToDir(azDeg, altDeg) {
  const az = (azDeg * Math.PI) / 180, alt = (altDeg * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt)];
}
