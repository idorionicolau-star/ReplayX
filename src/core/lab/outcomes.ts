import type { Bar } from '../types';

/**
 * O que teria acontecido a uma operação aberta em cada vela: compra e venda, com vários tamanhos de stop e vários RR.
 * A decisão é no fecho da vela t e a entrada no ABERTURA da vela seguinte (é o primeiro preço a que se consegue
 * entrar). Primeiro toque ganha; se a mesma vela toca no stop e no alvo, conta o stop (prudente). Se em `horizon` velas
 * não tocar em nenhum, sai ao fecho dessa vela. O custo (spread + comissão, ida e volta) desconta-se em R.
 *
 * Isto é o futuro de cada vela: só serve para ENSINAR o sistema com velas cujo resultado já era conhecido na altura.
 * O motor de descoberta garante isso (ver `discover.ts`, "embargo").
 */

export interface OutcomeGrid {
  /** Tamanhos de stop em amplitudes típicas (a média das últimas 100 velas). */
  stops: readonly number[];
  /** Alvos em múltiplos do risco. */
  rrs: readonly number[];
  /** Velas no máximo até sair. */
  horizon: number;
}

export const DEFAULT_GRID: OutcomeGrid = { stops: [1, 2, 3], rrs: [1, 1.2, 1.5, 2, 2.5, 3, 4], horizon: 100 };

/** Custo em preço para uma entrada a `entry`. */
export type CostFn = (entry: number) => number;

export interface Outcomes {
  n: number;
  ncol: number;
  /** R líquido (depois de custos) por vela e coluna; NaN = sem resultado (sem dados à frente ou sem medida). */
  r: Float32Array;
  /** Vela em que a operação acabou (para não sobrepor operações da mesma regra). */
  end: Int32Array;
}

export interface Column {
  long: boolean;
  stop: number;
  rr: number;
}

export function columns(g: OutcomeGrid): Column[] {
  const out: Column[] = [];
  for (const long of [true, false]) for (const stop of g.stops) for (const rr of g.rrs) out.push({ long, stop, rr });
  return out;
}

export function computeOutcomes(bars: readonly Bar[], unit: Float64Array, g: OutcomeGrid, cost: CostFn): Outcomes {
  const n = bars.length;
  const S = g.stops.length;
  const R = g.rrs.length;
  const ncol = 2 * S * R;
  const r = new Float32Array(n * ncol).fill(NaN);
  const end = new Int32Array(n * ncol).fill(-1);
  const res = new Float64Array(R);
  const done = new Uint8Array(R);
  const tgt = new Float64Array(R);

  for (let t = 0; t + 1 < n; t++) {
    const u = unit[t];
    if (!(u > 0)) continue;
    const entry = bars[t + 1].open;
    const c = Math.max(0, cost(entry));
    const last = Math.min(n - 1, t + g.horizon);
    for (let d = 0; d < 2; d++) {
      const long = d === 0;
      for (let s = 0; s < S; s++) {
        const sd = g.stops[s] * u;
        const stop = long ? entry - sd : entry + sd;
        for (let k = 0; k < R; k++) {
          tgt[k] = long ? entry + g.rrs[k] * sd : entry - g.rrs[k] * sd;
          done[k] = 0;
        }
        let left = R;
        const base = t * ncol + (d * S + s) * R;
        for (let i = t + 1; i <= last && left > 0; i++) {
          const b = bars[i];
          const hitS = long ? b.low <= stop : b.high >= stop;
          for (let k = 0; k < R; k++) {
            if (done[k]) continue;
            if (hitS) res[k] = -1;
            else if (long ? b.high >= tgt[k] : b.low <= tgt[k]) res[k] = g.rrs[k];
            else continue;
            done[k] = 1;
            left--;
            r[base + k] = res[k] - c / sd;
            end[base + k] = i;
          }
        }
        if (left > 0 && t + g.horizon <= n - 1) {
          // sem alvo nem stop no horizonte: sai ao fecho da última vela
          const out = bars[t + g.horizon].close;
          const gross = (long ? out - entry : entry - out) / sd;
          for (let k = 0; k < R; k++) {
            if (done[k]) continue;
            r[base + k] = gross - c / sd;
            end[base + k] = t + g.horizon;
          }
        }
      }
    }
  }
  return { n, ncol, r, end };
}
