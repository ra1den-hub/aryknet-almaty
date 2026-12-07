/** UI state of the map page (architecture §8: useReducer, no global store). */
import type { RuntimeParams, SimInput } from '../engine/types';
import type { Scenario } from '../data/types';

export const RAIN_RANGE = { min: 0, max: 80, step: 1 } as const;
export const DURATION_RANGE = { min: 5, max: 120, step: 5 } as const;
export const CLOG_RANGE = { min: 0, max: 0.95, step: 0.05 } as const;
/** Segment card presets (DESIGN.md §5.2): clean / leaves 50 % / blocked 90 %. */
export const CLOG_PRESETS = [0, 0.5, 0.9] as const;

export type Selection = { type: 'edge'; id: string } | { type: 'zone'; id: string } | null;

export interface SimState {
  rain: number;
  duration: number;
  /** Only user/scenario overrides; edges not listed keep their own k_clog. */
  clog: Record<string, number>;
  selection: Selection;
  scenarioId: string | null;
}

export type SimAction =
  | { type: 'setRain'; value: number }
  | { type: 'setDuration'; value: number }
  | { type: 'setClog'; edgeId: string; value: number }
  | { type: 'resetClog'; edgeId: string }
  | { type: 'resetAllClogs' }
  | { type: 'applyScenario'; scenario: Scenario }
  | { type: 'restore'; snapshot: SimSnapshot }
  | { type: 'select'; selection: Selection };

/** What the jury scenario puts back when it ends. */
export type SimSnapshot = Pick<SimState, 'rain' | 'duration' | 'clog' | 'scenarioId'>;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
/** Kills float noise from slider steps (0.1 + 0.2 …). */
const snap = (v: number, step: number) => Math.round(v / step) * step;

/** Rain as the slider holds it: whole mm/h within the range. */
export const normalizeRain = (value: number): number => clamp(Math.round(value), RAIN_RANGE.min, RAIN_RANGE.max);
/** Duration on the slider's 5-minute steps within the range. */
export const normalizeDuration = (value: number): number => clamp(snap(value, DURATION_RANGE.step), DURATION_RANGE.min, DURATION_RANGE.max);

export function initialSimState(params: RuntimeParams): SimState {
  return {
    rain: params.default_rain_mm_h,
    duration: params.default_duration_min,
    clog: {},
    selection: null,
    scenarioId: null,
  };
}

export function simReducer(state: SimState, action: SimAction): SimState {
  switch (action.type) {
    case 'setRain':
      return { ...state, rain: normalizeRain(action.value), scenarioId: null };
    case 'setDuration':
      return { ...state, duration: normalizeDuration(action.value), scenarioId: null };
    case 'setClog': {
      const value = Number(clamp(action.value, 0, 1).toFixed(4));
      return { ...state, clog: { ...state.clog, [action.edgeId]: value }, scenarioId: null };
    }
    case 'resetClog': {
      const { [action.edgeId]: _removed, ...rest } = state.clog;
      return { ...state, clog: rest, scenarioId: null };
    }
    case 'resetAllClogs':
      return { ...state, clog: {}, scenarioId: null };
    case 'applyScenario':
      return {
        ...state,
        rain: action.scenario.rain_mm_h,
        duration: action.scenario.duration_min,
        clog: { ...action.scenario.clog },
        scenarioId: action.scenario.id,
      };
    case 'restore':
      return { ...state, ...action.snapshot, clog: { ...action.snapshot.clog } };
    case 'select':
      return { ...state, selection: action.selection };
  }
}

export function toSimInput(state: Pick<SimState, 'rain' | 'duration' | 'clog'>): SimInput {
  return { rain_mm_h: state.rain, duration_min: state.duration, clog: state.clog };
}
