import { describe, expect, it } from 'vitest';
import { costInPrice, costUnit, refCost, resolveCost } from '@/core/costs';
import { computeBacktest, whatIfRR } from '@/core/backtest';
import { resolveSymbol } from '@/core/symbols';
import type { Bar } from '@/core/types';
import type { Drawing } from '@/chart/drawings/types';

const EUR = resolveSymbol('DERIV:frxEURUSD')!;
const GOLD = resolveSymbol('DERIV:frxXAUUSD')!;
const BTC = resolveSymbol('BINANCE:BTCUSDT')!;
const V75 = resolveSymbol('DERIV:R_75')!;

const bar = (time: number, low: number, high: number): Bar => ({ time, open: low, high, low, close: high, volume: 0 });
const box = (id: string, type: 'long' | 'short', t0: number, t1: number, entry: number, stop: number, target: number): Drawing =>
  ({ id, type, points: [{ time: t0, price: entry }, { time: t1, price: entry }], style: { color: '#fff', width: 1, dash: 0 }, data: { stop, target, riskPct: 1, account: 10000 }, createdAt: 0 }) as Drawing;

describe('custos de referência', () => {
  it('a unidade depende do ativo', () => {
    expect(costUnit(EUR)).toBe('pips');
    expect(costUnit(GOLD)).toBe('price');
    expect(costUnit(BTC)).toBe('pct');
  });
  it('EURUSD: 0,1 de spread + comissão de 7 USD por lote (0,7 pips) = 0,8 pips', () => {
    expect(refCost(EUR)).toEqual({ value: 0.8, unit: 'pips' });
    expect(costInPrice(refCost(EUR), EUR, 1.1)).toBeCloseTo(0.00008, 8);
  });
  it('ouro em pontos de preço, cripto em % do preço e sem referência para sintéticos', () => {
    expect(costInPrice(refCost(GOLD), GOLD, 2000)).toBeCloseTo(0.15, 6);
    expect(costInPrice(refCost(BTC), BTC, 50000)).toBeCloseTo(100, 6); // 0,2% de 50 000
    expect(refCost(V75)).toBeNull();
    expect(costInPrice(null, EUR, 1.1)).toBe(0);
  });
  it('o teu valor ganha à referência; "sem custos" só a desliga se não puseres valor', () => {
    expect(resolveCost(EUR, 'ref', {}).cost?.value).toBe(0.8);
    expect(resolveCost(EUR, 'none', {}).cost).toBeNull();
    const own = resolveCost(EUR, 'none', { [EUR.id]: 1.5 });
    expect(own.cost).toEqual({ value: 1.5, unit: 'pips' });
    expect(own.custom).toBe(true);
    expect(resolveCost(V75, 'ref', { [V75.id]: 0.3 }).cost?.value).toBe(0.3);
  });
});

describe('backtest depois de custos', () => {
  // longa: entrada 100, stop 95 (risco 5), alvo 105 (1:1)
  const bars = [bar(1, 99, 101), bar(2, 100, 106), bar(3, 99, 101), bar(4, 94, 100)];
  const ds = [box('W', 'long', 1, 2, 100, 95, 105), box('L', 'long', 3, 4, 100, 95, 105)];
  it('cada trade paga custo ÷ risco em R e o líquido desce em conformidade', () => {
    const s = computeBacktest(ds, bars, { cost: () => 0.5 }); // 0,5 de preço = 0,1R
    expect(s.totalR).toBeCloseTo(0);
    expect(s.avgCostR).toBeCloseTo(0.1);
    expect(s.netR).toBeCloseTo(-0.2);
    expect(s.netAvgR).toBeCloseTo(-0.1);
    expect(s.trades.every((t) => Math.abs(t.costR - 0.1) < 1e-9)).toBe(true);
  });
  it('sem custos o líquido é igual ao bruto', () => {
    const s = computeBacktest(ds, bars);
    expect(s.netR).toBeCloseTo(s.totalR);
    expect(s.avgCostR).toBe(0);
  });
  it('na tabela de alvos o acerto mínimo sobe com os custos e há R líquido por linha', () => {
    const rows = whatIfRR(ds, bars, [1], { cost: () => 0.5 });
    expect(rows[0].breakEven).toBeCloseTo(1.1 / 2);
    expect(rows[0].totalR).toBeCloseTo(0);
    expect(rows[0].netTotalR).toBeCloseTo(-0.2);
    expect(rows[0].netAvgR).toBeCloseTo(-0.1);
    expect(whatIfRR(ds, bars, [1])[0].netTotalR).toBeCloseTo(0);
  });
});
