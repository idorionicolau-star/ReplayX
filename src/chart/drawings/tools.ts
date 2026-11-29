import type { Bar, PricePoint } from '@/core/types';
import { DEFAULT_FIBEXT_LEVELS, DEFAULT_FIB_LEVELS, type Drawing, type DrawingStyle, type PositionSizing, type ToolId } from './types';
import { distToEllipse, distToPolyline, distToSegment, extendSegment, nearRectBorder, pointInPolygon, pointInRect, withAlpha, type Pt } from './geometry';
import { fmtDuration } from '@/lib/format';
import { AUTO } from './auto';
import { positionOutcome } from './positionOutcome';
import { volumeProfile, type VpResult } from '@/core/volumeProfile';
import { tr } from '@/i18n';

export interface Viewport {
  width: number;
  height: number;
  timeToX(t: number): number | null;
  priceToY(p: number): number | null;
  fromXY(x: number, y: number): PricePoint | null;
  fmtPrice(p: number): string;
  barsBetween(t0: number, t1: number): number;
  tfSec: number;
  bars: readonly Bar[];
  dark: boolean;
  /** Fim do replay (para a ferramenta de posição mostrar o resultado até ao cursor). */
  cursor: number | null;
  /** Lote, risco e tipo de ordem de uma ferramenta de posição (injetado pelo gráfico). */
  sizing?: (d: Drawing) => PositionSizing | null;
}

export interface Handle {
  id: number;
  x: number;
  y: number;
  /** Campo (etiqueta) arrastável em vez de ponto: acerta-se no retângulo w × h centrado em (x, y) e não se desenha a pega. */
  label?: { w: number; h: number };
}

export type ToolGroup = 'cursor' | 'lines' | 'fib' | 'shapes' | 'text' | 'measure';

export interface ToolDef {
  id: ToolId;
  label: string;
  group: ToolGroup;
  shortcut?: string;
  /** Pontos a clicar; 0 = desenho livre (pincel), -1 = vários até duplo clique. */
  points: number;
  style: DrawingStyle;
  render(ctx: CanvasRenderingContext2D, d: Drawing, vp: Viewport, sel: boolean): void;
  hit(d: Drawing, vp: Viewport, p: Pt): boolean;
  handles(d: Drawing, vp: Viewport): Handle[];
  /** Arrasto de uma pega; por omissão move o ponto `id`. */
  drag?(d: Drawing, id: number, p: PricePoint, vp: Viewport): Partial<Drawing>;
  /** Arrasto de um campo (pega com `label`): `delta` é o movimento do rato em px desde o início do arrasto. */
  dragLabel?(d: Drawing, id: number, delta: { dx: number; dy: number }): Partial<Drawing>;
  /** Inicialização depois de criado (ex.: stop/alvo da posição). */
  init?(d: Drawing, vp: Viewport): Drawing;
  /** Preços/tempos a destacar nos eixos quando selecionado. */
  axis?(d: Drawing): { prices: number[]; times: number[] };
}

/** Cor padrão dos desenhos: automática (preto no tema claro, branco no escuro). */
const BLUE = AUTO;
const NEUTRAL_FILL = 'rgba(120,123,134,0.14)';
let TOL = 6;
/** Tolerância (px) para acertar num desenho: maior com o dedo do que com o rato. */
export function setHitTolerance(px: number) {
  TOL = px;
}

// ---------- utilitários de desenho ----------

function xy(d: Drawing, i: number, vp: Viewport): Pt | null {
  const p = d.points[i];
  if (!p) return null;
  const x = vp.timeToX(p.time);
  const y = vp.priceToY(p.price);
  if (x === null || y === null) return null;
  return { x, y };
}

