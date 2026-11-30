import { beforeEach, describe, expect, it } from 'vitest';
import { planCsvSync } from '@/core/feed/csvSyncPlan';
import { addCsvSeries, csvDb, getCsvSeries, listCsv, markCsvSynced, resetCsv, resetSyncFlags, setCsvSync, syncFlag, type CsvRecord } from '@/core/feed/csv';
import { deleteRemoteCsv, MAX_CHUNKS, runCsvSync, type CsvRemote, type RemoteMeta } from '@/lib/csvCloud';
import { splitChunks } from '@/core/feed/csvCodec';
import type { Bar } from '@/core/types';

const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const bars = (n: number, start = 1_700_000_000): Bar[] => Array.from({ length: n }, (_, i) => ({ time: start + i * 60, open: r5(1.3 + i * 0.00013), high: r5(1.3002 + i * 0.00013), low: r5(1.2999 + i * 0.00013), close: r5(1.30005 + i * 0.00013) }));

/** A "nuvem" em memória: o que o Firestore guardaria. */
function fakeRemote() {
  const metas = new Map<string, RemoteMeta>();
  const chunks = new Map<string, Uint8Array[]>();
  const log: string[] = [];
  const remote: CsvRemote = {
    list: async () => [...metas.values()],
    read: async (t, n) => (chunks.get(t) ?? []).slice(0, n),
    write: async (m, c) => {
      chunks.set(m.ticker, c);
      metas.set(m.ticker, m);
      log.push(`write ${m.ticker}`);
    },
    remove: async (t) => {
      metas.delete(t);
      chunks.delete(t);
      log.push(`remove ${t}`);
    },
    trim: async (t, from, to) => {
      chunks.set(t, (chunks.get(t) ?? []).slice(0, from));
      log.push(`trim ${t} ${from}-${to}`);
    },
  };
  return { remote, metas, chunks, log };
}

describe('plano de sincronização das séries CSV', () => {
  const L = (ticker: string, savedAt: number, sync = true, syncedAt?: number) => ({ ticker, savedAt, sync, syncedAt });
  it('sobe o que só existe aqui, desce o que só existe na nuvem, ignora o que não tem interruptor', () => {
    expect(planCsvSync([L('A', 10)], [])).toEqual([{ type: 'upload', ticker: 'A' }]);
    expect(planCsvSync([], [{ ticker: 'B', savedAt: 5 }])).toEqual([{ type: 'download', ticker: 'B' }]);
    expect(planCsvSync([L('C', 10, false)], [])).toEqual([]);
  });
  it('só um lado mudou: esse lado ganha; nenhum mudou: nada', () => {
    expect(planCsvSync([L('A', 20, true, 10)], [{ ticker: 'A', savedAt: 10 }])).toEqual([{ type: 'upload', ticker: 'A' }]);
    expect(planCsvSync([L('A', 10, true, 10)], [{ ticker: 'A', savedAt: 30 }])).toEqual([{ type: 'download', ticker: 'A' }]);
    expect(planCsvSync([L('A', 10, true, 10)], [{ ticker: 'A', savedAt: 10 }])).toEqual([]);
  });
  it('os dois mudaram, ou é a 1.ª vez com os dois lados: ganha a mais recente', () => {
    expect(planCsvSync([L('A', 40, true, 10)], [{ ticker: 'A', savedAt: 30 }])).toEqual([{ type: 'upload', ticker: 'A' }]);
    expect(planCsvSync([L('A', 20, true, 10)], [{ ticker: 'A', savedAt: 30 }])).toEqual([{ type: 'download', ticker: 'A' }]);
    expect(planCsvSync([L('A', 20, true)], [{ ticker: 'A', savedAt: 30 }])).toEqual([{ type: 'download', ticker: 'A' }]);
  });
  it('apagada na nuvem por outro aparelho: aqui não se apaga, só deixa de sincronizar', () => {
    expect(planCsvSync([L('A', 10, true, 10)], [])).toEqual([{ type: 'unsync', ticker: 'A' }]);
  });
});

