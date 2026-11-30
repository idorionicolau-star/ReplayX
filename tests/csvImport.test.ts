import { beforeEach, describe, expect, it, vi } from 'vitest';
import { combineParsed, inferTf, parseBarsCsv, parseStamp } from '@/core/csvImport';
import { addCsvSeries, csvDb, csvProvider, initCsv, listCsv, mergeSeries, removeCsvSeries, resetCsv, type CsvRecord } from '@/core/feed/csv';
import { DataFeed } from '@/core/feed/datafeed';
import { resolveSymbol } from '@/core/symbols';
import type { SymbolInfo } from '@/core/types';
import { PROVIDERS } from '@/core/feed/datafeed';

const D = (s: string) => Date.parse(s) / 1000;

/** M1 de 10 velas a partir de 2024-01-02 10:00 (UTC) no formato do MT5 (tabulação, cabeçalho com <>). */
function mt5(n = 10, start = '2024-01-02T10:00:00Z', ts = 60): string {
  const head = '<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>';
  const rows: string[] = [head];
  const t0 = D(start);
  for (let i = 0; i < n; i++) {
    const d = new Date((t0 + i * ts) * 1000);
    const date = d.toISOString().slice(0, 10).replace(/-/g, '.');
    const time = d.toISOString().slice(11, 19);
    const o = 1.3 + i * 0.00013;
    rows.push(`${date}\t${time}\t${o.toFixed(5)}\t${(o + 0.0002).toFixed(5)}\t${(o - 0.0001).toFixed(5)}\t${(o + 0.0001).toFixed(5)}\t${100 + i}\t0\t12`);
  }
  return rows.join('\n');
}

describe('importar CSV: leitura', () => {
  it('lê o formato do MT5 (tab, cabeçalho <DATE>/<TIME>, volume de ticks)', () => {
    const r = parseBarsCsv(mt5(), { utcOffsetHours: 0 });
    expect(r.error).toBeUndefined();
    expect(r.bars).toHaveLength(10);
    expect(r.bars[0]).toMatchObject({ time: D('2024-01-02T10:00:00Z'), open: 1.3, high: 1.3002, low: 1.2999, close: 1.3001, volume: 100 });
    expect(r.tf).toBe('1m');
    expect(r.precision).toBe(5);
    expect(r.hasVolume).toBe(true);
  });

  it('o fuso do ficheiro passa a UTC (servidor em UTC+2: 10:00 → 08:00 UTC)', () => {
    const r = parseBarsCsv(mt5(), { utcOffsetHours: 2 });
    expect(r.bars[0].time).toBe(D('2024-01-02T08:00:00Z'));
  });

  it('lê sem cabeçalho (MT4: vírgulas, data e hora separadas)', () => {
    const txt = ['2024.01.02,10:00,1.30000,1.30020,1.29990,1.30010,50', '2024.01.02,10:05,1.30010,1.30050,1.30000,1.30040,60', '2024.01.02,10:10,1.30040,1.30060,1.30020,1.30030,70'].join('\n');
    const r = parseBarsCsv(txt, { utcOffsetHours: 0 });
    expect(r.bars).toHaveLength(3);
    expect(r.tf).toBe('5m');
    expect(r.bars[1].time).toBe(D('2024-01-02T10:05:00Z'));
  });

  it('lê data e hora na mesma coluna (ISO) e época em segundos/milissegundos', () => {
    const iso = ['time,open,high,low,close', '2024-01-02T10:00:00Z,10,12,9,11', '2024-01-02T10:15:00Z,11,13,10,12', '2024-01-02T10:30:00Z,12,14,11,13'].join('\n');
    const a = parseBarsCsv(iso, { utcOffsetHours: 0 });
    expect(a.bars.map((b) => b.time)).toEqual([D('2024-01-02T10:00:00Z'), D('2024-01-02T10:15:00Z'), D('2024-01-02T10:30:00Z')]);
    expect(a.tf).toBe('15m');
    const t0 = D('2024-01-02T10:00:00Z');
    const ep = ['timestamp,open,high,low,close,volume', `${t0 * 1000},1,2,0.5,1.5,10`, `${(t0 + 3600) * 1000},1.5,2.5,1,2,11`, `${(t0 + 7200) * 1000},2,3,1.5,2.5,12`].join('\n');
    const b = parseBarsCsv(ep, { utcOffsetHours: 0 });
    expect(b.bars[0].time).toBe(t0);
    expect(b.tf).toBe('1h');
  });

  it('percebe ; e vírgula decimal, dia/mês/ano e AM/PM', () => {
    const txt = ['Date;Open;High;Low;Close', '02/01/2024 10:00;1,3000;1,3010;1,2990;1,3005', '02/01/2024 11:00;1,3005;1,3020;1,3000;1,3015', '02/01/2024 12:00;1,3015;1,3030;1,3010;1,3025'].join('\n');
    const r = parseBarsCsv(txt, { utcOffsetHours: 0 });
    expect(r.bars[0]).toMatchObject({ time: D('2024-01-02T10:00:00Z'), open: 1.3, close: 1.3005 });
    expect(parseStamp('01/31/2024', '3:30 PM')).toBe(D('2024-01-31T15:30:00Z'));
    expect(parseStamp('2024-01-02', '12:05 AM')).toBe(D('2024-01-02T00:05:00Z'));
    expect(parseStamp('lixo')).toBeNaN();
  });

  it('ordena, junta repetidas, corrige máximo/mínimo e conta linhas ignoradas', () => {
    const txt = ['<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>', '2024.01.02\t10:02:00\t5\t6\t4\t5.5', '2024.01.02\t10:00:00\t5\t5.2\t4.9\t5.1', '2024.01.02\t10:01:00\t5.1\t5.0\t5.3\t5.2', '2024.01.02\t10:01:00\t9\t9\t9\t9', 'lixo\t\t\t\t\t'].join('\n');
    const r = parseBarsCsv(txt, { utcOffsetHours: 0 });
    expect(r.bars.map((b) => b.time)).toEqual([D('2024-01-02T10:00:00Z'), D('2024-01-02T10:01:00Z'), D('2024-01-02T10:02:00Z')]);
    expect(r.skipped).toBe(1);
    expect(r.duplicates).toBe(1);
    expect(r.fixed).toBe(1);
    const fixed = r.bars[1];
    expect(fixed.high).toBeGreaterThanOrEqual(Math.max(fixed.open, fixed.close));
    expect(fixed.low).toBeLessThanOrEqual(Math.min(fixed.open, fixed.close));
    expect(r.hasVolume).toBe(false);
  });

  it('erros claros: sem colunas OHLC, ficheiro vazio', () => {
    expect(parseBarsCsv('a,b\n1,2', { utcOffsetHours: 0 }).error).toBeTruthy();
    expect(parseBarsCsv('nome,idade\nana,3\nrui,5', { utcOffsetHours: 0 }).error).toBeTruthy();
  });

  it('deduz o intervalo pelo espaçamento (ignora os fins de semana) e força quando pedido', () => {
    const t0 = D('2024-01-05T20:00:00Z'); // sexta
    const times: number[] = [];
    for (let i = 0; i < 50; i++) times.push(t0 + i * 300);
    times.push(t0 + 50 * 300 + 2 * 86400); // salto do fim de semana
    expect(inferTf(times)).toBe('5m');
    expect(inferTf([1, 8, 15, 22])).toBeNull();
    expect(parseBarsCsv(mt5(10), { utcOffsetHours: 0, tf: '5m' }).tf).toBe('5m');
  });
});