function allXY(d: Drawing, vp: Viewport): Pt[] | null {
  const out: Pt[] = [];
  for (let i = 0; i < d.points.length; i++) {
    const p = xy(d, i, vp);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

function stroke(ctx: CanvasRenderingContext2D, s: DrawingStyle, sel = false) {
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.width + (sel ? 0.5 : 0);
  ctx.setLineDash(s.dash === 1 ? [6, 4] : s.dash === 2 ? [2, 3] : []);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

function line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function arrowHead(ctx: CanvasRenderingContext2D, from: Pt, to: Pt, size: number, color: string) {
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.save();
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - size * Math.cos(ang - 0.45), to.y - size * Math.sin(ang - 0.45));
  ctx.lineTo(to.x - size * Math.cos(ang + 0.45), to.y - size * Math.sin(ang + 0.45));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function labelBox(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  y: number,
  opts: { bg: string; fg: string; align?: 'left' | 'center' | 'right'; valign?: 'top' | 'middle' | 'bottom'; font?: string; pad?: number; radius?: number; border?: string },
): { x: number; y: number; w: number; h: number } {
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = opts.font ?? '12px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
  const pad = opts.pad ?? 6;
  const lh = parseInt(/(\d+)px/.exec(ctx.font)?.[1] ?? '12', 10) + 4;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  const h = lines.length * lh + pad * 2 - 4;
  let bx = x;
  if (opts.align === 'center' || opts.align === undefined) bx = x - w / 2;
  else if (opts.align === 'right') bx = x - w;
  let by = y;
  if (opts.valign === 'middle' || opts.valign === undefined) by = y - h / 2;
  else if (opts.valign === 'bottom') by = y - h;
  ctx.fillStyle = opts.bg;
  const r = opts.radius ?? 4;
  ctx.beginPath();
  ctx.roundRect(bx, by, w, h, r);
  ctx.fill();
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = opts.fg;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  lines.forEach((l, i) => ctx.fillText(l, bx + pad, by + pad + i * lh));
  ctx.restore();
  return { x: bx, y: by, w, h };
}

function textSize(ctx: CanvasRenderingContext2D, text: string, font: string) {
  ctx.save();
  ctx.font = font;
  const lines = text.split('\n');
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width));
  ctx.restore();
  return { w, lines };
}

function fontOf(s: DrawingStyle) {
  return `${s.italic ? 'italic ' : ''}${s.bold ? '600 ' : ''}${s.fontSize ?? 14}px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif`;
}

/**
 * Texto ao longo do segmento a→b (rodado com a linha, sempre legível), com alinhamento (esquerda/centro/direita)
 * e posição (por cima, sobre ou por baixo da linha). Suporta várias linhas.
 */
function segmentText(ctx: CanvasRenderingContext2D, a: Pt, b: Pt, s: DrawingStyle, def: { align: 'left' | 'center' | 'right'; valign: 'top' | 'middle' | 'bottom'; size?: number }, dark = true) {
  if (!s.text) return;
  const size = s.fontSize ?? def.size ?? 13;
  let p0 = a;
  let p1 = b;
  // texto nunca de cabeça para baixo: escreve da esquerda para a direita
  if (p1.x < p0.x || (p1.x === p0.x && p1.y > p0.y)) [p0, p1] = [p1, p0];
  const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
  const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const align = s.textAlign ?? def.align;
  const valign = s.textVAlign ?? def.valign;
  const pad = 6;
  const along = align === 'left' ? pad : align === 'right' ? len - pad : len / 2;
  const lines = s.text.split('\n');
  const lh = size + 3;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = fontOf({ ...s, fontSize: size });
  ctx.fillStyle = s.textColor ?? s.color;
  ctx.translate(p0.x, p0.y);
  ctx.rotate(ang);
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  const total = lines.length * lh;
  const top = valign === 'top' ? -4 - total + lh / 2 : valign === 'bottom' ? 4 + lh / 2 : -total / 2 + lh / 2;
  lines.forEach((l, i) => {
    if (valign === 'middle') {
      // sobre a linha: contorno para se ler por cima do traço
      ctx.save();
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = dark ? 'rgba(19,23,34,0.9)' : 'rgba(255,255,255,0.95)';
      ctx.strokeText(l, along, top + i * lh);
      ctx.restore();
    }
    ctx.fillText(l, along, top + i * lh);
  });
  ctx.restore();
}

/** Texto dentro de uma caixa (retângulo), com alinhamento horizontal e vertical. */
function boxText(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, s: DrawingStyle) {
  if (!s.text) return;
  const size = s.fontSize ?? 12;
  const align = s.textAlign ?? 'center';
  const valign = s.textVAlign ?? 'middle';
  const lines = s.text.split('\n');
  const lh = size + 3;
  const l = Math.min(x0, x1);
  const r = Math.max(x0, x1);
  const t = Math.min(y0, y1);
  const btm = Math.max(y0, y1);
  const x = align === 'left' ? l + 6 : align === 'right' ? r - 6 : (l + r) / 2;
  const total = lines.length * lh;
  const yStart = valign === 'top' ? t + 4 + lh / 2 : valign === 'bottom' ? btm - 4 - total + lh / 2 : (t + btm) / 2 - total / 2 + lh / 2;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = fontOf({ ...s, fontSize: size });
  ctx.fillStyle = s.textColor ?? s.color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  lines.forEach((ln, i) => ctx.fillText(ln, x, yStart + i * lh));
  ctx.restore();
}

const measureCtx = (): CanvasRenderingContext2D | null => {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  return c.getContext('2d');
};
let _mctx: CanvasRenderingContext2D | null = null;
function mctx() {
  if (!_mctx) _mctx = measureCtx();
  return _mctx;
}

function textBounds(d: Drawing, p: Pt): { x: number; y: number; w: number; h: number } {
  const s = d.style;
  const size = s.fontSize ?? 14;
  const ctx = mctx();
  const lines = (s.text || 'Texto').split('\n');
  const w = ctx ? textSize(ctx, s.text || tr('Texto'), fontOf(s)).w : lines.reduce((a, l) => Math.max(a, l.length * size * 0.55), 0);
  return { x: p.x, y: p.y - size - 4, w: w + 8, h: lines.length * (size + 4) + 4 };
}

const pctChange = (a: number, b: number) => (a ? ((b - a) / a) * 100 : 0);

function defaultHandles(d: Drawing, vp: Viewport): Handle[] {
  const pts = allXY(d, vp);
  return pts ? pts.map((p, id) => ({ id, ...p })) : [];
}

// ---------- linhas ----------

function trendFamily(id: ToolId, label: string, extras: Partial<DrawingStyle>, opts: { arrow?: boolean; info?: boolean } = {}): ToolDef {
  return {
    id,
    label,
    group: 'lines',
    points: 2,
    style: { color: BLUE, width: 2, dash: 0, ...extras },
    render(ctx, d, vp, sel) {
      const pts = allXY(d, vp);
      if (!pts || pts.length < 2) return;
      const [a, b] = pts;
      const [s, e] = extendSegment(a, b, vp.width, vp.height, !!d.style.extendLeft, !!d.style.extendRight);
      stroke(ctx, d.style, sel);
      line(ctx, s, e);
      if (opts.arrow) arrowHead(ctx, a, b, 8 + d.style.width * 2, d.style.color);
      if (opts.info || d.style.showLabel) {
        const p0 = d.points[0];
        const p1 = d.points[1];
        const diff = p1.price - p0.price;
        const bars = vp.barsBetween(p0.time, p1.time);
        const angle = (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI;
        labelBox(
          ctx,
          [
            `${diff >= 0 ? '+' : ''}${vp.fmtPrice(diff)} (${pctChange(p0.price, p1.price).toFixed(2)}%)`,
            tr('{0} barras, {1}', Math.round(bars), fmtDuration(Math.abs(p1.time - p0.time))),
            `∠ ${angle.toFixed(1)}°`,
          ],
          b.x + 10,
          b.y,
          { bg: vp.dark ? 'rgba(30,34,45,0.92)' : 'rgba(255,255,255,0.95)', fg: vp.dark ? '#d1d4dc' : '#131722', align: 'left', valign: 'middle', border: d.style.color },
        );
      }
      segmentText(ctx, a, b, d.style, { align: 'center', valign: 'top' }, vp.dark);
    },
    hit(d, vp, p) {
      const pts = allXY(d, vp);
      if (!pts || pts.length < 2) return false;
      const [s, e] = extendSegment(pts[0], pts[1], vp.width, vp.height, !!d.style.extendLeft, !!d.style.extendRight);
      return distToSegment(p, s, e) < TOL;
    },
    handles: defaultHandles,
    axis: (d) => ({ prices: d.points.map((p) => p.price), times: d.points.map((p) => p.time) }),
  };
}

const hline: ToolDef = {
  id: 'hline',
  label: tr('Linha horizontal'),
  group: 'lines',
  shortcut: 'Alt+H',
  points: 1,
  style: { color: BLUE, width: 1, dash: 0, showLabel: true },
  render(ctx, d, vp, sel) {
    const y = vp.priceToY(d.points[0].price);
    if (y === null) return;
    stroke(ctx, d.style, sel);
    line(ctx, { x: 0, y }, { x: vp.width, y });
    segmentText(ctx, { x: 0, y }, { x: vp.width, y }, d.style, { align: 'right', valign: 'top', size: 12 }, vp.dark);
  },
  hit(d, vp, p) {
    const y = vp.priceToY(d.points[0].price);
    return y !== null && Math.abs(p.y - y) < TOL;
  },
  handles(d, vp) {
    const y = vp.priceToY(d.points[0].price);
    const x = vp.timeToX(d.points[0].time);
    if (y === null) return [];
    return [{ id: 0, x: x !== null && x > 0 && x < vp.width ? x : vp.width / 2, y }];
  },
  drag: (d, _id, p) => ({ points: [{ time: p.time, price: p.price }] }),
  axis: (d) => ({ prices: [d.points[0].price], times: [] }),
};

const hray: ToolDef = {
  id: 'hray',
  label: tr('Raio horizontal'),
  group: 'lines',
  points: 1,
  style: { color: BLUE, width: 1, dash: 0 },
  render(ctx, d, vp, sel) {
    const p = xy(d, 0, vp);
    if (!p) return;
    stroke(ctx, d.style, sel);
    line(ctx, p, { x: vp.width + 10, y: p.y });
    segmentText(ctx, p, { x: Math.max(p.x + 1, vp.width), y: p.y }, d.style, { align: 'left', valign: 'top', size: 12 }, vp.dark);
  },
  hit(d, vp, p) {
    const a = xy(d, 0, vp);
    return !!a && p.x >= a.x - TOL && Math.abs(p.y - a.y) < TOL;
  },
  handles: defaultHandles,
  axis: (d) => ({ prices: [d.points[0].price], times: [] }),
};

const vline: ToolDef = {
  id: 'vline',
  label: tr('Linha vertical'),
  group: 'lines',
  shortcut: 'Alt+V',
  points: 1,
  style: { color: BLUE, width: 1, dash: 0 },
  render(ctx, d, vp, sel) {
    const x = vp.timeToX(d.points[0].time);
    if (x === null) return;
    stroke(ctx, d.style, sel);
    line(ctx, { x, y: 0 }, { x, y: vp.height });
    segmentText(ctx, { x, y: vp.height }, { x, y: 0 }, d.style, { align: 'left', valign: 'top', size: 12 }, vp.dark);
  },
  hit(d, vp, p) {
    const x = vp.timeToX(d.points[0].time);
    return x !== null && Math.abs(p.x - x) < TOL;
  },
  handles(d, vp) {
    const x = vp.timeToX(d.points[0].time);
    const y = vp.priceToY(d.points[0].price);
    return x === null ? [] : [{ id: 0, x, y: y !== null && y > 0 && y < vp.height ? y : vp.height / 2 }];
  },
  axis: (d) => ({ prices: [], times: [d.points[0].time] }),
};

const crossline: ToolDef = {
  id: 'crossline',
  label: tr('Linha cruzada'),
  group: 'lines',
  points: 1,
  style: { color: BLUE, width: 1, dash: 0 },
  render(ctx, d, vp, sel) {
    const p = xy(d, 0, vp);
    if (!p) return;
    stroke(ctx, d.style, sel);
    line(ctx, { x: 0, y: p.y }, { x: vp.width, y: p.y });
    line(ctx, { x: p.x, y: 0 }, { x: p.x, y: vp.height });
  },
  hit(d, vp, p) {
    const a = xy(d, 0, vp);
    return !!a && (Math.abs(p.x - a.x) < TOL || Math.abs(p.y - a.y) < TOL);
  },
  handles: defaultHandles,
  axis: (d) => ({ prices: [d.points[0].price], times: [d.points[0].time] }),
};

const channel: ToolDef = {
  id: 'channel',
  label: tr('Canal paralelo'),
  group: 'lines',
  points: 3,
  style: { color: BLUE, width: 2, dash: 0, fill: 'rgba(120,123,134,0.08)', extendRight: false },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    const [a, b] = pts;
    const off = pts[2] ? pts[2].y - (a.y + ((pts[2].x - a.x) * (b.y - a.y)) / (b.x - a.x || 1)) : 0;
    const a2 = { x: a.x, y: a.y + off };
    const b2 = { x: b.x, y: b.y + off };
    const [s1, e1] = extendSegment(a, b, vp.width, vp.height, !!d.style.extendLeft, !!d.style.extendRight);
    const [s2, e2] = extendSegment(a2, b2, vp.width, vp.height, !!d.style.extendLeft, !!d.style.extendRight);
    if (d.style.fill && pts[2]) {
      ctx.fillStyle = d.style.fill;
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(e1.x, e1.y);
      ctx.lineTo(e2.x, e2.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.closePath();
      ctx.fill();
    }
    stroke(ctx, d.style, sel);
    line(ctx, s1, e1);
    segmentText(ctx, a, b, d.style, { align: 'center', valign: 'top' }, vp.dark);
    if (pts[2]) {
      line(ctx, s2, e2);
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      line(ctx, { x: (s1.x + s2.x) / 2, y: (s1.y + s2.y) / 2 }, { x: (e1.x + e2.x) / 2, y: (e1.y + e2.y) / 2 });
      ctx.restore();
    }
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return false;
    const [a, b] = pts;
    const off = pts[2] ? pts[2].y - (a.y + ((pts[2].x - a.x) * (b.y - a.y)) / (b.x - a.x || 1)) : 0;
    const a2 = { x: a.x, y: a.y + off };
    const b2 = { x: b.x, y: b.y + off };
    return distToSegment(p, a, b) < TOL || distToSegment(p, a2, b2) < TOL || pointInPolygon(p, [a, b, b2, a2]);
  },
  handles(d, vp) {
    const pts = allXY(d, vp);
    if (!pts) return [];
    return pts.map((p, id) => ({ id, ...p }));
  },
  axis: (d) => ({ prices: d.points.slice(0, 2).map((p) => p.price), times: d.points.slice(0, 2).map((p) => p.time) }),
};

// ---------- Fibonacci / Gann ----------

const fib: ToolDef = {
  id: 'fib',
  label: tr('Retração de Fibonacci'),
  group: 'fib',
  shortcut: 'Alt+F',
  points: 2,
  style: { color: '#787b86', width: 1, dash: 0, levels: DEFAULT_FIB_LEVELS, extendRight: false, showLabel: true, fill: 'on' },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    const [a, b] = pts;
    const p0 = d.points[0].price;
    const p1 = d.points[1].price;
    const x0 = Math.min(a.x, b.x);
    const x1 = d.style.extendRight ? vp.width : Math.max(a.x, b.x);
    const levels = (d.style.levels ?? DEFAULT_FIB_LEVELS).filter((l) => l.visible).sort((m, n) => m.value - n.value);
    const ys = levels.map((l) => vp.priceToY(p1 + (p0 - p1) * l.value));
    if (d.style.fill) {
      for (let i = 1; i < levels.length; i++) {
        const ya = ys[i - 1];
        const yb = ys[i];
        if (ya === null || yb === null) continue;
        ctx.fillStyle = withAlpha(levels[i].color, 0.09);
        ctx.fillRect(x0, Math.min(ya, yb), x1 - x0, Math.abs(yb - ya));
      }
    }
    levels.forEach((l, i) => {
      const y = ys[i];
      if (y === null) return;
      stroke(ctx, { ...d.style, color: l.color }, sel);
      line(ctx, { x: x0, y }, { x: x1, y });
      if (d.style.showLabel !== false) {
        ctx.save();
        ctx.font = '11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
        ctx.fillStyle = l.color;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${l.value} (${vp.fmtPrice(p1 + (p0 - p1) * l.value)})`, x0 - 4, y);
        ctx.restore();
      }
    });
    ctx.save();
    stroke(ctx, { ...d.style, dash: 1 }, false);
    ctx.globalAlpha = 0.7;
    line(ctx, a, b);
    ctx.restore();
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return false;
    const [a, b] = pts;
    const x1 = d.style.extendRight ? vp.width : Math.max(a.x, b.x);
    if (p.x < Math.min(a.x, b.x) - TOL || p.x > x1 + TOL) return false;
    const p0 = d.points[0].price;
    const p1 = d.points[1].price;
    return (d.style.levels ?? DEFAULT_FIB_LEVELS).some((l) => {
      if (!l.visible) return false;
      const y = vp.priceToY(p1 + (p0 - p1) * l.value);
      return y !== null && Math.abs(p.y - y) < TOL;
    }) || distToSegment(p, a, b) < TOL;
  },
  handles: defaultHandles,
  axis: (d) => ({ prices: d.points.map((p) => p.price), times: d.points.map((p) => p.time) }),
};

const fibext: ToolDef = {
  id: 'fibext',
  label: tr('Extensão de Fibonacci'),
  group: 'fib',
  points: 3,
  style: { color: '#787b86', width: 1, dash: 0, levels: DEFAULT_FIBEXT_LEVELS, showLabel: true, fill: 'on' },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    stroke(ctx, { ...d.style, dash: 1 }, false);
    line(ctx, pts[0], pts[1]);
    if (pts.length < 3) return;
    line(ctx, pts[1], pts[2]);
    const move = d.points[1].price - d.points[0].price;
    const base = d.points[2].price;
    const x0 = pts[2].x;
    const x1 = d.style.extendRight ? vp.width : Math.max(pts[2].x + Math.abs(pts[1].x - pts[0].x), pts[2].x + 60);
    const levels = (d.style.levels ?? DEFAULT_FIBEXT_LEVELS).filter((l) => l.visible).sort((m, n) => m.value - n.value);
    const ys = levels.map((l) => vp.priceToY(base + move * l.value));
    if (d.style.fill) {
      for (let i = 1; i < levels.length; i++) {
        const ya = ys[i - 1];
        const yb = ys[i];
        if (ya === null || yb === null) continue;
        ctx.fillStyle = withAlpha(levels[i].color, 0.09);
        ctx.fillRect(x0, Math.min(ya, yb), x1 - x0, Math.abs(yb - ya));
      }
    }
    levels.forEach((l, i) => {
      const y = ys[i];
      if (y === null) return;
      stroke(ctx, { ...d.style, color: l.color }, sel);
      line(ctx, { x: x0, y }, { x: x1, y });
      ctx.save();
      ctx.font = '11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
      ctx.fillStyle = l.color;
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${l.value} (${vp.fmtPrice(base + move * l.value)})`, x0 + 4, y - 2);
      ctx.restore();
    });
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 3) return false;
    if (distToSegment(p, pts[0], pts[1]) < TOL || distToSegment(p, pts[1], pts[2]) < TOL) return true;
    const move = d.points[1].price - d.points[0].price;
    const x1 = d.style.extendRight ? vp.width : Math.max(pts[2].x + Math.abs(pts[1].x - pts[0].x), pts[2].x + 60);
    if (p.x < pts[2].x || p.x > x1) return false;
    return (d.style.levels ?? DEFAULT_FIBEXT_LEVELS).some((l) => {
      const y = vp.priceToY(d.points[2].price + move * l.value);
      return l.visible && y !== null && Math.abs(p.y - y) < TOL;
    });
  },
  handles: defaultHandles,
};

