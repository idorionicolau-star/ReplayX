import type { Bar } from '../types';
import { computeFeatures, FEATURES, type FeatureId, type FeatureMatrix } from './features';
import { columns, computeOutcomes, DEFAULT_GRID, type CostFn, type OutcomeGrid, type Outcomes } from './outcomes';

/**
 * Descoberta de regras com "aprender num período e confirmar no seguinte" (walk-forward), sem ver o futuro.
 *
 * 1. As medidas de cada vela passam a categorias (quintis do PERÍODO DE TREINO; as horas/dias já são categorias).
 * 2. No treino procura condições de 1 ou 2 medidas (ex.: "fecho no topo das últimas 100 velas" E "entre as 06h e as 09h")
 *    e, para cada uma, a direção, o stop e o RR com melhor resultado líquido (o sistema escolhe o RR).
 * 3. Leva as melhores para o período seguinte, que nunca viu, e regista o que teriam dado ali.
 * 4. Avança no tempo e repete. Só o que funciona FORA do período onde foi descoberto conta.
 * 5. No fim, uma regra só é "confirmada" se o resultado fora da amostra for positivo com significância, descontando o
 *    número de regras testadas (Benjamini-Hochberg). Num mercado sem padrões, o resultado certo é "nenhuma regra".
 *
 * Embargo: o treino acaba `horizon` velas antes do teste, para que todos os resultados usados no treino já fossem
 * conhecidos quando o teste começa (sem isto, o treino espreitava o período de teste).
 */

export interface LabOptions {
  grid: OutcomeGrid;
  /** Categorias por medida numérica (quintis). */
  bins: number;
  /** Mínimo de velas do treino que cumprem a condição. */
  minSupport: number;
  /** Mínimo de operações (sem se sobreporem) no treino para uma regra contar. */
  minTrades: number;
  /** Regras levadas de cada treino para o teste. */
  topK: number;
  /** Exigência no treino: média − z · erro tem de ser > 0. */
  zTrain: number;
  /** Janela de treino máxima (velas): o mercado muda e o passado distante pesa menos. */
  maxTrain: number;
  /** Número de períodos de teste. */
  folds: number;
  /** Mínimo de operações fora da amostra para uma regra poder ser avaliada. */
  minOos: number;
  /** Taxa de falsas descobertas aceite (0,1 = 10%). */
  fdr: number;
  /** Condições por regra (1 ou 2). */
  maxConds: 1 | 2;
}

export const DEFAULT_LAB: LabOptions = {
  grid: DEFAULT_GRID,
  bins: 5,
  minSupport: 60,
  minTrades: 30,
  topK: 20,
  zTrain: 1.5,
  maxTrain: 60_000,
  folds: 8,
  minOos: 15,
  fdr: 0.1,
  maxConds: 2,
};

export interface Cond {
  f: FeatureId;
  /** Categoria (0 = mais baixa). */
  b: number;
  /** Número de categorias desta medida. */
  nb: number;
  /** Limites da categoria no último treino (para descrever), ou null nas categóricas. */
  lo: number | null;
  hi: number | null;
}

export interface Stats {
  n: number;
  wins: number;
  /** R líquido médio e total. */
  mean: number;
  total: number;
  sd: number;
}

export type RuleStatus = 'confirmed' | 'promising' | 'failing' | 'new';

export interface RuleOut {
  key: string;
  conds: Cond[];
  long: boolean;
  stop: number;
  rr: number;
  /** No último treino (null se já não é escolhida agora). */
  train: Stats | null;
  /** Fora da amostra, somando todos os períodos em que foi escolhida. */
  oos: Stats & { p: number; last: number | null; folds: number };
  status: RuleStatus;
  /** Escolhida pelo treino mais recente: é a que dá sinais agora. */
  current: boolean;
}

export interface FoldOut {
  trainFrom: number;
  trainTo: number;
  testFrom: number;
  testTo: number;
  selected: number;
  trades: number;
  total: number;
}

export interface SystemOut extends Stats {
  p: number;
  maxDD: number;
  maxLosses: number;
  /** Custo médio em R por operação (para comparar: entrar ao calhas perde mais ou menos isto). */
  avgCost: number;
  curve: number[];
  years: { year: number; n: number; wins: number; total: number }[];
}

export interface Signal {
  key: string;
  long: boolean;
  stop: number;
  rr: number;
  /** Preços: entrada (≈ fecho da última vela), stop e alvo. */
  entry: number;
  stopPrice: number;
  target: number;
}

