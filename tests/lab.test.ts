import { describe, expect, it } from 'vitest';
import { computeFeatures, FEATURES } from '@/core/lab/features';
import { columns, computeOutcomes, type OutcomeGrid } from '@/core/lab/outcomes';
import { bhPass, binOf, fitEdges, normCdf, runLab, schedule } from '@/core/lab/discover';
import { condMatches, matchLast, modelUsable, shouldRelearn, signalRules } from '@/core/lab/live';
import type { Bar } from '@/core/types';

/** Gerador determinístico (mulberry32) e normal (Box-Muller). */
function rng(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const norm = () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
  return { u, norm };
}

/**
 * M15 "forex" (sem fins de semana): passeio aleatório. Com `plant`, das 06h às 09h UTC o preço sobe de forma
 * consistente e das 12h às 15h desce outro tanto (sem tendência no total): um padrão que um sistema honesto tem de achar.
 */
function market(n: number, seed: number, plant = false): Bar[] {
  const r = rng(seed);
  const sigma = 0.0004;
  const bars: Bar[] = [];
  let t = Date.UTC(2023, 0, 2) / 1000;
  let p = 1.27;
  while (bars.length < n) {
    const d = new Date(t * 1000);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) {
      t += 900;
      continue;
    }
    const h = d.getUTCHours();
    const drift = plant ? (h >= 6 && h < 9 ? 0.6 : h >= 12 && h < 15 ? -0.6 : 0) * sigma : 0;
    const o = p;
    const c = o + drift + r.norm() * sigma;
    const hi = Math.max(o, c) + Math.abs(r.norm()) * sigma * 0.5;
    const lo = Math.min(o, c) - Math.abs(r.norm()) * sigma * 0.5;
    bars.push({ time: t, open: o, high: hi, low: lo, close: c });
    p = c;
    t += 900;
  }
  return bars;
}

const COST = () => 0.00006; // 0,6 pips por operação (ida e volta)

describe('laboratório: medidas sem ver o futuro', () => {
  it('a medida de cada vela é igual com ou sem as velas seguintes', () => {
    const bars = market(3000, 7);
    const full = computeFeatures(bars, 900);
    for (const k of [150, 1100, 2500]) {
      const part = computeFeatures(bars.slice(0, k), 900);
      for (let f = 0; f < FEATURES.length; f++) {
        for (let t = 0; t < k; t++) {
          const a = full.cols[f][t];
          const b = part.cols[f][t];
          if (Number.isNaN(a) || Number.isNaN(b)) expect(Number.isNaN(a)).toBe(Number.isNaN(b));
          else expect(b).toBe(a);
        }
      }
    }
  });

  it('as medidas da hora e do dia só valem em timeframes onde fazem sentido', () => {
    expect(FEATURES.map((f) => f.id).slice(10, 14)).toEqual(['prevDay', 'today', 'hour', 'weekday']);
    const bars = market(1200, 3);
    expect(computeFeatures(bars, 900).active[12]).toBe(true);
    expect(computeFeatures(bars, 4 * 3600).active[12]).toBe(false);
    expect(computeFeatures(bars, 86400).active[10]).toBe(false);
  });
});

describe('laboratório: resultado de cada operação', () => {
  const g: OutcomeGrid = { stops: [1], rrs: [1, 2], horizon: 3 };
  const unit = (n: number) => new Float64Array(n).fill(1);
  const b = (time: number, open: number, high: number, low: number, close: number): Bar => ({ time, open, high, low, close });

  it('entra na abertura da vela seguinte; primeiro toque ganha; mesma vela com alvo e stop conta o stop; sai no horizonte', () => {
    const bars = [b(0, 10, 10, 10, 10), b(1, 10, 11.2, 9.5, 11), b(2, 11, 12.5, 10.5, 12), b(3, 12, 12, 12, 12), b(4, 12, 12, 12, 12)];
    const o = computeOutcomes(bars, unit(5), g, () => 0);
    const cols = columns(g);
    const at = (t: number, long: boolean, rr: number) => o.r[t * o.ncol + cols.findIndex((c) => c.long === long && c.rr === rr)];
    // t=0: entra a 10 (abertura da vela 1); compra: 1R toca na vela 1, 2R na vela 2
    expect(at(0, true, 1)).toBe(1);
    expect(at(0, true, 2)).toBe(2);
    // venda: stop a 11 tocado na vela 1
    expect(at(0, false, 1)).toBe(-1);
    // vela que toca nos dois (stop 9 e alvo 11 com entrada 10): conta o stop
    const both = [b(0, 10, 10, 10, 10), b(1, 10, 11.5, 8.5, 10), b(2, 10, 10, 10, 10), b(3, 10, 10, 10, 10), b(4, 10, 10, 10, 10)];
    expect(computeOutcomes(both, unit(5), g, () => 0).r[0 * o.ncol + cols.findIndex((c) => c.long && c.rr === 1)]).toBe(-1);
    // sem toque em 3 velas: sai ao fecho da vela t+3 (10,4 → +0,4R)
    const flat = [b(0, 10, 10, 10, 10), b(1, 10, 10.2, 9.9, 10.1), b(2, 10.1, 10.3, 10, 10.2), b(3, 10.2, 10.5, 10.1, 10.4), b(4, 10.4, 10.4, 10.4, 10.4)];
    expect(computeOutcomes(flat, unit(5), g, () => 0).r[cols.findIndex((c) => c.long && c.rr === 1)]).toBeCloseTo(0.4, 6);
    // custo de 0,1 em preço com stop de 1 → −0,1R
    expect(computeOutcomes(bars, unit(5), g, () => 0.1).r[cols.findIndex((c) => c.long && c.rr === 1)]).toBeCloseTo(0.9, 6);
    // sem velas suficientes à frente para saber: NaN
    expect(Number.isNaN(computeOutcomes(flat, unit(5), g, () => 0).r[3 * o.ncol])).toBe(true);
  });
});

