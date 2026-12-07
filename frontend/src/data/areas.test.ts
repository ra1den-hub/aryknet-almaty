import { describe, expect, it } from 'vitest';
import { areaTitle } from '../components/AreaSwitcher';
import { AREA_IDS, areaFromSearch, areaHref, DEFAULT_AREA, JURY_AREA, NO_AREAS_BUILT, resolveArea } from './areas';
import { buildBackground, loadDataset, loadOutline } from './dataset';
import { AreaDataError, AREAS_WITH_GRAPH, loadAreaSources } from './sources';

describe('area registry (architecture §18.3, §18.5)', () => {
  it('lists built areas in data/areas.json order, the pilot first and by default', () => {
    expect(AREA_IDS).toEqual(['pilot', 'almaly']);
    expect(DEFAULT_AREA).toBe('pilot');
    expect(JURY_AREA).toBe('pilot');
    expect(NO_AREAS_BUILT).toBe(false);
    // `strict` is a frame in the registry without a graph: not an area of the map
    expect(AREAS_WITH_GRAPH.has('strict')).toBe(false);
  });

  it('reads ?area= and falls back to the default area for anything unknown', () => {
    expect(areaFromSearch('')).toBe('pilot');
    expect(areaFromSearch('?area=almaly')).toBe('almaly');
    expect(areaFromSearch('?area=strict')).toBe('pilot');
    expect(areaFromSearch('?area=../../etc')).toBe('pilot');
    expect(resolveArea(null)).toBe('pilot');
  });

  it('names areas title_short_* ?? title_*; the top bar keeps "Центр Алматы" for the pilot', () => {
    expect(areaTitle('pilot', 'ru')).toBe('Центр Алматы (пилот)');
    expect(areaTitle('pilot', 'kk')).toBe('Алматы орталығы (пилот)');
    expect(areaTitle('almaly', 'ru')).toBe('Алмалинский район');
    expect(areaTitle('almaly', 'kk')).toBe('Алмалы ауданы');
    expect(areaTitle('pilot', 'ru', 'topbar')).toBe('Центр Алматы');
    expect(areaTitle('almaly', 'kk', 'topbar')).toBe('Алмалы ауданы');
  });

  it('keeps /map for the default area', () => {
    expect(areaHref('pilot')).toBe('/map');
    expect(areaHref('almaly')).toBe('/map?area=almaly');
  });
});

describe('area files', () => {
  it('a missing file of an area is an error, never the dev mock', async () => {
    await expect(loadAreaSources('strict')).rejects.toBeInstanceOf(AreaDataError);
    await expect(loadDataset('strict')).rejects.toThrow(/aryk_graph\.geojson is missing/);
  });

  it('loads the pilot as before: its streets, buildings and rotated frame', async () => {
    const d = await loadDataset('pilot');
    expect(d.isMock).toBe(false);
    expect(d.area).toBe('pilot');
    expect(d.buildings).not.toBeNull();
    expect(d.background.features.some((f) => f.properties.kind === 'street')).toBe(true);
    expect(d.outline.kind).toBe('frame');
    expect(d.outline.ring).toHaveLength(5);
    expect(d.traits).toEqual({ drains: false, dense: false, assumedStreets: [] });
    expect(d.scenarios.find((s) => s.id === 'clog_south_35')?.clog).toEqual({ a_n008_n014_R: 0.9 });
  });

  it('loads Almaly: polygon outline, rivers over the graph streets, no buildings', async () => {
    const d = await loadDataset('almaly');
    expect(d.buildings).toBeNull();
    expect(d.outline.kind).toBe('polygon');
    expect(d.outline.ring.length).toBeGreaterThan(20);
    expect(d.traits.drains).toBe(true);
    expect(d.traits.dense).toBe(true);
    expect(d.traits.assumedStreets.map((s) => s.ru)).toEqual(['Толе би', 'Гоголя', 'Мукагали Макатаева']);
    const kinds = new Set(d.background.features.map((f) => f.properties.kind));
    expect(kinds).toEqual(new Set(['street', 'river']));
    expect(d.scenarios.find((s) => s.id === 'clog_south_35')?.clog).toEqual({ a_n347_n350_R: 0.9 });
  });

  it('a streets file with street lines is used as is', async () => {
    const d = await loadDataset('pilot');
    const bg = buildBackground(d.graph, d.background);
    expect(bg.features).toHaveLength(d.background.features.length);
  });

  it('reads a neighbour outline without its network', async () => {
    expect((await loadOutline('almaly')).kind).toBe('polygon');
    expect((await loadOutline('pilot')).kind).toBe('frame');
  });
});