export interface LabResult {
  version: 1;
  bars: number;
  from: number;
  to: number;
  options: LabOptions;
  folds: FoldOut[];
  /** Como o sistema teria operado só com o que sabia em cada momento (uma operação de cada vez). */
  system: SystemOut;
  rules: RuleOut[];
  /** Regras atuais que se cumprem na última vela fechada. */
  signals: Signal[];
  /** Regras diferentes avaliadas fora da amostra (o "número de tentativas"). */
  tested: number;
}

export type Progress = (phase: 'features' | 'outcomes' | 'learn' | 'final', done: number, total: number) => void;

// ---------------------------------------------------------------- estatística

/** Distribuição normal acumulada (aproximação de Abramowitz-Stegun 7.1.26, erro < 1,5e-7). */
export function normCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** p-valor unilateral de "a média é maior que 0". */
export function pPositive(s: { n: number; mean: number; sd: number }): number {
  if (s.n < 2) return 1;
  if (!(s.sd > 0)) return s.mean > 0 ? 0 : 1;
  return 1 - normCdf(s.mean / (s.sd / Math.sqrt(s.n)));
}

/** Benjamini-Hochberg: quais p-valores passam com taxa de falsas descobertas `q`. */
export function bhPass(ps: readonly number[], q: number): boolean[] {
  const order = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const m = ps.length;
  let k = -1;
  order.forEach((o, j) => {
    if (o.p <= ((j + 1) / m) * q) k = j;
  });
  const out = ps.map(() => false);
  for (let j = 0; j <= k; j++) out[order[j].i] = true;
  return out;
}

class Acc {
  n = 0;
  wins = 0;
  sum = 0;
  sum2 = 0;
  add(v: number) {
    this.n++;
    this.sum += v;
    this.sum2 += v * v;
    if (v > 0) this.wins++;
  }
  stats(): Stats {
    const mean = this.n ? this.sum / this.n : 0;
    const sd = this.n > 1 ? Math.sqrt(Math.max(0, (this.sum2 - (this.sum * this.sum) / this.n) / (this.n - 1))) : 0;
    return { n: this.n, wins: this.wins, mean, total: this.sum, sd };
  }
}

// ---------------------------------------------------------------- categorias

/** Limites dos quintis (ou `k` categorias) dos valores em [from, to); só os distintos. */
export function fitEdges(col: Float32Array, from: number, to: number, k: number): number[] {
  const stride = Math.max(1, Math.floor((to - from) / 20000));
  const vals: number[] = [];
  for (let i = from; i < to; i += stride) if (!Number.isNaN(col[i])) vals.push(col[i]);
  if (vals.length < k * 5) return [];
  vals.sort((a, b) => a - b);
  const edges: number[] = [];
  for (let q = 1; q < k; q++) {
    const v = vals[Math.min(vals.length - 1, Math.floor((q * vals.length) / k))];
    if (!edges.length || v > edges[edges.length - 1]) edges.push(v);
  }
  return edges;
}

const NONE = 255;

export function binOf(v: number, edges: readonly number[]): number {
  if (Number.isNaN(v)) return NONE;
  let i = 0;
  while (i < edges.length && v > edges[i]) i++;
  return i;
}

interface Binned {
  /** Por medida ativa: categoria de cada vela em [from, to) (NONE = sem valor). */
  bins: (Uint8Array | null)[];
  edges: (number[] | null)[];
  nb: number[];
  from: number;
}

function binRange(fm: FeatureMatrix, trainFrom: number, trainTo: number, from: number, to: number, k: number): Binned {
  const bins: (Uint8Array | null)[] = [];
  const edges: (number[] | null)[] = [];
  const nb: number[] = [];
  FEATURES.forEach((def, fi) => {
    if (!fm.active[fi]) {
      bins.push(null);
      edges.push(null);
      nb.push(0);
      return;
    }
    const col = fm.cols[fi];
    const out = new Uint8Array(to - from);
    if (def.kind === 'cat') {
      for (let t = from; t < to; t++) out[t - from] = Number.isNaN(col[t]) ? NONE : col[t];
      bins.push(out);
      edges.push(null);
      nb.push(def.cats ?? 0);
      return;
    }
    const e = fitEdges(col, trainFrom, trainTo, k);
    if (!e.length) {
      bins.push(null);
      edges.push(null);
      nb.push(0);
      return;
    }
    for (let t = from; t < to; t++) out[t - from] = binOf(col[t], e);
    bins.push(out);
    edges.push(e);
    nb.push(e.length + 1);
  });
  return { bins, edges, nb, from };
}

