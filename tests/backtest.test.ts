import { describe, expect, it } from 'vitest';
import { computeBacktest, ruleConsistency, sessionJournal, whatIfEntry, whatIfRR, type BtTrade } from '@/core/backtest';
import { sessionOf } from '@/core/sessions';
import type { Bar } from '@/core/types';
import type { Drawing } from '@/chart/drawings/types';

const bar = (time: number, low: number, high: number): Bar => ({ time, open: low, high, low, close: high, volume: 0 });
const box = (id: string, type: 'long' | 'short', t0: number, t1: number, entry: number, stop: number, target: number): Drawing =>
  ({ id, type, points: [{ time: t0, price: entry }, { time: t1, price: entry }], style: { color: '#fff', width: 1, dash: 0 }, data: { stop, target, riskPct: 1, account: 10000 }, createdAt: 0 }) as Drawing;

// longas com entrada 100, stop 95, alvo 110 (alvo = +2R)
describe('backtest pelas caixas de posição', () => {
  const bars = [
    bar(1, 99, 103), bar(2, 100, 112), // caixa A: entra e vai ao alvo → +2R
    bar(3, 99, 104), bar(4, 93, 101), // caixa B: entra e vai ao stop → −1R
    bar(5, 101, 105), bar(6, 102, 106), // caixa C: o preço nunca toca em 100 → à espera
    bar(7, 101, 104), bar(8, 104, 111), // caixa D: foi ao alvo sem tocar na entrada → sem entrada
    bar(9, 99, 103), bar(10, 100, 104), // caixa E: entrou e nada atingido → aberta
  ];
  const drawings = [
    box('A', 'long', 1, 2, 100, 95, 110),
    box('B', 'long', 3, 4, 100, 95, 110),
    box('C', 'long', 5, 6, 100, 95, 110),
    box('D', 'long', 7, 8, 100, 95, 110),
    box('E', 'long', 9, 10, 100, 95, 110),
  ];
  it('conta ganhos, perdas, taxa de acerto e R', () => {
    const s = computeBacktest(drawings, bars);
    expect(s.boxes).toBe(5);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.hitRate).toBeCloseTo(0.5);
    expect(s.totalR).toBeCloseTo(1); // +2 − 1
    expect(s.avgR).toBeCloseTo(0.5);
    expect(s.profitFactor).toBeCloseTo(2);
    expect(s.curve).toEqual([0, 2, 1]);
    expect(s.maxDrawdownR).toBeCloseTo(1);
    expect(s.maxLossStreak).toBe(1);
  });
  it('as caixas sem resultado ficam à parte e não entram na taxa de acerto', () => {
    const s = computeBacktest(drawings, bars);
    expect(s.pending).toBe(1);
    expect(s.missed).toBe(1);
    expect(s.open).toBe(1);
  });
  it('só conta as velas até à margem direita da caixa', () => {
    // a caixa A termina na vela 1: o alvo só chega na vela 2, por isso fica aberta
    const s = computeBacktest([box('A', 'long', 1, 1, 100, 95, 110)], bars);
    expect(s.trades).toHaveLength(0);
    expect(s.open).toBe(1);
  });
  it('curtas: R pelo alvo/risco e ignora caixas escondidas', () => {
    const shortBars = [bar(1, 97, 101), bar(2, 88, 99)]; // entra em 100, cai ao alvo 90
    const s = computeBacktest([box('S', 'short', 1, 2, 100, 105, 90), { ...box('H', 'short', 1, 2, 100, 105, 90), hidden: true }], shortBars);
    expect(s.wins).toBe(1);
    expect(s.totalR).toBeCloseTo(2);
    expect(s.boxes).toBe(1);
  });
  it('sem trades: sem taxa de acerto', () => {
    const s = computeBacktest([], bars);
    expect(s.hitRate).toBeNull();
    expect(s.profitFactor).toBeNull();
    expect(s.curve).toEqual([0]);
  });
  it('sequência de perdas e drawdown', () => {
    const lb = [bar(1, 94, 101), bar(2, 94, 101), bar(3, 94, 101), bar(4, 99, 112)];
    const ds = [box('1', 'long', 1, 1, 100, 95, 110), box('2', 'long', 2, 2, 100, 95, 110), box('3', 'long', 3, 3, 100, 95, 110), box('4', 'long', 4, 4, 100, 95, 110)];
    const s = computeBacktest(ds, lb);
    expect(s.maxLossStreak).toBe(3);
    expect(s.maxDrawdownR).toBeCloseTo(3);
    expect(s.totalR).toBeCloseTo(-1);
  });
});

