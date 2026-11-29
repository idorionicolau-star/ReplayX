import type { BtTrade } from './backtest';

/**
 * Simulador de avaliação de prop firm sobre os trades das caixas: cada trade ganha ou perde `riskPct`% da conta × o seu R
 * líquido de custos. Regras em % da conta inicial: meta de lucro, perda diária máxima (por dia UTC, sobre o saldo do início
 * do dia) e perda máxima total (estática, desde o saldo inicial). Só conta trades fechados (não vê o que acontece dentro
 * de cada trade) e acaba na primeira regra violada ou ao atingir a meta.
 */
export interface PropRules {
  riskPct: number;
  targetPct: number;
  dailyPct: number;
  maxPct: number;
}

export interface PropPreset extends Omit<PropRules, 'riskPct'> {
  id: string;
  label: string;
}

/**
 * Valores de referência de fontes de terceiros sobre o Alpha Capital (podem estar desatualizados; as fases, a meta de cada
 * fase e a base da perda diária variam por plano e mudam com o tempo): confirma as regras do teu plano no site oficial.
 */
export const PROP_PRESETS: PropPreset[] = [
  { id: 'alpha-pro-10', label: 'Alpha Pro 10% (ref.)', targetPct: 10, dailyPct: 5, maxPct: 10 },
  { id: 'alpha-pro-8', label: 'Alpha Pro 8% (ref.)', targetPct: 8, dailyPct: 4, maxPct: 8 },
  { id: 'alpha-pro-6', label: 'Alpha Pro 6% (ref.)', targetPct: 6, dailyPct: 3, maxPct: 6 },
  { id: 'alpha-swing', label: 'Alpha Swing (ref.)', targetPct: 10, dailyPct: 5, maxPct: 10 },
];

export const DEFAULT_PROP: PropRules & { preset: string } = { preset: 'alpha-pro-10', riskPct: 0.5, targetPct: 10, dailyPct: 5, maxPct: 10 };

export type PropStatus = 'passed' | 'failed' | 'running';

export interface PropRun {
  status: PropStatus;
  /** Regra violada, se falhou. */
  reason: 'daily' | 'max' | null;
  /** Trades e dias (UTC) usados até ao fim da simulação. */
  trades: number;
  days: number;
  /** Resultado final em % da conta, pior dia e maior queda desde o pico, em %. */
  finalPct: number;
  worstDayPct: number;
  maxDdPct: number;
}

/** Trades agrupados por dia UTC (de fecho), cada dia com os seus R líquidos por ordem. */
export function groupByDay(trades: readonly BtTrade[]): number[][] {
  const sorted = [...trades].sort((a, b) => a.endTime - b.endTime);
  const days: number[][] = [];
  let key = -1;
  for (const t of sorted) {
    const k = Math.floor(t.endTime / 86400);
    if (k !== key) {
      days.push([]);
      key = k;
    }
    days[days.length - 1].push(t.r - t.costR);
  }
  return days;
}

/** Corre a avaliação com os dias dados (cada dia: R líquidos dos trades). */
export function runProp(days: readonly (readonly number[])[], rules: PropRules): PropRun {
  let bal = 0; // em % da conta inicial
  let peak = 0;
  let maxDd = 0;
  let worstDay = 0;
  let trades = 0;
  let usedDays = 0;
  for (const day of days) {
    const start = bal;
    usedDays++;
    for (const r of day) {
      bal += r * rules.riskPct;
      trades++;
      peak = Math.max(peak, bal);
      maxDd = Math.max(maxDd, peak - bal);
      worstDay = Math.min(worstDay, bal - start);
      const fin = (status: PropStatus, reason: PropRun['reason']): PropRun => ({ status, reason, trades, days: usedDays, finalPct: bal, worstDayPct: worstDay, maxDdPct: maxDd });
      if (rules.dailyPct > 0 && start - bal >= rules.dailyPct) return fin('failed', 'daily');
      if (rules.maxPct > 0 && -bal >= rules.maxPct) return fin('failed', 'max');
      if (rules.targetPct > 0 && bal >= rules.targetPct) return fin('passed', null);
    }
  }
  return { status: 'running', reason: null, trades, days: usedDays, finalPct: bal, worstDayPct: worstDay, maxDdPct: maxDd };
}

/** Gerador pseudo-aleatório com semente (para a simulação dar sempre o mesmo resultado com os mesmos trades). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PropOdds {
  sims: number;
  pass: number;
  failDaily: number;
  failMax: number;
  /** Sem meta nem violação dentro do prazo da simulação. */
  timeout: number;
  /** Dias (de negociação) mediana para passar, entre as que passaram. */
  medianDays: number | null;
}

export const MIN_PROP_TRADES = 10;
export const MIN_PROP_DAYS = 3;
const MAX_SIM_DAYS = 250;

/**
 * E se os teus dias se repetissem noutra ordem? Mistura os teus dias (com repetição) e corre a avaliação muitas vezes:
 * diz que fração passa, falha por perda diária, falha por perda máxima ou não chega à meta. Não prevê o futuro: assume que
 * os trades passados se parecem com os próximos, e com poucos trades é só um palpite. Devolve null se há poucos dados.
 */
export function propOdds(trades: readonly BtTrade[], rules: PropRules, sims = 1000, seed = 12345): PropOdds | null {
  const days = groupByDay(trades);
  if (trades.length < MIN_PROP_TRADES || days.length < MIN_PROP_DAYS) return null;
  const rnd = mulberry32(seed);
  let pass = 0;
  let failDaily = 0;
  let failMax = 0;
  let timeout = 0;
  const passDays: number[] = [];
  for (let s = 0; s < sims; s++) {
    const seq: number[][] = [];
    for (let i = 0; i < MAX_SIM_DAYS; i++) seq.push(days[Math.floor(rnd() * days.length)] as number[]);
    const run = runProp(seq, rules);
    if (run.status === 'passed') {
      pass++;
      passDays.push(run.days);
    } else if (run.reason === 'daily') failDaily++;
    else if (run.reason === 'max') failMax++;
    else timeout++;
  }
  passDays.sort((a, b) => a - b);
  return { sims, pass: pass / sims, failDaily: failDaily / sims, failMax: failMax / sims, timeout: timeout / sims, medianDays: passDays.length ? passDays[Math.floor(passDays.length / 2)] : null };
}
