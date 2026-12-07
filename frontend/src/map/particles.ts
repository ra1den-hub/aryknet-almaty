/**
 * Water particles on a 2D canvas over the map (DESIGN.md §4.2).
 * Stateless placement: each aryk keeps one travelled distance (`phase`); its particles sit at
 * equal spacing from it, so no per-particle state survives a recalculation.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { EngineGraph, LonLat, SimResult } from '../engine/types';
import { particleColor, type MapTokens } from './mapTokens';

const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
const TILE_PX = 512;
const MIN_ZOOM = 13;
/** DESIGN.md §10.5: in a dense area particles start at z14 and stop below 13.8 (no blinking at the threshold). */
const DENSE_ZOOM = { on: 14, off: 13.8 } as const;
const SPEED = { base: 14, range: 58, minPx: 12, maxPx: 140, refZoom: 15 } as const;
const DENSITY = { perMeters: 100, min: 1, max: 6 } as const;
const CLOG_SPACING = 0.4;
const TAIL_PX = 12;
const CORE_PX = 2;
const LIMIT = { desktop: 1500, mobile: 600, floor: 300 } as const;
const SLOW_FRAME_MS = 25;
const SLOW_WINDOW_MS = 2000;
const MAX_DPR = 2;
const MAX_DT_S = 0.1;

interface Track {
  id: string;
  coords: LonLat[];
  cum: number[];
  length: number;
  bbox: [number, number, number, number];
  flow: number;
  load: number;
  speedFactor: number;
  density: number;
  phase: number;
}

const toRad = (deg: number) => (deg * Math.PI) / 180;

function segmentMeters(a: LonLat, b: LonLat): number {
  const kx = 111_320 * Math.cos(toRad((a[1] + b[1]) / 2));
  return Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 111_320);
}