const pitchfork: ToolDef = {
  id: 'pitchfork',
  label: tr('Forquilha de Andrews'),
  group: 'fib',
  points: 3,
  style: { color: AUTO, width: 1, dash: 0, fill: 'rgba(120,123,134,0.08)' },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    stroke(ctx, d.style, sel);
    if (pts.length < 3) {
      line(ctx, pts[0], pts[1]);
      return;
    }
    const [a, b, c] = pts;
    const m = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
    const dx = m.x - a.x;
    const dy = m.y - a.y;
    const [, me] = extendSegment(a, m, vp.width, vp.height, false, true);
    const [, be] = extendSegment(b, { x: b.x + dx, y: b.y + dy }, vp.width, vp.height, false, true);
    const [, ce] = extendSegment(c, { x: c.x + dx, y: c.y + dy }, vp.width, vp.height, false, true);
    if (d.style.fill) {
      ctx.fillStyle = d.style.fill;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(be.x, be.y);
      ctx.lineTo(ce.x, ce.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
      ctx.fill();
    }
    line(ctx, a, me);
    line(ctx, b, be);
    line(ctx, c, ce);
    line(ctx, b, c);
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 3) return false;
    const [a, b, c] = pts;
    const m = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
    const dx = m.x - a.x;
    const dy = m.y - a.y;
    const [, me] = extendSegment(a, m, vp.width, vp.height, false, true);
    const [, be] = extendSegment(b, { x: b.x + dx, y: b.y + dy }, vp.width, vp.height, false, true);
    const [, ce] = extendSegment(c, { x: c.x + dx, y: c.y + dy }, vp.width, vp.height, false, true);
    return distToSegment(p, a, me) < TOL || distToSegment(p, b, be) < TOL || distToSegment(p, c, ce) < TOL || distToSegment(p, b, c) < TOL;
  },
  handles: defaultHandles,
};

