import { describe, expect, it } from 'vitest';
import pilotRaw from '@data/areas/pilot/aryk_graph.geojson';
import paramsRaw from '@data/model_params.json';
import scenariosRaw from '@data/areas/pilot/scenarios.json';
import ru from '../i18n/ru.json';
import kk from '../i18n/kk.json';
import { areaOutline, areaTraits } from '../data/dataset';
import type { BBox, Dataset, Scenario } from '../data/types';
import { indexGraph } from '../engine/graph';
import { simulate } from '../engine/graphEngine';
import type { ModelParams } from '../engine/types';
import { translate, type Lang, type MessageKey } from '../i18n/i18n';
import { fmtNum, NBSP } from '../lib/format';
import { allStoryPoints, clogStory, storyPoints } from './clogStory';
import { arykCaption, clogCaption, overflowCaption, storyFacts, zoneCaption, type StoryFacts } from './storyCaption';

const params = (paramsRaw as ModelParams).runtime;
const graph = indexGraph(pilotRaw);
const bbox = graph.meta.bbox as BBox;
const dataset: Dataset = {
  area: 'pilot',
  graph,
  params,
  background: { type: 'FeatureCollection', features: [] },
  buildings: null,
  scenarios: scenariosRaw as Scenario[],
  bbox,
  outline: areaOutline(graph, bbox, null),
  traits: areaTraits(graph),
  isMock: false,
};
const tr = (lang: Lang) => (key: MessageKey, vars?: Record<string, string | number>) => translate(lang, key, vars);

/** At 35 mm/h each of these alone overloads its own outlet (n024 from 50 %, n025 from 60 %). */
const UPPER = 'a_n014_n019_L';
const SIDE = 'a_n020_n025_R';
const scenario = (clog: Record<string, number>, focus?: Scenario['focus']): Scenario => ({
  id: 'test',
  title_key: 'scenario.clog_south_35',
  rain_mm_h: 35,
  duration_min: 30,
  clog,
  focus,
});
const ponded = (clog: Record<string, number>) => simulate(graph, params, { rain_mm_h: 35, duration_min: 30, clog }).totals.ponded_m3;

describe('clogStory: one clog', () => {
  const s = dataset.scenarios.find((x) => x.id === 'clog_south_35') as Scenario;
  const story = clogStory(dataset, s);

  it('tells the scenario focus: its aryk, its zone, the path to it', () => {
    expect(story?.aryk.id).toBe('a_n008_n014_R');
    expect(story?.k).toBe(0.9);
    expect(story?.zone?.node_id).toBe('n024');
    expect(story?.otherZones).toEqual([]);
    expect(story?.clogs.map((c) => c.aryk.id)).toEqual(['a_n008_n014_R']);
    const zone = story?.zone;
    expect(story?.path.at(-1)).toEqual(zone ? [zone.lon, zone.lat] : undefined);
  });

  it('keeps the one-clog captions, with the clog taken from the scenario', () => {
    if (!story) throw new Error('no story');
    const f = storyFacts(graph, story, 'ru');
    const t = tr('ru');
    expect(arykCaption(t, f)).toBe(`Один лоток на ${f.street}`);
    expect(clogCaption(t, f)).toBe(`Забиваем его листвой и мусором на 90${NBSP}%`);
    expect(overflowCaption(t, f)).toBe('Лоток переполнен — воде некуда идти');
    expect(f.zone?.kind).toBe('outlet');
    expect(zoneCaption(t, f)).toBe(`Коллектор на выходе из района перегружен: ${fmtNum(story.zone?.volume_m3 ?? Number.NaN)} м³ у перекрёстка ${f.zone?.label}`);
  });

  it('returns null without any clog', () => {
    expect(clogStory(dataset, scenario({}))).toBeNull();
  });
});

