import type { Bar, SymbolInfo } from '../types';
import { runLab, type LabOptions, type LabResult, type Progress } from './discover';
import type { LabRequest } from './worker';
import { dataFeed } from '../feed/datafeed';
import { nowSec } from '../feed/provider';
import { tfSeconds, parseTf } from '../timeframes';

/**
 * Cliente do laboratório: junta o histórico do mercado ativo e manda-o aprender num Web Worker
 * (no thread principal só se o navegador não tiver workers).
 */

export type LabPhase = Parameters<Progress>[0] | 'loading';
export type LabProgress = (phase: LabPhase, done: number, total: number) => void;

/** Todas as velas fechadas disponíveis (até `max`, as mais recentes), do mais antigo para o mais recente. */
export async function loadAllBars(sym: SymbolInfo, tf: string, max: number, onProgress?: (n: number) => void, signal?: AbortSignal, until?: number): Promise<Bar[]> {
  const feed = dataFeed();
  const sec = tfSeconds(parseTf(tf));
  // no replay só até ao cursor: o sistema não vê o que ainda não aconteceu
  const limit = until ?? nowSec();
  let to = until !== undefined ? until : nowSec() + sec;
  let all: Bar[] = [];
  for (let guard = 0; guard < 400 && all.length < max; guard++) {
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    const res = await feed.history(sym, tf, to, Math.min(5000, max - all.length));
    const older = res.bars.filter((b) => b.time < to);
    if (!older.length) break;
    all = older.concat(all);
    to = older[0].time;
    onProgress?.(all.length);
    if (res.startReached) break;
  }
  // a vela ainda a formar-se não conta (ainda não fechou)
  while (all.length && all[all.length - 1].time + sec > limit) all.pop();
  return all.slice(-max);
}

let worker: Worker | null = null;
let failed = false;
let seq = 1;

function spawn(): Worker | null {
  if (failed || typeof window === 'undefined' || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    return worker;
  } catch {
    failed = true;
    return null;
  }
}

/** Para a aprendizagem em curso (o worker é deitado fora e recriado na próxima vez). */
export function cancelLab() {
  worker?.terminate();
  worker = null;
}

export function learn(bars: readonly Bar[], tfSec: number, cost: LabRequest['cost'], opts: Partial<LabOptions> | undefined, onProgress?: LabProgress): Promise<LabResult> {
  const w = spawn();
  if (!w) {
    const fn = cost.kind === 'frac' ? (e: number) => e * cost.value : () => cost.value;
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        try {
          resolve(runLab(bars, tfSec, fn, opts, onProgress));
        } catch (e) {
          reject(e as Error);
        }
      }, 20),
    );
  }
  const id = seq++;
  const data = new Float64Array(bars.length * 5);
  bars.forEach((b, i) => data.set([b.time, b.open, b.high, b.low, b.close], i * 5));
  return new Promise((resolve, reject) => {
    const onMsg = (ev: MessageEvent) => {
      const m = ev.data as { id: number; type: string; data?: LabResult; message?: string; phase?: LabPhase; done?: number; total?: number };
      if (m.id !== id) return;
      if (m.type === 'progress') {
        onProgress?.(m.phase ?? 'learn', m.done ?? 0, m.total ?? 0);
        return;
      }
      w.removeEventListener('message', onMsg);
      if (m.type === 'result' && m.data) resolve(m.data);
      else reject(new Error(m.message ?? 'erro'));
    };
    w.addEventListener('message', onMsg);
    w.onerror = (e) => {
      w.removeEventListener('message', onMsg);
      failed = true;
      worker = null;
      reject(new Error(e.message || 'worker'));
    };
    const req: LabRequest = { id, data, tfSec, cost, opts };
    w.postMessage(req, [data.buffer]);
  });
}

/** Guarda o último resultado de cada mercado/timeframe (para reabrir sem reaprender). */
const KEY = 'rx-lab:';
export function saveLab(symbolId: string, tf: string, res: LabResult & { learnedAt: number; costLabel: string }) {
  try {
    localStorage.setItem(`${KEY}${symbolId}|${tf}`, JSON.stringify(res));
  } catch {
    /* sem espaço: fica só na memória */
  }
}
export function loadLab(symbolId: string, tf: string): (LabResult & { learnedAt: number; costLabel: string }) | null {
  try {
    const raw = localStorage.getItem(`${KEY}${symbolId}|${tf}`);
    return raw ? (JSON.parse(raw) as LabResult & { learnedAt: number; costLabel: string }) : null;
  } catch {
    return null;
  }
}
