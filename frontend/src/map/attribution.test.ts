import { describe, expect, it } from 'vitest';
import { CITY_SOURCE } from './cityBasemap';
import { localAttribution, OSM_CREDIT } from './attribution';

describe('map attribution', () => {
  it('splits the graph credits into the shared OSM link and the other sources', () => {
    expect(localAttribution('© OpenStreetMap contributors (ODbL); SRTM 30 m via OpenTopoData')).toEqual([OSM_CREDIT, 'SRTM 30 m via OpenTopoData']);
    expect(localAttribution(undefined)).toEqual([OSM_CREDIT]);
  });

  it('the city basemap carries the very same OSM link, so MapLibre shows it once', () => {
    // MapLibre drops an attribution that is a substring of another one (AttributionControl)
    expect(String(CITY_SOURCE.type === 'vector' ? CITY_SOURCE.attribution : '')).toContain(OSM_CREDIT);
  });
});
