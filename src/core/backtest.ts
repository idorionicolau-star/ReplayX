import type { Bar } from './types';
import { lowerBound, upperBound } from './bars';
import type { Drawing } from '@/chart/drawings/types';
import { positionOutcome } from '@/chart/drawings/positionOutcome';
import { atrFilled } from './indicators/apocalypse';
import { sessionOf, SESSION_IDS, type SessionId } from './sessions';

export interface BtTrade {
  id: string;
  long: boolean;
  /** Vela em que a entrada foi tocada e vela em que acabou (alvo ou stop). */
  fillTime: number;
  endTime: number;
  /** Resultado em R: alvo = +(alvo/risco), stop = −1. */
  r: number;
  win: boolean;
  /** Alvo ÷ risco da caixa (o RR que desenhaste) e o risco (distância ao stop) em ATR(14) na vela da entrada. */
  rr: number;
  riskAtr: number;
  /** Custo da operação (spread + comissão, ida e volta) em R: custo ÷ risco. 0 sem custos. */
  costR: number;
  /** Preço de entrada e de stop (para exportar e para ver o tamanho do risco). */
  entry: number;
  stop: number;
  /** O que marcaste na caixa: itens da checklist cumpridos, etiquetas e nota. */
  checks: string[];
  tags: string[];
  note: string;
}

export interface BtStats {
  trades: BtTrade[];
  wins: number;
  losses: number;
  /** Acertos / trades fechados (0 a 1); null sem trades fechados. */
  hitRate: number | null;
  totalR: number;
  avgR: number | null;
  /** Soma dos ganhos em R / soma das perdas em R; null sem perdas. */
  profitFactor: number | null;
  maxDrawdownR: number;
  maxLossStreak: number;
  /** Caixas à espera da entrada, abertas (entrou e ainda sem alvo/stop) e sem entrada (o preço foi ao alvo/stop sem a tocar). */
  pending: number;
  open: number;
  missed: number;
  /** R acumulado depois de cada trade fechado (começa em 0). */
  curve: number[];
  boxes: number;
  /** Resultado depois de custos: soma, média por trade e custo médio em R (0 sem custos). */
  netR: number;
  netAvgR: number | null;
  avgCostR: number;
}

/** Opções do backtest: `cost(entry)` devolve o custo de uma operação em unidades de preço. */
export interface BtOptions {
  cost?: (entry: number) => number;
}

/** Breakeven: quando o preço chega a `atR` (em R), o stop passa para a entrada (+ os custos, se `withCost`). */
export interface BeOptions {
  atR: number;
  withCost: boolean;
}

/**
 * Backtest a partir das caixas de posição (Longa/Curta) desenhadas: cada caixa conta com as velas até à sua margem direita,
 * como na própria caixa, e só entra na estatística depois de o preço tocar na entrada e chegar ao alvo ou ao stop.
 */
