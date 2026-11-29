import type { SymbolInfo } from './types';
import { pipSize } from './symbols';

/**
 * Custo de uma operação completa (entrada + saída): spread e comissão de ida e volta.
 * A unidade depende do ativo: forex em pips, cripto e ações em % do preço, e o resto (ouro, índices, sintéticos…)
 * em pontos de preço. Os valores de referência vêm de contas "raw" típicas e NÃO são os da tua corretora ou firma:
 * confirma o spread e a comissão na especificação do símbolo na tua plataforma e põe o teu valor.
 */
export type CostUnit = 'pips' | 'price' | 'pct';

export interface Cost {
  value: number;
  unit: CostUnit;
}

export function costUnit(sym: SymbolInfo | null | undefined): CostUnit {
  if (!sym) return 'price';
  if (sym.assetClass === 'forex') return 'pips';
  if (sym.assetClass === 'crypto' || sym.assetClass === 'stocks') return 'pct';
  return 'price';
}

/**
 * Referência (ida e volta, spread + comissão) de contas raw típicas.
 * Fontes: spreads médios raw do EURUSD (0,1), GBPUSD (0,2), USDJPY (~0,14–0,44) e GBPJPY (0,82) em páginas de corretoras;
 * comissão de ~7 USD por lote ida e volta (6 USD em forex e 7 USD no ouro no cTrader), que em EURUSD equivale a 0,7 pips;
 * US500 0,6 e Nasdaq 2,2 pontos (revisão antiga); cripto: comissão spot de 0,1% por lado. O Alpha Capital oferece planos
 * com spread bruto + comissão e planos sem comissão (spread maior): põe o valor do teu plano.
 */
const REF: Record<string, Cost> = {
  EURUSD: { value: 0.8, unit: 'pips' }, // 0,1 de spread + 0,7 de comissão
  GBPUSD: { value: 0.9, unit: 'pips' }, // 0,2 + 0,7
  USDJPY: { value: 1.3, unit: 'pips' }, // ~0,3 + ~1,0 (o pip do JPY vale menos em USD)
  GBPJPY: { value: 1.8, unit: 'pips' }, // 0,82 + ~1,0
  XAUUSD: { value: 0.15, unit: 'price' }, // 0,08 de spread + 0,07 de comissão (7 USD por lote de 100 oz)
  US500: { value: 0.6, unit: 'price' },
  USTECH100: { value: 2.2, unit: 'price' },
  NAS100: { value: 2.2, unit: 'price' },
};

const key = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Custo de referência do símbolo, ou null se não há (sintéticos, outros pares…): mede na tua plataforma. */
export function refCost(sym: SymbolInfo | null | undefined): Cost | null {
  if (!sym) return null;
  const hit = REF[key(sym.name)];
  if (hit) return hit;
  if (sym.provider === 'binance') return { value: 0.2, unit: 'pct' };
  return null;
}

/** O custo a usar: o teu valor para este símbolo, se o puseste; senão a referência (se o modo for "ref"). */
export function resolveCost(sym: SymbolInfo | null | undefined, mode: 'none' | 'ref', override: Readonly<Record<string, number>>): { cost: Cost | null; custom: boolean } {
  if (!sym) return { cost: null, custom: false };
  const own = override[sym.id];
  if (typeof own === 'number' && Number.isFinite(own) && own >= 0) return { cost: { value: own, unit: costUnit(sym) }, custom: true };
  if (mode === 'none') return { cost: null, custom: false };
  return { cost: refCost(sym), custom: false };
}

/** O custo em unidades de preço, para uma entrada ao preço `entry`. */
export function costInPrice(cost: Cost | null, sym: SymbolInfo | null | undefined, entry: number): number {
  if (!cost || !sym || !(cost.value > 0)) return 0;
  if (cost.unit === 'pips') return cost.value * pipSize(sym);
  if (cost.unit === 'pct') return (entry * cost.value) / 100;
  return cost.value;
}

export const COST_UNIT_LABEL: Record<CostUnit, string> = { pips: 'pips', price: 'pts', pct: '%' };
