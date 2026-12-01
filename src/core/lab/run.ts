import type { SymbolInfo } from '../types';
import { costInPrice, COST_UNIT_LABEL, resolveCost } from '../costs';
import { parseTf, tfSeconds } from '../timeframes';
import { learn, loadAllBars, type LabProgress } from './client';
import type { SavedLab } from './client';
import type { LabRequest } from './worker';
import { tr } from '@/i18n';

/** O custo por operação do símbolo (o do selo do Backtest), no formato do worker e em texto. */
export function labCost(sym: SymbolInfo, mode: 'none' | 'ref', override: Readonly<Record<string, number>>): { cost: LabRequest['cost']; label: string; none: boolean } {
  const { cost } = resolveCost(sym, mode, override);
  if (!cost) return { cost: { kind: 'price', value: 0 }, label: tr('sem custo'), none: true };
  return {
    cost: cost.unit === 'pct' ? { kind: 'frac', value: cost.value / 100 } : { kind: 'price', value: costInPrice(cost, sym, 1) },
    label: `${String(cost.value).replace('.', ',')} ${COST_UNIT_LABEL[cost.unit]}`,
    none: false,
  };
}

export const MIN_LAB_BARS = 3000;

/** Lê o histórico (até `until`, no replay) e aprende. Devolve o modelo ou uma mensagem de erro para mostrar. */
export async function learnMarket(
  sym: SymbolInfo,
  tf: string,
  max: number,
  cost: ReturnType<typeof labCost>,
  until?: number,
  onProgress?: LabProgress,
): Promise<{ ok: true; res: SavedLab } | { ok: false; error: string }> {
  onProgress?.('loading', 0, max);
  const bars = await loadAllBars(sym, tf, max, (n) => onProgress?.('loading', n, max), undefined, until);
  if (bars.length < MIN_LAB_BARS) {
    return { ok: false, error: tr('Só há {0} velas deste mercado neste timeframe. Preciso de pelo menos 3 000: importe mais histórico (M1 do MT5) ou use um timeframe menor.', bars.length) };
  }
  const out = await learn(bars, tfSeconds(parseTf(tf)), cost.cost, undefined, onProgress);
  return { ok: true, res: { ...out, learnedAt: Date.now(), costLabel: cost.label, maxBars: max, replay: until !== undefined } };
}