describe('clogStory: several clogs', () => {
  const clog = { [SIDE]: 0.6, [UPPER]: 0.9 };
  const story = clogStory(dataset, scenario(clog));

  it('tells the clog the model finds most influential, the rest by influence', () => {
    const reducesUpper = ponded(clog) - ponded({ [SIDE]: 0.6 });
    const reducesSide = ponded(clog) - ponded({ [UPPER]: 0.9 });
    expect(reducesUpper).toBeGreaterThan(reducesSide);
    expect(story?.aryk.id).toBe(UPPER);
    expect(story?.clogs.map((c) => [c.aryk.id, c.k])).toEqual([
      [UPPER, 0.9],
      [SIDE, 0.6],
    ]);
    expect(story?.clogs[0]?.reducesM3).toBeCloseTo(reducesUpper, 9);
    expect(story?.clogs[1]?.reducesM3).toBeCloseTo(reducesSide, 9);
  });

  it('does not depend on the order of the clog keys', () => {
    const swapped = clogStory(dataset, scenario({ [UPPER]: 0.9, [SIDE]: 0.6 }));
    expect(swapped?.clogs.map((c) => c.aryk.id)).toEqual(story?.clogs.map((c) => c.aryk.id));
  });

  it('keeps the zone on the story path and lists the other new zones', () => {
    expect(story?.zone?.node_id).toBe('n024');
    expect(story?.otherZones.map((z) => z.node_id)).toEqual(['n025']);
  });

  it('frames every clog and zone for the scenario, only its own story for the photo', () => {
    if (!story) throw new Error('no story');
    const side = graph.arykById.get(SIDE)?.coords ?? [];
    const n025 = story.otherZones[0];
    expect(allStoryPoints(story)).toEqual(expect.arrayContaining([...side, [n025?.lon, n025?.lat]]));
    expect(storyPoints(story)).not.toEqual(expect.arrayContaining(side));
  });

  it('a focus edge wins over influence', () => {
    const focused = clogStory(dataset, scenario(clog, { edge_id: SIDE }));
    expect(focused?.aryk.id).toBe(SIDE);
    expect(focused?.clogs.map((c) => c.aryk.id)).toEqual([SIDE, UPPER]);
    expect(focused?.zone?.node_id).toBe('n025');
    expect(focused?.otherZones.map((z) => z.node_id)).toEqual(['n024']);
  });

  it('describes all clogs with the model numbers only (ru)', () => {
    if (!story) throw new Error('no story');
    const f = storyFacts(graph, story, 'ru');
    const t = tr('ru');
    const other = story.otherZones[0]?.volume_m3 ?? Number.NaN;
    expect(f.clogCount).toBe(2);
    expect(arykCaption(t, f)).toBe(`Лоток на ${f.street} — один из 2 засорённых`);
    expect(clogCaption(t, f)).toBe(`Забиваем их листвой и мусором на 60–90${NBSP}%`);
    expect(overflowCaption(t, f)).toBe('Лотки переполнены — воде некуда идти');
    expect(zoneCaption(t, f)).toBe(
      `Коллектор на выходе из района перегружен: ${fmtNum(story.zone?.volume_m3 ?? Number.NaN)} м³ у перекрёстка ${f.zone?.label}. ` +
        `Ещё зон подтопления из-за засоров: 1, в них ${fmtNum(other)} м³`,
    );
  });

  it('one percentage when all clogs are equal', () => {
    const even = clogStory(dataset, scenario({ [SIDE]: 0.9, [UPPER]: 0.9 }));
    if (!even) throw new Error('no story');
    expect(clogCaption(tr('ru'), storyFacts(graph, even, 'ru'))).toBe(`Забиваем их листвой и мусором на 90${NBSP}%`);
  });

  it('has Kazakh captions of its own (no Russian fallback)', () => {
    if (!story) throw new Error('no story');
    const f = storyFacts(graph, story, 'kk');
    for (const caption of [arykCaption, clogCaption, overflowCaption, zoneCaption]) {
      expect(caption(tr('kk'), f)).not.toBe(caption(tr('ru'), storyFacts(graph, story, 'ru')));
    }
    expect(zoneCaption(tr('kk'), f)).toContain(fmtNum(story.otherZones[0]?.volume_m3 ?? Number.NaN));
  });
});

describe('zoneCaption without a zone on the story path', () => {
  const facts: StoryFacts = {
    street: 'X',
    clogCount: 2,
    kMin: 0.9,
    kMax: 0.9,
    zone: null,
    otherZones: { count: 2, volume: 12.4 },
  };
  it('says where the water goes, then counts the zones the clogs create elsewhere', () => {
    expect(zoneCaption(tr('ru'), facts)).toBe('Вода уходит вниз по улицам к коллектору. Зон подтопления из-за засоров: 2, в них 12 м³');
    expect(zoneCaption(tr('ru'), { ...facts, otherZones: { count: 0, volume: 0 } })).toBe('Вода уходит вниз по улицам к коллектору');
  });
});

describe('jury caption keys', () => {
  it('exist in both languages', () => {
    const keys = Object.keys(ru).filter((k) => k.startsWith('jury.'));
    expect(keys.filter((k) => !(k in kk))).toEqual([]);
  });
});
