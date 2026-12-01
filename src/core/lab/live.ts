import type { Bar } from '../types';
import { computeFeatures, FEATURES } from './features';
import type { Cond, LabResult, RuleOut } from './discover';

/**
 * Sinais em tempo real a partir de um modelo já aprendido, sem reaprender: mede só as últimas velas e vê que regras
 * confirmadas se cumprem na última vela FECHADA. Usa os mesmos limites de categoria do treino mais recente
 * (uma vela está na categoria b quando lo < valor ≤ hi, igual a `binOf`).
 */

/** Velas suficientes para todas as medidas (a agitação compara com as últimas 1000). */
export const LIVE_TAIL = 1100;

export function condMatches(c: Cond, v: number): boolean {
  if (Number.isNaN(v)) return false;
  const def = FEATURES.find((f) => f.id === c.f);
  if (def?.kind === 'cat') return v === c.b;
  return (c.lo === null || v > c.lo) && (c.hi === null || v <= c.hi);
}

export interface LiveSignal {
  rule: RuleOut;
  /** Vela fechada onde a regra se cumpriu. */
  time: number;
  entry: number;
  stopPrice: number;
  target: number;
}

/** Regras do modelo que dão sinais: só as confirmadas fora da amostra e escolhidas pelo treino mais recente. */
export function signalRules(r: LabResult): RuleOut[] {
  return r.rules.filter((x) => x.current && x.status === 'confirmed');
}

/** Sinais na última vela de `bars` (que tem de estar fechada). A primeira regra (a melhor) vem primeiro. */
export function matchLast(bars: readonly Bar[], tfSec: number, rules: readonly RuleOut[]): LiveSignal[] {
  if (!rules.length || bars.length < 101) return [];
  const tail = bars.slice(-LIVE_TAIL);
  const fm = computeFeatures(tail, tfSec);
  const t = tail.length - 1;
  const u = fm.unit[t];
  if (!(u > 0)) return [];
  const out: LiveSignal[] = [];
  for (const rule of rules) {
    const ok = rule.conds.every((c) => {
      const fi = FEATURES.findIndex((f) => f.id === c.f);
      return fi >= 0 && fm.active[fi] && condMatches(c, fm.cols[fi][t]);
    });
    if (!ok) continue;
    const entry = tail[t].close;
    const sd = rule.stop * u;
    out.push({ rule, time: tail[t].time, entry, stopPrice: rule.long ? entry - sd : entry + sd, target: rule.long ? entry + rule.rr * sd : entry - rule.rr * sd });
  }
  return out;
}

/**
 * O modelo pode dar sinais aqui? Ao vivo, sim. No replay só se aprendeu com velas ANTERIORES ao cursor:
 * um modelo aprendido até hoje já viu o "futuro" do replay e os sinais seriam batota.
 */
export function modelUsable(r: Pick<LabResult, 'to'> | null, replayCursor: number | null): boolean {
  if (!r) return false;
  if (replayCursor === null) return true;
  return r.to < replayCursor;
}

/**
 * No replay, reaprender até ao cursor quando o modelo viu o futuro ou quando o replay já avançou bastante desde a
 * última aprendizagem (o sistema vai aprendendo à medida que o mercado anda).
 */
export function shouldRelearn(r: Pick<LabResult, 'to' | 'bars'> | null, cursor: number, tfSec: number, minStepBars = 1000): boolean {
  if (!r) return false;
  if (r.to >= cursor) return true;
  const step = Math.max(minStepBars, Math.round(r.bars * 0.1));
  return (cursor - r.to) / tfSec >= step;
}
