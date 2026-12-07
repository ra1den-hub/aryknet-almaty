/**
 * "Сценарий для жюри" (DESIGN.md §6): ~40 s directed walkthrough driven by timers.
 * Everything the steps need (clogged edge, the zone it creates, the surface path) is computed
 * up front with the engine, so the script does not depend on React render timing.
 *
 * Each step first `settle`s the simulation state it stands on (idempotent), then plays its
 * camera and decorations. Skipping a step (→) cancels the previous step's timers and camera,
 * so the state is always the step's own and nothing from the old step lands later.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject } from 'react';
import type { PaddingOptions } from 'maplibre-gl';
import type { Dataset, Scenario } from '../data/types';
import type { LonLat } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import type { MapHandle } from '../map/MapView';
import { allStoryPoints, clogStory } from './clogStory';
import type { SimAction, SimSnapshot } from './simState';
import { arykCaption, clogCaption, overflowCaption, storyFacts, zoneCaption, type StoryFacts } from './storyCaption';

const STEP_MS = [4000, 4000, 3000, 4000, 7000, 6000, 6000, 7000] as const;
const HOLD_MS = 4000;
const TOTAL_MS = STEP_MS.reduce((s, x) => s + x, 0);
const JURY_RAIN = 35;
/** Step 8: the clean network under an extreme rain, where only rebuilding helps. */
const FINAL_RAIN = 60;
const JURY_DURATION = 30;
const CLOG_ANIMATION = [0.3, 0.6, 0.9] as const;
const CLOG_STEP_MS = 400;
const FOLLOW_MS = 6000;
const FRAME_MS = 1200;
const PROGRESS_TICK_MS = 200;
const STEP_CLOG = { first: 3, last: 6 } as const;

export interface JuryUi {
  setTab: (tab: 'zones' | 'recs') => void;
  setShowRecs: (show: boolean) => void;
  setHighlight: (nodeId: string | null) => void;
  onStart: () => void;
  /** Screen padding that keeps the framed network clear of the panels and of the caption. */
  cameraPadding: () => PaddingOptions;
  /** Simulation inputs before the scenario, put back when it ends. */
  snapshot: () => SimSnapshot;
}

interface Plan {
  clog: Record<string, number>;
  edgeId: string;
  zone: { nodeId: string; at: LonLat } | null;
  path: LonLat[];
  /** every clog and every zone they create: the frame of the recommendations step */
  allPoints: LonLat[];
  /** what the captions say, all from the scenario and the model run */
  facts: StoryFacts;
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

function pickScenario(dataset: Dataset): Scenario | undefined {
  const preferred = dataset.scenarios.find((s) => s.id === 'clog_south_35');
  return preferred && Object.keys(preferred.clog).length > 0 ? preferred : dataset.scenarios.find((s) => Object.keys(s.clog).length > 0);
}

function buildPlan(dataset: Dataset, lang: 'ru' | 'kk'): Plan | null {
  const scenario = pickScenario(dataset);
  if (!scenario) return null;
  const story = clogStory(dataset, scenario, JURY_RAIN, JURY_DURATION);
  if (!story) return null;
  const z = story.zone;
  return {
    clog: { ...scenario.clog },
    edgeId: story.aryk.id,
    zone: z ? { nodeId: z.node_id, at: [z.lon, z.lat] } : null,
    path: story.path,
    allPoints: allStoryPoints(story),
    facts: storyFacts(dataset.graph, story, lang),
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
  const before = useRef<SimSnapshot | null>(null);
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
    const u = uiRef.current;
    const map = mapRef.current;
    map?.stop();
    if (before.current) dispatch({ type: 'restore', snapshot: before.current });
    before.current = null;
    dispatch({ type: 'select', selection: null });
    u.setHighlight(null);
    u.setShowRecs(true);
    u.setTab('zones');
    // Exactly the start frame: whole network, top-down, padding without card and caption.
    map?.fitArea({ home: true, duration: FRAME_MS });
    setRunning(false);
    setPaused(false);
    setCaption('');
    setProgress(0);
  }, [dispatch, mapRef]);

