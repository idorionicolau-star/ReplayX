'use client';
import { create } from 'zustand';
import { Bytes, collection, deleteDoc, doc, getDoc, getDocs, setDoc, query, where } from 'firebase/firestore';
import { db } from './firebase';
import { addCsvSeries, getCsvSeries, initCsv, listCsv, markCsvSynced, setCsvSync, syncFlag } from '@/core/feed/csv';
import { decodeSeries, encodeSeries, joinChunks, splitChunks } from '@/core/feed/csvCodec';
import { planCsvSync, type SyncAction } from '@/core/feed/csvSyncPlan';
import type { AssetClass } from '@/core/types';
import { tr } from '@/i18n';

/**
 * Séries CSV na conta (Firestore, replayx_users/{uid}/csv): um documento "{TICKER}.meta" com os dados do símbolo e
 * "{TICKER}.0", ".1"… com as velas comprimidas, em pedaços. Só sobem as séries com o interruptor "Sincronizar" ligado.
 */

export type CsvSyncStatus = { state: 'off' | 'syncing' | 'ok' | 'error'; message?: string; at?: number };
export const useCsvSync = create<CsvSyncStatus>(() => ({ state: 'off' }));

/** Acima disto (≈ 32 MB comprimidos) não sobe: um M1 de muitos anos deve ir em M5 ou M15. */
export const MAX_CHUNKS = 40;

export interface RemoteMeta {
  ticker: string;
  savedAt: number;
  tf: string;
  count: number;
  chunks: number;
  assetClass: AssetClass;
  precision: number;
  hasVolume: boolean;
}

/** Sítio onde ficam as séries: o Firestore, ou uma memória nos testes. */
export interface CsvRemote {
  list(): Promise<RemoteMeta[]>;
  read(ticker: string, chunks: number): Promise<Uint8Array[]>;
  write(meta: RemoteMeta, chunks: Uint8Array[]): Promise<void>;
  remove(ticker: string, chunks: number): Promise<void>;
  /** Apaga só os pedaços de `from` até `to` (exclusive), os que sobram de uma versão mais comprida. */
  trim(ticker: string, from: number, to: number): Promise<void>;
}

export function firestoreRemote(uid: string): CsvRemote {
  const col = () => collection(db(), 'replayx_users', uid, 'csv');
  const ref = (id: string) => doc(db(), 'replayx_users', uid, 'csv', id);
  return {
    async list() {
      const snap = await getDocs(query(col(), where('kind', '==', 'meta')));
      return snap.docs.map((d) => {
        const m = d.data() as { info: string; tf: string; count: number; chunks: number; savedAt: number };
        const info = JSON.parse(m.info) as { assetClass: AssetClass; precision: number; hasVolume?: boolean };
        return { ticker: d.id.replace(/\.meta$/, ''), savedAt: m.savedAt, tf: m.tf, count: m.count, chunks: m.chunks, assetClass: info.assetClass, precision: info.precision, hasVolume: !!info.hasVolume };
      });
    },
    async read(ticker, chunks) {
      const parts: Uint8Array[] = [];
      for (let i = 0; i < chunks; i++) {
        const s = await getDoc(ref(`${ticker}.${i}`));
        if (!s.exists()) throw new Error('pedaço em falta');
        parts.push((s.data() as { data: Bytes }).data.toUint8Array());
      }
      return parts;
    },
    async write(meta, chunks) {
      // primeiro os pedaços e só no fim a ficha: quem ler a ficha encontra sempre os pedaços todos
      for (let i = 0; i < chunks.length; i++) await setDoc(ref(`${meta.ticker}.${i}`), { kind: 'chunk', i, data: Bytes.fromUint8Array(chunks[i]) });
      const info = JSON.stringify({ assetClass: meta.assetClass, precision: meta.precision, hasVolume: meta.hasVolume });
      await setDoc(ref(`${meta.ticker}.meta`), { kind: 'meta', info, tf: meta.tf, count: meta.count, chunks: chunks.length, savedAt: meta.savedAt, bytes: chunks.reduce((n, c) => n + c.length, 0) });
    },
    async remove(ticker, chunks) {
      await deleteDoc(ref(`${ticker}.meta`));
      for (let i = 0; i < chunks; i++) await deleteDoc(ref(`${ticker}.${i}`));
    },
    async trim(ticker, from, to) {
      for (let i = from; i < to; i++) await deleteDoc(ref(`${ticker}.${i}`));
    },
  };
}