describe('e se o alvo fosse… (mesmas entradas e stops, outro RR)', () => {
  // longas com entrada 100 e stop 95 (risco 5): o RR muda o alvo para 105, 107.5, 110, 115
  const bars: Bar[] = [
    bar(1, 99, 101), bar(2, 100, 106), // A: entra, sobe a 106 (1,2R) e depois cai ao stop → ganha só a 1:1
    bar(3, 105, 106), bar(4, 94, 100), // (stop de A: ver abaixo)
    bar(5, 99, 101), bar(6, 100, 111), // B: entra e vai a 111 (2,2R) → ganha a 1, 1.5 e 2, não a 3
    bar(7, 99, 101), bar(8, 93, 100), // C: entra e vai ao stop → perde em todos
    bar(9, 99, 101), bar(10, 100, 103), // D: entra e fica aberta sem alvo nem stop para os RR maiores
  ];
  const drawings = [
    box('A', 'long', 1, 2, 100, 95, 105),
    box('B', 'long', 5, 6, 100, 95, 105),
    box('C', 'long', 7, 8, 100, 95, 105),
    box('D', 'long', 9, 10, 100, 95, 105),
    box('E', 'long', 20, 21, 100, 95, 105), // sem velas: à espera, não entra na comparação
  ];
  it('o mesmo conjunto de trades em todas as linhas; o R muda com o alvo', () => {
    const rows = whatIfRR(drawings, bars, [1, 1.5, 2, 3]);
    const by = Object.fromEntries(rows.map((r) => [r.rr, r]));
    // 1:1 (alvo 105): A ganha (106), B ganha, C perde, D fica aberta (103 < 105)
    expect(by[1].trades).toBe(3);
    expect(by[1].wins).toBe(2);
    expect(by[1].open).toBe(1);
    expect(by[1].totalR).toBeCloseTo(1); // +1 +1 −1
    // 1:2 (alvo 110): A ganha? 106 < 110 e depois o stop em 94 → perde; B ganha (111)
    expect(by[2].wins).toBe(1);
    expect(by[2].totalR).toBeCloseTo(2 - 1 - 1); // B +2, A −1, C −1
    // 1:3 (alvo 115): B só chega a 111 → sem alvo nem stop depois? as velas acabam → aberta
    expect(by[3].open).toBeGreaterThanOrEqual(1);
    expect(by[1].breakEven).toBeCloseTo(0.5);
    expect(by[2].breakEven).toBeCloseTo(1 / 3);
  });
  it('na mesma vela alvo e stop contam o stop; sem caixas fechadas não há acerto', () => {
    const b = [bar(1, 99, 101), bar(2, 94, 112)]; // entra e na vela 2 toca no stop e no alvo
    const rows = whatIfRR([box('X', 'long', 1, 2, 100, 95, 105)], b, [1]);
    expect(rows[0].wins).toBe(0);
    expect(rows[0].totalR).toBeCloseTo(-1);
    expect(whatIfRR([], b, [1.5])[0].hitRate).toBeNull();
  });
  it('curtas: o alvo é para baixo', () => {
    const b = [bar(1, 99, 101), bar(2, 89, 100)]; // entra em 100; cai a 89 (2,2R para o stop 105)
    const rows = whatIfRR([box('S', 'short', 1, 2, 100, 105, 95)], b, [1, 2, 3]);
    expect(rows.map((r) => r.wins)).toEqual([1, 1, 0]);
  });
  it('alvos grandes (1:5, 1:10, 1:20): quantas entradas chegam longe antes do stop', () => {
    // entrada 100, stop 95 (risco 5): o preço sobe a 165 (13R) sem nunca tocar no stop
    const run = [bar(1, 99, 101), bar(2, 100, 130), bar(3, 120, 165)];
    const rows = whatIfRR([box('R', 'long', 1, 3, 100, 95, 105)], run, [5, 10, 20]);
    expect(rows.map((r) => r.wins)).toEqual([1, 1, 0]);
    expect(rows.map((r) => r.open)).toEqual([0, 0, 1]); // 1:20 (alvo 200): ainda sem alvo nem stop
    expect(rows[1].totalR).toBeCloseTo(10);
    expect(rows[2].breakEven).toBeCloseTo(1 / 21);
  });
});