// ---------------------------------------------------------------- treino

interface CondIdx {
  fi: number;
  b: number;
}

interface Candidate {
  conds: CondIdx[];
  col: number;
  lb: number;
  stats: Stats;
}

/** Operações de uma condição numa coluna, sem se sobreporem (só se entra outra vez depois de a anterior acabar). */
function evalCol(idx: Int32Array, m: number, col: number, out: Outcomes): Acc {
  const acc = new Acc();
  let free = -1;
  const ncol = out.ncol;
  for (let j = 0; j < m; j++) {
    const t = idx[j];
    if (t < free) continue;
    const v = out.r[t * ncol + col];
    if (Number.isNaN(v)) continue;
    acc.add(v);
    free = out.end[t * ncol + col];
  }
  return acc;
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function lowerBound(s: Stats, z: number): number {
  return s.n > 1 ? s.mean - (z * s.sd) / Math.sqrt(s.n) : -Infinity;
}

function train(bn: Binned, out: Outcomes, from: number, to: number, o: LabOptions): Candidate[] {
  const L = to - from;
  if (L <= 0) return [];
  const words = (L + 31) >>> 5;
  // bitsets de cada (medida, categoria) com suporte suficiente
  const singles: { c: CondIdx; bits: Uint32Array; count: number }[] = [];
  bn.bins.forEach((arr, fi) => {
    if (!arr) return;
    for (let b = 0; b < bn.nb[fi]; b++) {
      const bits = new Uint32Array(words);
      let count = 0;
      for (let t = from; t < to; t++) {
        if (arr[t - bn.from] === b) {
          const k = t - from;
          bits[k >>> 5] |= 1 << (k & 31);
          count++;
        }
      }
      if (count >= o.minSupport) singles.push({ c: { fi, b }, bits, count });
    }
  });
  const idx = new Int32Array(L);
  const cands: Candidate[] = [];
  // melhor limite inferior de cada condição sozinha: um par só conta se a 2.ª condição acrescentar alguma coisa
  const singleLb = new Map<string, number>();
  const consider = (conds: CondIdx[], bits: Uint32Array): number => {
    let m = 0;
    for (let w = 0; w < words; w++) {
      let x = bits[w];
      while (x) {
        const low = x & -x;
        const bit = 31 - Math.clz32(low);
        idx[m++] = from + (w << 5) + bit;
        x ^= low;
      }
    }
    if (m < o.minSupport) return -Infinity;
    let best: Candidate | null = null;
    for (let col = 0; col < out.ncol; col++) {
      const s = evalCol(idx, m, col, out).stats();
      if (s.n < o.minTrades) continue;
      const lb = lowerBound(s, o.zTrain);
      if (!best || lb > best.lb) best = { conds, col, lb, stats: s };
    }
    if (!best) return -Infinity;
    const parents = conds.length > 1 ? Math.max(...conds.map((c) => singleLb.get(`${c.fi}:${c.b}`) ?? -Infinity)) : -Infinity;
    if (best.lb > 0 && best.lb > parents) cands.push(best);
    return best.lb;
  };
  for (const s of singles) singleLb.set(`${s.c.fi}:${s.c.b}`, consider([s.c], s.bits));
  if (o.maxConds >= 2) {
    const and = new Uint32Array(words);
    for (let i = 0; i < singles.length; i++) {
      for (let j = i + 1; j < singles.length; j++) {
        if (singles[i].c.fi === singles[j].c.fi) continue;
        const a = singles[i].bits;
        const b = singles[j].bits;
        let count = 0;
        for (let w = 0; w < words; w++) {
          const x = a[w] & b[w];
          and[w] = x;
          if (x) count += popcount(x);
        }
        // poucas velas com as duas condições: nem vale a pena medir
        if (count >= o.minSupport) consider([singles[i].c, singles[j].c], and);
      }
    }
  }
  cands.sort((a, b) => b.lb - a.lb);
  return cands.slice(0, o.topK);
}

const condKey = (conds: readonly CondIdx[], col: number) =>
  `${[...conds]
    .sort((a, b) => a.fi - b.fi)
    .map((c) => `${FEATURES[c.fi].id}:${c.b}`)
    .join('&')}#${col}`;

function matches(bn: Binned, conds: readonly CondIdx[], t: number): boolean {
  for (const c of conds) {
    const arr = bn.bins[c.fi];
    if (!arr || arr[t - bn.from] !== c.b) return false;
  }
  return true;
}

// ---------------------------------------------------------------- calendário dos períodos

export interface Fold {
  trainFrom: number;
  trainTo: number;
  testFrom: number;
  testTo: number;
}

/** Os períodos de treino e de teste. O treino acaba `horizon` velas antes do teste (embargo). */
export function schedule(n: number, horizon: number, o: Pick<LabOptions, 'folds' | 'maxTrain'>, warm = 100): Fold[] {
  const usable = n - warm;
  if (usable < 2000) return [];
  const first = warm + Math.max(1500, Math.floor(usable * 0.35));
  const step = Math.ceil((n - first) / o.folds);
  const out: Fold[] = [];
  for (let s = first; s < n; s += step) {
    const trainTo = s - horizon;
    const trainFrom = Math.max(warm, trainTo - o.maxTrain);
    if (trainTo - trainFrom < 1000) continue;
    out.push({ trainFrom, trainTo, testFrom: s, testTo: Math.min(n, s + step) });
  }
  return out;
}

// ---------------------------------------------------------------- tudo junto

export function runLab(bars: readonly Bar[], tfSec: number, cost: CostFn, opts: Partial<LabOptions> = {}, progress?: Progress): LabResult {
  const o: LabOptions = { ...DEFAULT_LAB, ...opts };
  const n = bars.length;
  progress?.('features', 0, 1);
  const fm = computeFeatures(bars, tfSec);
  progress?.('outcomes', 0, 1);
  const out = computeOutcomes(bars, fm.unit, o.grid, cost);
  const cols = columns(o.grid);
  const H = o.grid.horizon;
  const folds = schedule(n, H, o);

  const oos = new Map<string, { conds: CondIdx[]; col: number; acc: Acc; last: number | null; folds: number }>();
  const sys = new Acc();
  const sysTrades: { t: number; r: number }[] = [];
  let costSum = 0;
  const foldsOut: FoldOut[] = [];

  folds.forEach((f, k) => {
    progress?.('learn', k, folds.length);
    const bn = binRange(fm, f.trainFrom, f.trainTo, f.trainFrom, f.testTo, o.bins);
    const sel = train(bn, out, f.trainFrom, f.trainTo, o);
    // cada regra por si (para a confirmar) …
    for (const c of sel) {
      const key = condKey(c.conds, c.col);
      let rec = oos.get(key);
      if (!rec) {
        rec = { conds: c.conds, col: c.col, acc: new Acc(), last: null, folds: 0 };
        oos.set(key, rec);
      }
      rec.folds++;
      let free = -1;
      for (let t = f.testFrom; t < f.testTo; t++) {
        if (t < free || !matches(bn, c.conds, t)) continue;
        const v = out.r[t * out.ncol + c.col];
        if (Number.isNaN(v)) continue;
        rec.acc.add(v);
        rec.last = bars[t].time;
        free = out.end[t * out.ncol + c.col];
      }
    }
    // … e o sistema: uma operação de cada vez, a regra de melhor treino primeiro
    let free = -1;
    let fTrades = 0;
    let fTotal = 0;
    for (let t = f.testFrom; t < f.testTo; t++) {
      if (t < free) continue;
      for (const c of sel) {
        if (!matches(bn, c.conds, t)) continue;
        const v = out.r[t * out.ncol + c.col];
        if (Number.isNaN(v)) continue;
        sys.add(v);
        sysTrades.push({ t: bars[t].time, r: v });
        const u = fm.unit[t];
        costSum += u > 0 ? Math.max(0, cost(bars[Math.min(n - 1, t + 1)].open)) / (cols[c.col].stop * u) : 0;
        free = out.end[t * out.ncol + c.col];
        fTrades++;
        fTotal += v;
        break;
      }
    }
    foldsOut.push({ ...f, selected: sel.length, trades: fTrades, total: fTotal });
  });

  // treino mais recente: as regras de agora
  progress?.('final', 0, 1);
  const lastTrainTo = n - H;
  const lastTrainFrom = Math.max(100, lastTrainTo - o.maxTrain);
  const finalBn = lastTrainTo - lastTrainFrom >= 1000 ? binRange(fm, lastTrainFrom, lastTrainTo, lastTrainFrom, n, o.bins) : null;
  const current = finalBn ? train(finalBn, out, lastTrainFrom, lastTrainTo, o) : [];
  const currentByKey = new Map(current.map((c) => [condKey(c.conds, c.col), c]));

  // confirmação fora da amostra, com desconto pelo número de regras avaliadas
  const evaluated = [...oos.entries()].filter(([, r]) => r.acc.n >= o.minOos);
  const ps = evaluated.map(([, r]) => pPositive(r.acc.stats()));
  const pass = bhPass(ps, o.fdr);
  const confirmed = new Set(evaluated.filter((_, i) => pass[i]).map(([k]) => k));

  const toCond = (c: CondIdx): Cond => {
    const e = finalBn?.edges[c.fi] ?? null;
    return { f: FEATURES[c.fi].id, b: c.b, nb: finalBn?.nb[c.fi] ?? 0, lo: e ? (c.b === 0 ? null : e[c.b - 1]) : null, hi: e ? (c.b >= e.length ? null : e[c.b]) : null };
  };
  const keys = new Set<string>([...oos.keys(), ...currentByKey.keys()]);
  const rules: RuleOut[] = [];
  for (const key of keys) {
    const rec = oos.get(key);
    const cur = currentByKey.get(key);
    const conds = (cur ?? rec)!.conds;
    const col = (cur ?? rec)!.col;
    const s = rec ? rec.acc.stats() : new Acc().stats();
    const p = rec ? pPositive(s) : 1;
    const status: RuleStatus = confirmed.has(key) ? 'confirmed' : s.n < o.minOos ? 'new' : s.mean > 0 ? 'promising' : 'failing';
    // só interessam as atuais e as que já têm historial fora da amostra
    if (!cur && s.n < o.minOos) continue;
    rules.push({ key, conds: conds.map(toCond), long: cols[col].long, stop: cols[col].stop, rr: cols[col].rr, train: cur ? cur.stats : null, oos: { ...s, p, last: rec?.last ?? null, folds: rec?.folds ?? 0 }, status, current: !!cur });
  }
  const rank: Record<RuleStatus, number> = { confirmed: 0, promising: 1, new: 2, failing: 3 };
  rules.sort((a, b) => rank[a.status] - rank[b.status] || b.oos.mean - a.oos.mean || (b.train?.mean ?? 0) - (a.train?.mean ?? 0));

  // sinais: regras atuais confirmadas (ou promissoras) que se cumprem na última vela fechada
  const signals: Signal[] = [];
  if (finalBn && n > 0) {
    const t = n - 1;
    const u = fm.unit[t];
    for (const c of current) {
      const key = condKey(c.conds, c.col);
      if (!confirmed.has(key) || !matches(finalBn, c.conds, t) || !(u > 0)) continue;
      const cl = cols[c.col];
      const entry = bars[t].close;
      const sd = cl.stop * u;
      signals.push({ key, long: cl.long, stop: cl.stop, rr: cl.rr, entry, stopPrice: cl.long ? entry - sd : entry + sd, target: cl.long ? entry + cl.rr * sd : entry - cl.rr * sd });
    }
  }

  // resumo do sistema
  const ss = sys.stats();
  let eq = 0;
  let peak = 0;
  let dd = 0;
  let run = 0;
  let maxRun = 0;
  const curve = [0];
  const years = new Map<number, { year: number; n: number; wins: number; total: number }>();
  sysTrades.sort((a, b) => a.t - b.t);
  for (const tr of sysTrades) {
    eq += tr.r;
    curve.push(eq);
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    run = tr.r > 0 ? 0 : run + 1;
    maxRun = Math.max(maxRun, run);
    const y = new Date(tr.t * 1000).getUTCFullYear();
    const row = years.get(y) ?? { year: y, n: 0, wins: 0, total: 0 };
    row.n++;
    row.total += tr.r;
    if (tr.r > 0) row.wins++;
    years.set(y, row);
  }
  const system: SystemOut = { ...ss, p: pPositive(ss), maxDD: dd, maxLosses: maxRun, avgCost: ss.n ? costSum / ss.n : 0, curve, years: [...years.values()].sort((a, b) => a.year - b.year) };

  return { version: 1, bars: n, from: bars[0]?.time ?? 0, to: bars[n - 1]?.time ?? 0, options: o, folds: foldsOut, system, rules: rules.slice(0, 40), signals, tested: oos.size };
}
