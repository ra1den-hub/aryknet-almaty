/**
 * Contract types for the ArykNet engine.
 * Source of truth: docs/architecture.md §5.3 (graph), §5.4 (params), §6.3 (result).
 * Mirrors backend/app/schemas.py; the golden test keeps the two in sync.
 */

export type LonLat = [number, number];

export type WidthClass = 'narrow' | 'medium' | 'wide';
export type ArykType = 'open' | 'pipe' | 'concreted';
export type ArykSource = 'osm' | 'generated';
export type ArykSide = 'left' | 'right';
/**
 * Where an outlet sends the water it takes (architecture §18.4). `boundary`: aryks continue beyond
 * the area (the pilot's only kind); `river`: a bridge or a river bank (OSM data); `collector`: an
 * assumed street drain that passes its overflow further down the street.
 */
export type OutletKind = 'boundary' | 'river' | 'collector';
export const OUTLET_KINDS: readonly OutletKind[] = ['boundary', 'river', 'collector'];

export interface NodeProps {
  kind: 'node';
  id: string;
  elev_m: number;
  order: number;
  label: string;
  /** Kazakh label (optional, UI only). */
  label_kk?: string;
  streets: string[];
  catchment_m2: number;
  is_outlet: boolean;
  outlet_capacity_lps: number;
  is_sink: boolean;
  surface_to: string | null;
  /** Share of the street flow taken into the node (§18.4); null: `runtime.inlet_fraction`. */
  inlet_fraction: number | null;
  /** Kind of an outlet; null for other nodes. An outlet without the field is `boundary`. */
  outlet_kind: OutletKind | null;
  /** Part of a boundary outlet's capacity that is an assumed street drain; 0 when absent. */
  assumed_capacity_lps: number;
  /** River name of a `river` outlet (UI only). */
  river?: string;
  /** `bridge` or `valley` for a `river` outlet (UI only). */
  river_link?: string;
  /** `osm` (river outlets) or `generated` (assumed drains); absent in the pilot. */
  source?: ArykSource;
}

export interface ArykProps {
  kind: 'aryk';
  id: string;
  from: string;
  to: string;
  street: string;
  street_kk: string;
  side: ArykSide;
  width_class: WidthClass;
  type: ArykType;
  base_capacity_lps: number;
  k_clog: number;
  source: ArykSource;
  length_m: number;
  slope: number;
}

export interface StreetProps {
  kind: 'street';
  id: string;
  a: string;
  b: string;
  name: string;
  /** Kazakh name (optional, UI only). */
  name_kk?: string;
  highway: string;
  length_m: number;
}

export interface GraphMeta {
  area: string;
  bbox: [number, number, number, number];
  area_m2: number;
  osm_base: string;
  elevation_source: string;
  params_version: string;
  [extra: string]: unknown;
}

/** Indexed graph: everything the engines need, geometry kept only for the map. */
export interface EngineNode extends NodeProps {
  lon: number;
  lat: number;
}

export interface EngineAryk extends ArykProps {
  coords: LonLat[];
}

export interface EngineStreet extends StreetProps {
  coords: LonLat[];
}

export interface EngineGraph {
  meta: GraphMeta;
  /** Sorted by `order` (ties by id) — the traversal order of §6.1. */
  nodes: EngineNode[];
  nodeById: ReadonlyMap<string, EngineNode>;
  /** Sorted by id. */
  aryks: EngineAryk[];
  arykById: ReadonlyMap<string, EngineAryk>;
  /** Outgoing aryks of each node, sorted by id (fixed summation order). */
  outgoing: ReadonlyMap<string, EngineAryk[]>;
  streets: EngineStreet[];
  streetById: ReadonlyMap<string, EngineStreet>;
}

export interface RuntimeParams {
  rain_presets_mm_h: number[];
  default_rain_mm_h: number;
  default_duration_min: number;
  runoff_coeff: number;
  inlet_fraction: number;
  zone_min_volume_m3: number;
  zone_levels_m3: number[];
  street_flow_min_lps: number;
  recommend: {
    min_contribution_m3: number;
    min_contribution_share: number;
    top_overloaded: number;
  };
}

export interface ModelParams {
  version: string;
  runtime: RuntimeParams;
  build?: unknown;
}

export interface SimInput {
  rain_mm_h: number;
  duration_min: number;
  /** edge id → k_clog (0..1); overrides the edge's own `k_clog`. */
  clog: Record<string, number>;
}

export interface EdgeResult {
  flow_lps: number;
  capacity_lps: number;
  load: number;
  k_clog: number;
}

export interface NodeResult {
  q_local_lps: number;
  aryk_in_lps: number;
  surface_in_lps: number;
  spill_lps: number;
  surface_out_lps: number;
  ponded_lps: number;
  to_collector_lps: number;
}

export interface SurfaceLink {
  from: string;
  to: string;
  /** null when no street feature joins the pair (should not happen in built graphs). */
  street_id: string | null;
  flow_lps: number;
}

export type ZoneKind = 'sink' | 'outlet';

export interface Zone {
  node_id: string;
  lon: number;
  lat: number;
  label: string;
  kind: ZoneKind;
  inflow_lps: number;
  volume_m3: number;
  level: number;
}

export interface Totals {
  runoff_m3: number;
  to_collector_m3: number;
  ponded_m3: number;
  balance_error_lps: number;
}

export type RecommendationAction = 'clean' | 'rebuild';

export interface Recommendation {
  node_id: string;
  action: RecommendationAction;
  volume_m3: number;
  volume_clean_m3: number;
  clean_reduces_m3: number;
  clean_edges: { edge_id: string; reduces_m3: number }[];
  overloaded_edges: { edge_id: string; load: number; spill_lps: number }[];
  gap_nodes: string[];
}

export interface SimResult {
  model_version: string;
  input: SimInput;
  edges: Record<string, EdgeResult>;
  nodes: Record<string, NodeResult>;
  surface_links: SurfaceLink[];
  zones: Zone[];
  totals: Totals;
}

export interface RunResult extends SimResult {
  recommendations: Recommendation[];
}

/** Volumes of `drainBreakdown`, m³ over the run. `street` = `street_sink` + `street_boundary`. */
export interface DrainVolumes {
  river: number;
  collector: number;
  boundary: number;
  street: number;
  street_sink: number;
  street_boundary: number;
}

/** Where the runoff of a run went (architecture §18.4/§18.5); shares are of `runoff_m3`. */
export interface DrainBreakdown {
  runoff_m3: number;
  m3: DrainVolumes;
  share: DrainVolumes;
}
