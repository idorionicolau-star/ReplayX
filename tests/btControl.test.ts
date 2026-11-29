import { describe, expect, it } from 'vitest';
import { DEFAULT_CHECKLIST, pauseCheck, ruleJournal, tagJournal } from '@/core/btControl';
import { groupByDay, propOdds, runProp, PROP_PRESETS } from '@/core/propSim';
import { slowWaitMs } from '@/replay/slow';
import type { BtTrade } from '@/core/backtest';

const DAY0 = 1_700_000_000 - (1_700_000_000 % 86400);
const tr = (id: string, day: number, hour: number, r: number, extra: Partial<BtTrade> = {}): BtTrade => ({
  id,
  long: true,
  fillTime: DAY0 + day * 86400 + hour * 3600,
  endTime: DAY0 + day * 86400 + hour * 3600 + 900,
  r,
  win: r > 0,
  rr: 1,
  riskAtr: 2,
  costR: 0,
  entry: 1.1,
  stop: 1.09,
  checks: [],
  tags: [],
  note: '',
  ...extra,
});

describe('alerta de pausa', () => {
  it('perdas seguidas no fim e perda do dia (em R líquido)', () => {
    const ts = [tr('a', 0, 8, 1), tr('b', 0, 9, -1), tr('c', 0, 10, -1), tr('d', 0, 11, -1)];
    const now = DAY0 + 12 * 3600;
    const p = pauseCheck(ts, now, { losses: 3, dayLossR: 3 });
    expect(p.streak).toBe(3);
    expect(p.dayR).toBeCloseTo(-2);
    expect(p.byStreak).toBe(true);
    expect(p.byDay).toBe(false);
    expect(p.active).toBe(true);
    // limites desligados (0) nunca avisam
    expect(pauseCheck(ts, now, { losses: 0, dayLossR: 0 }).active).toBe(false);
  });
  it('um ganho no fim zera a sequência; o dia só conta os trades de hoje', () => {
    const ts = [tr('a', 0, 8, -1), tr('b', 0, 9, -1), tr('c', 1, 8, 1), tr('d', 1, 9, -1)];
    const p = pauseCheck(ts, DAY0 + 86400 + 10 * 3600, { losses: 2, dayLossR: 1 });
    expect(p.streak).toBe(1);
    expect(p.dayR).toBeCloseTo(0);
    expect(p.active).toBe(false);
    const q = pauseCheck([...ts, tr('e', 1, 10, -1)], DAY0 + 86400 + 11 * 3600, { losses: 2, dayLossR: 1 });
    expect(q.byStreak).toBe(true);
    expect(q.byDay).toBe(true);
    expect(q.key).not.toBe(p.key);
  });
  it('os custos agravam o dia', () => {
    const p = pauseCheck([tr('a', 0, 8, -1, { costR: 0.5 }), tr('b', 0, 9, 1, { costR: 0.5 })], DAY0 + 10 * 3600, { losses: 0, dayLossR: 1.4 });
    expect(p.dayR).toBeCloseTo(-1); // −1,5 + 0,5
  });
});

describe('checklist e etiquetas', () => {
  const ids = DEFAULT_CHECKLIST.map((i) => i.id);
  it('compara quem cumpriu tudo, quem não, e cada item com e sem ✓ (só entre as preenchidas)', () => {
    const ts = [
      tr('1', 0, 8, 1, { checks: ids }),
      tr('2', 0, 9, 1, { checks: ids }),
      tr('3', 0, 10, -1, { checks: ['struct', 'fifty'] }),
      tr('4', 0, 11, -1, { checks: ['struct'] }),
      tr('5', 0, 12, 1), // sem checklist: não conta
    ];
    const j = ruleJournal(ts, DEFAULT_CHECKLIST);
    expect(j.total).toBe(5);
    expect(j.filled).toBe(4);
    expect(j.complete).toBe(2);
    expect(j.completeAvg).toBeCloseTo(1);
    expect(j.incompleteAvg).toBeCloseTo(-1);
    const fifty = j.items.find((i) => i.id === 'fifty')!;
    expect(fifty.withN).toBe(3);
    expect(fifty.withoutN).toBe(1);
    expect(fifty.withoutAvg).toBeCloseTo(-1);
    const trend = j.items.find((i) => i.id === 'trend')!;
    expect(trend.withN).toBe(2);
    expect(trend.withAvg).toBeCloseTo(1);
  });
  it('sem nada marcado não há resumo; checklist vazia nunca conta como completa', () => {
    expect(ruleJournal([tr('1', 0, 8, 1)], DEFAULT_CHECKLIST).filled).toBe(0);
    expect(ruleJournal([tr('1', 0, 8, 1, { checks: ['struct'] })], []).complete).toBe(0);
  });
  it('resultado por etiqueta: um trade conta em todas as que tem', () => {
    const ts = [tr('1', 0, 8, 1, { tags: ['Lateral'] }), tr('2', 0, 9, -1, { tags: ['Lateral', 'Notícias'] }), tr('3', 0, 10, 1, { tags: ['Tendência'] }), tr('4', 0, 11, 1, { tags: ['Tendência'] })];
    const rows = tagJournal(ts);
    expect(rows.map((r) => r.tag)).toEqual(['Lateral', 'Tendência', 'Notícias']);
    expect(rows[0]).toMatchObject({ n: 2, wins: 1 });
    expect(rows[0].avgR).toBeCloseTo(0);
    expect(rows[1].avgR).toBeCloseTo(1);
    expect(tagJournal([])).toEqual([]);
  });
});

