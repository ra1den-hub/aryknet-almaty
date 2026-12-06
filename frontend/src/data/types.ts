import type { FeatureCollection, LineString, MultiLineString, Polygon } from 'geojson';
import type { EngineGraph, RuntimeParams } from '../engine/types';

/** `data/scenarios.json` (architecture §5.5). */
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
}

/** `data/streets.geojson`: all street lines of the frame plus the river (offline basemap). */
export type BackgroundCollection = FeatureCollection<LineString | MultiLineString | Polygon, BackgroundProps>;

export type BBox = [number, number, number, number];

export interface BuildingProps {
  kind: string;
  /** building:levels from OSM; absent for about a quarter of the footprints */
  levels?: number | null;
}

/** `data/buildings.geojson`: OSM footprints of the frame, drawn under streets and aryks. */
export type BuildingCollection = FeatureCollection<Polygon, BuildingProps>;

export interface Dataset {
  graph: EngineGraph;
  params: RuntimeParams;
  background: BackgroundCollection;
  /** null when the file is absent: the map simply has no building layer. */
  buildings: BuildingCollection | null;
  scenarios: Scenario[];
  bbox: BBox;
  /** True while Miku's real `aryk_graph.geojson` is not in `data/` yet. */
  isMock: boolean;
}