const H = 3600;
const DAY0 = 1_700_000_000 - (1_700_000_000 % 86400); // 00:00 UTC
const trade = (id: string, hour: number, r: number, rr = 1, riskAtr = 2): BtTrade => ({ id, long: true, fillTime: DAY0 + hour * H, endTime: DAY0 + hour * H + 600, r, win: r > 0, rr, riskAtr, costR: 0, entry: 100, stop: 95, checks: [], tags: [], note: '' });

describe('sessões', () => {
  it('a hora UTC decide a sessão', () => {
    const at = (h: number, m = 0) => sessionOf(DAY0 + h * H + m * 60);
    expect([at(0), at(6, 59), at(7), at(11, 59), at(12), at(15, 59), at(16), at(20, 59), at(21), at(23, 59)]).toEqual(['asia', 'asia', 'london', 'london', 'overlap', 'overlap', 'ny', 'ny', 'off', 'off']);
  });
  it('diário por sessão: soma, acerto e a melhor e a pior (só com trades suficientes)', () => {
    const ts = [
      trade('1', 8, 1), trade('2', 9, 1), trade('3', 10, 1), trade('4', 10.5, -1), // Londres: 3G 1P, +2R
      trade('5', 17, -1), trade('6', 18, -1), trade('7', 19, 1), // NY: 1G 2P, −1R
      trade('8', 2, 1), // Ásia: só 1 trade → não entra na comparação
    ];
    const j = sessionJournal(ts);
    const by = Object.fromEntries(j.rows.map((r) => [r.id, r]));
    expect(by.london).toMatchObject({ trades: 4, wins: 3 });
    expect(by.london.totalR).toBeCloseTo(2);
    expect(by.ny.totalR).toBeCloseTo(-1);
    expect(by.overlap.trades).toBe(0);
    expect(by.overlap.hitRate).toBeNull();
    expect(j.best).toBe('london');
    expect(j.worst).toBe('ny');
    // com uma só sessão comparável não há melhor nem pior
    expect(sessionJournal([trade('a', 8, 1), trade('b', 9, 1), trade('c', 10, -1)]).best).toBeNull();
  });
  it('o trade do backtest guarda o RR e o stop em ATR', () => {
    const bars = Array.from({ length: 30 }, (_, i) => bar(i + 1, 99 + (i % 2), 101 + (i % 2)));
    const s = computeBacktest([box('A', 'long', 20, 24, 100, 95, 110)], bars.map((b, i) => (i === 21 ? bar(b.time, 99, 112) : b)));
    expect(s.trades[0].rr).toBeCloseTo(2);
    expect(s.trades[0].riskAtr).toBeGreaterThan(0);
  });
});

