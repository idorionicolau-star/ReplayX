import { describe, expect, it } from 'vitest';
import { compareHalves, sampleConfidence, tradesToCsv, wilson } from '@/core/btInsights';
import type { BtTrade } from '@/core/backtest';

const t = (i: number, win: boolean, rr = 1, costR = 0): BtTrade => ({
  id: `t${i}`,
  long: i % 2 === 0,
  fillTime: 1_700_000_000 + i * 3600,
  endTime: 1_700_000_600 + i * 3600,
  r: win ? rr : -1,
  win,
  rr,
  riskAtr: 2,
  costR,
  entry: 1.1,
  stop: 1.09,
  checks: [],
  tags: [],
  note: '',
});
const many = (wins: number, losses: number, rr = 1, costR = 0): BtTrade[] => [...Array.from({ length: wins }, (_, i) => t(i, true, rr, costR)), ...Array.from({ length: losses }, (_, i) => t(wins + i, false, rr, costR))];

describe('intervalo de confiança', () => {
  it('Wilson: 26 ganhos em 43 dá cerca de 46% a 74%; 20 em 26 cerca de 58% a 89%', () => {
    const a = wilson(26, 43)!;
    expect(a.lo).toBeCloseTo(0.455, 2);
    expect(a.hi).toBeCloseTo(0.737, 2);
    const b = wilson(20, 26)!;
    expect(b.lo).toBeCloseTo(0.58, 2);
    expect(b.hi).toBeCloseTo(0.89, 2);
    expect(wilson(0, 0)).toBeNull();
  });
});

describe('semáforo da amostra', () => {
  it('poucos trades: não conclui', () => {
    expect(sampleConfidence(many(8, 2))!.verdict).toBe('few');
    expect(sampleConfidence([])).toBeNull();
  });
  it('60% em 43 a 1:1 sem custos: o limite de baixo (46%) não passa os 50% → não provado', () => {
    const c = sampleConfidence(many(26, 17))!;
    expect(c.verdict).toBe('unproven');
    expect(c.breakEven).toBeCloseTo(0.5);
  });
  it('com custos o mínimo sobe: (1 + c) / (1 + RR)', () => {
    const c = sampleConfidence(many(26, 17, 1, 0.15))!;
    expect(c.breakEven).toBeCloseTo(0.575);
  });
  it('amostra grande e acerto alto: provado; acerto baixo: negativo', () => {
    expect(sampleConfidence(many(160, 40))!.verdict).toBe('proven'); // 80% em 200
    expect(sampleConfidence(many(30, 120))!.verdict).toBe('negative'); // 20% em 150
  });
  it('RR maior baixa o mínimo (1:3 → 25%)', () => {
    expect(sampleConfidence(many(15, 45, 3))!.breakEven).toBeCloseTo(0.25);
    expect(sampleConfidence(many(15, 45, 3))!.verdict).toBe('unproven'); // 25% de acerto: intervalo cobre o mínimo
  });
});

describe('primeira metade contra a segunda', () => {
  it('divide por data de fecho e compara o R médio líquido', () => {
    const ts: BtTrade[] = [...Array.from({ length: 12 }, (_, i) => t(i, i % 4 !== 0)), ...Array.from({ length: 12 }, (_, i) => t(12 + i, i % 4 === 0))];
    const h = compareHalves(ts);
    expect(h.first.trades).toBe(12);
    expect(h.second.trades).toBe(12);
    expect(h.first.hitRate).toBeCloseTo(0.75);
    expect(h.second.hitRate).toBeCloseTo(0.25);
    expect(h.delta!).toBeCloseTo(-1);
    expect(h.enough).toBe(true);
  });
  it('com poucos trades por metade não conta como suficiente; vazio não rebenta', () => {
    expect(compareHalves(many(4, 4)).enough).toBe(false);
    const e = compareHalves([]);
    expect(e.delta).toBeNull();
    expect(e.first.trades).toBe(0);
  });
});

describe('exportar CSV', () => {
  it('cabeçalho, uma linha por trade em ordem de entrada, números com ponto e células com vírgula entre aspas', () => {
    const csv = tradesToCsv([t(1, false), t(0, true, 1.5, 0.1)], 'EUR,USD');
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('entrada_utc,fecho_utc,simbolo,direcao,entrada,stop,rr,resultado_R,custo_R,liquido_R,sessao,stop_atr,etiquetas,checklist,nota');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('"EUR,USD"');
    expect(lines[1]).toContain(',compra,1.1,1.09,1.50,1.50,0.100,1.40,');
    expect(lines[2]).toContain(',venda,');
    expect(lines[2]).toContain(',-1.00,0.000,-1.00,');
    expect(csv.endsWith('\n')).toBe(true);
  });
});
