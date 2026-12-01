import type { Bar } from '../types';

/**
 * Medidas neutras do mercado, vela a vela. Cada valor na vela t só usa velas até t (inclusive): nunca o futuro.
 * Não há conceitos prontos (SMC, padrões de velas…): são medidas simples e o sistema é que descobre que combinações
 * delas antecedem movimentos. Tudo é medido contra o próprio mercado (volatilidade e tamanho típico das velas dele),
 * por isso serve para qualquer ativo e timeframe. NaN = ainda sem velas suficientes para medir.
 */

export type FeatureKind = 'num' | 'cat';

export interface FeatureDef {
  id: FeatureId;
  kind: FeatureKind;
  /** Número de categorias (só nas categóricas). */
  cats?: number;
  /** Só faz sentido abaixo deste timeframe (segundos): a hora do dia num gráfico diário não diz nada. */
  maxTfSec?: number;
}

export type FeatureId =
  | 'move1'
  | 'move5'
  | 'move20'
  | 'body'
  | 'upWick'
  | 'lowWick'
  | 'size'
  | 'pos20'
  | 'pos100'
  | 'streak'
  | 'prevDay'
  | 'today'
  | 'hour'
  | 'weekday'
  | 'season'
  | 'vol'
  | 'sinceHigh'
  | 'sinceLow';

export const FEATURES: readonly FeatureDef[] = [
  { id: 'move1', kind: 'num' }, // força da última vela (em desvios típicos)
  { id: 'move5', kind: 'num' }, // movimento das últimas 5 velas
  { id: 'move20', kind: 'num' }, // movimento das últimas 20 velas
  { id: 'body', kind: 'num' }, // corpo da vela / amplitude, com sinal (-1 a 1)
  { id: 'upWick', kind: 'num' }, // sombra de cima / amplitude
  { id: 'lowWick', kind: 'num' }, // sombra de baixo / amplitude
  { id: 'size', kind: 'num' }, // amplitude da vela / amplitude típica
  { id: 'pos20', kind: 'num' }, // onde está o fecho entre o mínimo e o máximo das últimas 20 velas (0 a 1)
  { id: 'pos100', kind: 'num' }, // idem, 100 velas
  { id: 'streak', kind: 'num' }, // velas seguidas a fechar na mesma direção (com sinal)
  { id: 'prevDay', kind: 'num', maxTfSec: 86400 - 1 }, // fecho em relação ao dia anterior (0 = mínimo, 1 = máximo)
  { id: 'today', kind: 'num', maxTfSec: 86400 - 1 }, // fecho dentro do intervalo do dia até agora
  { id: 'hour', kind: 'cat', cats: 8, maxTfSec: 4 * 3600 - 1 }, // hora UTC em blocos de 3 h
  { id: 'weekday', kind: 'cat', cats: 7, maxTfSec: 86400 }, // dia da semana (UTC)
  { id: 'season', kind: 'cat', cats: 4 }, // trimestre do ano
  { id: 'vol', kind: 'num' }, // volatilidade recente / volatilidade de fundo
  { id: 'sinceHigh', kind: 'num' }, // há quantas velas foi o máximo das últimas 100 (0 a 1)
  { id: 'sinceLow', kind: 'num' }, // idem, mínimo
];

export interface FeatureMatrix {
  n: number;
  /** Uma coluna por medida, pela ordem de FEATURES. */
  cols: Float32Array[];
  /** Amplitude típica (média das últimas 100 velas): a régua dos stops. */
  unit: Float64Array;
  /** As medidas que não se aplicam a este timeframe ficam desligadas (só NaN). */
  active: boolean[];
}

const W_SIGMA = 100;
const W_SLOW = 1000;
const W_UNIT = 100;

/** Máximos/mínimos deslizantes com fila monótona (O(n)). */
class Extreme {
  private idx: number[] = [];
  private head = 0;
  constructor(
    private readonly w: number,
    private readonly max: boolean,
  ) {}
  push(i: number, vals: ArrayLike<number>) {
    const v = vals[i];
    while (this.idx.length > this.head) {
      const last = vals[this.idx[this.idx.length - 1]];
      if (this.max ? last <= v : last >= v) this.idx.pop();
      else break;
    }
    this.idx.push(i);
    while (this.idx[this.head] <= i - this.w) this.head++;
    if (this.head > 4096) {
      this.idx = this.idx.slice(this.head);
      this.head = 0;
    }
  }
  /** Índice do extremo na janela. */
  at(): number {
    return this.idx[this.head];
  }
}

