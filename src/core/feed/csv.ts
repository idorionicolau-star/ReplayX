import type { Bar, AssetClass, SymbolInfo } from '../types';
import { alignTime, parseTf, type Timeframe } from '../timeframes';
import { lowerBound } from '../bars';
import { registerSymbol, resolveSymbol } from '../symbols';
import { packBars, unpackBars } from './barCache';
import type { FetchArgs, Provider } from './provider';

/**
 * Velas importadas de CSV (ex.: MetaTrader da corretora). Ficam só neste dispositivo (IndexedDB "rx-csv"),
 * separadas da cache de velas da Deriv: "Apagar cache" não as toca. Servem para o replay e o backtest como qualquer símbolo.
 */

export interface CsvRecord {
  /** Código sem o prefixo, ex.: "GBPUSD-ALPHA". */
  ticker: string;
  info: SymbolInfo;
  /** Intervalo nativo das velas, ex.: "1m". */
  tf: string;
  bars: Float64Array;
  savedAt: number;
}

export interface CsvDb {
  list(): Promise<CsvRecord[]>;
  put(rec: CsvRecord): Promise<void>;
  remove(ticker: string): Promise<void>;
}

const DB_NAME = 'rx-csv';

function idbCsvDb(): CsvDb {
  let dbp: Promise<IDBDatabase> | null = null;
  const open = () =>
    (dbp ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('series')) req.result.createObjectStore('series');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
    open().then(
      (d) =>
        new Promise<T>((resolve, reject) => {
          const t = d.transaction('series', mode);
          const r = fn(t.objectStore('series'));
          t.oncomplete = () => resolve(r.result);
          t.onerror = () => reject(t.error);
          t.onabort = () => reject(t.error);
        }),
    );
  return {
    list: () => run<CsvRecord[]>('readonly', (s) => s.getAll() as IDBRequest<CsvRecord[]>),
    put: (rec) => run('readwrite', (s) => s.put(rec, rec.ticker)).then(() => undefined),
    remove: (ticker) => run('readwrite', (s) => s.delete(ticker)).then(() => undefined),
  };
}

export const csvDb: { current: CsvDb | null } = { current: null };
function db(): CsvDb | null {
  if (!csvDb.current && typeof indexedDB !== 'undefined') csvDb.current = idbCsvDb();
  return csvDb.current;
}

interface Series {
  bars: Bar[];
  tf: Timeframe;
  /** Quando foi alterada neste dispositivo (ou, se veio da nuvem, quando a nuvem a guardou). */
  savedAt: number;
}
const series = new Map<string, Series>();
let ready: Promise<void> | null = null;

export const CSV_PREFIX = 'CSV:';

/**
 * Os dados do símbolo (casas decimais, tipo de ativo…) ficam também no localStorage, que se lê de forma síncrona: o gráfico
 * arranca antes de o IndexedDB acabar de ler séries grandes e, sem isto, apanhava o símbolo "em branco" (2 casas, pip errado).
 */
const META_KEY = 'rx-csv-meta';
const infos = new Map<string, SymbolInfo>();

/** Regista o símbolo; se já existir um objeto (ex.: o gráfico já o resolveu), atualiza-o no próprio objeto. */
function applyInfo(info: SymbolInfo) {
  infos.set(info.ticker, info);
  Object.assign(resolveSymbol(info.id), info);
  registerSymbol(info);
}

function saveMeta() {
  try {
    localStorage.setItem(META_KEY, JSON.stringify([...infos.values()]));
  } catch {
    /* sem armazenamento: fica só o IndexedDB */
  }
}

function loadMeta() {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(META_KEY);
    if (!raw) return;
    for (const i of JSON.parse(raw) as SymbolInfo[]) if (i && typeof i.id === 'string' && i.provider === 'csv') applyInfo(i);
  } catch {
    /* lixo: ignora */
  }
}
loadMeta();

/** Carrega do dispositivo as séries importadas e regista os símbolos. Chama-se uma vez no arranque. */
export function initCsv(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      try {
        const recs = (await db()?.list()) ?? [];
        for (const r of recs) {
          series.set(r.ticker, { bars: unpackBars(new Float64Array(r.bars)), tf: parseTf(r.tf), savedAt: r.savedAt });
          applyInfo(r.info);
        }
        saveMeta();
      } catch {
        /* sem armazenamento: não há séries importadas */
      }
    })();
  }
  return ready;
}

/** Só para testes. */
export function resetCsv() {
  series.clear();
  infos.clear();
  ready = null;
}

