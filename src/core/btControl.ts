import type { BtTrade } from './backtest';

const DAY = 86400;
const dayKey = (t: number) => Math.floor(t / DAY);
const netR = (t: BtTrade) => t.r - t.costR;

// ---------------------------------------------------------------------------------------------- alerta de pausa

export interface PauseRules {
  /** Pára depois de tantas perdas seguidas (0 = desligado). */
  losses: number;
  /** Pára quando o dia (UTC) chega a −X R (0 = desligado). */
  dayLossR: number;
}

export interface PauseState {
  active: boolean;
  /** Perdas seguidas no fim e R do dia (líquido) até à vela atual. */
  streak: number;
  dayR: number;
  byStreak: boolean;
  byDay: boolean;
  /** Muda quando entra um trade novo: serve para avisar uma vez por situação. */
  key: string;
}

/** O que dizer a quem está a operar: pára se as perdas seguidas ou a perda do dia passaram o limite que definiste. */
export function pauseCheck(trades: readonly BtTrade[], nowSec: number, rules: PauseRules): PauseState {
  const sorted = [...trades].sort((a, b) => a.endTime - b.endTime);
  let streak = 0;
  for (let i = sorted.length - 1; i >= 0 && !sorted[i].win; i--) streak++;
  const today = dayKey(nowSec);
  const dayR = sorted.filter((t) => dayKey(t.endTime) === today).reduce((a, t) => a + netR(t), 0);
  const byStreak = rules.losses > 0 && streak >= rules.losses;
  const byDay = rules.dayLossR > 0 && dayR <= -rules.dayLossR;
  const last = sorted[sorted.length - 1];
  return { active: byStreak || byDay, streak, dayR, byStreak, byDay, key: `${sorted.length}:${last?.id ?? ''}:${byStreak ? 's' : ''}${byDay ? 'd' : ''}` };
}

// ---------------------------------------------------------------------------------------------- checklist e etiquetas

export interface ChecklistItem {
  id: string;
  /** Texto (em português por omissão; passa por tr() ao mostrar). */
  label: string;
}

export const DEFAULT_CHECKLIST: ChecklistItem[] = [
  { id: 'struct', label: 'Estrutura clara' },
  { id: 'fifty', label: 'Entrada nos 50%' },
  { id: 'trend', label: 'A favor da tendência' },
  { id: 'session', label: 'Sessão certa' },
  { id: 'stop', label: 'Stop na estrutura' },
];

export const DEFAULT_TAGS: string[] = ['Tendência', 'Lateral', 'Notícias', 'Sessão forte', 'Contra a tendência'];

export interface ItemRow {
  id: string;
  label: string;
  /** Trades com o item marcado e sem ele: quantos e R médio líquido de cada grupo. */
  withN: number;
  withAvg: number | null;
  withoutN: number;
  withoutAvg: number | null;
}

export interface RuleJournal {
  total: number;
  /** Trades com pelo menos um item marcado (os outros nem foram preenchidos). */
  filled: number;
  /** Trades com a checklist completa marcada. */
  complete: number;
  /** R médio líquido de quem cumpriu tudo e de quem não. */
  completeAvg: number | null;
  incompleteAvg: number | null;
  items: ItemRow[];
}

const avg = (v: BtTrade[]): number | null => (v.length ? v.reduce((a, t) => a + netR(t), 0) / v.length : null);

/** A checklist cumprida vale a pena? Resultado de quem marcou cada item contra quem não marcou. */
export function ruleJournal(trades: readonly BtTrade[], items: readonly ChecklistItem[]): RuleJournal {
  const ids = items.map((i) => i.id);
  const filled = trades.filter((t) => t.checks.some((c) => ids.includes(c)));
  const complete = ids.length ? filled.filter((t) => ids.every((id) => t.checks.includes(id))) : [];
  const incomplete = filled.filter((t) => !complete.includes(t));
  return {
    total: trades.length,
    filled: filled.length,
    complete: complete.length,
    completeAvg: avg(complete),
    incompleteAvg: avg(incomplete),
    items: items.map((it) => {
      const w = filled.filter((t) => t.checks.includes(it.id));
      const wo = filled.filter((t) => !t.checks.includes(it.id));
      return { id: it.id, label: it.label, withN: w.length, withAvg: avg(w), withoutN: wo.length, withoutAvg: avg(wo) };
    }),
  };
}

export interface TagRow {
  tag: string;
  n: number;
  wins: number;
  hitRate: number | null;
  avgR: number | null;
}

/** Resultado por etiqueta de contexto (lateral, tendência, notícias…). Um trade conta em todas as etiquetas que tem. */
export function tagJournal(trades: readonly BtTrade[]): TagRow[] {
  const all = new Set<string>();
  for (const t of trades) for (const g of t.tags) all.add(g);
  return [...all]
    .map((tag) => {
      const mine = trades.filter((t) => t.tags.includes(tag));
      const wins = mine.filter((t) => t.win).length;
      return { tag, n: mine.length, wins, hitRate: mine.length ? wins / mine.length : null, avgR: avg(mine) };
    })
    .sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag));
}