export function computeBacktest(drawings: readonly Drawing[], bars: readonly Bar[], opts: BtOptions = {}): BtStats {
  const trades: BtTrade[] = [];
  let pending = 0;
  let open = 0;
  let missed = 0;
  let boxes = 0;
  const atr = bars.length ? atrFilled(bars, 14) : [];
  for (const d of drawings) {
    if ((d.type !== 'long' && d.type !== 'short') || !d.data || d.points.length < 2 || d.hidden) continue;
    boxes++;
    const long = d.type === 'long';
    const entry = d.points[0].price;
    const { stop, target } = d.data;
    const risk = Math.abs(entry - stop);
    if (!risk) continue;
    const t0 = d.points[0].time;
    const t1 = Math.max(t0, d.points[1].time);
    const win = bars.slice(lowerBound(bars, t0), upperBound(bars, t1));
    const res = positionOutcome(win, long, entry, stop, target);
    if (res.status === 'pending') pending++;
    else if (res.status === 'missed') missed++;
    else if (res.status === 'open') open++;
    else if (res.fillTime !== null && res.endTime !== null) {
      const w = res.status === 'tp';
      const fi = Math.min(bars.length - 1, lowerBound(bars, res.fillTime));
      const a = atr[fi] || 0;
      const costR = opts.cost ? Math.max(0, opts.cost(entry)) / risk : 0;
      trades.push({ id: d.id, long, fillTime: res.fillTime, endTime: res.endTime, win: w, r: w ? Math.abs(target - entry) / risk : -1, rr: Math.abs(target - entry) / risk, riskAtr: a > 0 ? risk / a : 0, costR, entry, stop, checks: d.data.checks ?? [], tags: d.data.tags ?? [], note: d.data.note ?? '' });
    }
  }
  trades.sort((a, b) => a.endTime - b.endTime);
  let totalR = 0;
  let peak = 0;
  let maxDd = 0;
  let streak = 0;
  let maxStreak = 0;
  let gain = 0;
  let loss = 0;
  const curve = [0];
  for (const t of trades) {
    totalR += t.r;
    curve.push(totalR);
    peak = Math.max(peak, totalR);
    maxDd = Math.max(maxDd, peak - totalR);
    if (t.win) {
      gain += t.r;
      streak = 0;
    } else {
      loss += -t.r;
      streak++;
      maxStreak = Math.max(maxStreak, streak);
    }
  }
  const wins = trades.filter((t) => t.win).length;
  const costTotal = trades.reduce((a, t) => a + t.costR, 0);
  return {
    trades,
    wins,
    losses: trades.length - wins,
    hitRate: trades.length ? wins / trades.length : null,
    totalR,
    avgR: trades.length ? totalR / trades.length : null,
    profitFactor: loss > 0 ? gain / loss : null,
    maxDrawdownR: maxDd,
    maxLossStreak: maxStreak,
    pending,
    open,
    missed,
    curve,
    boxes,
    netR: totalR - costTotal,
    netAvgR: trades.length ? (totalR - costTotal) / trades.length : null,
    avgCostR: trades.length ? costTotal / trades.length : 0,
  };
}

/** Uma linha da comparação "e se o alvo fosse…": as mesmas entradas e stops com outro RR. */
export interface WhatIfRow {
  rr: number;
  /** Trades fechados (alvo ou stop) e ainda abertos (as velas disponíveis acabaram sem alvo nem stop). */
  trades: number;
  wins: number;
  open: number;
  hitRate: number | null;
  totalR: number;
  avgR: number | null;
  maxDrawdownR: number;
  /** Acerto mínimo para não perder com este RR: 1 / (1 + RR); com custos (c em R por trade): (1 + c) / (1 + RR). */
  breakEven: number;
  /** Depois de custos: soma e média por trade (iguais ao bruto sem custos). */
  netTotalR: number;
  netAvgR: number | null;
  /** Trades que saíram no breakeven (só com BE ligado): contam como fechados mas não como ganhos. */
  scratches: number;
}

interface WhatIfEntry {
  long: boolean;
  entry: number;
  stop: number;
  risk: number;
  costR: number;
  from: Bar[];
}

/**
 * Um trade com breakeven: o stop passa para a entrada (+ folga) na vela SEGUINTE àquela em que o preço chega ao gatilho
 * (não se sabe a ordem dentro da vela, por isso é a hipótese prudente); na mesma vela conta primeiro o stop.
 */
function simulateBe(e: WhatIfEntry, rr: number, be: BeOptions): { status: 'tp' | 'sl' | 'be' | 'open'; end: number; r: number } {
  const dir = e.long ? 1 : -1;
  const target = e.entry + dir * rr * e.risk;
  const trigger = e.entry + dir * be.atR * e.risk;
  const offsetR = be.withCost ? e.costR : 0;
  let stop = e.stop;
  let armed = false;
  for (const b of e.from) {
    const hitS = e.long ? b.low <= stop : b.high >= stop;
    const hitT = e.long ? b.high >= target : b.low <= target;
    if (hitS) return armed ? { status: 'be', end: b.time, r: offsetR } : { status: 'sl', end: b.time, r: -1 };
    if (hitT) return { status: 'tp', end: b.time, r: rr };
    if (!armed && (e.long ? b.high >= trigger : b.low <= trigger)) {
      armed = true;
      stop = e.entry + dir * offsetR * e.risk;
    }
  }
  return { status: 'open', end: 0, r: 0 };
}

/**
 * E se o alvo estivesse a RR × risco? Refaz cada trade das caixas com a MESMA entrada, o MESMO stop e as MESMAS velas
 * (a partir da vela em que a entrada foi tocada, sem limite à margem da caixa: um alvo mais longo pode demorar mais),
 * só com o alvo noutro sítio. Só entram as caixas em que a entrada foi tocada, por isso o conjunto de trades é igual
 * em todas as linhas. Se a mesma vela toca no alvo e no stop, conta o stop.
 */