describe('consistência das regras', () => {
  it('com poucos trades não avalia', () => {
    const c = ruleConsistency([trade('1', 8, 1), trade('2', 9, 1)]);
    expect(c.enough).toBe(false);
    expect(c.score).toBeNull();
  });
  it('mede quantos trades seguem o RR e o stop habituais e aponta os que fogem', () => {
    const ts = [
      ...Array.from({ length: 8 }, (_, i) => trade(`ok${i}`, 8 + i, i % 2 ? 1 : -1, 1, 2)),
      trade('rr', 12, 1, 2, 2), // RR 2 contra o habitual 1
      trade('stop', 13, -1, 1, 6), // stop 3× maior
    ];
    const c = ruleConsistency(ts);
    expect(c.enough).toBe(true);
    expect(c.total).toBe(10);
    expect(c.medianRR).toBeCloseTo(1);
    expect(c.medianRiskAtr).toBeCloseTo(2);
    expect(c.followed).toBe(8);
    expect(c.score).toBeCloseTo(0.8);
    expect(c.deviations.map((d) => d.id).sort()).toEqual(['rr', 'stop']);
    expect(c.deviations.find((d) => d.id === 'rr')!.reasons).toEqual(['rr']);
    expect(c.deviations.find((d) => d.id === 'stop')!.reasons).toEqual(['risk']);
    expect(c.avgRDeviated).toBeCloseTo(0);
  });
  it('tudo igual = 100%', () => {
    const c = ruleConsistency(Array.from({ length: 6 }, (_, i) => trade(`t${i}`, 8 + i, 1)));
    expect(c.score).toBe(1);
    expect(c.deviations).toHaveLength(0);
  });
});

describe('breakeven na tabela de alvos', () => {
  // longa: entrada 100, stop 95 (risco 5); 1:2 → alvo 110; BE aos 0,5R = 102,5
  const run = (afterArm: Bar[]) => [bar(1, 99, 101), bar(2, 100, 103), ...afterArm]; // a vela 2 chega ao gatilho (103 ≥ 102,5)
  const one = (bars: Bar[], opts: Parameters<typeof whatIfRR>[3]) => whatIfRR([box('A', 'long', 1, 6, 100, 95, 105)], bars, [2], opts)[0];

  it('um trade que volta à entrada depois do gatilho sai a zero em vez de perder −1R', () => {
    const bars = run([bar(3, 99, 101)]); // arma na vela 2, volta a 99 → sai no BE
    const sem = one(bars, {});
    const com = one(bars, { be: { atR: 0.5, withCost: false } });
    expect(sem.open).toBe(1); // sem BE ainda não chegou a stop nem alvo (99 > 95)
    expect(com.scratches).toBe(1);
    expect(com.wins).toBe(0);
    expect(com.totalR).toBeCloseTo(0);
    expect(com.trades).toBe(1);
  });
  it('perde um ganho: volta à entrada antes do alvo e sai a zero em vez de +2R', () => {
    const bars = run([bar(3, 99, 101), bar(4, 100, 111)]);
    const sem = one(bars, {});
    const com = one(bars, { be: { atR: 0.5, withCost: false } });
    expect(sem.wins).toBe(1);
    expect(sem.totalR).toBeCloseTo(2);
    expect(com.wins).toBe(0);
    expect(com.scratches).toBe(1);
    expect(com.totalR).toBeCloseTo(0);
  });
  it('se não volta à entrada, o BE não muda nada; e salva uma perda que sem BE iria ao stop', () => {
    const win = one(run([bar(3, 102, 112)]), { be: { atR: 0.5, withCost: false } });
    expect(win.wins).toBe(1);
    expect(win.totalR).toBeCloseTo(2);
    const loss = run([bar(3, 99, 101), bar(4, 90, 96)]); // volta à entrada e depois ao stop
    expect(one(loss, {}).totalR).toBeCloseTo(-1);
    expect(one(loss, { be: { atR: 0.5, withCost: false } }).totalR).toBeCloseTo(0);
  });
  it('só arma na vela seguinte e na mesma vela conta o stop', () => {
    // a vela 2 chega ao gatilho E cai à entrada: sem armar ainda, o stop original não foi tocado → continua aberta
    const bars = [bar(1, 99, 101), bar(2, 99.5, 103), bar(3, 101, 104)];
    const com = one(bars, { be: { atR: 0.5, withCost: false } });
    expect(com.scratches).toBe(0);
    expect(com.open).toBe(1);
  });
  it('com folga = custos o BE sai ligeiramente positivo e o líquido fica a zero', () => {
    const bars = run([bar(3, 100.6, 101)]); // com a folga (0,5 de preço = 0,1R) o stop está em 100,5
    const com = one(bars, { cost: () => 0.5, be: { atR: 0.5, withCost: true } });
    expect(com.scratches).toBe(0); // 100,6 > 100,5: ainda não tocou
    const bars2 = run([bar(3, 100.3, 101)]);
    const c2 = one(bars2, { cost: () => 0.5, be: { atR: 0.5, withCost: true } });
    expect(c2.scratches).toBe(1);
    expect(c2.totalR).toBeCloseTo(0.1); // +folga em R
    expect(c2.netTotalR).toBeCloseTo(0); // menos o custo
  });
});