export function csvTicker(name: string): string {
  return name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

export interface CsvMeta {
  id: string;
  ticker: string;
  name: string;
  tf: string;
  count: number;
  from: number;
  to: number;
  assetClass: AssetClass;
  savedAt: number;
  sync: boolean;
  syncedAt?: number;
}

export function listCsv(): CsvMeta[] {
  return [...series.entries()].map(([ticker, s]) => {
    const info = registerSymbol({ id: CSV_PREFIX + ticker } as SymbolInfo);
    return {
      id: CSV_PREFIX + ticker,
      ticker,
      name: info.name ?? ticker,
      tf: `${s.tf.n}${s.tf.unit}`,
      count: s.bars.length,
      from: s.bars[0]?.time ?? 0,
      to: s.bars[s.bars.length - 1]?.time ?? 0,
      assetClass: info.assetClass,
      savedAt: s.savedAt,
      ...syncFlag(ticker),
    };
  });
}

const CONTRACT: Partial<Record<AssetClass, number>> = { forex: 100000, commodities: 100 };

/**
 * Sincronização com a conta: o interruptor por série e a marca do que já está igual na nuvem. Pequeno, por isso vai
 * no localStorage (não obriga a reescrever dezenas de MB no IndexedDB para mudar um interruptor).
 */
export interface SyncFlag {
  sync: boolean;
  /** `savedAt` da cópia da nuvem com que este dispositivo ficou igual. */
  syncedAt?: number;
}
const SYNC_KEY = 'rx-csv-sync';
let flags: Record<string, SyncFlag> = {};
try {
  if (typeof localStorage !== 'undefined') flags = JSON.parse(localStorage.getItem(SYNC_KEY) ?? '{}') as Record<string, SyncFlag>;
} catch {
  flags = {};
}
function saveFlags() {
  try {
    localStorage.setItem(SYNC_KEY, JSON.stringify(flags));
  } catch {
    /* sem armazenamento */
  }
}
export const syncFlag = (ticker: string): SyncFlag => flags[ticker] ?? { sync: false };
export function setCsvSync(ticker: string, on: boolean) {
  flags[ticker] = { ...syncFlag(ticker), sync: on };
  saveFlags();
}
export function markCsvSynced(ticker: string, remoteSavedAt: number) {
  flags[ticker] = { ...syncFlag(ticker), syncedAt: remoteSavedAt };
  saveFlags();
}
export function resetSyncFlags() {
  flags = {};
}

/** O que a sincronização precisa de uma série: as velas, o intervalo, o símbolo e as datas. */
export function getCsvSeries(ticker: string): { bars: Bar[]; tf: string; info: SymbolInfo; savedAt: number } | null {
  const s = series.get(ticker);
  if (!s) return null;
  return { bars: s.bars, tf: `${s.tf.n}${s.tf.unit}`, info: resolveSymbol(CSV_PREFIX + ticker), savedAt: s.savedAt };
}

export interface AddCsvArgs {
  name: string;
  assetClass: AssetClass;
  tf: string;
  bars: Bar[];
  precision: number;
  hasVolume: boolean;
}

/** Junta velas novas às já importadas com o mesmo nome e intervalo (as novas ganham nas horas repetidas). */
export function mergeSeries(old: Bar[], add: Bar[]): Bar[] {
  const map = new Map<number, Bar>();
  for (const b of old) map.set(b.time, b);
  for (const b of add) map.set(b.time, b);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

/** Guarda a série (juntando à existente, se o intervalo for o mesmo) e devolve o símbolo. */
export async function addCsvSeries(a: AddCsvArgs, opts: { replace?: boolean; savedAt?: number } = {}): Promise<{ info: SymbolInfo; merged: boolean }> {
  await initCsv();
  const ticker = csvTicker(a.name);
  if (!ticker) throw new Error('nome');
  const tf = parseTf(a.tf);
  const prev = series.get(ticker);
  const merged = !opts.replace && !!prev && prev.tf.n === tf.n && prev.tf.unit === tf.unit;
  const bars = merged ? mergeSeries(prev!.bars, a.bars) : a.bars;
  const info: SymbolInfo = {
    id: CSV_PREFIX + ticker,
    provider: 'csv',
    ticker,
    name: ticker,
    description: `${ticker} (CSV ${a.tf})`,
    assetClass: a.assetClass,
    category: 'Importado (CSV)',
    precision: a.precision,
    contractSize: CONTRACT[a.assetClass] ?? 1,
    session: a.assetClass === 'crypto' ? '24x7' : a.assetClass === 'forex' || a.assetClass === 'commodities' ? '24x5' : 'exchange',
    hasVolume: a.hasVolume,
    exchange: 'CSV',
  };
  const savedAt = opts.savedAt ?? Date.now();
  const rec: CsvRecord = { ticker, info, tf: a.tf, bars: packBars(bars), savedAt };
  await db()?.put(rec);
  series.set(ticker, { bars, tf, savedAt });
  applyInfo(info);
  saveMeta();
  forgetFeed(info.id);
  return { info, merged };
}

export async function removeCsvSeries(ticker: string): Promise<void> {
  await initCsv();
  await db()?.remove(ticker);
  series.delete(ticker);
  infos.delete(ticker);
  delete flags[ticker];
  saveFlags();
  saveMeta();
  forgetFeed(CSV_PREFIX + ticker);
}

/** O feed guarda velas por símbolo: depois de mudar a série tem de as esquecer. */
let forgetHook: ((symbolId: string) => void) | null = null;
export function onCsvChanged(fn: (symbolId: string) => void) {
  forgetHook = fn;
}
function forgetFeed(id: string) {
  forgetHook?.(id);
}

export const csvProvider: Provider = {
  id: 'csv',
  maxPerRequest: 5000,

  nativeTfs(symbol) {
    const s = series.get(symbol.ticker);
    return [s ? s.tf : parseTf('1m')];
  },

  earliest(symbol, tf) {
    const s = series.get(symbol.ticker);
    return s?.bars.length ? alignTime(s.bars[0].time, tf) : undefined;
  },

  async fetch(symbol: SymbolInfo, _tf: Timeframe, args: FetchArgs): Promise<Bar[]> {
    await initCsv();
    const s = series.get(symbol.ticker);
    if (!s) return [];
    const end = lowerBound(s.bars, args.to);
    if (args.from !== undefined) return s.bars.slice(lowerBound(s.bars, args.from), end);
    return s.bars.slice(Math.max(0, end - args.limit), end);
  },
};
