'use client';
import { useMemo, useState } from 'react';
import { Brain, Square } from 'lucide-react';
import { useWorkspace } from '@/store/workspace';
import { useSettings } from '@/store/settings';
import { useReplay } from '@/replay/engine';
import { resolveSymbol } from '@/core/symbols';
import { cancelLab, type LabPhase } from '@/core/lab/client';
import { labCost, learnMarket } from '@/core/lab/run';
import { modelUsable } from '@/core/lab/live';
import { getLab, labKey, putLab, useLab } from '@/store/lab';
import type { LabResult, RuleOut } from '@/core/lab/discover';
import { describeRule, STATUS_LABEL } from '@/core/lab/describe';
import { cn } from '@/components/ui/cn';
import { LabCompare } from './LabCompare';
import { tr } from '@/i18n';


const signed = (v: number, d = 2) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

function Curve({ curve }: { curve: number[] }) {
  if (curve.length < 2) return null;
  const W = 260;
  const H = 54;
  const min = Math.min(0, ...curve);
  const max = Math.max(0, ...curve);
  const span = max - min || 1;
  const x = (i: number) => (i / (curve.length - 1)) * W;
  const y = (v: number) => H - ((v - min) / span) * (H - 4) - 2;
  const up = curve[curve.length - 1] >= 0;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-14 w-full" role="img" aria-label={tr('Curva fora da amostra')}>
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".25" strokeDasharray="3 3" />
      <polyline points={curve.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke={up ? '#089981' : '#f23645'} strokeWidth="1.5" />
    </svg>
  );
}

function verdict(r: LabResult): { tone: 'up' | 'warn' | 'down'; text: string } {
  const conf = r.rules.filter((x) => x.status === 'confirmed').length;
  if (r.system.n < 30) return { tone: 'warn', text: tr('Poucas operações para concluir alguma coisa. Use mais histórico (importe o M1 do MT5) ou um timeframe menor.') };
  if (conf > 0 && r.system.mean > 0 && r.system.p < 0.05) return { tone: 'up', text: tr('Encontrei vantagem neste mercado: {0} regras confirmadas em períodos que o sistema nunca tinha visto.', conf) };
  if (r.system.mean > 0) return { tone: 'warn', text: tr('Há sinais promissores, mas ainda sem prova: pode ser sorte. Não opere com dinheiro real só com isto.') };
  return { tone: 'down', text: tr('Neste mercado e timeframe não encontrei nada que funcione depois de custos. Não opere estas regras.') };
}

function RuleRow({ r }: { r: RuleOut }) {
  const d = describeRule(r);
  const tone = r.status === 'confirmed' ? 'text-up' : r.status === 'failing' ? 'text-down' : r.status === 'promising' ? 'text-warn' : 'text-muted';
  return (
    <li className="rounded-md border border-line p-2.5" data-testid="lab-rule">
      <div className={cn('mb-1 text-[11px] font-semibold', tone)}>
        {STATUS_LABEL()[r.status]}
        {r.current && <span className="ml-2 rounded bg-hover px-1.5 py-0.5 text-[10px] font-normal text-text">{tr('ativa agora')}</span>}
      </div>
      <div className="text-[12px] leading-snug">
        <span className="text-muted">{tr('Quando')}</span> {d.when}
      </div>
      <div className="mt-0.5 text-[12px] leading-snug">
        <span className="text-muted">{tr('Então')}</span> {d.action}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted tnum">
        <span>
          {tr('Fora da amostra')}: {r.oos.n} {tr('trades')} · {tr('acerto')} {pct(r.oos.wins, r.oos.n)} · <b className={r.oos.mean > 0 ? 'text-up' : 'text-down'}>{signed(r.oos.mean)}R</b> {tr('por trade')}
        </span>
        {r.train && (
          <span>
            {tr('No treino')}: {r.train.n} · {pct(r.train.wins, r.train.n)} · {signed(r.train.mean)}R
          </span>
        )}
      </div>
    </li>
  );
}