export function whatIfRR(drawings: readonly Drawing[], bars: readonly Bar[], rrs: readonly number[], opts: BtOptions & { be?: BeOptions } = {}): WhatIfRow[] {
  const entries: WhatIfEntry[] = [];
  for (const d of drawings) {
    if ((d.type !== 'long' && d.type !== 'short') || !d.data || d.points.length < 2 || d.hidden) continue;
    const long = d.type === 'long';
    const entry = d.points[0].price;
    const { stop, target } = d.data;
    const risk = Math.abs(entry - stop);
    if (!risk) continue;
    const t0 = d.points[0].time;
    const t1 = Math.max(t0, d.points[1].time);
    const base = positionOutcome(bars.slice(lowerBound(bars, t0), upperBound(bars, t1)), long, entry, stop, target);
    if (base.fillTime === null) continue; // sem entrada tocada (à espera ou sem entrada): não é trade
    entries.push({ long, entry, stop, risk, costR: opts.cost ? Math.max(0, opts.cost(entry)) / risk : 0, from: bars.slice(lowerBound(bars, base.fillTime)) as Bar[] });
  }
  return rrs.map((rr) => {
    const res: { end: number; r: number; c: number; kind: 'tp' | 'sl' | 'be' }[] = [];
    let open = 0;
    for (const e of entries) {
      if (opts.be && opts.be.atR > 0) {
        const o = simulateBe(e, rr, opts.be);
        if (o.status === 'open') open++;
        else res.push({ end: o.end, r: o.r, c: e.costR, kind: o.status });
        continue;
      }
      const target = e.long ? e.entry + rr * e.risk : e.entry - rr * e.risk;
      const o = positionOutcome(e.from, e.long, e.entry, e.stop, target);
      if (o.status === 'tp') res.push({ end: o.endTime ?? 0, r: rr, c: e.costR, kind: 'tp' });
      else if (o.status === 'sl') res.push({ end: o.endTime ?? 0, r: -1, c: e.costR, kind: 'sl' });
      else open++;
    }
    res.sort((a, b) => a.end - b.end);
    let total = 0;
    let peak = 0;
    let dd = 0;
    for (const t of res) {
      total += t.r;
      peak = Math.max(peak, total);
      dd = Math.max(dd, peak - total);
    }
    const wins = res.filter((t) => t.kind === 'tp').length;
    const scratches = res.filter((t) => t.kind === 'be').length;
    const costSum = res.reduce((a, t) => a + t.c, 0);
    const avgCost = res.length ? costSum / res.length : 0;
    return {
      rr,
      scratches,
      netTotalR: total - costSum,
      netAvgR: res.length ? (total - costSum) / res.length : null,
      trades: res.length,
      wins,
      open,
      hitRate: res.length ? wins / res.length : null,
      totalR: total,
      avgR: res.length ? total / res.length : null,
      maxDrawdownR: dd,
      breakEven: (1 + avgCost) / (1 + rr),
    };
  });
}

/** Uma linha de "e se a entrada fosse…": o mesmo stop e o mesmo alvo, com a entrada noutro nível do recuo. */
export interface EntryRow {
  /** Profundidade do recuo medida do extremo (0) para a origem (1): 0,5 é o centro. */
  level: number;
  /** Alvo ÷ risco médio com esta entrada (varia: entrar mais fundo dá mais RR, mais raso dá menos). */
  rr: number | null;
  /** Fechados, ganhos, abertos e caixas em que o preço chegou ao alvo/stop sem tocar na entrada ("não entrou"). */
  trades: number;
  wins: number;
  open: number;
  missed: number;
  hitRate: number | null;
  totalR: number;
  avgR: number | null;
  netTotalR: number;
  netAvgR: number | null;
  maxDrawdownR: number;
  /** Acerto mínimo para não perder com este RR médio (com custos). */
  breakEven: number | null;
}

/** Os níveis que se comparam por omissão (0,618 e 0,71 são os de Fibonacci mais usados). */
export const ENTRY_LEVELS = [0.3, 0.4, 0.5, 0.6, 0.618, 0.7, 0.71, 0.8, 0.9] as const;