// ---------- formas ----------

const rect: ToolDef = {
  id: 'rect',
  label: tr('Retângulo'),
  group: 'shapes',
  shortcut: 'Alt+Shift+R',
  points: 2,
  style: { color: AUTO, width: 1, dash: 0, fill: NEUTRAL_FILL },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    const [a, b] = pts;
    const x1 = d.style.extendRight ? vp.width : b.x;
    if (d.style.fill) {
      ctx.fillStyle = d.style.fill;
      ctx.fillRect(Math.min(a.x, x1), Math.min(a.y, b.y), Math.abs(x1 - a.x), Math.abs(b.y - a.y));
    }
    stroke(ctx, d.style, sel);
    ctx.strokeRect(Math.min(a.x, x1), Math.min(a.y, b.y), Math.abs(x1 - a.x), Math.abs(b.y - a.y));
    boxText(ctx, a.x, a.y, x1, b.y, d.style);
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return false;
    const b = { x: d.style.extendRight ? vp.width : pts[1].x, y: pts[1].y };
    return d.style.fill ? pointInRect(p, pts[0], b, 3) : nearRectBorder(p, pts[0], b, TOL);
  },
  handles(d, vp) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return [];
    const [a, b] = pts;
    return [
      { id: 0, ...a },
      { id: 1, ...b },
      { id: 2, x: a.x, y: b.y },
      { id: 3, x: b.x, y: a.y },
      // meio de cada lado: estica só na horizontal (esquerda, direita) ou só na vertical (cima, baixo)
      { id: 4, x: a.x, y: (a.y + b.y) / 2 },
      { id: 5, x: b.x, y: (a.y + b.y) / 2 },
      { id: 6, x: (a.x + b.x) / 2, y: a.y },
      { id: 7, x: (a.x + b.x) / 2, y: b.y },
    ];
  },
  drag(d, id, p) {
    const [p0, p1] = d.points;
    if (id === 0) return { points: [p, p1] };
    if (id === 1) return { points: [p0, p] };
    if (id === 2) return { points: [{ time: p.time, price: p0.price }, { time: p1.time, price: p.price }] };
    if (id === 3) return { points: [{ time: p0.time, price: p.price }, { time: p.time, price: p1.price }] };
    if (id === 4) return { points: [{ time: p.time, price: p0.price }, p1] };
    if (id === 5) return { points: [p0, { time: p.time, price: p1.price }] };
    if (id === 6) return { points: [{ time: p0.time, price: p.price }, p1] };
    return { points: [p0, { time: p1.time, price: p.price }] };
  },
  axis: (d) => ({ prices: d.points.map((p) => p.price), times: d.points.map((p) => p.time) }),
};

