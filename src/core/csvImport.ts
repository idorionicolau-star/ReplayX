import type { Bar } from './types';
import { inferPrecision } from './feed/provider';
import { tr } from '@/i18n';

/**
 * Leitura de velas em CSV (MetaTrader 4/5, TradingView, Dukascopy, genérico…).
 * Trabalha só em memória: nada sai do dispositivo.
 */

/** Intervalos que o importador reconhece (em segundos). */
export const CSV_TFS: { tf: string; sec: number }[] = [
  { tf: '1m', sec: 60 },
  { tf: '2m', sec: 120 },
  { tf: '3m', sec: 180 },
  { tf: '5m', sec: 300 },
  { tf: '10m', sec: 600 },
  { tf: '15m', sec: 900 },
  { tf: '30m', sec: 1800 },
  { tf: '1h', sec: 3600 },
  { tf: '2h', sec: 7200 },
  { tf: '4h', sec: 14400 },
  { tf: '1D', sec: 86400 },
];

export interface CsvParseOptions {
  /** Horas a somar ao relógio do ficheiro para obter UTC (ex.: dados em UTC+2 → -2). */
  utcOffsetHours: number;
  /** Intervalo forçado (ex.: "5m"); sem isto deduz-se do espaçamento das velas. */
  tf?: string;
}

export interface CsvParseResult {
  bars: Bar[];
  /** Intervalo das velas, deduzido ou forçado. */
  tf: string | null;
  /** Casas decimais dos preços. */
  precision: number;
  hasVolume: boolean;
  /** Linhas lidas (sem cabeçalho). */
  rows: number;
  /** Linhas ignoradas por não se perceberem. */
  skipped: number;
  /** Velas repetidas (mesma hora) que foram juntadas. */
  duplicates: number;
  /** Velas com máximo/mínimo incoerente que foram corrigidas. */
  fixed: number;
  warnings: string[];
  /** Erro que impede de importar. */
  error?: string;
}

const MAX_BARS = 4_000_000;

function emptyResult(error: string): CsvParseResult {
  return { bars: [], tf: null, precision: 2, hasVolume: false, rows: 0, skipped: 0, duplicates: 0, fixed: 0, warnings: [], error };
}