export function LabPanel() {
  const cfg = useWorkspace((s) => s.charts[s.active]);
  const costMode = useSettings((s) => s.costMode);
  const costOverride = useSettings((s) => s.costOverride);
  const labSignals = useSettings((s) => s.labSignals);
  const labAutoLearn = useSettings((s) => s.labAutoLearn);
  const setSettings = useSettings((s) => s.set);
  const replayOn = useReplay((s) => s.active && !s.selecting && s.cursor !== null);
  const cursor = useReplay((s) => s.cursor);
  const running = useLab((s) => s.running);
  const auto = useLab((s) => s.auto);
  useLab((s) => s.version); // volta a desenhar quando um modelo novo é guardado
  const sym = cfg ? resolveSymbol(cfg.symbolId) : null;
  const tf = cfg?.tf ?? '15m';
  const [max, setMax] = useState(100_000);
  const [busy, setBusy] = useState<{ phase: LabPhase; done: number; total: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [view, setView] = useState<'rules' | 'compare'>('rules');

  // no replay o modelo é outro: aprendeu só até ao cursor
  const key = cfg ? labKey(cfg.symbolId, tf, replayOn) : '';
  const res = key ? getLab(key) : null;
  const usable = modelUsable(res, replayOn ? cursor : null);

  const cost = useMemo(() => (sym ? labCost(sym, costMode, costOverride) : null), [sym, costMode, costOverride]);
  const costLabel = cost?.label ?? tr('sem custo');

  const run = async () => {
    if (!sym || !cfg || !cost || running) return;
    const k = key;
    setErr(null);
    useLab.setState({ running: k });
    try {
      const r = await learnMarket(sym, tf, max, cost, replayOn && cursor !== null ? cursor : undefined, (phase, done, total) => setBusy({ phase, done, total }));
      if (r.ok) putLab(k, r.res);
      else setErr(r.error);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setErr((e as Error).message || tr('Falha ao aprender.'));
    } finally {
      useLab.setState({ running: null });
      setBusy(null);
    }
  };

  const stop = () => {
    cancelLab();
    useLab.setState({ running: null });
    setBusy(null);
  };

  const phaseText = (b: NonNullable<typeof busy>) =>
    b.phase === 'loading'
      ? tr('A ler o histórico… {0} velas', b.done.toLocaleString('pt-PT'))
      : b.phase === 'features'
        ? tr('A medir o mercado vela a vela…')
        : b.phase === 'outcomes'
          ? tr('A calcular o que teria acontecido a cada operação…')
          : b.phase === 'learn'
            ? tr('A aprender e a confirmar: período {0} de {1}', b.done + 1, b.total)
            : tr('A escolher as regras de agora…');

  const v = res ? verdict(res) : null;
  const progress = busy ?? { phase: 'learn' as LabPhase, done: 0, total: 0 };
  const rules = res ? (showAll ? res.rules : res.rules.filter((r) => r.status !== 'failing').slice(0, 12)) : [];

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3 text-[13px] md:flex-row" data-testid="lab-panel">
      <div className="flex shrink-0 flex-col gap-3 md:w-[360px]">
        <div>
          <div className="flex items-center gap-2 text-[14px] font-semibold">
            <Brain size={16} />
            {tr('Laboratório')} · {sym?.name ?? '—'} {tf}
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">
            {tr('O sistema percorre o histórico deste mercado vela a vela, só com o que já tinha acontecido. Descobre regras num período e confirma-as no seguinte, que nunca viu. Só conta o que funciona fora de onde foi descoberto, depois de custos.')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <label className="flex items-center gap-1.5">
            <span className="text-muted">{tr('Velas')}</span>
            <select value={max} onChange={(e) => setMax(Number(e.target.value))} disabled={!!busy} className="h-7 rounded border border-line bg-transparent px-1.5" data-testid="lab-max">
              {[20_000, 50_000, 100_000, 150_000].map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString('pt-PT')}
                </option>
              ))}
            </select>
          </label>
          <span className="text-muted">
            {tr('Custo')}: {costLabel}
          </span>
        </div>
        {cost?.none && (
          <div className="text-[11px] text-warn" data-testid="lab-nocost">
            {tr('Sem custo definido: os resultados vão parecer melhores do que são. Ponha o custo (spread + comissão) no selo do Backtest deste símbolo.')}
          </div>
        )}
        {replayOn && <div className="text-[11px] text-warn">{tr('Replay ativo: aprende só até à vela atual do replay (não vê o que vem a seguir).')}</div>}
        <div className="flex flex-col gap-1 text-[12px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={labSignals} onChange={(e) => setSettings({ labSignals: e.target.checked })} data-testid="lab-signals-toggle" />
            {tr('Desenhar as caixas dos sinais no gráfico (só regras confirmadas)')}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={labAutoLearn} onChange={(e) => setSettings({ labAutoLearn: e.target.checked })} />
            {tr('No replay, reaprender sozinho à medida que avança')}
          </label>
        </div>
        {auto && replayOn && (
          <div className="text-[11px] text-muted" data-testid="lab-auto">
            {running && !busy ? '⏳ ' : ''}
            {auto}
          </div>
        )}
        {res && !usable && replayOn && <div className="text-[11px] text-warn">{tr('Este modelo aprendeu velas depois do cursor: não dá sinais aqui até reaprender até ao cursor.')}</div>}
        {busy || (running && running === key) ? (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <div className="h-1.5 flex-1 overflow-hidden rounded bg-hover">
                <div className="h-full bg-accent transition-all" style={{ width: `${progress.total ? Math.min(100, ((progress.done + (progress.phase === 'learn' ? 0.5 : 0)) / progress.total) * 100) : 10}%` }} />
              </div>
              <button type="button" onClick={stop} className="flex items-center gap-1 rounded border border-line px-2 py-1 text-[12px] hover:bg-hover">
                <Square size={12} />
                {tr('Parar')}
              </button>
            </div>
            <div className="text-[12px] text-muted" data-testid="lab-progress">
              {busy ? phaseText(busy) : (auto ?? tr('A aprender…'))}
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => void run()} disabled={!sym} className="h-9 rounded-md bg-accent px-4 text-[13px] font-semibold text-on-accent hover:bg-accent-hover" data-testid="lab-run">
            {res ? tr('Aprender outra vez') : tr('Aprender este mercado')}
          </button>
        )}
        {err && (
          <div className="rounded-md border border-line p-2 text-[12px] text-down" data-testid="lab-error">
            {err}
          </div>
        )}
        {res && v && (
          <div className="space-y-2" data-testid="lab-summary">
            <div className={cn('rounded-md border border-line p-2.5 text-[12px] font-medium leading-snug', v.tone === 'up' ? 'text-up' : v.tone === 'down' ? 'text-down' : 'text-warn')} data-testid="lab-verdict">
              {v.text}
            </div>
            <div className="rounded-md border border-line p-2.5">
              <div className="mb-1 text-[12px] font-semibold">{tr('Como o sistema teria operado')}</div>
              <div className="mb-1 text-[11px] text-muted">{tr('Só com o que sabia em cada momento, uma operação de cada vez, já com custos.')}</div>
              <div className="grid grid-cols-3 gap-y-1 text-[12px] tnum">
                <span className="text-muted">{tr('Trades')}</span>
                <span className="text-muted">{tr('Acerto')}</span>
                <span className="text-muted">{tr('R por trade')}</span>
                <b>{res.system.n}</b>
                <b>{pct(res.system.wins, res.system.n)}</b>
                <b className={res.system.mean > 0 ? 'text-up' : 'text-down'}>{signed(res.system.mean)}R</b>
                <span className="text-muted">{tr('R total')}</span>
                <span className="text-muted">{tr('Drawdown')}</span>
                <span className="text-muted">{tr('Perdas seguidas')}</span>
                <b className={res.system.total > 0 ? 'text-up' : 'text-down'}>{signed(res.system.total, 1)}R</b>
                <b>{res.system.maxDD.toFixed(1)}R</b>
                <b>{res.system.maxLosses}</b>
              </div>
              <Curve curve={res.system.curve} />
              {res.system.years.length > 0 && (
                <table className="mt-1 w-full text-[11px] tnum">
                  <tbody>
                    {res.system.years.map((y) => (
                      <tr key={y.year} className="text-right">
                        <td className="text-left text-muted">{y.year}</td>
                        <td>{y.n}</td>
                        <td>{pct(y.wins, y.n)}</td>
                        <td className={y.total > 0 ? 'text-up' : 'text-down'}>{signed(y.total, 1)}R</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="mt-1.5 text-[11px] leading-snug text-faint">
                {tr('{0} velas de {1} a {2} · custo {3} · {4} regras avaliadas fora da amostra · p = {5} (probabilidade de um resultado assim ser sorte)', res.bars.toLocaleString('pt-PT'), day(res.from), day(res.to), res.costLabel, res.tested, res.system.p < 0.001 ? '<0,001' : res.system.p.toFixed(3).replace('.', ','))}
              </div>
            </div>
            <div className="rounded-md border border-line p-2.5 text-[12px]" data-testid="lab-signal">
              <div className="mb-1 font-semibold">{tr('Sinal na última vela')}</div>
              {res.signals.length ? (
                res.signals.map((s) => (
                  <div key={s.key} className={s.long ? 'text-up' : 'text-down'}>
                    {s.long ? tr('Compra') : tr('Venda')} · {tr('entrada')} {s.entry.toFixed(5)} · {tr('stop')} {s.stopPrice.toFixed(5)} · {tr('alvo')} {s.target.toFixed(5)} (1:{String(s.rr).replace('.', ',')})
                  </div>
                ))
              ) : (
                <div className="text-muted">{tr('Nenhuma regra confirmada se cumpre agora. Ficar de fora também é uma decisão.')}</div>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex gap-1" role="tablist">
          {(
            [
              ['rules', tr('Regras deste mercado')],
              ['compare', tr('Comparar mercados e timeframes')],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)} className={cn('h-7 rounded-md px-2.5 text-[12px]', view === id ? 'bg-hover font-medium' : 'text-muted hover:bg-hover')} data-testid={`lab-view-${id}`}>
              {label}
            </button>
          ))}
        </div>
        {view === 'compare' && sym && cost ? <LabCompare sym={sym} cost={cost} max={max} /> : null}
        {view === 'rules' && res && (
          <div>
          <div className="mb-2 flex items-center gap-2">
            <div className="text-[13px] font-semibold">{tr('Regras que o sistema encontrou')}</div>
            <label className="ml-auto flex items-center gap-1 text-[11px] text-muted">
              <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
              {tr('mostrar também as que falharam')}
            </label>
          </div>
          {rules.length ? (
            <ul className="space-y-2" data-testid="lab-rules">
              {rules.map((r) => (
                <RuleRow key={r.key} r={r} />
              ))}
            </ul>
          ) : (
            <div className="rounded-md border border-line p-3 text-[12px] text-muted">{tr('Nenhuma regra sobreviveu ao teste fora da amostra.')}</div>
          )}
          <p className="mt-2 text-[11px] leading-relaxed text-faint">
            {tr('"Confirmada": positiva em períodos que o sistema nunca tinha visto, descontando o número de regras testadas. "Promissora": positiva mas sem prova (com muitas regras, algumas parecem boas por sorte). As medidas são neutras (posição no intervalo, força das velas, hora, dia, agitação): as combinações foram encontradas pelo sistema.')}
          </p>
        </div>
        )}
        {view === 'rules' && !res && <div className="rounded-md border border-line p-3 text-[12px] text-muted">{tr('Ainda não aprendeu este mercado neste timeframe.')}</div>}
      </div>
    </div>
  );
}