describe('e se a entrada fosse noutro ponto do recuo', () => {
  // longa: origem (stop) 100, extremo 120, entrada de base a 50% = 110 e alvo no extremo (1:1)
  const bars = [
    bar(1, 108, 112), bar(2, 112, 121), // A: entra (a 110 e a 108) e vai ao alvo
    bar(3, 109, 111), bar(4, 99, 110), // B: entra e vai ao stop
    bar(5, 108, 112), bar(6, 99, 110), // C: curta, origem 120, extremo 100, entrada 110
  ];
  const drawings = [box('A', 'long', 1, 2, 110, 100, 120), box('B', 'long', 3, 4, 110, 100, 120), box('C', 'short', 5, 6, 110, 120, 100)];
  const at = (rows: ReturnType<typeof whatIfEntry>, level: number) => rows.find((r) => r.level === level)!;

  it('o nível de base reproduz as caixas e os outros níveis mudam o RR, o acerto e as que não entram', () => {
    const rows = whatIfEntry(drawings, bars, [0.3, 0.5, 0.6, 0.8], 0.5);
    const base = at(rows, 0.5);
    expect(base).toMatchObject({ trades: 3, wins: 2, missed: 0 });
    expect(base.rr).toBeCloseTo(1, 9);
    expect(base.totalR).toBeCloseTo(1, 9); // +1 −1 +1
    // 60%: entrada a 108 (longa) e 112 (curta): RR 12/8 = 1,5 → +1,5 −1 +1,5
    const r60 = at(rows, 0.6);
    expect(r60.rr).toBeCloseTo(1.5, 9);
    expect(r60.totalR).toBeCloseTo(2, 9);
    // 80%: a longa A foi ao alvo sem chegar a 104: não entrou; B e C entram (B perde, C: entrada 116 nunca tocada → não entrou)
    const r80 = at(rows, 0.8);
    expect(r80.missed).toBe(2);
    expect(r80.trades).toBe(1);
    expect(r80.totalR).toBeCloseTo(-1, 9);
    // 30%: entrada a 114: só A toca (na vela do alvo); B vai ao stop sem lá chegar; C: entrada 106 só é tocada na vela do alvo
    const r30 = at(rows, 0.3);
    expect(r30.missed).toBe(1);
    expect(r30.trades).toBe(2);
    expect(r30.wins).toBe(2);
  });

  it('o custo em R depende do risco de cada nível e a base fixa o extremo', () => {
    const cost = () => 1; // 1 ponto de preço por trade
    const rows = whatIfEntry(drawings, bars, [0.5, 0.6], 0.5, { cost });
    // 50%: risco 10 → 0,1R por trade; 60%: risco 8 (longas) → 0,125R
    expect(at(rows, 0.5).netTotalR).toBeCloseTo(1 - 0.3, 9);
    expect(at(rows, 0.6).netTotalR).toBeCloseTo(2 - 3 * 0.125 - 0, 9);
    // base a 40%: o extremo passa a (110 − 0,4·100)/0,6 ≈ 116,67 e o alvo (120) fica além do extremo: o RR sobe
    const alt = whatIfEntry(drawings, bars, [0.4], 0.4);
    expect(at(alt, 0.4).rr).toBeCloseTo(1.0, 9);
  });
});