async function upload(remote: CsvRemote, ticker: string, known: Map<string, RemoteMeta>) {
  const s = getCsvSeries(ticker);
  if (!s) return;
  const chunks = splitChunks(await encodeSeries(s.bars, s.info.precision));
  if (chunks.length > MAX_CHUNKS) throw new Error(tr('"{0}" é grande demais para a nuvem. Importe um intervalo maior (M5 ou M15) ou menos anos.', ticker));
  const meta: RemoteMeta = { ticker, savedAt: s.savedAt, tf: s.tf, count: s.bars.length, chunks: chunks.length, assetClass: s.info.assetClass, precision: s.info.precision, hasVolume: !!s.info.hasVolume };
  await remote.write(meta, chunks);
  // pedaços que sobram de uma versão mais comprida
  const old = known.get(ticker);
  if (old && old.chunks > chunks.length) await remote.trim(ticker, chunks.length, old.chunks);
  markCsvSynced(ticker, s.savedAt);
}

async function download(remote: CsvRemote, m: RemoteMeta) {
  const bars = await decodeSeries(joinChunks(await remote.read(m.ticker, m.chunks)));
  if (bars.length !== m.count) throw new Error(tr('A cópia da nuvem de "{0}" está incompleta.', m.ticker));
  await addCsvSeries({ name: m.ticker, assetClass: m.assetClass, tf: m.tf, bars, precision: m.precision, hasVolume: m.hasVolume }, { replace: true, savedAt: m.savedAt });
  setCsvSync(m.ticker, true);
  markCsvSynced(m.ticker, m.savedAt);
}

/** Compara este dispositivo com a conta e faz o que falta. Devolve o que fez (para os testes e a mensagem). */
export async function runCsvSync(remote: CsvRemote): Promise<SyncAction[]> {
  await initCsv();
  const metas = await remote.list();
  const known = new Map(metas.map((m) => [m.ticker, m]));
  const local = listCsv().map((l) => ({ ticker: l.ticker, savedAt: l.savedAt, sync: l.sync, syncedAt: l.syncedAt }));
  const actions = planCsvSync(local, metas);
  for (const a of actions) {
    if (a.type === 'upload') await upload(remote, a.ticker, known);
    else if (a.type === 'download') await download(remote, known.get(a.ticker)!);
    else setCsvSync(a.ticker, false);
  }
  return actions;
}

/** Apaga também da conta (só se a série estava sincronizada). */
export async function deleteRemoteCsv(remote: CsvRemote, ticker: string): Promise<void> {
  const m = (await remote.list()).find((x) => x.ticker === ticker);
  if (m) await remote.remove(ticker, m.chunks);
}

let currentUid: string | null = null;
let running: Promise<void> | null = null;
let again = false;

function run(): Promise<void> {
  if (!currentUid) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  const uid = currentUid;
  useCsvSync.setState({ state: 'syncing' });
  running = (async () => {
    try {
      await runCsvSync(firestoreRemote(uid));
      useCsvSync.setState({ state: 'ok', at: Date.now(), message: undefined });
    } catch (err) {
      const code = String((err as { code?: string })?.code ?? '');
      useCsvSync.setState({
        state: 'error',
        message: code === 'permission-denied' ? tr('A nuvem recusou o acesso (regras do Firestore). Os dados ficam guardados neste dispositivo.') : (err as Error).message || tr('Sem ligação à nuvem. Os dados ficam guardados neste dispositivo.'),
      });
    } finally {
      running = null;
      if (again && currentUid === uid) {
        again = false;
        void run();
      }
    }
  })();
  return running;
}

export function startCsvSync(uid: string) {
  currentUid = uid;
  void run();
}

export function stopCsvSync() {
  currentUid = null;
  useCsvSync.setState({ state: 'off', message: undefined });
}

/** Depois de ligar o interruptor, importar ou mudar uma série. */
export function syncCsvNow(): Promise<void> {
  return run();
}

export async function removeFromCloud(ticker: string): Promise<void> {
  if (!currentUid || !syncFlag(ticker).sync) return;
  await deleteRemoteCsv(firestoreRemote(currentUid), ticker);
}

export const csvSyncAvailable = () => currentUid !== null;
