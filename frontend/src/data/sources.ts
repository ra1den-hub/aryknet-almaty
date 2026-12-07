/**
 * Raw `data/` files of the map page, fetched once and shared.
 *
 * This module is deliberately tiny and lives in the entry chunk: `preloadMap()` starts these
 * requests together with the map page chunk instead of after it (one waterfall step less).
 * Validation and indexing stay in `dataset.ts`, inside the map page chunk.
 *
 * Files produced by Miku's pipeline are discovered with `import.meta.glob`, so the build keeps
 * working before they exist (then the graph is `null` and the dev mock is used).
 */
const graphFiles = import.meta.glob<unknown>('@data/aryk_graph.geojson', { import: 'default' });
const streetsFiles = import.meta.glob<unknown>('@data/streets.geojson', { import: 'default' });
const scenarioFiles = import.meta.glob<unknown>('@data/scenarios.json', { import: 'default' });
const buildingFiles = import.meta.glob<unknown>('@data/buildings.geojson', { import: 'default' });

export interface RawSources {
  /** `null`: `aryk_graph.geojson` is not in `data/` yet. */
  graph: unknown;
  streets: unknown;
  scenarios: unknown;
  buildings: unknown;
}

const loadFirst = (files: Record<string, () => Promise<unknown>>): Promise<unknown> => {
  const load = Object.values(files)[0];
  return load ? load() : Promise.resolve(undefined);
};

let pending: Promise<RawSources> | null = null;

/** Starts (or joins) the download of all map data. A failed attempt is forgotten, so retry refetches. */
export function loadSources(): Promise<RawSources> {
  pending ??= Promise.all([loadFirst(graphFiles), loadFirst(streetsFiles), loadFirst(scenarioFiles), loadFirst(buildingFiles)]).then(
    ([graph, streets, scenarios, buildings]) => ({ graph: graph ?? null, streets, scenarios, buildings }),
    (error: unknown) => {
      pending = null;
      throw error;
    },
  );
  return pending;
}