describe('importar CSV: vários ficheiros', () => {
  const p = (txt: string) => parseBarsCsv(txt, { utcOffsetHours: 0 });
  it('junta ficheiros (um por ano), sem repetir horas, mesmo fora de ordem', () => {
    const a = p(mt5(10, '2024-01-02T10:00:00Z'));
    const b = p(mt5(10, '2024-01-02T10:08:00Z')); // 2 velas em comum
    const c = p(mt5(5, '2023-12-29T10:00:00Z')); // mais antigo, dado depois
    const r = combineParsed([{ name: 'a', res: a }, { name: 'b', res: b }, { name: 'c', res: c }]);
    expect(r.error).toBeUndefined();
    expect(r.bars).toHaveLength(10 + 10 - 2 + 5);
    expect(r.bars[0].time).toBe(D('2023-12-29T10:00:00Z'));
    expect(r.bars.every((x, i) => i === 0 || x.time > r.bars[i - 1].time)).toBe(true);
    expect(r.warnings.join(' ')).toContain('2 velas');
  });
  it('recusa misturar intervalos e ignora o ficheiro ilegível com aviso', () => {
    const m1 = p(mt5(10));
    const m5 = p(mt5(10, '2024-01-03T10:00:00Z', 300));
    expect(combineParsed([{ name: 'a', res: m1 }, { name: 'b', res: m5 }]).error).toContain('1m, 5m');
    const bad = p('nome,idade\nana,3\nrui,5');
    const r = combineParsed([{ name: 'a', res: m1 }, { name: 'mau', res: bad }]);
    expect(r.error).toBeUndefined();
    expect(r.bars).toHaveLength(10);
    expect(r.warnings.join(' ')).toContain('mau');
  });
});