export function computeFeatures(bars: readonly Bar[], tfSec: number): FeatureMatrix {
  const n = bars.length;
  const cols = FEATURES.map(() => new Float32Array(n).fill(NaN));
  const active = FEATURES.map((f) => f.maxTfSec === undefined || tfSec <= f.maxTfSec);
  const col = (id: FeatureId) => cols[FEATURES.findIndex((f) => f.id === id)];
  const [move1, move5, move20, body, upWick, lowWick, size, pos20, pos100, streakC, prevDay, today, hour, weekday, season, vol, sinceHigh, sinceLow] = (
    ['move1', 'move5', 'move20', 'body', 'upWick', 'lowWick', 'size', 'pos20', 'pos100', 'streak', 'prevDay', 'today', 'hour', 'weekday', 'season', 'vol', 'sinceHigh', 'sinceLow'] as FeatureId[]
  ).map(col);
  const unit = new Float64Array(n).fill(NaN);

  const highs = new Float64Array(n);
  const lows = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    highs[i] = bars[i].high;
    lows[i] = bars[i].low;
  }
  const hi20 = new Extreme(20, true);
  const lo20 = new Extreme(20, false);
  const hi100 = new Extreme(100, true);
  const lo100 = new Extreme(100, false);

  // somas deslizantes das variações de fecho (volatilidade) e das amplitudes (unidade)
  let s1 = 0;
  let s2 = 0;
  let sl1 = 0;
  let sl2 = 0;
  let su = 0;
  let streak = 0;
  let day = -1;
  let dayHi = -Infinity;
  let dayLo = Infinity;
  let prevHi = NaN;
  let prevLo = NaN;

  for (let t = 0; t < n; t++) {
    const b = bars[t];
    hi20.push(t, highs);
    lo20.push(t, lows);
    hi100.push(t, highs);
    lo100.push(t, lows);

    const range = b.high - b.low;
    su += range;
    if (t >= W_UNIT) su -= bars[t - W_UNIT].high - bars[t - W_UNIT].low;
    if (t >= W_UNIT - 1) unit[t] = su / W_UNIT;

    if (t >= 1) {
      const d = b.close - bars[t - 1].close;
      s1 += d;
      s2 += d * d;
      sl1 += d;
      sl2 += d * d;
      if (t > W_SIGMA) {
        const o = bars[t - W_SIGMA].close - bars[t - W_SIGMA - 1].close;
        s1 -= o;
        s2 -= o * o;
      }
      if (t > W_SLOW) {
        const o = bars[t - W_SLOW].close - bars[t - W_SLOW - 1].close;
        sl1 -= o;
        sl2 -= o * o;
      }
      streak = d > 0 ? (streak > 0 ? streak + 1 : 1) : d < 0 ? (streak < 0 ? streak - 1 : -1) : 0;
    }
    const sigma = t >= W_SIGMA ? Math.sqrt(Math.max(0, s2 / W_SIGMA - (s1 / W_SIGMA) ** 2)) : NaN;
    const sigmaSlow = t >= W_SLOW ? Math.sqrt(Math.max(0, sl2 / W_SLOW - (sl1 / W_SLOW) ** 2)) : NaN;

    if (sigma > 0) {
      move1[t] = (b.close - bars[t - 1].close) / sigma;
      if (t >= 5) move5[t] = (b.close - bars[t - 5].close) / (sigma * Math.sqrt(5));
      if (t >= 20) move20[t] = (b.close - bars[t - 20].close) / (sigma * Math.sqrt(20));
      if (sigmaSlow > 0) vol[t] = sigma / sigmaSlow;
    }
    if (range > 0) {
      body[t] = (b.close - b.open) / range;
      upWick[t] = (b.high - Math.max(b.open, b.close)) / range;
      lowWick[t] = (Math.min(b.open, b.close) - b.low) / range;
    } else {
      body[t] = 0;
      upWick[t] = 0;
      lowWick[t] = 0;
    }
    if (unit[t] > 0) size[t] = range / unit[t];
    if (t >= 19) {
      const h = highs[hi20.at()];
      const l = lows[lo20.at()];
      pos20[t] = h > l ? (b.close - l) / (h - l) : 0.5;
    }
    if (t >= 99) {
      const hi = hi100.at();
      const li = lo100.at();
      const h = highs[hi];
      const l = lows[li];
      pos100[t] = h > l ? (b.close - l) / (h - l) : 0.5;
      sinceHigh[t] = (t - hi) / 100;
      sinceLow[t] = (t - li) / 100;
    }
    if (t >= 1) streakC[t] = Math.max(-8, Math.min(8, streak));

    // dia UTC: máximo e mínimo do dia anterior (completo) e do dia até agora
    const dIdx = Math.floor(b.time / 86400);
    if (dIdx !== day) {
      if (day >= 0) {
        prevHi = dayHi;
        prevLo = dayLo;
      }
      day = dIdx;
      dayHi = -Infinity;
      dayLo = Infinity;
    }
    dayHi = Math.max(dayHi, b.high);
    dayLo = Math.min(dayLo, b.low);
    if (active[10] && prevHi > prevLo) prevDay[t] = (b.close - prevLo) / (prevHi - prevLo);
    if (active[11]) today[t] = dayHi > dayLo ? (b.close - dayLo) / (dayHi - dayLo) : 0.5;

    const dt = new Date(b.time * 1000);
    if (active[12]) hour[t] = Math.floor(dt.getUTCHours() / 3);
    if (active[13]) weekday[t] = dt.getUTCDay();
    season[t] = Math.floor(dt.getUTCMonth() / 3);
  }
  return { n, cols, unit, active };
}