function pointAt(track: Track, d: number): LonLat {
  const { coords, cum } = track;
  let i = 1;
  while (i < cum.length - 1 && (cum[i] ?? 0) < d) i++;
  const a = coords[i - 1] as LonLat;
  const b = coords[i] as LonLat;
  const d0 = cum[i - 1] ?? 0;
  const seg = (cum[i] ?? d0) - d0;
  const f = seg > 0 ? (d - d0) / seg : 0;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/** 90th percentile of clean capacities — `Q_ref` of DESIGN.md §4.2. */
export function referenceFlow(graph: EngineGraph): number {
  const caps = graph.aryks.map((a) => a.base_capacity_lps).sort((x, y) => x - y);
  if (caps.length === 0) return 1;
  return caps[Math.min(caps.length - 1, Math.floor(0.9 * (caps.length - 1)))] || 1;
}

export interface ParticleOptions {
  mobile: boolean;
  tokens: MapTokens;
  /** Dense area: z14 threshold with hysteresis, fade of the canvas, budget to the biggest flows. */
  dense?: boolean;
}

/** Whether particles are drawn at `zoom`, given whether they were drawn in the last frame. */
export function particlesVisible(zoom: number, wasVisible: boolean, dense: boolean): boolean {
  if (!dense) return zoom >= MIN_ZOOM;
  return zoom >= (wasVisible ? DENSE_ZOOM.off : DENSE_ZOOM.on);
}

/**
 * Particles per visible track within `limit`. Pilot: every track scaled alike. Dense area
 * (§18.6): when short of budget, the tracks with the biggest flow get theirs first.
 */
export function particleBudget(tracks: readonly { length: number; density: number; flow: number }[], limit: number, byFlow: boolean): number[] {
  const total = tracks.reduce((sum, t) => sum + Math.max(1, t.length * t.density), 0);
  const scale = total > limit ? limit / total : 1;
  const wanted = tracks.map((t) => Math.max(1, Math.round(t.length * t.density)));
  if (scale === 1 || !byFlow) return tracks.map((t) => Math.max(1, Math.round(t.length * t.density * scale)));
  const order = tracks.map((_, i) => i).sort((a, b) => (tracks[b]?.flow ?? 0) - (tracks[a]?.flow ?? 0) || a - b);
  const out = new Array<number>(tracks.length).fill(0);
  let left = limit;
  for (const i of order) {
    const n = Math.min(wanted[i] ?? 0, left);
    out[i] = n;
    left -= n;
    if (left <= 0) break;
  }
  return out;
}

export class ParticleOverlay {
  private readonly ctx: CanvasRenderingContext2D | null;
  private tracks: Track[] = [];
  private readonly baseTracks: Map<string, Omit<Track, 'flow' | 'load' | 'speedFactor' | 'density' | 'phase'>>;
  private readonly qRef: number;
  private limit: number;
  private degraded = false;
  private raf = 0;
  private last = 0;
  private slowSince = 0;
  private frameAvg = 16;
  private paused = false;
  private running = false;
  private visible = false;

  constructor(
    private readonly map: MapLibreMap,
    private readonly canvas: HTMLCanvasElement,
    graph: EngineGraph,
    private readonly options: ParticleOptions,
  ) {
    this.ctx = canvas.getContext('2d');
    this.limit = options.mobile ? LIMIT.mobile : LIMIT.desktop;
    this.qRef = referenceFlow(graph);
    this.baseTracks = new Map(
      graph.aryks.map((a) => {
        const cum = [0];
        for (let i = 1; i < a.coords.length; i++) {
          cum.push((cum[i - 1] ?? 0) + segmentMeters(a.coords[i - 1] as LonLat, a.coords[i] as LonLat));
        }
        const lons = a.coords.map((c) => c[0]);
        const lats = a.coords.map((c) => c[1]);
        return [
          a.id,
          {
            id: a.id,
            coords: a.coords,
            cum,
            length: cum[cum.length - 1] ?? 0,
            bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)] as Track['bbox'],
          },
        ];
      }),
    );
    this.resize();
    // dense area: hidden until the first frame at z14+, so it fades in
    if (options.dense) canvas.classList.add('is-hidden');
    map.on('resize', this.resize);
    document.addEventListener('visibilitychange', this.onVisibility);
    if (options.mobile) {
      map.on('movestart', this.onMoveStart);
      map.on('moveend', this.onMoveEnd);
    }
  }

  /** Recompute per-aryk speed and density from a model result. */
  update(graph: EngineGraph, result: SimResult): void {
    const previous = new Map(this.tracks.map((t) => [t.id, t.phase]));
    const slowed = new Map<string, number>();
    for (const a of graph.aryks) {
      const k = result.edges[a.id]?.k_clog ?? 0;
      if (k <= 0) continue;
      const factor = 1 - k;
      slowed.set(a.id, Math.min(slowed.get(a.id) ?? 1, factor));
      // the aryks feeding a clogged one slow down too ("water backs up")
      for (const up of graph.aryks) {
        if (up.to === a.from) slowed.set(up.id, Math.min(slowed.get(up.id) ?? 1, factor));
      }
    }
    this.tracks = [];
    for (const a of graph.aryks) {
      const r = result.edges[a.id];
      const base = this.baseTracks.get(a.id);
      if (!r || !base || r.flow_lps <= 0 || base.length <= 0) continue;
      const clogged = r.k_clog > 0;
      const perHundred = Math.min(DENSITY.max, Math.max(DENSITY.min, 1 + 5 * r.load));
      this.tracks.push({
        ...base,
        flow: r.flow_lps,
        load: r.load,
        speedFactor: slowed.get(a.id) ?? 1,
        density: (perHundred / DENSITY.perMeters) / (clogged ? CLOG_SPACING : 1),
        phase: previous.get(a.id) ?? 0,
      });
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.clear();
  }

  destroy(): void {
    this.stop();
    this.map.off('resize', this.resize);
    this.map.off('movestart', this.onMoveStart);
    this.map.off('moveend', this.onMoveEnd);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  /** Number of particles drawn in the last frame — exposed for tests and the perf budget. */
  lastCount = 0;

  private readonly resize = (): void => {
    const container = this.map.getContainer();
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const w = container.clientWidth;
    const h = container.clientHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  private readonly onVisibility = (): void => {
    if (document.hidden) {
      cancelAnimationFrame(this.raf);
    } else if (this.running) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
  };

  private readonly onMoveStart = (): void => {
    this.paused = true;
    this.clear();
  };

  private readonly onMoveEnd = (): void => {
    this.paused = false;
  };

  private clear(): void {
    if (!this.ctx) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private trackFramePerf(dtMs: number, now: number): void {
    this.frameAvg = this.frameAvg * 0.9 + dtMs * 0.1;
    if (this.degraded) return;
    if (this.frameAvg > SLOW_FRAME_MS) {
      if (this.slowSince === 0) this.slowSince = now;
      if (now - this.slowSince > SLOW_WINDOW_MS) {
        this.limit = Math.max(LIMIT.floor, Math.floor(this.limit / 2));
        this.degraded = true;
      }
    } else {
      this.slowSince = 0;
    }
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    const dtMs = now - this.last;
    this.last = now;
    this.trackFramePerf(dtMs, now);
    if (this.paused || !this.ctx) return;
    const zoom = this.map.getZoom();
    const visible = particlesVisible(zoom, this.visible, this.options.dense ?? false);
    if (visible !== this.visible) {
      this.visible = visible;
      // dense area: the canvas fades (CSS, --t-slow); the last frame stays while it fades out
      if (this.options.dense) this.canvas.classList.toggle('is-hidden', !visible);
    }
    if (!visible) {
      this.lastCount = 0;
      if (!this.options.dense) this.clear();
      return;
    }
    this.clear();
    this.draw(Math.min(dtMs / 1000, MAX_DT_S), zoom);
  };

  private draw(dt: number, zoom: number): void {
    const ctx = this.ctx as CanvasRenderingContext2D;
    const bounds = this.map.getBounds();
    const [west, south, east, north] = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
    const visible = this.tracks.filter((t) => t.bbox[2] >= west && t.bbox[0] <= east && t.bbox[3] >= south && t.bbox[1] <= north);
    const counts = particleBudget(visible, this.limit, this.options.dense ?? false);
    const zoomScale = 2 ** (zoom - SPEED.refZoom);
    const lat = (south + north) / 2;
    const metersPerPx = (EARTH_CIRCUMFERENCE_M * Math.cos(toRad(lat))) / (TILE_PX * 2 ** zoom);
    const tailM = TAIL_PX * metersPerPx;
    const t = this.options.tokens;

    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    let drawn = 0;
    visible.forEach((track, index) => {
      const count = counts[index] ?? 0;
      const px = Math.min(SPEED.maxPx, Math.max(SPEED.minPx, (SPEED.base + SPEED.range * Math.min(track.flow / this.qRef, 1)) * zoomScale));
      const speedM = px * metersPerPx * track.speedFactor;
      track.phase = (track.phase + speedM * dt) % track.length;
      if (count === 0) return;
      const spacing = track.length / count;
      const tail = particleColor(track.load, t);
      for (let i = 0; i < count; i++) {
        const d = (track.phase + i * spacing) % track.length;
        const head = this.map.project(pointAt(track, d));
        const back = this.map.project(pointAt(track, Math.max(0, d - tailM)));
        const grad = ctx.createLinearGradient(back.x, back.y, head.x, head.y);
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(1, tail);
        ctx.strokeStyle = grad;
        ctx.lineWidth = CORE_PX;
        ctx.beginPath();
        ctx.moveTo(back.x, back.y);
        ctx.lineTo(head.x, head.y);
        ctx.stroke();
        ctx.fillStyle = t['--water-core'];
        ctx.beginPath();
        ctx.arc(head.x, head.y, CORE_PX / 2 + 0.25, 0, Math.PI * 2);
        ctx.fill();
        drawn++;
      }
    });
    ctx.globalCompositeOperation = 'source-over';
    this.lastCount = drawn;
  }
}