  /** The simulation inputs step `i` stands on, whatever happened before it. */
  const settle = useCallback(
    (i: number) => {
      if (!plan) return;
      dispatch({ type: 'setDuration', value: JURY_DURATION });
      dispatch({ type: 'setRain', value: JURY_RAIN });
      if (i >= STEP_CLOG.first && i <= STEP_CLOG.last) {
        for (const [id, k] of Object.entries(plan.clog)) dispatch({ type: 'setClog', edgeId: id, value: k });
      } else {
        dispatch({ type: 'resetAllClogs' });
      }
    },
    [plan, dispatch],
  );

  const enter = useCallback(
    (i: number): string => {
      if (!plan) return '';
      const map = mapRef.current;
      const u = uiRef.current;
      const padding = u.cameraPadding();
      settle(i);
      switch (i) {
        case 0:
          dispatch({ type: 'select', selection: null });
          u.setShowRecs(false);
          u.setHighlight(null);
          u.setTab('zones');
          map?.fitArea({ duration: FRAME_MS, padding });
          return t('jury.s1');
        case 1: {
          const at = map?.edgeMidpoint(plan.edgeId);
          dispatch({ type: 'select', selection: { type: 'edge', id: plan.edgeId } });
          if (at) map?.flyTo(at, { zoom: 16.5, pitch: 35, duration: 3200, curve: 1.4, padding });
          return arykCaption(t, plan.facts);
        }
        case 2:
          CLOG_ANIMATION.forEach((k, n) =>
            later(() => {
              for (const id of Object.keys(plan.clog)) dispatch({ type: 'setClog', edgeId: id, value: Math.min(k, plan.clog[id] ?? k) });
            }, n * CLOG_STEP_MS),
          );
          return clogCaption(t, plan.facts);
        case 3:
          return overflowCaption(t, plan.facts);
        case 4: {
          const points = plan.path.slice(1);
          points.forEach((p, n) =>
            later(
              () => mapRef.current?.flyTo(p, { zoom: 16, pitch: 35, duration: FOLLOW_MS / points.length, linear: true, padding }),
              (n * FOLLOW_MS) / points.length,
            ),
          );
          return t('jury.s5');
        }
        case 5:
          if (plan.zone) {
            u.setHighlight(plan.zone.nodeId);
            dispatch({ type: 'select', selection: { type: 'zone', id: plan.zone.nodeId } });
            map?.flyTo(plan.zone.at, { zoom: 16, pitch: 35, duration: FRAME_MS, padding });
          }
          return zoneCaption(t, plan.facts);
        case 6:
          u.setTab('recs');
          u.setShowRecs(true);
          if (plan.zone) u.setHighlight(plan.zone.nodeId);
          // The "clean" markers sit on the clogged aryks: frame them together with their zones.
          map?.fitPoints(plan.allPoints, { duration: FRAME_MS, padding });
          return t('jury.s7');
        case 7:
          dispatch({ type: 'select', selection: null });
          u.setHighlight(null);
          u.setTab('recs');
          u.setShowRecs(true);
          // Back to the whole network first, then the extreme rain on the clean network.
          map?.fitArea({ duration: FRAME_MS, padding });
          later(() => dispatch({ type: 'setRain', value: FINAL_RAIN }), FRAME_MS);
          return t('jury.s8');
        default:
          return '';
      }
    },
    [plan, dispatch, mapRef, settle, t],
  );

  const runStep = useCallback(
    (i: number) => {
      // Nothing scheduled by the previous step may land in this one.
      clearAll();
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
    before.current = uiRef.current.snapshot();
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
      const done = STEP_MS.slice(0, stepIndex.current).reduce((s, x) => s + x, 0);
      const elapsed = Math.min(STEP_MS[stepIndex.current] ?? 0, performance.now() - stepStarted.current);
      setProgress(Math.min(1, (done + elapsed) / TOTAL_MS));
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
