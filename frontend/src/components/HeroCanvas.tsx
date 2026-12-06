/**
 * Hero background (DESIGN.md §3.1): a stylised aryk network with water particles flowing
 * south → north (bottom → top), ≤ 300 particles; static lines under prefers-reduced-motion.
 * Deterministic: the network comes from a seeded generator, not from real data.
 */
import { useEffect, useRef } from 'react';
import { useReducedMotion } from '../hooks/useMediaQuery';
import { readMapTokens } from '../map/mapTokens';

type Pt = [number, number];
interface Path {
  pts: Pt[];
  cum: number[];
  len: number;
}

const MAX_PARTICLES = 300;
const SPEED_PX_S = 46;
const TAIL_PX = 14;
const MAX_DPR = 2;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Columns of slightly wandering channels plus diagonal connectors, in unit coordinates. */
function buildNetwork(): Pt[][] {
  const rand = rng(20261206);
  const lines: Pt[][] = [];
  const cols = 9;
  for (let c = 0; c < cols; c++) {
    const x0 = 0.38 + (c / (cols - 1)) * 0.62 + (rand() - 0.5) * 0.03;
    const pts: Pt[] = [];
    for (let y = 1.05; y >= -0.05; y -= 0.1) pts.push([x0 + (rand() - 0.5) * 0.025 + (1 - y) * 0.04 * (c % 2 ? 1 : -1), y]);
    lines.push(pts);
  }
  for (let r = 0; r < 7; r++) {
    const y = 0.12 + r * 0.13 + (rand() - 0.5) * 0.03;
    const xa = 0.36 + rand() * 0.25;
    const xb = xa + 0.15 + rand() * 0.35;
    lines.push([
      [xa, y + 0.03],
      [(xa + xb) / 2, y],
      [xb, y - 0.035],
    ]);
  }
  return lines;
}

const NETWORK = buildNetwork();

function toPaths(w: number, h: number): Path[] {
  return NETWORK.map((line) => {
    const pts = line.map(([x, y]) => [x * w, y * h] as Pt);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1] as Pt;
      const b = pts[i] as Pt;
      cum.push((cum[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    return { pts, cum, len: cum[cum.length - 1] ?? 0 };
  });
}

function at(path: Path, d: number): Pt {
  let i = 1;
  while (i < path.cum.length - 1 && (path.cum[i] ?? 0) < d) i++;
  const a = path.pts[i - 1] as Pt;
  const b = path.pts[i] as Pt;
  const d0 = path.cum[i - 1] ?? 0;
  const seg = (path.cum[i] ?? d0) - d0 || 1;
  const f = Math.min(1, Math.max(0, (d - d0) / seg));
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

export function HeroCanvas({ label }: { label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const tokens = readMapTokens();
    let paths: Path[] = [];
    let w = 0;
    let h = 0;
    let raf = 0;
    let last = performance.now();
    let phase = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paths = toPaths(w, h);
      if (reduced) drawLines();
    };

    const drawLines = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = tokens['--water-idle'];
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const p of paths) {
        ctx.beginPath();
        p.pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };

    const totalLen = () => paths.reduce((s, p) => s + p.len, 0) || 1;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      phase += SPEED_PX_S * dt;
      drawLines();
      ctx.globalCompositeOperation = 'lighter';
      const density = MAX_PARTICLES / totalLen();
      for (const p of paths) {
        const n = Math.max(1, Math.floor(p.len * density));
        const spacing = p.len / n;
        for (let i = 0; i < n; i++) {
          const d = (phase + i * spacing) % p.len;
          const [x, y] = at(p, d);
          const [bx, by] = at(p, Math.max(0, d - TAIL_PX));
          const g = ctx.createLinearGradient(bx, by, x, y);
          g.addColorStop(0, 'rgba(0,0,0,0)');
          g.addColorStop(1, tokens['--water']);
          ctx.strokeStyle = g;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(x, y);
          ctx.stroke();
          ctx.fillStyle = tokens['--water-core'];
          ctx.beginPath();
          ctx.arc(x, y, 1.25, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !reduced) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (!reduced) raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [reduced]);

  return <canvas ref={ref} className="hero__canvas" role="img" aria-label={label} />;
}