describe('simulador de prop firm', () => {
  const rules = { riskPct: 1, targetPct: 8, dailyPct: 4, maxPct: 8 };
  it('passa ao atingir a meta; para no primeiro trade que a atinge', () => {
    const run = runProp([[1, 1, 1], [1, 1, 1], [1, 1, 1]], rules); // 9 trades de +1% → 8% ao 8.º
    expect(run.status).toBe('passed');
    expect(run.trades).toBe(8);
    expect(run.days).toBe(3);
    expect(run.finalPct).toBeCloseTo(8);
  });
  it('falha por perda diária (sobre o saldo do início do dia) ou por perda máxima (estática)', () => {
    const d = runProp([[-1, -1, -1, -1, 1]], rules);
    expect(d).toMatchObject({ status: 'failed', reason: 'daily', trades: 4 });
    expect(d.worstDayPct).toBeCloseTo(-4);
    // 2% de perda por dia, 4 dias: nunca passa os 4% do dia mas chega aos 8% no total
    const m = runProp([[-1, -1], [-1, -1], [-1, -1], [-1, -1], [1]], rules);
    expect(m).toMatchObject({ status: 'failed', reason: 'max', trades: 8, days: 4 });
    expect(m.maxDdPct).toBeCloseTo(8);
  });
  it('sem meta nem violação fica a correr', () => {
    const run = runProp([[1, -1, 1], [-1, 1]], rules);
    expect(run.status).toBe('running');
    expect(run.finalPct).toBeCloseTo(1);
  });
  it('agrupa os trades por dia UTC de fecho, com custos descontados', () => {
    const ts = [tr('a', 1, 8, 1, { costR: 0.1 }), tr('b', 0, 20, -1), tr('c', 1, 9, -1)];
    const days = groupByDay(ts);
    expect(days).toHaveLength(2);
    expect(days[0]).toEqual([-1]);
    expect(days[1][0]).toBeCloseTo(0.9);
    expect(days[1][1]).toBeCloseTo(-1);
  });
  it('probabilidade: dá sempre o mesmo resultado; um método claramente bom passa quase sempre e um mau quase nunca', () => {
    const good: BtTrade[] = Array.from({ length: 40 }, (_, i) => tr(`g${i}`, Math.floor(i / 2), 8 + (i % 2), i % 5 === 0 ? -1 : 1.5));
    const bad: BtTrade[] = Array.from({ length: 40 }, (_, i) => tr(`b${i}`, Math.floor(i / 2), 8 + (i % 2), i % 5 === 0 ? 1 : -1));
    const a = propOdds(good, rules)!;
    const b = propOdds(good, rules)!;
    expect(a).toEqual(b);
    expect(a.pass).toBeGreaterThan(0.9);
    expect(a.pass + a.failDaily + a.failMax + a.timeout).toBeCloseTo(1);
    const c = propOdds(bad, rules)!;
    expect(c.pass).toBeLessThan(0.05);
    expect(c.failDaily + c.failMax).toBeGreaterThan(0.9);
    expect(propOdds(good.slice(0, 5), rules)).toBeNull(); // poucos trades
  });
  it('as regras de referência do Alpha têm meta, perda diária e máxima', () => {
    for (const p of PROP_PRESETS) {
      expect(p.targetPct).toBeGreaterThan(0);
      expect(p.dailyPct).toBeLessThan(p.maxPct);
    }
  });
});

describe('modo lento', () => {
  it('espera o tempo mínimo entre passos; desligado ou sem passo anterior não espera', () => {
    expect(slowWaitMs(1000, 2000, 3)).toBe(2000);
    expect(slowWaitMs(1000, 4000, 3)).toBe(0);
    expect(slowWaitMs(1000, 1500, 0)).toBe(0);
    expect(slowWaitMs(0, 5000, 3)).toBe(0);
  });
});