/** Separador mais provável (tab do MT5, ; europeu, vírgula, espaço). */
export function detectDelimiter(lines: string[]): string {
  const cands = ['\t', ';', ',', ' '];
  let best = ',';
  let bestScore = -1;
  for (const d of cands) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const first = counts[0];
    if (!first) continue;
    // todas as linhas com a mesma contagem; mais colunas é melhor
    const same = counts.filter((c) => c === first).length;
    const score = same * 100 + first;
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

type Col = 'date' | 'time' | 'datetime' | 'open' | 'high' | 'low' | 'close' | 'volume' | 'ignore';

function colOf(raw: string): Col {
  const s = raw
    .toLowerCase()
    .replace(/[<>"'\s_-]/g, '')
    .replace(/\(.*\)/, '');
  if (s === 'date' || s === 'data') return 'date';
  if (s === 'time' || s === 'hora' || s === 'timeofday') return 'time';
  if (s === 'datetime' || s === 'timestamp' || s === 'gmttime' || s === 'localtime' || s === 'opentime' || s === 'dateandtime' || s === 'epoch' || s === 'unix' || s === 'ts') return 'datetime';
  if (s === 'open' || s === 'o' || s === 'abertura') return 'open';
  if (s === 'high' || s === 'h' || s === 'maxima' || s === 'máxima') return 'high';
  if (s === 'low' || s === 'l' || s === 'minima' || s === 'mínima') return 'low';
  if (s === 'close' || s === 'c' || s === 'fecho' || s === 'last') return 'close';
  if (s === 'vol' || s === 'volume' || s === 'tickvol' || s === 'tickvolume' || s === 'realvol') return 'volume';
  return 'ignore';
}

const num = (s: string): number => {
  if (!s) return NaN;
  const t = s.trim().replace(/"/g, '');
  // 1.234,56 (europeu) → 1234.56; 1,2345 → 1.2345
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'));
  if (/^-?\d+,\d+$/.test(t)) return Number(t.replace(',', '.'));
  return Number(t.replace(/,/g, ''));
};

const MONTHS: Record<string, number> = { jan: 1, feb: 2, fev: 2, mar: 3, apr: 4, abr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, ago: 8, sep: 9, set: 9, oct: 10, out: 10, nov: 11, dec: 12, dez: 12 };

/** Relógio do ficheiro → segundos "UTC" (sem aplicar fuso). Devolve NaN se não perceber. */
export function parseStamp(dateStr: string, timeStr?: string): number {
  const d = dateStr.trim().replace(/"/g, '');
  const t = (timeStr ?? '').trim().replace(/"/g, '');
  // época em segundos ou milissegundos
  if (!t && /^\d{9,13}$/.test(d)) {
    const n = Number(d);
    return n > 1e11 ? Math.floor(n / 1000) : n;
  }
  let y: number, mo: number, da: number;
  let hh = 0, mi = 0, ss = 0;
  let rest = t;
  let m = /^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[T\s]+(.*))?$/.exec(d);
  if (m) {
    y = +m[1];
    mo = +m[2];
    da = +m[3];
    if (m[4]) rest = m[4];
  } else if ((m = /^(\d{4})(\d{2})(\d{2})(?:[T\s]*(\d{2}):?(\d{2}):?(\d{2})?)?$/.exec(d))) {
    y = +m[1];
    mo = +m[2];
    da = +m[3];
    if (m[4]) rest = `${m[4]}:${m[5]}:${m[6] ?? '00'}`;
  } else if ((m = /^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})(?:[T\s]+(.*))?$/.exec(d))) {
    // dia/mês/ano (o mais usado fora dos EUA); se o primeiro número passa de 12 só pode ser dia, se o segundo passa de 12 é mês/dia
    const a = +m[1];
    const b = +m[2];
    y = +m[3];
    if (b > 12) {
      mo = a;
      da = b;
    } else {
      da = a;
      mo = b;
    }
    if (m[4]) rest = m[4];
  } else if ((m = /^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-](\d{4})(?:[T\s]+(.*))?$/.exec(d))) {
    da = +m[1];
    mo = MONTHS[m[2].toLowerCase()] ?? NaN;
    y = +m[3];
    if (m[4]) rest = m[4];
  } else return NaN;
  if (rest) {
    // 10:30[:15][.mmm] [AM|PM] e sufixo Z/+hh:mm ignorados (o fuso escolhe-se na importação)
    const tm = /^(\d{1,2}):?(\d{2})(?::?(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?/.exec(rest.replace(/[Zz]$/, ''));
    if (!tm) return NaN;
    hh = +tm[1];
    mi = +tm[2];
    ss = tm[3] ? +tm[3] : 0;
    if (tm[4]) {
      const pm = tm[4].toLowerCase() === 'pm';
      if (pm && hh < 12) hh += 12;
      if (!pm && hh === 12) hh = 0;
    }
  }
  if (!(mo >= 1 && mo <= 12 && da >= 1 && da <= 31 && hh < 24 && mi < 60 && ss < 61)) return NaN;
  return Date.UTC(y, mo - 1, da, hh, mi, ss) / 1000;
}

/** Intervalo mais próximo do espaçamento típico (mediana das diferenças positivas). */
export function inferTf(times: readonly number[]): string | null {
  const diffs: number[] = [];
  const step = Math.max(1, Math.floor(times.length / 4000));
  for (let i = 1; i < times.length && diffs.length < 4000; i += step) {
    const d = times[i] - times[i - 1];
    if (d > 0) diffs.push(d);
  }
  if (diffs.length < 2) return null;
  diffs.sort((a, b) => a - b);
  const med = diffs[Math.floor(diffs.length / 2)];
  let best: { tf: string; sec: number } | null = null;
  for (const c of CSV_TFS) if (!best || Math.abs(c.sec - med) < Math.abs(best.sec - med)) best = c;
  if (!best) return null;
  // longe de qualquer intervalo conhecido (ex.: 7 s): não adivinha
  return Math.abs(best.sec - med) / best.sec <= 0.25 ? best.tf : null;
}

export function csvTfSec(tf: string): number {
  return CSV_TFS.find((c) => c.tf === tf)?.sec ?? 60;
}

export function parseBarsCsv(text: string, opts: CsvParseOptions): CsvParseResult {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 3) return emptyResult(tr('O ficheiro quase não tem linhas.'));
  const delim = detectDelimiter(lines.slice(0, 20));
  const split = (l: string): string[] => (delim === ' ' ? l.trim().split(/\s+/) : l.split(delim)).map((c) => c.trim());

  // cabeçalho: primeira linha sem data reconhecível mas com nomes de colunas
  const first = split(lines[0]);
  const named = first.map(colOf);
  const isHeader = named.filter((c) => c === 'open' || c === 'high' || c === 'low' || c === 'close').length >= 3;
  let cols: Col[];
  let start = 0;
  if (isHeader) {
    cols = named;
    start = 1;
    // "<DATE> <TIME>" separados por espaço no cabeçalho do MT5, com a data e a hora na mesma coluna de dados não existe; confirma pelo número de colunas
    const sample = split(lines[1] ?? '');
    if (sample.length < cols.length) cols = cols.slice(0, sample.length);
    // só há uma coluna "time": é a data e hora juntas
    if (!cols.includes('date') && !cols.includes('datetime') && cols.includes('time')) cols[cols.indexOf('time')] = 'datetime';
    if (!cols.includes('date') && !cols.includes('datetime')) return emptyResult(tr('Não encontrei a coluna da data no cabeçalho.'));
  } else {
    // sem cabeçalho: [data, hora?, O, H, L, C, volume?]
    const sample = split(lines[0]);
    const hasTimeCol = !/\d[T\s]\d{1,2}:\d{2}/.test(sample[0]) && /^\d{1,2}:\d{2}/.test(sample[1] ?? '');
    cols = hasTimeCol ? ['date', 'time', 'open', 'high', 'low', 'close', 'volume'] : ['datetime', 'open', 'high', 'low', 'close', 'volume'];
    cols = cols.slice(0, sample.length);
  }
  const ix = (c: Col) => cols.indexOf(c);
  const iD = ix('date') >= 0 ? ix('date') : ix('datetime');
  const iT = ix('date') >= 0 ? ix('time') : -1;
  const iO = ix('open');
  const iH = ix('high');
  const iL = ix('low');
  const iC = ix('close');
  const iV = ix('volume');
  if (iD < 0 || iO < 0 || iH < 0 || iL < 0 || iC < 0) return emptyResult(tr('Faltam colunas: preciso de data, abertura, máximo, mínimo e fecho.'));

  const offset = Math.round(opts.utcOffsetHours * 3600);
  const times: number[] = [];
  const raw: Bar[] = [];
  let skipped = 0;
  let rows = 0;
  const prices: number[] = [];
  let anyVol = false;
  for (let i = start; i < lines.length; i++) {
    const c = split(lines[i]);
    rows++;
    const stamp = parseStamp(c[iD] ?? '', iT >= 0 ? c[iT] : undefined);
    const o = num(c[iO]);
    const h = num(c[iH]);
    const l = num(c[iL]);
    const cl = num(c[iC]);
    if (!Number.isFinite(stamp) || !(o > 0) || !(h > 0) || !(l > 0) || !(cl > 0)) {
      skipped++;
      continue;
    }
    const bar: Bar = { time: stamp - offset, open: o, high: h, low: l, close: cl };
    if (iV >= 0) {
      const v = num(c[iV]);
      if (Number.isFinite(v) && v >= 0) {
        bar.volume = v;
        if (v > 0) anyVol = true;
      }
    }
    raw.push(bar);
    times.push(bar.time);
    if (prices.length < 3000) prices.push(o, cl);
    if (raw.length > MAX_BARS) return emptyResult(tr('Ficheiro demasiado grande (mais de {0} velas). Importe um período mais curto.', MAX_BARS.toLocaleString('pt-PT')));
  }
  if (raw.length < 2) return emptyResult(tr('Não consegui ler velas deste ficheiro. Confirme o formato (data, hora, abertura, máximo, mínimo, fecho).'));

  // ordena (há ficheiros do mais recente para o mais antigo) e junta velas com a mesma hora
  let sorted = true;
  for (let i = 1; i < raw.length; i++)
    if (raw[i].time < raw[i - 1].time) {
      sorted = false;
      break;
    }
  if (!sorted) raw.sort((a, b) => a.time - b.time);
  const bars: Bar[] = [];
  let duplicates = 0;
  let fixed = 0;
  for (const b of raw) {
    const last = bars[bars.length - 1];
    if (last && last.time === b.time) {
      duplicates++;
      continue;
    }
    const hi = Math.max(b.high, b.open, b.close);
    const lo = Math.min(b.low, b.open, b.close);
    if (hi !== b.high || lo !== b.low) {
      fixed++;
      b.high = hi;
      b.low = lo;
    }
    if (!anyVol) delete b.volume;
    bars.push(b);
  }

  const tf = opts.tf ?? inferTf(bars.map((b) => b.time));
  const warnings: string[] = [];
  if (!tf) warnings.push(tr('Não consegui deduzir o intervalo das velas: escolha-o na lista.'));
  if (skipped) warnings.push(tr('{0} linhas ignoradas (não se percebiam).', skipped));
  if (duplicates) warnings.push(tr('{0} velas repetidas foram juntadas.', duplicates));
  if (fixed) warnings.push(tr('{0} velas tinham máximo/mínimo incoerentes e foram corrigidas.', fixed));
  return { bars, tf, precision: inferPrecision(prices, 2), hasVolume: anyVol, rows, skipped, duplicates, fixed, warnings };
}

/**
 * Junta vários ficheiros lidos num só (ex.: um por ano). Ficheiros que não se leem são ignorados com aviso;
 * se o intervalo das velas for diferente entre ficheiros, não se junta (misturaria M1 com M5).
 * Nas horas repetidas ganha o ficheiro que vem depois.
 */
export function combineParsed(parts: { name: string; res: CsvParseResult }[]): CsvParseResult {
  const ok = parts.filter((p) => !p.res.error);
  if (!ok.length) return parts[0]?.res ?? emptyResult(tr('Sem ficheiros.'));
  if (ok.length === 1 && parts.length === 1) return ok[0].res;
  const warnings: string[] = [];
  for (const p of parts) if (p.res.error) warnings.push(tr('{0}: {1}', p.name, p.res.error));
  for (const p of ok) for (const w of p.res.warnings) warnings.push(parts.length > 1 ? tr('{0}: {1}', p.name, w) : w);
  const tfs = new Set(ok.map((p) => p.res.tf).filter((t): t is string => !!t));
  const tf = ok.find((p) => p.res.tf)?.res.tf ?? null;
  if (tfs.size > 1) {
    return { ...emptyResult(tr('Os ficheiros têm intervalos diferentes ({0}). Importe só ficheiros do mesmo intervalo.', [...tfs].join(', '))), warnings };
  }
  const map = new Map<number, Bar>();
  for (const p of ok) for (const b of p.res.bars) map.set(b.time, b);
  const bars = [...map.values()].sort((a, b) => a.time - b.time);
  const total = ok.reduce((n, p) => n + p.res.bars.length, 0);
  const overlap = total - bars.length;
  if (overlap > 0) warnings.push(tr('{0} velas apareciam em mais de um ficheiro e foram juntadas.', overlap));
  return {
    bars,
    tf,
    precision: Math.max(...ok.map((p) => p.res.precision)),
    hasVolume: ok.some((p) => p.res.hasVolume),
    rows: ok.reduce((n, p) => n + p.res.rows, 0),
    skipped: ok.reduce((n, p) => n + p.res.skipped, 0),
    duplicates: ok.reduce((n, p) => n + p.res.duplicates, 0),
    fixed: ok.reduce((n, p) => n + p.res.fixed, 0),
    warnings,
  };
}