const ellipse: ToolDef = {
  id: 'ellipse',
  label: tr('Elipse'),
  group: 'shapes',
  points: 2,
  style: { color: AUTO, width: 1, dash: 0, fill: NEUTRAL_FILL },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    const [a, b] = pts;
    ctx.beginPath();
    ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
    if (d.style.fill) {
      ctx.fillStyle = d.style.fill;
      ctx.fill();
    }
    stroke(ctx, d.style, sel);
    ctx.stroke();
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return false;
    const r = distToEllipse(p, pts[0], pts[1]);
    return r.border < TOL || (!!d.style.fill && r.inside);
  },
  handles: defaultHandles,
};

const triangle: ToolDef = {
  id: 'triangle',
  label: tr('Triângulo'),
  group: 'shapes',
  points: 3,
  style: { color: AUTO, width: 1, dash: 0, fill: NEUTRAL_FILL },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    pts.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.closePath();
    if (d.style.fill && pts.length === 3) {
      ctx.fillStyle = d.style.fill;
      ctx.fill();
    }
    stroke(ctx, d.style, sel);
    ctx.stroke();
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 3) return false;
    return distToPolyline(p, [...pts, pts[0]]) < TOL || (!!d.style.fill && pointInPolygon(p, pts));
  },
  handles: defaultHandles,
};

const path: ToolDef = {
  id: 'path',
  label: tr('Caminho'),
  group: 'shapes',
  points: -1,
  style: { color: BLUE, width: 2, dash: 0 },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    stroke(ctx, d.style, sel);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    pts.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.stroke();
    arrowHead(ctx, pts[pts.length - 2], pts[pts.length - 1], 8 + d.style.width * 2, d.style.color);
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    return !!pts && distToPolyline(p, pts) < TOL;
  },
  handles: defaultHandles,
};

const brush: ToolDef = {
  id: 'brush',
  label: tr('Pincel'),
  group: 'shapes',
  points: 0,
  style: { color: AUTO, width: 2, dash: 0 },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    stroke(ctx, { ...d.style, dash: 0 }, sel);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
    ctx.stroke();
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    return !!pts && distToPolyline(p, pts) < TOL + d.style.width;
  },
  handles(d, vp) {
    const pts = allXY(d, vp);
    if (!pts || !pts.length) return [];
    return [{ id: 0, ...pts[0] }, { id: pts.length - 1, ...pts[pts.length - 1] }];
  },
  drag(d, id, p, vp) {
    // arrastar uma ponta desloca o traço inteiro
    const ref = d.points[id];
    const dt = p.time - ref.time;
    const dp = p.price - ref.price;
    void vp;
    return { points: d.points.map((q) => ({ time: q.time + dt, price: q.price + dp })) };
  },
};

// ---------- texto e marcas ----------

const text: ToolDef = {
  id: 'text',
  label: tr('Texto'),
  group: 'text',
  shortcut: 'Alt+T',
  points: 1,
  style: { color: BLUE, width: 1, dash: 0, text: tr('Texto'), textColor: AUTO, fontSize: 14 },
  render(ctx, d, vp, sel) {
    const p = xy(d, 0, vp);
    if (!p) return;
    const b = textBounds(d, p);
    ctx.save();
    if (d.style.fill) {
      ctx.fillStyle = d.style.fill;
      ctx.fillRect(b.x - 4, b.y, b.w, b.h);
    }
    ctx.font = fontOf(d.style);
    ctx.fillStyle = d.style.textColor ?? d.style.color;
    ctx.textBaseline = 'top';
    (d.style.text || 'Texto').split('\n').forEach((l, i) => ctx.fillText(l, p.x, b.y + 2 + i * ((d.style.fontSize ?? 14) + 4)));
    if (sel) {
      ctx.strokeStyle = d.style.color;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(b.x - 4, b.y, b.w, b.h);
    }
    ctx.restore();
  },
  hit(d, vp, p) {
    const a = xy(d, 0, vp);
    if (!a) return false;
    const b = textBounds(d, a);
    return p.x >= b.x - 6 && p.x <= b.x + b.w && p.y >= b.y - 2 && p.y <= b.y + b.h + 2;
  },
  handles: () => [],
};

const note: ToolDef = {
  id: 'note',
  label: tr('Nota (balão)'),
  group: 'text',
  points: 1,
  style: { color: '#363a45', width: 1, dash: 0, text: tr('Nota'), textColor: '#ffffff', fontSize: 13, fill: '#363a45' },
  render(ctx, d, vp, sel) {
    const p = xy(d, 0, vp);
    if (!p) return;
    const lines = (d.style.text || 'Nota').split('\n');
    ctx.save();
    stroke(ctx, { ...d.style, dash: 0 }, sel);
    line(ctx, p, { x: p.x, y: p.y - 22 });
    ctx.fillStyle = d.style.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
    labelBox(ctx, lines, p.x, p.y - 22, { bg: d.style.fill ?? d.style.color, fg: d.style.textColor ?? '#fff', align: 'center', valign: 'bottom', font: fontOf(d.style), border: sel ? '#ffffff' : undefined });
    ctx.restore();
  },
  hit(d, vp, p) {
    const a = xy(d, 0, vp);
    if (!a) return false;
    const size = d.style.fontSize ?? 13;
    const lines = (d.style.text || 'Nota').split('\n');
    const w = Math.max(...lines.map((l) => l.length)) * size * 0.6 + 16;
    const h = lines.length * (size + 4) + 12;
    return (p.x >= a.x - w / 2 && p.x <= a.x + w / 2 && p.y >= a.y - 22 - h && p.y <= a.y) || Math.hypot(p.x - a.x, p.y - a.y) < TOL;
  },
  handles: defaultHandles,
};

const pricelabel: ToolDef = {
  id: 'pricelabel',
  label: tr('Etiqueta de preço'),
  group: 'text',
  points: 1,
  style: { color: AUTO, width: 1, dash: 0 },
  render(ctx, d, vp, sel) {
    const p = xy(d, 0, vp);
    if (!p) return;
    ctx.save();
    ctx.fillStyle = d.style.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
    labelBox(ctx, [vp.fmtPrice(d.points[0].price)], p.x + 8, p.y - 8, { bg: d.style.color, fg: '#fff', align: 'left', valign: 'bottom', border: sel ? '#fff' : undefined });
    ctx.restore();
  },
  hit(d, vp, p) {
    const a = xy(d, 0, vp);
    return !!a && p.x >= a.x - TOL && p.x <= a.x + 90 && p.y >= a.y - 32 && p.y <= a.y + TOL;
  },
  handles: defaultHandles,
};

