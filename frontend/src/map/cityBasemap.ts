/**
 * City basemap: OpenFreeMap vector tiles (OpenMapTiles schema, free, no key) under the local style,
 * so the pilot area sits inside a dim city instead of an empty dark field.
 *
 * Only `fill` and `line` layers: no glyphs, no sprites (CSP, offline). Colours are DESIGN.md §4.6;
 * nothing is brighter than `--map-street-major`, water is a dark navy that never competes with
 * the aryks. Roads, buildings and rivers use exactly the paints of the local layers
 * (`streets.geojson`, `buildings.geojson`), which are drawn on top: where both exist they coincide,
 * so there is no seam at the edge of the local data and no visible double outline.
 * (A knockout of the basemap under the local data was tried: city parks then stopped at its edge.)
 *
 * `VITE_BASEMAP=off` builds without it (no external requests at all); default `openfreemap`.
 */
import type { ExpressionSpecification, LayerSpecification, SourceSpecification } from 'maplibre-gl';
import { OSM_CREDIT } from './attribution';
import type { MapTokens } from './mapTokens';
import { BUILDING_FILL_OPACITY, MAJOR_HIGHWAYS, STREET_WIDTH, buildingFillColor, riverPaint } from './style';

export const BASEMAP_ENABLED = (import.meta.env.VITE_BASEMAP ?? 'openfreemap') !== 'off';

/** TileJSON, not a tile template: the tile path carries a build date that OpenFreeMap rotates. */
const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
/** Ends with the shared OSM credit, so the local layers' copy of it is not shown twice. */
const ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
  `<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> ${OSM_CREDIT}`;

/** DESIGN.md §4.6, "OpenFreeMap dark, recoloured": values not in tokens.css. */
const COLOR = {
  water: '#0A1B33',
  park: '#0A1F2B',
} as const;

/** OpenMapTiles stores heights in metres; the local buildings use storeys. */
const METRES_PER_LEVEL = 3;
/** Roads below this zoom are only the major ones: the city reads as a grid, not as noise. */
const MINOR_ROADS_MIN_ZOOM = 13;
const BUILDINGS_MIN_ZOOM = 14;
const PARK_OPACITY = 0.8;

export const CITY_SRC = 'city';

export const CITY_LAYER = {
  water: 'city-water',
  park: 'city-park',
  buildings: 'city-buildings',
  waterway: 'city-waterway',
  roadMinor: 'city-road-minor',
  roadMajor: 'city-road-major',
} as const;

export const CITY_LAYER_IDS: readonly string[] = Object.values(CITY_LAYER);

const notTunnel: ExpressionSpecification = ['!=', ['get', 'brunnel'], 'tunnel'];

export const CITY_SOURCE: SourceSpecification = { type: 'vector', url: TILEJSON_URL, attribution: ATTRIBUTION };

export function cityLayers(t: MapTokens): LayerSpecification[] {
  return [
    { id: CITY_LAYER.water, type: 'fill', source: CITY_SRC, 'source-layer': 'water', filter: notTunnel, paint: { 'fill-color': COLOR.water } },
    {
      id: CITY_LAYER.park,
      type: 'fill',
      source: CITY_SRC,
      // city parks and squares are landcover grass/wood here; the `park` layer holds protected areas
      'source-layer': 'landcover',
      filter: ['in', ['get', 'class'], ['literal', ['grass', 'wood']]],
      paint: { 'fill-color': COLOR.park, 'fill-opacity': PARK_OPACITY },
    },
    {
      id: CITY_LAYER.buildings,
      type: 'fill',
      source: CITY_SRC,
      'source-layer': 'building',
      minzoom: BUILDINGS_MIN_ZOOM,
      paint: {
        'fill-color': buildingFillColor(t, ['/', ['coalesce', ['get', 'render_height'], METRES_PER_LEVEL], METRES_PER_LEVEL]),
        'fill-opacity': BUILDING_FILL_OPACITY,
      },
    },
    {
      id: CITY_LAYER.waterway,
      type: 'line',
      source: CITY_SRC,
      'source-layer': 'waterway',
      // not ditch/drain: in Almaty those are often the aryks themselves, which are ours to draw
      filter: ['all', notTunnel, ['in', ['get', 'class'], ['literal', ['river', 'canal']]]],
      paint: riverPaint(t),
    },
    {
      id: CITY_LAYER.roadMinor,
      type: 'line',
      source: CITY_SRC,
      'source-layer': 'transportation',
      minzoom: MINOR_ROADS_MIN_ZOOM,
      filter: ['all', notTunnel, ['in', ['get', 'class'], ['literal', ['minor', 'service']]]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t['--map-street-minor'], 'line-width': STREET_WIDTH.minor },
    },
    {
      id: CITY_LAYER.roadMajor,
      type: 'line',
      source: CITY_SRC,
      'source-layer': 'transportation',
      filter: ['all', notTunnel, ['in', ['get', 'class'], ['literal', MAJOR_HIGHWAYS]]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t['--map-street-major'], 'line-width': STREET_WIDTH.major },
    },
  ];
}
