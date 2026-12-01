'use client';
import { useEffect } from 'react';
import { useWorkspace } from '@/store/workspace';
import { useSettings } from '@/store/settings';
import { useDrawings } from '@/store/drawings';
import { useTrading } from '@/store/trading';
import { useReplay } from '@/replay/engine';
import { getChart } from '@/chart/registry';
import { toolDef } from '@/chart/drawings/tools';
import { positionOutcome } from '@/chart/drawings/positionOutcome';
import type { Drawing } from '@/chart/drawings/types';
import { lowerBound, upperBound } from '@/core/bars';
import { nowSec } from '@/core/feed/provider';
import { parseTf, tfSeconds } from '@/core/timeframes';
import { resolveSymbol } from '@/core/symbols';
import { matchLast, modelUsable, shouldRelearn, signalRules } from '@/core/lab/live';
import { describeRule } from '@/core/lab/describe';
import { labCost, learnMarket } from '@/core/lab/run';
import { getLab, labKey, putLab, useLab } from '@/store/lab';
import { toast } from '@/components/ui/Toast';
import { tr } from '@/i18n';

/**
 * Vigia do laboratório (sem ecrã): a cada vela nova do gráfico ativo vê se alguma regra confirmada se cumpre e desenha
 * a caixa de posição (o selo do Backtest mede-a). Uma operação de cada vez, como o sistema foi avaliado.
 * No replay usa só o modelo aprendido até ao cursor e, se for preciso, reaprende sozinho em segundo plano.
 */

export const LAB_TAG = 'lab';
/** Largura da caixa: o mesmo horizonte com que o sistema avaliou as operações. */
const BOX_BARS = 100;

const processed = new Map<string, number>();
/** Cursor em que a aprendizagem automática falhou (para não insistir a cada segundo). */
const failedAt = new Map<string, number>();

async function autoLearn(symbolId: string, tf: string, cursor: number, tfSec: number) {
  const key = labKey(symbolId, tf, true);
  const st = useLab.getState();
  if (st.running) return;
  const model = getLab(key);
  const today = getLab(labKey(symbolId, tf, false));
  // só aprende sozinho em mercados onde já usou o laboratório
  if (!model && !today) return;
  if (model && !shouldRelearn(model, cursor, tfSec)) return;
  const fail = failedAt.get(key);
  if (fail !== undefined && (cursor - fail) / tfSec < 1000) return;
  const sym = resolveSymbol(symbolId);
  const set = useSettings.getState();
  useLab.setState({ running: key, auto: tr('A aprender até à vela atual do replay…') });
  try {
    const r = await learnMarket(sym, tf, model?.maxBars ?? today?.maxBars ?? 100_000, labCost(sym, set.costMode, set.costOverride), cursor);
    if (r.ok) {
      putLab(key, r.res);
      failedAt.delete(key);
      useLab.setState({ auto: tr('Modelo do replay aprendido até {0}.', new Date(r.res.to * 1000).toISOString().slice(0, 16).replace('T', ' ')) });
    } else {
      failedAt.set(key, cursor);
      useLab.setState({ auto: r.error });
    }
  } catch {
    failedAt.set(key, cursor);
    useLab.setState({ auto: tr('Falha ao aprender.') });
  } finally {
    useLab.setState({ running: null });
  }
}

/** Há uma caixa do laboratório ainda por resolver (à espera de entrar ou aberta)? */
function labBoxOpen(list: readonly Drawing[], bars: readonly { time: number; high: number; low: number; close: number }[]): boolean {
  for (const d of list) {
    if (!d.data?.tags?.includes(LAB_TAG) || d.points.length < 2) continue;
    const t0 = d.points[0].time;
    const t1 = d.points[1].time;
    const o = positionOutcome(bars.slice(lowerBound(bars, t0), upperBound(bars, t1)), d.type === 'long', d.points[0].price, d.data.stop, d.data.target);
    if ((o.status === 'open' || o.status === 'pending') && (bars.length === 0 || bars[bars.length - 1].time < t1)) return true;
  }
  return false;
}

function tick() {
  const set = useSettings.getState();
  if (!set.labSignals && !set.labAutoLearn) return;
  const ws = useWorkspace.getState();
  const cfg = ws.charts[ws.active];
  if (!cfg) return;
  const ctrl = getChart(cfg.id);
  if (!ctrl?.symbol || ctrl.symbol.id !== cfg.symbolId || ctrl.tf !== cfg.tf || ctrl.bars.length < 200) return;
  const rs = useReplay.getState();
  const inReplay = rs.active && !rs.selecting && rs.cursor !== null;
  const cursor = inReplay ? (rs.cursor as number) : null;
  const tfSec = tfSeconds(parseTf(cfg.tf));
  if (inReplay && set.labAutoLearn) void autoLearn(cfg.symbolId, cfg.tf, cursor as number, tfSec);
  if (!set.labSignals) return;

  const model = getLab(labKey(cfg.symbolId, cfg.tf, inReplay));
  if (!model || !modelUsable(model, cursor)) return;
  // só velas fechadas
  const bars = ctrl.bars;
  const limit = cursor ?? nowSec();
  const closed = bars[bars.length - 1].time + tfSec > limit ? bars.slice(0, -1) : bars;
  if (!closed.length) return;
  const T = closed[closed.length - 1].time;
  const pk = `${cfg.id}|${cfg.symbolId}|${cfg.tf}|${inReplay}`;
  if (processed.get(pk) === T) return;
  processed.set(pk, T);
  if (T < model.to) return; // vela anterior à aprendizagem: já não é sinal novo
  const sigs = matchLast(closed, tfSec, signalRules(model));
  if (!sigs.length) return;
  const list = useDrawings.getState().bySymbol[cfg.symbolId] ?? [];
  const id = `lab_${cfg.tf}_${T}`;
  if (list.some((d) => d.id === id) || labBoxOpen(list, bars)) return;
  const s = sigs[0];
  const type = s.rule.long ? 'long' : 'short';
  const def = toolDef(type);
  if (!def) return;
  const d: Drawing = {
    id,
    type,
    points: [
      { time: T + tfSec, price: s.entry },
      { time: T + tfSec * BOX_BARS, price: s.entry },
    ],
    style: { ...def.style },
    data: { stop: s.stopPrice, target: s.target, riskPct: 1, account: useTrading.getState()[inReplay ? 'replay' : 'live'].balance, tags: [LAB_TAG], note: tr('Laboratório: {0}', describeRule(s.rule).when).slice(0, 200) },
    createdAt: Date.now(),
  };
  useDrawings.getState().add(cfg.symbolId, d);
  if (!inReplay) toast(tr('Sinal do laboratório: {0} {1} (alvo 1:{2})', s.rule.long ? tr('Compra') : tr('Venda'), ctrl.symbol.name, String(s.rule.rr).replace('.', ',')), { kind: 'info', duration: 6000 });
}

export function LabSignals() {
  useEffect(() => {
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return null;
}