function arrowMark(id: 'arrowup' | 'arrowdown'): ToolDef {
  const up = id === 'arrowup';
  return {
    id,
    label: up ? tr('Seta para cima') : tr('Seta para baixo'),
    group: 'text',
    points: 1,
    style: { color: up ? '#089981' : '#f23645', width: 1, dash: 0, text: '' },
    render(ctx, d, vp, sel) {
      const p = xy(d, 0, vp);
      if (!p) return;
      const s = 10;
      ctx.save();
      ctx.fillStyle = d.style.color;
      ctx.beginPath();
      if (up) {
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - s, p.y + s);
        ctx.lineTo(p.x - s / 2.5, p.y + s);
        ctx.lineTo(p.x - s / 2.5, p.y + s * 2.2);
        ctx.lineTo(p.x + s / 2.5, p.y + s * 2.2);
        ctx.lineTo(p.x + s / 2.5, p.y + s);
        ctx.lineTo(p.x + s, p.y + s);
      } else {
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - s, p.y - s);
        ctx.lineTo(p.x - s / 2.5, p.y - s);
        ctx.lineTo(p.x - s / 2.5, p.y - s * 2.2);
        ctx.lineTo(p.x + s / 2.5, p.y - s * 2.2);
        ctx.lineTo(p.x + s / 2.5, p.y - s);
        ctx.lineTo(p.x + s, p.y - s);
      }
      ctx.closePath();
      ctx.fill();
      if (sel) {
        ctx.strokeStyle = d.style.color;
        ctx.stroke();
      }
      if (d.style.text) {
        ctx.font = '12px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = up ? 'top' : 'bottom';
        ctx.fillText(d.style.text, p.x, up ? p.y + s * 2.2 + 3 : p.y - s * 2.2 - 3);
      }
      ctx.restore();
    },
    hit(d, vp, p) {
      const a = xy(d, 0, vp);
      if (!a) return false;
      return Math.abs(p.x - a.x) < 12 && (up ? p.y >= a.y - 3 && p.y <= a.y + 25 : p.y <= a.y + 3 && p.y >= a.y - 25);
    },
    handles: () => [],
  };
}

// ---------- posição (risco/retorno) ----------

/** Últimos retângulos desenhados dos campos da posição (Alvo, Stop e RR), para os acertar com o rato. */
const LABEL_RECTS = new Map<string, { target: LabelRect; stop: LabelRect; rr: LabelRect }>();
type LabelRect = { x: number; y: number; w: number; h: number };
const LABEL_KEYS = ['target', 'stop', 'rr'] as const;

function positionTool(id: 'long' | 'short'): ToolDef {
  const long = id === 'long';
  const d0 = long ? 1 : -1;
  return {
    id,
    label: long ? tr('Posição longa') : tr('Posição curta'),
    group: 'measure',
    points: 1,
    style: { color: long ? '#089981' : '#f23645', width: 1, dash: 0 },
    init(d, vp) {
      const entry = d.points[0].price;
      // distância do stop: 1,5x a amplitude média recente (ou 1% do preço)
      const recent = vp.bars.slice(-15);
      const avgRange = recent.length ? recent.reduce((a, b) => a + (b.high - b.low), 0) / recent.length : entry * 0.01;
      const dist = avgRange * 1.5 || entry * 0.01;
      const right = d.points[0].time + vp.tfSec * 25;
      return {
        ...d,
        points: [d.points[0], { time: right, price: entry }],
        data: { stop: entry - d0 * dist, target: entry + d0 * dist * 2, riskPct: 1, account: d.data?.account ?? 10000 },
      };
    },
    render(ctx, d, vp, sel) {
      const data = d.data;
      if (!data || d.points.length < 2) return;
      const x0 = vp.timeToX(d.points[0].time);
      const x1 = vp.timeToX(d.points[1].time);
      const ye = vp.priceToY(d.points[0].price);
      const ys = vp.priceToY(data.stop);
      const yt = vp.priceToY(data.target);
      if (x0 === null || x1 === null || ye === null || ys === null || yt === null) return;
      const left = Math.min(x0, x1);
      const w = Math.max(4, Math.abs(x1 - x0));
      const entry = d.points[0].price;
      ctx.save();
      // resultado até ao cursor/última barra
      const endT = Math.max(d.points[0].time, d.points[1].time);
      const bars = vp.bars.filter((b) => b.time >= d.points[0].time && b.time <= endT);
      const res = positionOutcome(bars, long, entry, data.stop, data.target);
      const outcome = res.status === 'tp' || res.status === 'sl' ? res.status : null;
      // terminada (alvo ou stop atingido): tudo mais discreto, para não pesar no gráfico
      const calm = outcome !== null && !sel;
      ctx.fillStyle = calm ? 'rgba(8,153,129,0.07)' : 'rgba(8,153,129,0.18)';
      ctx.fillRect(left, Math.min(ye, yt), w, Math.abs(yt - ye));
      ctx.fillStyle = calm ? 'rgba(242,54,69,0.07)' : 'rgba(242,54,69,0.18)';
      ctx.fillRect(left, Math.min(ye, ys), w, Math.abs(ys - ye));
      if (res.fillTime !== null && res.endTime !== null) {
        const xf = vp.timeToX(res.fillTime);
        const xl = vp.timeToX(res.endTime);
        const yl = vp.priceToY(res.endPrice);
        if (xf !== null && xl !== null && yl !== null) {
          const a0 = Math.max(left, Math.min(xf, left + w));
          const a1 = Math.min(xl, left + w);
          ctx.fillStyle = calm ? (outcome === 'tp' ? 'rgba(8,153,129,0.10)' : 'rgba(242,54,69,0.10)') : outcome === 'tp' ? 'rgba(8,153,129,0.28)' : outcome === 'sl' ? 'rgba(242,54,69,0.28)' : 'rgba(120,123,134,0.22)';
          ctx.fillRect(a0, Math.min(ye, yl), Math.max(0, a1 - a0), Math.abs(yl - ye));
          ctx.strokeStyle = calm ? 'rgba(120,123,134,0.45)' : '#787b86';
          ctx.setLineDash([4, 3]);
          line(ctx, { x: a0, y: ye }, { x: a1, y: yl });
        }
      }
      const prefix = outcome === 'tp' ? tr('✔ Alvo atingido · ') : outcome === 'sl' ? tr('✖ Stop atingido · ') : res.status === 'pending' ? tr('⏳ À espera da entrada · ') : res.status === 'missed' ? tr('⊘ Sem entrada (o preço foi ao alvo/stop sem a tocar) · ') : '';

      ctx.setLineDash([]);
      ctx.strokeStyle = calm ? 'rgba(120,123,134,0.45)' : '#787b86';
      ctx.lineWidth = 1;
      line(ctx, { x: left, y: ye }, { x: left + w, y: ye });

      const risk = Math.abs(entry - data.stop);
      const reward = Math.abs(data.target - entry);
      const rr = risk ? reward / risk : 0;
      // lote, risco e ganho em dinheiro calculados com o ativo e a conta atuais (cai para um cálculo simples sem eles)
      const sz = vp.sizing?.(d) ?? null;
      const riskAmt = sz ? sz.risk : (data.account * data.riskPct) / 100;
      const rewardAmt = sz ? sz.reward : riskAmt * rr;
      const qty = sz ? sz.qty : risk ? riskAmt / risk : 0;
      const qtyText = sz ? sz.qtyText : qty >= 100 ? qty.toFixed(0) : qty.toFixed(3);
      const fg = '#ffffff';
      const font = '11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
      // as descrições (alvo, stop e resultado) só aparecem com a caixa selecionada ou com o rato por cima
      if (sel) {
        const off = data.labelOffsets ?? {};
        const cx = left + w / 2;
        const rt = labelBox(ctx, [tr('Alvo: {0} ({1}%) +{2}', vp.fmtPrice(data.target), pctChange(entry, data.target).toFixed(2), rewardAmt.toFixed(2))], cx + (off.target?.dx ?? 0), (long ? Math.min(yt, ye) - 4 : Math.max(yt, ye) + 4) + (off.target?.dy ?? 0), { bg: '#089981', fg, valign: long ? 'bottom' : 'top', font });
        const rs = labelBox(ctx, [`Stop: ${vp.fmtPrice(data.stop)} (${pctChange(entry, data.stop).toFixed(2)}%) -${riskAmt.toFixed(2)}`], cx + (off.stop?.dx ?? 0), (long ? Math.max(ys, ye) + 4 : Math.min(ys, ye) - 4) + (off.stop?.dy ?? 0), { bg: '#f23645', fg, valign: long ? 'top' : 'bottom', font });
        const rr2 = labelBox(
          ctx,
          [tr('{0}{1}R:R {2} · Lote {3}{4}', prefix, sz ? `${sz.label} · ` : '', rr.toFixed(2), qtyText, sz?.minExceeds ? ' ⚠' : '')],
          cx + (off.rr?.dx ?? 0),
          ye + (off.rr?.dy ?? 0),
          { bg: long ? 'rgba(8,153,129,0.95)' : 'rgba(242,54,69,0.95)', fg, font },
        );
        LABEL_RECTS.set(d.id, { target: rt, stop: rs, rr: rr2 });
      } else LABEL_RECTS.delete(d.id);
      ctx.restore();
    },
    hit(d, vp, p) {
      const data = d.data;
      if (!data || d.points.length < 2) return false;
      const x0 = vp.timeToX(d.points[0].time);
      const x1 = vp.timeToX(d.points[1].time);
      const ys = vp.priceToY(data.stop);
      const yt = vp.priceToY(data.target);
      if (x0 === null || x1 === null || ys === null || yt === null) return false;
      return pointInRect(p, { x: x0, y: ys }, { x: x1, y: yt }, 2);
    },
    handles(d, vp) {
      const data = d.data;
      if (!data || d.points.length < 2) return [];
      const x0 = vp.timeToX(d.points[0].time);
      const x1 = vp.timeToX(d.points[1].time);
      const ye = vp.priceToY(d.points[0].price);
      const ys = vp.priceToY(data.stop);
      const yt = vp.priceToY(data.target);
      if (x0 === null || x1 === null || ye === null || ys === null || yt === null) return [];
      return [
        { id: 0, x: x0, y: ye },
        { id: 1, x: x1, y: ye },
        { id: 2, x: x0, y: ys },
        { id: 3, x: x0, y: yt },
        // campos (Alvo, Stop e RR): arrastam-se; só existem com a caixa selecionada, que é quando se desenham
        ...(LABEL_RECTS.get(d.id)
          ? LABEL_KEYS.map((k, i): Handle => {
              const r = LABEL_RECTS.get(d.id)![k];
              return { id: 4 + i, x: r.x + r.w / 2, y: r.y + r.h / 2, label: { w: r.w, h: r.h } };
            })
          : []),
      ];
    },
    dragLabel(d, hid, delta) {
      const data = d.data!;
      const key = LABEL_KEYS[hid - 4];
      if (!key) return {};
      const base = data.labelOffsets?.[key] ?? { dx: 0, dy: 0 };
      return { data: { ...data, labelOffsets: { ...data.labelOffsets, [key]: { dx: base.dx + delta.dx, dy: base.dy + delta.dy } } } };
    },
    drag(d, id, p) {
      const data = d.data!;
      const entry = d.points[0].price;
      if (id === 0) {
        const dp = p.price - entry;
        const width = d.points[1].time - d.points[0].time;
        return { points: [p, { time: p.time + width, price: p.price }], data: { ...data, stop: data.stop + dp, target: data.target + dp } };
      }
      if (id === 1) return { points: [d.points[0], { time: Math.max(p.time, d.points[0].time), price: entry }] };
      if (id === 2) return { data: { ...data, stop: long ? Math.min(p.price, entry) : Math.max(p.price, entry) } };
      return { data: { ...data, target: long ? Math.max(p.price, entry) : Math.min(p.price, entry) } };
    },
    axis: (d) => ({ prices: d.data ? [d.points[0].price, d.data.stop, d.data.target] : [], times: [] }),
  };
}