/**
 * E se a entrada fosse noutro ponto do recuo? Cada caixa tem a origem do movimento no stop e o extremo no outro lado;
 * a tua entrada está em `base` (0,5 = centro), o que fixa o extremo. Para cada nível refaz o trade com a entrada nesse
 * nível e o MESMO stop e o MESMO alvo (por isso o RR muda), como ordem limite: só entra se o preço lá chegar dentro da
 * margem da caixa antes de tocar no alvo ou no stop; senão conta como "não entrou". Depois de entrar segue as velas sem limite,
 * como no "e se o alvo fosse". Se a mesma vela toca no alvo e no stop, conta o stop.
 */
export function whatIfEntry(drawings: readonly Drawing[], bars: readonly Bar[], levels: readonly number[], base: number, opts: BtOptions = {}): EntryRow[] {
  const d0 = Math.min(0.95, Math.max(0.05, base));
  const boxes = drawings.filter((d) => (d.type === 'long' || d.type === 'short') && d.data && d.points.length >= 2 && !d.hidden);
  return levels.map((level) => {
    const res: { end: number; r: number; c: number; win: boolean; rr: number }[] = [];
    let open = 0;
    let missed = 0;
    for (const d of boxes) {
      const long = d.type === 'long';
      const entry0 = d.points[0].price;
      const { stop, target } = d.data!;
      // extremo a partir da entrada de base: entry0 = E − d0 · (E − stop)
      const extreme = (entry0 - d0 * stop) / (1 - d0);
      const entry = extreme - level * (extreme - stop);
      const risk = Math.abs(entry - stop);
      const reward = long ? target - entry : entry - target;
      if (!(risk > 0) || !(reward > 0) || (long ? entry < stop : entry > stop)) continue;
      const t0 = d.points[0].time;
      const t1 = Math.max(t0, d.points[1].time);
      const first = positionOutcome(bars.slice(lowerBound(bars, t0), upperBound(bars, t1)), long, entry, stop, target);
      if (first.status === 'missed') {
        missed++;
        continue;
      }
      if (first.fillTime === null) continue; // à espera: ainda não é trade
      const o = positionOutcome(bars.slice(lowerBound(bars, first.fillTime)), long, entry, stop, target);
      const c = opts.cost ? Math.max(0, opts.cost(entry)) / risk : 0;
      const rr = reward / risk;
      if (o.status === 'tp') res.push({ end: o.endTime ?? 0, r: rr, c, win: true, rr });
      else if (o.status === 'sl') res.push({ end: o.endTime ?? 0, r: -1, c, win: false, rr });
      else open++;
    }
    res.sort((a, b) => a.end - b.end);
    let total = 0;
    let peak = 0;
    let dd = 0;
    for (const t of res) {
      total += t.r;
      peak = Math.max(peak, total);
      dd = Math.max(dd, peak - total);
    }
    const costSum = res.reduce((a, t) => a + t.c, 0);
    const wins = res.filter((t) => t.win).length;
    const rr = res.length ? res.reduce((a, t) => a + t.rr, 0) / res.length : null;
    return {
      level,
      rr,
      trades: res.length,
      wins,
      open,
      missed,
      hitRate: res.length ? wins / res.length : null,
      totalR: total,
      avgR: res.length ? total / res.length : null,
      netTotalR: total - costSum,
      netAvgR: res.length ? (total - costSum) / res.length : null,
      maxDrawdownR: dd,
      breakEven: rr === null ? null : (1 + costSum / res.length) / (1 + rr),
    };
  });
}

/** Uma sessão no diário: como correram os trades que entraram nela. */
export interface SessionRow {
  id: SessionId;
  trades: number;
  wins: number;
  hitRate: number | null;
  totalR: number;
  avgR: number | null;
}

export interface SessionJournal {
  rows: SessionRow[];
  /** Sessões com trades suficientes (MIN_PER_SESSION) para comparar: a que mais e a que menos rendeu (por R total). */
  best: SessionId | null;
  worst: SessionId | null;
}

/** Trades por sessão na sessão podem enganar: só se compara com este mínimo. */
export const MIN_PER_SESSION = 3;

