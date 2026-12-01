/// <reference lib="webworker" />
import { runLab, type LabOptions } from './discover';
import type { Bar } from '../types';

/** Web Worker do laboratório: aprende sem bloquear o gráfico. */
const ctx = self as unknown as DedicatedWorkerGlobalScope;

export interface LabRequest {
  id: number;
  /** Velas em sequência: tempo, abertura, máximo, mínimo, fecho. */
  data: Float64Array;
  tfSec: number;
  /** Custo por operação (ida e volta): em preço fixo ou em fração do preço. */
  cost: { kind: 'price' | 'frac'; value: number };
  opts?: Partial<LabOptions>;
}

ctx.onmessage = (ev: MessageEvent<LabRequest>) => {
  const { id, data, tfSec, cost, opts } = ev.data;
  try {
    const bars: Bar[] = [];
    for (let i = 0; i + 4 < data.length; i += 5) bars.push({ time: data[i], open: data[i + 1], high: data[i + 2], low: data[i + 3], close: data[i + 4] });
    const costFn = cost.kind === 'frac' ? (e: number) => e * cost.value : () => cost.value;
    let last = 0;
    const res = runLab(bars, tfSec, costFn, opts, (phase, done, total) => {
      const now = Date.now();
      if (now - last > 120 || done === total) {
        last = now;
        ctx.postMessage({ id, type: 'progress', phase, done, total });
      }
    });
    ctx.postMessage({ id, type: 'result', data: res });
  } catch (e) {
    ctx.postMessage({ id, type: 'error', message: (e as Error)?.message ?? String(e) });
  }
};