// ---------- medições ----------

function rangeTool(id: 'pricerange' | 'daterange' | 'measure', label: string): ToolDef {
  return {
    id,
    label,
    group: 'measure',
    points: 2,
    style: { color: BLUE, width: 1, dash: 0, fill: NEUTRAL_FILL },
    render(ctx, d, vp, sel) {
      const pts = allXY(d, vp);
      if (!pts || pts.length < 2) return;
      const [a, b] = pts;
      const up = d.points[1].price >= d.points[0].price;
      const color = id === 'measure' ? (up ? '#089981' : '#f23645') : d.style.color;
      ctx.save();
      ctx.fillStyle = id === 'measure' ? withAlpha(color, 0.15) : d.style.fill ?? NEUTRAL_FILL;
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      stroke(ctx, { ...d.style, color }, sel);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      if (id !== 'daterange') {
        line(ctx, { x: mx, y: a.y }, { x: mx, y: b.y });
        arrowHead(ctx, { x: mx, y: a.y }, { x: mx, y: b.y }, 7, color);
      }
      if (id !== 'pricerange') {
        line(ctx, { x: a.x, y: my }, { x: b.x, y: my });
        arrowHead(ctx, { x: a.x, y: my }, { x: b.x, y: my }, 7, color);
      }
      const p0 = d.points[0];
      const p1 = d.points[1];
      const lines: string[] = [];
      if (id !== 'daterange') lines.push(`${p1.price - p0.price >= 0 ? '+' : ''}${vp.fmtPrice(p1.price - p0.price)} (${pctChange(p0.price, p1.price).toFixed(2)}%)`);
      if (id !== 'pricerange') lines.push(tr('{0} barras, {1}', Math.round(vp.barsBetween(p0.time, p1.time)), fmtDuration(Math.abs(p1.time - p0.time))));
      const below = b.y >= a.y;
      labelBox(ctx, lines, mx, below ? Math.max(a.y, b.y) + 6 : Math.min(a.y, b.y) - 6, { bg: color, fg: '#ffffff', valign: below ? 'top' : 'bottom' });
      ctx.restore();
    },
    hit(d, vp, p) {
      const pts = allXY(d, vp);
      return !!pts && pts.length === 2 && pointInRect(p, pts[0], pts[1], 3);
    },
    handles: defaultHandles,
  };
}

// ---------- perfil de volume (intervalo fixo) ----------

/** 1.º índice de `bars` com tempo >= t (as velas estão por ordem de tempo). */
function barIndexAt(bars: readonly Bar[], t: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(bars.length - 1, lo);
}

const VP_CACHE = new Map<string, { key: string; res: VpResult | null }>();
const VP_ROWS = 24;