describe('importar CSV: séries guardadas e feed', () => {
  let store: Map<string, CsvRecord>;
  beforeEach(() => {
    store = new Map();
    csvDb.current = {
      list: async () => [...store.values()].map((r) => ({ ...r, bars: new Float64Array(r.bars) })),
      put: async (r) => void store.set(r.ticker, r),
      remove: async (t) => void store.delete(t),
    };
    resetCsv();
  });

  const series = (n: number, start = '2024-01-02T10:00:00Z') => parseBarsCsv(mt5(n, start), { utcOffsetHours: 0 });

  it('guarda, regista o símbolo e volta a carregar depois de reiniciar', async () => {
    const r = series(30);
    const { info } = await addCsvSeries({ name: 'gbpusd alpha', assetClass: 'forex', tf: '1m', bars: r.bars, precision: r.precision, hasVolume: true });
    expect(info.id).toBe('CSV:GBPUSD-ALPHA');
    expect(info.provider).toBe('csv');
    expect(info.contractSize).toBe(100000);
    expect(resolveSymbol('CSV:GBPUSD-ALPHA').precision).toBe(5);
    expect(listCsv()).toMatchObject([{ ticker: 'GBPUSD-ALPHA', tf: '1m', count: 30 }]);
    resetCsv();
    expect(listCsv()).toEqual([]);
    await initCsv();
    expect(listCsv()[0].count).toBe(30);
  });

  it('juntar ficheiros do mesmo símbolo/intervalo; apagar remove tudo', async () => {
    const a = series(10);
    const b = series(10, '2024-01-02T10:05:00Z');
    await addCsvSeries({ name: 'X', assetClass: 'forex', tf: '1m', bars: a.bars, precision: 5, hasVolume: false });
    const second = await addCsvSeries({ name: 'X', assetClass: 'forex', tf: '1m', bars: b.bars, precision: 5, hasVolume: false });
    expect(second.merged).toBe(true);
    expect(listCsv()[0].count).toBe(15);
    expect(mergeSeries(a.bars, b.bars).map((x) => x.time)).toEqual([...new Set([...a.bars, ...b.bars].map((x) => x.time))].sort((x, y) => x - y));
    await removeCsvSeries('X');
    expect(listCsv()).toEqual([]);
    expect(store.size).toBe(0);
  });

  it('o feed dá velas M1 e agregadas (M5) do CSV, com início detetado e sem rede', async () => {
    const r = series(60);
    const { info } = await addCsvSeries({ name: 'T', assetClass: 'forex', tf: '1m', bars: r.bars, precision: 5, hasVolume: true });
    const feed = new DataFeed({ ...PROVIDERS, csv: csvProvider });
    const end = D('2024-01-02T12:00:00Z');
    const m1 = await feed.history(info, '1m', end, 100);
    expect(m1.bars).toHaveLength(60);
    expect(m1.startReached).toBe(true);
    const m5 = await feed.history(info, '5m', end, 100);
    expect(m5.bars).toHaveLength(12);
    expect(m5.bars[0]).toMatchObject({ time: D('2024-01-02T10:00:00Z'), open: 1.3 });
    expect(m5.bars[0].high).toBeCloseTo(Math.max(...r.bars.slice(0, 5).map((b) => b.high)), 8);
    // intervalo pedido em pedaços: só o que está antes de `to`
    const early = await feed.history(info, '1m', D('2024-01-02T10:30:00Z'), 10);
    expect(early.bars.at(-1)!.time).toBe(D('2024-01-02T10:29:00Z'));
    expect(early.bars).toHaveLength(10);
  });

  it('o intervalo nativo (ex.: M3) só serve múltiplos dele', async () => {
    const r = parseBarsCsv(mt5(20, '2024-01-02T10:00:00Z', 180), { utcOffsetHours: 0 });
    expect(r.tf).toBe('3m');
    const { info } = await addCsvSeries({ name: 'M3', assetClass: 'forex', tf: '3m', bars: r.bars, precision: 5, hasVolume: false });
    const feed = new DataFeed({ ...PROVIDERS, csv: csvProvider });
    expect(feed.supports(info, '3m')).toBe(true);
    expect(feed.supports(info, '15m')).toBe(true);
    expect(feed.supports(info, '5m')).toBe(false);
  });
});

describe('importar CSV: o símbolo certo desde o arranque (casas decimais e pip)', () => {
  const info: SymbolInfo = { id: 'CSV:GBPUSD-X', provider: 'csv', ticker: 'GBPUSD-X', name: 'GBPUSD-X', description: 'GBPUSD-X (CSV 1m)', assetClass: 'forex', precision: 5, contractSize: 100000, exchange: 'CSV' };

  it('o gráfico que resolveu o símbolo antes de o IndexedDB acabar fica com os dados certos (mesmo objeto)', async () => {
    vi.resetModules();
    const sym = await import('@/core/symbols');
    const csv = await import('@/core/feed/csv');
    const early = sym.resolveSymbol('CSV:GBPUSD-X'); // o que o gráfico tem se arrancar cedo
    expect(sym.pipSize(early)).toBe(0.01); // sem dados: 2 casas, pip errado
    csv.csvDb.current = { list: async () => [{ ticker: 'GBPUSD-X', info, tf: '1m', bars: new Float64Array(), savedAt: 0 }], put: async () => {}, remove: async () => {} };
    await csv.initCsv();
    expect(sym.resolveSymbol('CSV:GBPUSD-X')).toBe(early);
    expect(early.precision).toBe(5);
    expect(sym.pipSize(early)).toBe(0.0001);
  });

  it('com os dados já guardados no navegador o símbolo está certo logo ao arrancar, sem esperar pelo IndexedDB', async () => {
    vi.resetModules();
    const store = new Map<string, string>([['rx-csv-meta', JSON.stringify([info])]]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    try {
      const sym = await import('@/core/symbols');
      await import('@/core/feed/csv');
      const early = sym.resolveSymbol('CSV:GBPUSD-X');
      expect(early.precision).toBe(5);
      expect(sym.pipSize(early)).toBe(0.0001);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
