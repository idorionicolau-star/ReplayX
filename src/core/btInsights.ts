import type { BtTrade } from './backtest';
import { sessionLabel, sessionOf } from './sessions';

/** Intervalo de confiança de Wilson (95%) para uma proporção: k acertos em n. */
export function wilson(k: number, n: number, z = 1.96): { lo: number; hi: number } | null {
  if (n <= 0) return null;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const m = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { lo: Math.max(0, c - m), hi: Math.min(1, c + m) };
}

const median = (v: number[]): number => {
  const a = [...v].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

/** `proven`: mesmo no pior caso do intervalo o acerto passa o mínimo; `negative`: nem no melhor caso; `few`: amostra pequena. */
export type Verdict = 'few' | 'unproven' | 'proven' | 'negative';

export interface Confidence {
  n: number;
  wins: number;
  hitRate: number;
  lo: number;
  hi: number;
  /** Acerto mínimo para não perder, com o RR habitual e os custos médios: (1 + c) / (1 + RR). */
  breakEven: number;
  medianRR: number;
  verdict: Verdict;
}

export const MIN_VERDICT = 20;

/**
 * Semáforo da amostra: o acerto está em [lo, hi] com 95% de confiança. Só é "vantagem provada" se o limite de baixo
 * ficar acima do acerto mínimo para não perder (já com custos); "negativo" se nem o de cima o alcança.
 */
export function sampleConfidence(trades: readonly BtTrade[]): Confidence | null {
  const n = trades.length;
  if (!n) return null;
  const wins = trades.filter((t) => t.win).length;
  const ci = wilson(wins, n)!;
  const medianRR = median(trades.map((t) => t.rr));
  const c = trades.reduce((a, t) => a + t.costR, 0) / n;
  const breakEven = Math.min(1, (1 + c) / (1 + medianRR));
  const verdict: Verdict = n < MIN_VERDICT ? 'few' : ci.lo > breakEven ? 'proven' : ci.hi < breakEven ? 'negative' : 'unproven';
  return { n, wins, hitRate: wins / n, lo: ci.lo, hi: ci.hi, breakEven, medianRR, verdict };
}

export interface HalfRow {
  trades: number;
  hitRate: number | null;
  avgR: number | null;
  netAvgR: number | null;
}

export interface Halves {
  first: HalfRow;
  second: HalfRow;
  /** Diferença do R médio líquido (2.ª − 1.ª); null se alguma metade está vazia. */
  delta: number | null;
  /** Cada metade tem pelo menos MIN_HALF trades: com menos, a diferença é só ruído. */
  enough: boolean;
}

export const MIN_HALF = 10;

const rowOf = (ts: BtTrade[]): HalfRow => {
  if (!ts.length) return { trades: 0, hitRate: null, avgR: null, netAvgR: null };
  const wins = ts.filter((t) => t.win).length;
  const sum = ts.reduce((a, t) => a + t.r, 0);
  const cost = ts.reduce((a, t) => a + t.costR, 0);
  return { trades: ts.length, hitRate: wins / ts.length, avgR: sum / ts.length, netAvgR: (sum - cost) / ts.length };
};

/** As primeiras e as últimas operações (por data de fecho): o resultado mantém-se ou desfaz-se com o tempo? */
export function compareHalves(trades: readonly BtTrade[]): Halves {
  const sorted = [...trades].sort((a, b) => a.endTime - b.endTime);
  const cut = Math.ceil(sorted.length / 2);
  const first = rowOf(sorted.slice(0, cut));
  const second = rowOf(sorted.slice(cut));
  const delta = first.netAvgR !== null && second.netAvgR !== null ? second.netAvgR - first.netAvgR : null;
  return { first, second, delta, enough: first.trades >= MIN_HALF && second.trades >= MIN_HALF };
}

const csvCell = (v: string | number): string => {
  const s = String(v);
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const iso = (t: number) => new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 16);

/** Os trades em CSV (UTC), para guardares o registo e analisares fora da app. Números com ponto decimal. */
export function tradesToCsv(trades: readonly BtTrade[], symbol: string): string {
  const head = ['entrada_utc', 'fecho_utc', 'simbolo', 'direcao', 'entrada', 'stop', 'rr', 'resultado_R', 'custo_R', 'liquido_R', 'sessao', 'stop_atr', 'etiquetas', 'checklist', 'nota'];
  const rows = [...trades]
    .sort((a, b) => a.fillTime - b.fillTime)
    .map((t) => [
      iso(t.fillTime),
      iso(t.endTime),
      symbol,
      t.long ? 'compra' : 'venda',
      t.entry,
      t.stop,
      t.rr.toFixed(2),
      t.r.toFixed(2),
      t.costR.toFixed(3),
      (t.r - t.costR).toFixed(2),
      sessionLabel(sessionOf(t.fillTime)),
      t.riskAtr.toFixed(2),
      t.tags.join(' | '),
      t.checks.join(' | '),
      t.note,
    ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