describe('sincronização das séries CSV (nuvem simulada)', () => {
  let store: Map<string, CsvRecord>;
  const device = () => {
    // "outro aparelho": base local e interruptores novos, a mesma nuvem
    store = new Map();
    csvDb.current = { list: async () => [...store.values()].map((r) => ({ ...r, bars: new Float64Array(r.bars) })), put: async (r) => void store.set(r.ticker, r), remove: async (t) => void store.delete(t) };
    resetCsv();
    resetSyncFlags();
  };
  beforeEach(device);

  it('importa no PC com o interruptor ligado, sobe e aparece no telemóvel igual', async () => {
    const cloud = fakeRemote();
    const b = bars(3000);
    await addCsvSeries({ name: 'gbpusd-x', assetClass: 'forex', tf: '1m', bars: b, precision: 5, hasVolume: false });
    setCsvSync('GBPUSD-X', true);
    expect(await runCsvSync(cloud.remote)).toEqual([{ type: 'upload', ticker: 'GBPUSD-X' }]);
    expect(cloud.metas.get('GBPUSD-X')).toMatchObject({ tf: '1m', count: 3000, assetClass: 'forex', precision: 5 });
    expect(syncFlag('GBPUSD-X').syncedAt).toBe(listCsv()[0].savedAt);
    // segunda vez: nada a fazer
    expect(await runCsvSync(cloud.remote)).toEqual([]);

    device(); // telemóvel
    expect(listCsv()).toEqual([]);
    expect(await runCsvSync(cloud.remote)).toEqual([{ type: 'download', ticker: 'GBPUSD-X' }]);
    const got = getCsvSeries('GBPUSD-X')!;
    expect(got.bars).toEqual(b);
    expect(got.info).toMatchObject({ precision: 5, assetClass: 'forex', provider: 'csv' });
    expect(syncFlag('GBPUSD-X')).toMatchObject({ sync: true, syncedAt: cloud.metas.get('GBPUSD-X')!.savedAt });
    expect(await runCsvSync(cloud.remote)).toEqual([]);
  });

  it('séries sem interruptor não sobem; uma alteração posterior sobe e a outra ponta recebe', async () => {
    const cloud = fakeRemote();
    await addCsvSeries({ name: 'privada', assetClass: 'forex', tf: '1m', bars: bars(100), precision: 5, hasVolume: false });
    expect(await runCsvSync(cloud.remote)).toEqual([]);
    expect(cloud.metas.size).toBe(0);
    setCsvSync('PRIVADA', true);
    await runCsvSync(cloud.remote);
    // junta mais velas → muda → sobe
    await new Promise((r) => setTimeout(r, 5));
    await addCsvSeries({ name: 'privada', assetClass: 'forex', tf: '1m', bars: bars(100, 1_700_100_000), precision: 5, hasVolume: false });
    expect(await runCsvSync(cloud.remote)).toEqual([{ type: 'upload', ticker: 'PRIVADA' }]);
    expect(cloud.metas.get('PRIVADA')!.count).toBe(200);
  });

  it('apagar na nuvem remove a ficha e os pedaços', async () => {
    const cloud = fakeRemote();
    await addCsvSeries({ name: 'x', assetClass: 'forex', tf: '1m', bars: bars(50), precision: 5, hasVolume: false });
    setCsvSync('X', true);
    await runCsvSync(cloud.remote);
    await deleteRemoteCsv(cloud.remote, 'X');
    expect(cloud.metas.size).toBe(0);
    expect(cloud.chunks.size).toBe(0);
  });

  it('recusa cópia incompleta e séries grandes demais', async () => {
    const cloud = fakeRemote();
    cloud.metas.set('Z', { ticker: 'Z', savedAt: 5, tf: '1m', count: 99, chunks: 1, assetClass: 'forex', precision: 5, hasVolume: false });
    cloud.chunks.set('Z', splitChunks(new Uint8Array(0)));
    await expect(runCsvSync(cloud.remote)).rejects.toThrow();
    expect(MAX_CHUNKS).toBe(40);
    markCsvSynced('Z', 0);
  });
});
