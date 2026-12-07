/**
 * Data credits of the map. The OSM credit is one shared link: the city basemap carries the very
 * same string, and MapLibre drops an attribution that is a substring of another one. So with
 * the basemap on, "© OpenStreetMap contributors" is shown once; offline it comes from here.
 */
export const OSM_CREDIT =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>';

/**
 * Credits of the local layers from the graph's `meta.attribution` ("© OpenStreetMap contributors
 * (ODbL); SRTM 30 m via OpenTopoData"): the shared OSM link first, then every other source.
 */
export function localAttribution(fromMeta: unknown): string[] {
  const parts = typeof fromMeta === 'string' ? fromMeta.split(';').map((p) => p.trim()) : [];
  return [OSM_CREDIT, ...parts.filter((p) => p && !/openstreetmap/i.test(p))];
}
