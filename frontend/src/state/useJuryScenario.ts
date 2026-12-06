/**
 * "Сценарий для жюри" (DESIGN.md §6): ~40 s directed walkthrough driven by timers.
 * Everything the steps need (clogged edge, the zone it creates, the surface path) is computed
 * up front with the engine, so the script does not depend on React render timing.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject } from 'react';
import type { Dataset } from '../data/types';
import { run } from '../engine/graphEngine';
import type { LonLat } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import { fmtNum } from '../lib/format';
import type { MapHandle } from '../map/MapView';
import type { SimAction } from './simState';

const STEP_MS = [4000, 4000, 3000, 4000, 7000, 6000, 6000, 6000] as const;
const HOLD_MS = 4000;
const TOTAL_MS = STEP_MS.reduce((s, x) => s + x, 0);
const JURY_RAIN = 35;
const JURY_DURATION = 30;
const CLOG_ANIMATION = [0.3, 0.6, 0.9] as const;
const CLOG_STEP_MS = 400;
const FOLLOW_MS = 6000;
const PROGRESS_TICK_MS = 200;

export interface JuryUi {
  setTab: (tab: 'zones' | 'recs') => void;
  setShowRecs: (show: boolean) => void;
  setHighlight: (nodeId: string | null) => void;
  onStart: () => void;
}

interface Plan {
  clog: Record<string, number>;
  edgeId: string;
  street: string;
  zone: { nodeId: string; label: string; volume: number; at: LonLat } | null;
  path: LonLat[];
}

export interface JuryState {
  available: boolean;
  running: boolean;
  paused: boolean;
  step: number;
  total: number;
  caption: string;
  progress: number;
  start: () => void;
  stop: () => void;
  togglePause: () => void;
  next: () => void;
}

function pickClog(dataset: Dataset): Record<string, number> {
  const preferred = dataset.scenarios.find((s) => s.id === 'clog_south_35');
  const any = preferred && Object.keys(preferred.clog).length > 0 ? preferred : dataset.scenarios.find((s) => Object.keys(s.clog).length > 0);
  return any ? { ...any.clog } : {};
}

function buildPlan(dataset: Dataset, lang: 'ru' | 'kk'): Plan | null {
  const { graph, params } = dataset;
  const clog = pickClog(dataset);
  const edgeId = Object.keys(clog).sort()[0];
  const aryk = edgeId ? graph.arykById.get(edgeId) : undefined;
  if (!edgeId || !aryk) return null;
  const clean = run(graph, params, { rain_mm_h: JURY_RAIN, duration_min: JURY_DURATION, clog: {} });
  const clogged = run(graph, params, { rain_mm_h: JURY_RAIN, duration_min: JURY_DURATION, clog });
  const cleanZones = new Set(clean.zones.map((z) => z.node_id));
  const z = clogged.zones.find((x) => !cleanZones.has(x.node_id)) ?? clogged.zones[0];

  // Follow surface water from the clogged aryk's start node downhill.
  const next = new Map(clogged.surface_links.map((l) => [l.from, l.to]));
  const path: LonLat[] = [];
  let cursor: string | undefined = aryk.from;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = graph.nodeById.get(cursor);
    if (node) path.push([node.lon, node.lat]);
    if (z && cursor === z.node_id) break;
    cursor = next.get(cursor);
  }
  return {
    clog,
    edgeId,
    street: lang === 'kk' ? aryk.street_kk : aryk.street,
    zone: z ? { nodeId: z.node_id, label: z.label, volume: z.volume_m3, at: [z.lon, z.lat] } : null,
    path,
  };
}

export function useJuryScenario(dataset: Dataset, dispatch: Dispatch<SimAction>, mapRef: RefObject<MapHandle | null>, ui: JuryUi): JuryState {
  const { t, lang } = useI18n();
  const plan = useMemo(() => buildPlan(dataset, lang), [dataset, lang]);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [step, setStep] = useState(0);
  const [caption, setCaption] = useState('');
  const [progress, setProgress] = useState(0);

  const timers = useRef<number[]>([]);
  const stepTimer = useRef(0);
  const stepStarted = useRef(0);
  const stepRemaining = useRef(0);
  const stepIndex = useRef(0);
  const uiRef = useRef(ui);
  uiRef.current = ui;

  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };
  const clearAll = () => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
    window.clearTimeout(stepTimer.current);
  };

  const finish = useCallback(() => {
    clearAll();
    setRunning(false);
    setPaused(false);
    setCaption('');
    setProgress(0);
  }, []);

  const enter = useCallback(
    (i: number): string => {
      if (!plan) return '';
      const map = mapRef.current;
      const u = uiRef.current;
      switch (i) {
        case 0:
          dispatch({ type: 'resetAllClogs' });
          dispatch({ type: 'setRain', value: JURY_RAIN });
          dispatch({ type: 'setDuration', value: JURY_DURATION });
          dispatch({ type: 'select', selection: null });
          u.setShowRecs(false);
          u.setHighlight(null);
          u.setTab('zones');
          map?.fitArea({ duration: 1200 });
          return t('jury.s1');
        case 1: {
          const at = map?.edgeMidpoint(plan.edgeId);
          dispatch({ type: 'select', selection: { type: 'edge', id: plan.edgeId } });
          if (at) map?.flyTo(at, { zoom: 16.5, pitch: 35, duration: 3200, curve: 1.4 });
          return t('jury.s2', { street: plan.street });
        }
        case 2:
          CLOG_ANIMATION.forEach((k, n) =>
            later(() => {
              for (const id of Object.keys(plan.clog)) dispatch({ type: 'setClog', edgeId: id, value: Math.min(k, plan.clog[id] ?? k) });
            }, n * CLOG_STEP_MS),
          );
          return t('jury.s3');
        case 3:
          return t('jury.s4');
        case 4: {
          const points = plan.path.slice(1);
          points.forEach((p, n) =>
            later(() => map?.flyTo(p, { zoom: 16, pitch: 35, duration: FOLLOW_MS / points.length, linear: true }), (n * FOLLOW_MS) / points.length),
          );
          return t('jury.s5');
        }
        case 5:
          if (!plan.zone) return t('jury.s6.none');
          u.setHighlight(plan.zone.nodeId);
          dispatch({ type: 'select', selection: { type: 'zone', id: plan.zone.nodeId } });
          map?.flyTo(plan.zone.at, { zoom: 16, pitch: 35, duration: 1200 });
          return t('jury.s6', { volume: fmtNum(plan.zone.volume), label: plan.zone.label });
        case 6:
          u.setTab('recs');
          u.setShowRecs(true);
          if (plan.zone) u.setHighlight(plan.zone.nodeId);
          return t('jury.s7');
        case 7:
          dispatch({ type: 'resetAllClogs' });
          dispatch({ type: 'select', selection: null });
          u.setHighlight(null);
          map?.fitArea({ duration: 1600, pitch: 0 });
          return t('jury.s8');
        default:
          return '';
      }
    },
    [plan, dispatch, mapRef, t],
  );

  const runStep = useCallback(
    (i: number) => {
      window.clearTimeout(stepTimer.current);
      if (i >= STEP_MS.length) {
        finish();
        return;
      }
      stepIndex.current = i;
      setStep(i);
      setCaption(enter(i));
      const duration = (STEP_MS[i] ?? 0) + (i === STEP_MS.length - 1 ? HOLD_MS : 0);
      stepStarted.current = performance.now();
      stepRemaining.current = duration;
      stepTimer.current = window.setTimeout(() => runStep(i + 1), duration);
    },
    [enter, finish],
  );

  const start = useCallback(() => {
    if (!plan) return;
    clearAll();
    uiRef.current.onStart();
    setRunning(true);
    setPaused(false);
    runStep(0);
  }, [plan, runStep]);

  const togglePause = useCallback(() => {
    if (!running) return;
    if (paused) {
      setPaused(false);
      stepStarted.current = performance.now();
      stepTimer.current = window.setTimeout(() => runStep(stepIndex.current + 1), stepRemaining.current);
    } else {
      window.clearTimeout(stepTimer.current);
      stepRemaining.current = Math.max(0, stepRemaining.current - (performance.now() - stepStarted.current));
      setPaused(true);
    }
  }, [running, paused, runStep]);

  const next = useCallback(() => {
    if (!running) return;
    setPaused(false);
    runStep(stepIndex.current + 1);
  }, [running, runStep]);

  useEffect(() => {
    if (!running || paused) return;
    const id = window.setInterval(() => {
      const before = STEP_MS.slice(0, stepIndex.current).reduce((s, x) => s + x, 0);
      const elapsed = Math.min(STEP_MS[stepIndex.current] ?? 0, performance.now() - stepStarted.current);
      setProgress(Math.min(1, (before + elapsed) / TOTAL_MS));
    }, PROGRESS_TICK_MS);
    return () => window.clearInterval(id);
  }, [running, paused, step]);

  useEffect(() => () => clearAll(), []);

  return {
    available: plan !== null,
    running,
    paused,
    step: step + 1,
    total: STEP_MS.length,
    caption,
    progress,
    start,
    stop: finish,
    togglePause,
    next,
  };
}
