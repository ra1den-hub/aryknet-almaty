import { describe, expect, it } from 'vitest';
import { loadDataset } from '../data/dataset';
import { outletLabel, riverNamesKk } from '../lib/labels';
import type { LonLat } from '../engine/types';
import { buildDenseLabelIndex, LABEL_SPACING_PX, pickDenseLabels } from './denseLabels';
import { particleBudget, particlesVisible } from './particles';
import { pickDomZones } from './zoneChips';

describe('particles in a dense area (DESIGN.md §10.5)', () => {
  it('start at z14 and stop below 13.8; the pilot keeps z13', () => {
    expect(particlesVisible(13.9, false, true)).toBe(false);
    expect(particlesVisible(14, false, true)).toBe(true);
    expect(particlesVisible(13.85, true, true)).toBe(true);
    expect(particlesVisible(13.79, true, true)).toBe(false);
    expect(particlesVisible(13, false, false)).toBe(true);
    expect(particlesVisible(12.9, true, false)).toBe(false);
  });

  it('a short budget goes to the biggest flows first in a dense area, evenly in the pilot', () => {
    const tracks = [
      { length: 100, density: 0.05, flow: 1 },
      { length: 100, density: 0.05, flow: 50 },
      { length: 100, density: 0.05, flow: 10 },
    ];
    expect(particleBudget(tracks, 100, true)).toEqual([5, 5, 5]);
    expect(particleBudget(tracks, 8, true)).toEqual([0, 5, 3]);
    const even = particleBudget(tracks, 9, false);
    expect(even).toEqual([3, 3, 3]);
  });
});

describe('zones with a DOM marker', () => {
  it('are the biggest in view, at most the limit', () => {
    const zones = Array.from({ length: 20 }, (_, i) => ({ node_id: `n${String(i).padStart(2, '0')}`, volume_m3: i, inView: i % 2 === 0 }));
    const picked = pickDomZones(zones, (z) => z.inView, 6);
    expect(picked.map((z) => z.volume_m3)).toEqual([18, 16, 14, 12, 10, 8]);
  });
});

describe('dense labels (DESIGN.md §10.5)', async () => {
  const d = await loadDataset('almaly');
  const index = buildDenseLabelIndex(d.graph, d.background, d.outline.ring, d.traits);
  const [w, s, e, n] = d.bbox;
  // a plain equirectangular "screen" of the whole area, 1440 px wide
  const scale = 1440 / (e - w);
  const view = (zoom: number) => ({
    zoom,
    inView: ([lon, lat]: LonLat) => lon >= w && lon <= e && lat >= s && lat <= n,
    project: ([lon, lat]: LonLat) => ({ x: (lon - w) * scale, y: (n - lat) * scale }),
  });

  it('on the overview: edge streets, then the assumed-drain streets; both rivers; at most 10', () => {
    const labels = pickDenseLabels(index, view(12.5), [], 'ru', (name) => `р. ${name}`);
    expect(labels.length).toBeLessThanOrEqual(10);
    const names = labels.map((l) => l.name);
    expect(names).toContain('р. Есентай');
    expect(names).toContain('р. Большая Алматинка');
    expect(names).toContain('Райымбека');
    expect(names.some((x) => ['Толе би', 'Гоголя', 'Мукагали Макатаева'].includes(x))).toBe(true);
  });

  it('labels keep 120 px apart and give way to markers', () => {
    const labels = pickDenseLabels(index, view(14.5), [], 'ru', (name) => name);
    expect(labels.length).toBeLessThanOrEqual(40 + 2);
    const pts = labels.map((l) => view(14.5).project(l.at));
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i] as { x: number; y: number };
        const b = pts[j] as { x: number; y: number };
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(LABEL_SPACING_PX);
      }
    }
    const first = pts[0];
    if (!first) throw new Error('no labels');
    const blocked = pickDenseLabels(index, view(14.5), [first], 'ru', (name) => name);
    expect(blocked[0]?.key).not.toBe(labels[0]?.key);
  });
});

describe('Kazakh river names (streets.geojson name_kk)', async () => {
  const d = await loadDataset('almaly');
  const riversKk = riverNamesKk(d.background.features);
  const kkRiver = (name: string) => `${name} өзені`;

  it('river labels use name_kk ?? name', () => {
    const index = buildDenseLabelIndex(d.graph, d.background, d.outline.ring, d.traits);
    expect(index.rivers.map((r) => r.kk).sort()).toEqual(['Есентай', 'Үлкен Алматы']);
  });

  it('a river outlet label in kk is rebuilt from the river name, other labels stay as in the graph', () => {
    const bank = d.graph.nodes.find((n) => n.outlet_kind === 'river' && n.river === 'Большая Алматинка');
    if (!bank) throw new Error('no outlet to the Bolshaya Almatinka');
    const label = outletLabel(d.graph, bank.id, 'kk', riversKk, kkRiver);
    expect(label.endsWith('× Үлкен Алматы өзені')).toBe(true);
    expect(label).not.toContain('Большая');
    expect(outletLabel(d.graph, bank.id, 'ru', riversKk, kkRiver)).toBe(bank.label);
    const boundary = d.graph.nodes.find((n) => n.outlet_kind === 'boundary');
    if (!boundary) throw new Error('no boundary outlet');
    expect(outletLabel(d.graph, boundary.id, 'kk', riversKk, kkRiver)).toBe(boundary.label_kk);
  });
});

describe('one set of load stops for the map and the segment card (BUG-06)', async () => {
  const { loadColorAt, LOAD_LEVEL, readMapTokens } = await import('./mapTokens');
  const { loadStatus } = await import('../components/SegmentCard');
  const t = readMapTokens();
  const rgb = (c: string) => (c.startsWith('#') ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : (c.match(/\d+/g) ?? []).map(Number));
  const dist = (a: number[], b: number[]) => Math.hypot(...a.map((x, i) => x - (b[i] ?? 0)));

  it('98 % is drawn closer to red than to yellow, as on the map', () => {
    const c = rgb(loadColorAt(0.98, t));
    expect(dist(c, rgb(t['--flood']))).toBeLessThan(dist(c, rgb(t['--warn'])));
    expect(loadColorAt(1, t)).toBe('rgb(255 69 88)');
    expect(loadColorAt(0.85, t)).toBe('rgb(255 210 63)');
  });

  it('card statuses switch exactly at the map stops', () => {
    expect(loadStatus(LOAD_LEVEL.high - 0.001, 1)).toBe('normal');
    expect(loadStatus(LOAD_LEVEL.high, 1)).toBe('high');
    expect(loadStatus(LOAD_LEVEL.limit, 1)).toBe('limit');
    expect(loadStatus(LOAD_LEVEL.over, 1)).toBe('over');
  });
});