/** Diário por sessão: agrupa os trades pela hora (UTC) em que a entrada foi tocada. */
export function sessionJournal(trades: readonly BtTrade[]): SessionJournal {
  const rows: SessionRow[] = SESSION_IDS.map((id) => {
    const mine = trades.filter((t) => sessionOf(t.fillTime) === id);
    const wins = mine.filter((t) => t.win).length;
    const totalR = mine.reduce((a, t) => a + t.r, 0);
    return { id, trades: mine.length, wins, hitRate: mine.length ? wins / mine.length : null, totalR, avgR: mine.length ? totalR / mine.length : null };
  });
  const ranked = rows.filter((r) => r.trades >= MIN_PER_SESSION && r.avgR !== null);
  if (ranked.length < 2) return { rows, best: null, worst: null };
  const byAvg = [...ranked].sort((a, b) => (b.avgR ?? 0) - (a.avgR ?? 0));
  return { rows, best: byAvg[0].id, worst: byAvg[byAvg.length - 1].id };
}

/** Um trade que foge ao teu padrão: o que destoou. */
export interface Deviation {
  id: string;
  fillTime: number;
  long: boolean;
  r: number;
  /** `rr`: alvo/risco diferente do habitual; `risk`: stop muito maior ou menor do que o habitual (em ATR). */
  reasons: ('rr' | 'risk')[];
}

export interface Consistency {
  /** Trades fechados avaliados; com menos de MIN_CONSISTENCY não se avalia. */
  total: number;
  enough: boolean;
  /** Valores habituais (medianas) e quantos trades seguem o padrão. */
  medianRR: number | null;
  medianRiskAtr: number | null;
  followed: number;
  /** Fração dos trades que seguem o padrão (0 a 1). */
  score: number | null;
  deviations: Deviation[];
  /** R médio dos que seguem o padrão e dos que fogem dele (para ver se vale a pena ser consistente). */
  avgRFollowed: number | null;
  avgRDeviated: number | null;
}

export const MIN_CONSISTENCY = 5;
/** O RR pode variar até 20% da mediana e o stop (em ATR) entre metade e o dobro. */
const RR_TOL = 0.2;
const RISK_LOW = 0.5;
const RISK_HIGH = 2;

const median = (v: number[]): number => {
  const a = [...v].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

/**
 * Estás a seguir as mesmas regras? Só mede o que as caixas mostram: o RR desenhado e o tamanho do stop em ATR.
 * O padrão é a mediana dos teus próprios trades; um trade foge ao padrão se o RR difere mais de 20% ou o stop é
 * menos de metade ou mais do dobro do habitual. Não sabe onde entraste em relação à estrutura (a regra dos 50%).
 */
export function ruleConsistency(trades: readonly BtTrade[]): Consistency {
  const total = trades.length;
  if (total < MIN_CONSISTENCY) {
    return { total, enough: false, medianRR: null, medianRiskAtr: null, followed: 0, score: null, deviations: [], avgRFollowed: null, avgRDeviated: null };
  }
  const medianRR = median(trades.map((t) => t.rr));
  const withAtr = trades.filter((t) => t.riskAtr > 0);
  const medianRiskAtr = withAtr.length ? median(withAtr.map((t) => t.riskAtr)) : null;
  const deviations: Deviation[] = [];
  const ok: BtTrade[] = [];
  const bad: BtTrade[] = [];
  for (const t of trades) {
    const reasons: Deviation['reasons'] = [];
    if (medianRR > 0 && Math.abs(t.rr / medianRR - 1) > RR_TOL) reasons.push('rr');
    if (medianRiskAtr && t.riskAtr > 0 && (t.riskAtr < medianRiskAtr * RISK_LOW || t.riskAtr > medianRiskAtr * RISK_HIGH)) reasons.push('risk');
    if (reasons.length) {
      deviations.push({ id: t.id, fillTime: t.fillTime, long: t.long, r: t.r, reasons });
      bad.push(t);
    } else ok.push(t);
  }
  const avg = (v: BtTrade[]) => (v.length ? v.reduce((a, t) => a + t.r, 0) / v.length : null);
  return {
    total,
    enough: true,
    medianRR,
    medianRiskAtr,
    followed: ok.length,
    score: ok.length / total,
    deviations: deviations.sort((a, b) => b.fillTime - a.fillTime),
    avgRFollowed: avg(ok),
    avgRDeviated: avg(bad),
  };
}