function vpOf(d: Drawing, vp: Viewport): VpResult | null {
  const bars = vp.bars;
  if (!bars.length || d.points.length < 2) return null;
  const t0 = Math.min(d.points[0].time, d.points[1].time);
  const t1 = Math.max(d.points[0].time, d.points[1].time);
  const i0 = barIndexAt(bars, t0);
  const i1 = Math.min(bars.length - 1, Math.max(i0, barIndexAt(bars, t1)));
  const last = bars[i1];
  const key = `${i0}:${i1}:${bars.length}:${last.volume ?? 0}:${last.high}:${last.low}`;
  const hit = VP_CACHE.get(d.id);
  if (hit && hit.key === key) return hit.res;
  const res = volumeProfile(bars, i0, i1, { rows: VP_ROWS, valueArea: 0.7 });
  if (VP_CACHE.size > 200) VP_CACHE.clear();
  VP_CACHE.set(d.id, { key, res });
  return res;
}

const vpFixed: ToolDef = {
  id: 'vpfixed',
  label: tr('Perfil de volume (intervalo fixo)'),
  group: 'measure',
  points: 2,
  style: { color: '#f23645', width: 1, dash: 1, fill: 'rgba(120,123,134,0.06)' },
  render(ctx, d, vp, sel) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return;
    const res = vpOf(d, vp);
    if (!res) return;
    const xa = Math.min(pts[0].x, pts[1].x);
    const xb = Math.max(pts[0].x, pts[1].x);
    const yHi = vp.priceToY(res.hi);
    const yLo = vp.priceToY(res.lo);
    if (yHi === null || yLo === null) return;
    const w = Math.max(2, xb - xa);
    ctx.save();
    if (d.style.fill) {
      ctx.fillStyle = d.style.fill;
      ctx.fillRect(xa, Math.min(yHi, yLo), w, Math.abs(yLo - yHi));
    }
    for (const l of res.levels) {
      if (!(l.total > 0)) continue;
      const y1 = vp.priceToY(l.hi);
      const y2 = vp.priceToY(l.lo);
      if (y1 === null || y2 === null) continue;
      const top = Math.min(y1, y2);
      const h = Math.max(1, Math.abs(y2 - y1) - 1);
      const len = (l.total / res.max) * w * 0.92;
      const upLen = (l.up / l.total) * len;
      ctx.fillStyle = l.inVa ? 'rgba(120,123,134,0.60)' : 'rgba(120,123,134,0.28)';
      ctx.fillRect(xa, top, upLen, h);
      ctx.fillStyle = l.inVa ? 'rgba(120,123,134,0.60)' : 'rgba(120,123,134,0.28)';
      ctx.fillRect(xa + upLen, top, len - upLen, h);
    }
    // frame
    stroke(ctx, { ...d.style, color: sel ? d.style.color : '#787b86', dash: 1 }, sel);
    ctx.strokeRect(xa + 0.5, Math.min(yHi, yLo) + 0.5, w, Math.abs(yLo - yHi));
    // POC e área de valor por todo o intervalo
    const yPoc = vp.priceToY(res.poc);
    const yVah = vp.priceToY(res.vah);
    const yVal = vp.priceToY(res.val);
    if (yPoc !== null) {
      stroke(ctx, { ...d.style, color: '#f23645', dash: 0 });
      line(ctx, { x: xa, y: yPoc }, { x: xb, y: yPoc });
      labelBox(ctx, [`POC ${vp.fmtPrice(res.poc)}`], xb, yPoc, { bg: '#f23645', fg: '#ffffff', align: 'left' });
    }
    stroke(ctx, { ...d.style, color: '#787b86', dash: 1 });
    if (yVah !== null) line(ctx, { x: xa, y: yVah }, { x: xb, y: yVah });
    if (yVal !== null) line(ctx, { x: xa, y: yVal }, { x: xb, y: yVal });
    if (res.mode === 'tempo') labelBox(ctx, [tr('sem volume: tempo em cada preço')], xa, Math.min(yHi, yLo) - 4, { bg: 'rgba(120,123,134,0.9)', fg: '#ffffff', align: 'left', valign: 'bottom' });
    ctx.restore();
  },
  hit(d, vp, p) {
    const pts = allXY(d, vp);
    if (!pts || pts.length < 2) return false;
    const res = vpOf(d, vp);
    if (!res) return false;
    const yHi = vp.priceToY(res.hi);
    const yLo = vp.priceToY(res.lo);
    if (yHi === null || yLo === null) return false;
    return pointInRect(p, { x: pts[0].x, y: yHi }, { x: pts[1].x, y: yLo }, 3);
  },
  handles(d, vp) {
    const pts = allXY(d, vp);
    const res = vpOf(d, vp);
    if (!pts || pts.length < 2 || !res) return [];
    const yHi = vp.priceToY(res.hi);
    const yLo = vp.priceToY(res.lo);
    if (yHi === null || yLo === null) return [];
    const y = (yHi + yLo) / 2;
    return [
      { id: 0, x: pts[0].x, y },
      { id: 1, x: pts[1].x, y },
    ];
  },
  drag(d, id, p) {
    const [p0, p1] = d.points;
    return id === 0 ? { points: [{ time: p.time, price: p0.price }, p1] } : { points: [p0, { time: p.time, price: p1.price }] };
  },
};

export const TOOLS: ToolDef[] = [
  trendFamily('trendline', tr('Linha de tendência'), {}, {}),
  trendFamily('ray', tr('Raio'), { extendRight: true }),
  trendFamily('infoline', tr('Linha de informação'), {}, { info: true }),
  trendFamily('extended', tr('Linha prolongada'), { extendLeft: true, extendRight: true }),
  trendFamily('arrowline', tr('Seta'), {}, { arrow: true }),
  hline,
  hray,
  vline,
  crossline,
  channel,
  fib,
  fibext,
  pitchfork,
  rect,
  ellipse,
  triangle,
  path,
  brush,
  text,
  note,
  pricelabel,
  arrowMark('arrowup'),
  arrowMark('arrowdown'),
  positionTool('long'),
  positionTool('short'),
  rangeTool('pricerange', tr('Intervalo de preço')),
  rangeTool('daterange', tr('Intervalo de datas')),
  rangeTool('measure', tr('Medir (data e preço)')),
  vpFixed,
];

TOOLS.find((t) => t.id === 'trendline')!.shortcut = 'Alt+T';
TOOLS.find((t) => t.id === 'text')!.shortcut = undefined;

const BY_ID = new Map(TOOLS.map((t) => [t.id, t]));
export function toolDef(id: ToolId): ToolDef | undefined {
  return BY_ID.get(id);
}

export const TOOL_GROUPS: { id: ToolGroup; label: string; tools: ToolId[] }[] = [
  { id: 'lines', label: tr('Linhas'), tools: ['trendline', 'ray', 'infoline', 'extended', 'arrowline', 'hline', 'hray', 'vline', 'crossline', 'channel'] },
  { id: 'fib', label: tr('Fibonacci e Gann'), tools: ['fib', 'fibext', 'pitchfork'] },
  { id: 'shapes', label: tr('Formas'), tools: ['rect', 'ellipse', 'triangle', 'path', 'brush'] },
  { id: 'text', label: tr('Texto e marcas'), tools: ['text', 'note', 'pricelabel', 'arrowup', 'arrowdown'] },
  { id: 'measure', label: tr('Previsão e medição'), tools: ['long', 'short', 'pricerange', 'daterange', 'measure', 'vpfixed'] },
];
