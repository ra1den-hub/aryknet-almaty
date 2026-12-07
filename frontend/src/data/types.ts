import type { FeatureCollection, LineString, MultiLineString, Polygon } from 'geojson';
import type { EngineGraph, LonLat, RuntimeParams } from '../engine/types';

/** `data/areas/<id>/scenarios.json` (architecture §5.5, §18.4). */
export interface Scenario {
  id: string;
  title_key: string;
  rain_mm_h: number;
  duration_min: number;
  clog: Record<string, number>;
  /** Optional camera hints for the jury walkthrough (Miku's scenarios.json). */
  focus?: { edge_id?: string; zone_node_id?: string };
}

export interface BackgroundProps {
  kind: 'street' | 'river' | string;
  highway?: string;
  name?: string;
  /** Rivers: Kazakh name from OSM, null when OSM has none (then `name` is shown). */
  name_kk?: string | null;
}

/** `streets.geojson`: street lines of the area and the rivers (offline basemap). */
export type BackgroundCollection = FeatureCollection<LineString | MultiLineString | Polygon, BackgroundProps>;

export type BBox = [number, number, number, number];

export interface BuildingProps {
  kind: string;
  /** building:levels from OSM; absent for about a quarter of the footprints */
  levels?: number | null;
}

/** `buildings.geojson`: OSM footprints of the frame, drawn under streets and aryks. */
export type BuildingCollection = FeatureCollection<Polygon, BuildingProps>;

/**
 * Outline of an area, closed ring. `frame`: the pilot's rotated rectangle (drawn with corner ticks,
 * DESIGN.md §4.6); `polygon`: an administrative boundary (dashed, no ticks, §10.4).
 */
export interface AreaOutline {
  kind: 'frame' | 'polygon';
  ring: LonLat[];
}

/** DESIGN.md §10: what the frontend derives from an area's graph after loading it. */
export interface AreaTraits {
  /** "Area with outlets": nodes with `outlet_kind` river or collector. */
  drains: boolean;
  /** "Dense area": more than 600 aryks. */
  dense: boolean;
  /** Streets with assumed street drains, most collector nodes first. */
  assumedStreets: { ru: string; kk: string }[];
}

export interface Dataset {
  area: string;
  graph: EngineGraph;
  params: RuntimeParams;
  background: BackgroundCollection;
  /** null when the file is absent: the map simply has no building layer. */
  buildings: BuildingCollection | null;
  scenarios: Scenario[];
  bbox: BBox;
  outline: AreaOutline;
  traits: AreaTraits;
  /** True only when no area is built at all and the dev grid is shown. */
  isMock: boolean;
}
