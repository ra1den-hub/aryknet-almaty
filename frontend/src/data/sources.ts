/**
 * Raw `data/areas/<id>/` files of the map page (architecture §18.3), fetched once per area and shared.
 *
 * This module is deliberately tiny and lives in the entry chunk: `preloadMap()` starts these
 * requests together with the map page chunk instead of after it (one waterfall step less).
 * Validation and indexing stay in `dataset.ts`, inside the map page chunk.
 *
 * Every file is discovered with `import.meta.glob`, so each one is its own lazy chunk: opening the
 * pilot never downloads another area. Which areas exist is decided by `areas.ts` (registry order
 * from `data/areas.json`, "built" = it has a graph). A missing required file of a requested area is
 * an error the page shows with a retry — never a silent switch to the dev mock.
 */
type Loader = () => Promise<unknown>;

const GRAPH_FILES = import.meta.glob<unknown>('@data/areas/*/aryk_graph.geojson', { import: 'default' });
const STREET_FILES = import.meta.glob<unknown>('@data/areas/*/streets.geojson', { import: 'default' });
const SCENARIO_FILES = import.meta.glob<unknown>('@data/areas/*/scenarios.json', { import: 'default' });
const BUILDING_FILES = import.meta.glob<unknown>('@data/areas/*/buildings.geojson', { import: 'default' });
const BOUNDARY_FILES = import.meta.glob<unknown>('@data/areas/*/boundary.geojson', { import: 'default' });

const AREA_IN_PATH = /\/areas\/([^/]+)\/[^/]+$/;

/** Glob result keyed by area id instead of by file path. */
function byArea(files: Record<string, Loader>): ReadonlyMap<string, Loader> {
  const out = new Map<string, Loader>();
  for (const [path, load] of Object.entries(files)) {
    const id = AREA_IN_PATH.exec(path)?.[1];
    if (id) out.set(id, load);
  }
  return out;
}

const FILES = {
  graph: byArea(GRAPH_FILES),
  streets: byArea(STREET_FILES),
  scenarios: byArea(SCENARIO_FILES),
  buildings: byArea(BUILDING_FILES),
  boundary: byArea(BOUNDARY_FILES),
} as const;

/** Area ids that have a graph in this build (unordered; `areas.ts` applies the registry order). */
export const AREAS_WITH_GRAPH: ReadonlySet<string> = new Set(FILES.graph.keys());

export class AreaDataError extends Error {
  override name = 'AreaDataError';
}

export interface RawSources {
  area: string;
  graph: unknown;
  scenarios: unknown;
  /** Optional: without street lines the background is drawn from the graph's own streets. */
  streets: unknown;
  /** Optional: areas without buildings (almaly) simply have no building layer. */
  buildings: unknown;
  /** Optional: the area polygon (almaly); the pilot outline is the graph's `meta.frame`. */
  boundary: unknown;
}

const optional = (files: ReadonlyMap<string, Loader>, area: string): Promise<unknown> => files.get(area)?.() ?? Promise.resolve(undefined);

function required(files: ReadonlyMap<string, Loader>, area: string, name: string): Promise<unknown> {
  const load = files.get(area);
  return load ? load() : Promise.reject(new AreaDataError(`data/areas/${area}/${name} is missing from this build`));
}

const pending = new Map<string, Promise<RawSources>>();

/** Starts (or joins) the download of one area's files. A failed attempt is forgotten, so retry refetches. */
export function loadAreaSources(area: string): Promise<RawSources> {
  let promise = pending.get(area);
  if (!promise) {
    promise = Promise.all([
      required(FILES.graph, area, 'aryk_graph.geojson'),
      required(FILES.scenarios, area, 'scenarios.json'),
      optional(FILES.streets, area),
      optional(FILES.buildings, area),
      optional(FILES.boundary, area),
    ]).then(
      ([graph, scenarios, streets, buildings, boundary]) => ({ area, graph, scenarios, streets, buildings, boundary }),
      (error: unknown) => {
        pending.delete(area);
        throw error;
      },
    );
    pending.set(area, promise);
  }
  return promise;
}

/** A neighbouring area's outline without its network: its small boundary file, else its graph's frame. */
export function loadAreaOutlineSource(area: string): Promise<{ boundary: unknown; graph: unknown }> {
  const boundary = FILES.boundary.get(area);
  if (boundary) return boundary().then((b) => ({ boundary: b, graph: undefined }));
  return required(FILES.graph, area, 'aryk_graph.geojson').then((g) => ({ boundary: undefined, graph: g }));
}