describe('laboratório: aprender num período e confirmar no seguinte', () => {
  it('o treino acaba antes do teste com folga do horizonte (nunca vê resultados do teste)', () => {
    const f = schedule(40000, 100, { folds: 8, maxTrain: 15000 });
    expect(f.length).toBeGreaterThanOrEqual(6);
    for (let i = 0; i < f.length; i++) {
      expect(f[i].trainTo + 100).toBeLessThanOrEqual(f[i].testFrom);
      expect(f[i].trainTo - f[i].trainFrom).toBeLessThanOrEqual(15000);
      if (i) expect(f[i].testFrom).toBe(f[i - 1].testTo);
    }
    expect(f[f.length - 1].testTo).toBe(40000);
  });

  it('estatística: normal e Benjamini-Hochberg', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(bhPass([0.001, 0.2, 0.03, 0.9], 0.1)).toEqual([true, false, true, false]);
    expect(bhPass([0.5, 0.6], 0.1)).toEqual([false, false]);
  });

  it('encontra um padrão escondido de propósito (sobe das 06h às 09h UTC) e ganha FORA da amostra', () => {
    const bars = market(16000, 11, true);
    const r = runLab(bars, 900, COST);
    const conf = r.rules.filter((x) => x.status === 'confirmed');
    expect(conf.length).toBeGreaterThan(0);
    // a melhor regra confirmada fala da hora e no sentido certo (compra 06–09 ou venda 12–15)
    expect(conf.some((x) => x.conds.some((c) => c.f === 'hour' && ((c.b === 2 && x.long) || (c.b === 4 && !x.long))))).toBe(true);
    expect(r.system.n).toBeGreaterThan(50);
    expect(r.system.mean).toBeGreaterThan(0.2);
    expect(r.system.p).toBeLessThan(0.01);
  }, 120_000);

  it('num mercado sem padrões não inventa regras e o sistema não ganha (só paga custos)', () => {
    for (const seed of [21, 22]) {
      const r = runLab(market(16000, seed), 900, COST);
      expect(r.rules.filter((x) => x.status === 'confirmed')).toEqual([]);
      expect(r.signals).toEqual([]);
      expect(r.system.p).toBeGreaterThan(0.05);
      expect(r.system.mean).toBeLessThan(0.1);
    }
  }, 240_000);
});

describe('laboratório: sinais em tempo real a partir do modelo', () => {
  it('a condição de uma categoria é exatamente a mesma do treino (lo < valor ≤ hi)', () => {
    const col = new Float32Array(Array.from({ length: 500 }, (_, i) => Math.sin(i) * 3));
    const e = fitEdges(col, 0, 500, 5);
    for (let b = 0; b <= e.length; b++) {
      const c = { f: 'move1' as const, b, nb: e.length + 1, lo: b === 0 ? null : e[b - 1], hi: b >= e.length ? null : e[b] };
      for (const v of col) expect(condMatches(c, v)).toBe(binOf(v, e) === b);
    }
    expect(condMatches({ f: 'hour', b: 2, nb: 8, lo: null, hi: null }, 2)).toBe(true);
    expect(condMatches({ f: 'hour', b: 2, nb: 8, lo: null, hi: null }, 3)).toBe(false);
    expect(condMatches({ f: 'move1', b: 0, nb: 5, lo: null, hi: 1 }, NaN)).toBe(false);
  });

  it('o sinal ao vivo na última vela é o mesmo que o motor de aprendizagem dá para essa vela', () => {
    const all = market(16000, 11, true);
    // acaba em velas das 13h UTC (dentro da janela do padrão de venda) até haver um sinal; em todas, os dois têm de coincidir
    let k = all.length - 1;
    let found = 0;
    for (let tries = 0; tries < 5 && !found; tries++) {
      while (new Date(all[k].time * 1000).getUTCHours() !== 13) k--;
      const bars = all.slice(0, k + 1);
      const r = runLab(bars, 900, COST);
      const sigs = matchLast(bars, 900, signalRules(r));
      expect(sigs.map((s) => s.rule.key)).toEqual(r.signals.map((s) => s.key));
      if (sigs.length) {
        found++;
        expect(sigs[0].time).toBe(bars[bars.length - 1].time);
        expect(Math.abs(sigs[0].entry - sigs[0].stopPrice) * sigs[0].rule.rr).toBeCloseTo(Math.abs(sigs[0].target - sigs[0].entry), 9);
      }
      k -= 4; // vela anterior das 13h noutro dia
    }
    expect(found).toBe(1);
  }, 120_000);

  it('no replay só vale um modelo aprendido ANTES do cursor; reaprende quando viu o futuro ou quando o replay avançou bastante', () => {
    expect(modelUsable(null, null)).toBe(false);
    expect(modelUsable({ to: 5000 }, null)).toBe(true); // ao vivo
    expect(modelUsable({ to: 5000 }, 6000)).toBe(true);
    expect(modelUsable({ to: 7000 }, 6000)).toBe(false); // viu o futuro do replay
    expect(shouldRelearn({ to: 7000, bars: 20000 }, 6000, 60)).toBe(true);
    expect(shouldRelearn({ to: 6000 - 60 * 10, bars: 20000 }, 6000, 60)).toBe(false); // só 10 velas depois
    expect(shouldRelearn({ to: 6000 - 60 * 2000, bars: 20000 }, 6000, 60)).toBe(true); // 2000 velas depois (≥ 10%)
    expect(shouldRelearn(null, 6000, 60)).toBe(false);
  });
});
