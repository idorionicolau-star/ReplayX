'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, GripVertical, X } from 'lucide-react';
import { useDragPos } from '@/components/ui/useDragPos';
import type { ChartController } from '@/chart/controller';
import type { BtTrade } from '@/core/backtest';
import { computeBacktest, MIN_PER_SESSION, ruleConsistency, sessionJournal, ENTRY_LEVELS, whatIfEntry, whatIfRR, type BtStats, type Consistency, type SessionJournal, type EntryRow, type WhatIfRow } from '@/core/backtest';
import { sessionHours, sessionLabel } from '@/core/sessions';
import { COST_UNIT_LABEL, costInPrice, resolveCost, type Cost } from '@/core/costs';
import { pauseCheck, ruleJournal, tagJournal, type RuleJournal, type TagRow } from '@/core/btControl';
import { groupByDay, MIN_PROP_DAYS, MIN_PROP_TRADES, PROP_PRESETS, propOdds, runProp, type PropOdds, type PropRun } from '@/core/propSim';
import { toast } from '@/components/ui/Toast';
import { compareHalves, MIN_HALF, MIN_VERDICT, sampleConfidence, tradesToCsv, type Confidence, type Halves } from '@/core/btInsights';
import { useDrawings } from '@/store/drawings';
import { useSettings } from '@/store/settings';
import { fmtDateTime } from '@/lib/format';
import { cn } from '@/components/ui/cn';
import { tr } from '@/i18n';

const signed = (v: number, d = 2) => `${v > 0 ? '+' : ''}${v.toFixed(d)}`;
const EMPTY: never[] = [];
// do alvo curto ao "movimento grande" (escalonamento): 1:10 e 1:20 mostram quantas entradas chegariam tão longe antes do stop
const WHAT_IF_RR = [1, 1.5, 2, 3, 5, 10, 20];
const BASE_LEVELS = [0.3, 0.4, 0.5, 0.6, 0.7];
const pctLabel = (l: number) => `${String(Math.round(l * 1000) / 10).replace('.', ',')}%`;
const rrLabel = (rr: number) => `1:${String(rr).replace('.', ',')}`;

/** Curva do R acumulado (SVG simples), com a linha do zero. */
function Curve({ curve }: { curve: number[] }) {
  const W = 260;
  const H = 80;
  const lo = Math.min(0, ...curve);
  const hi = Math.max(0, ...curve);
  const span = hi - lo || 1;
  const x = (i: number) => (curve.length > 1 ? (i / (curve.length - 1)) * W : 0);
  const y = (v: number) => H - 4 - ((v - lo) / span) * (H - 8);
  const pts = curve.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const up = curve[curve.length - 1] >= 0;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-20 w-full" role="img" aria-label={tr('Curva de R acumulado')} data-testid="bt-curve">
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".25" strokeDasharray="3 3" />
      {curve.length > 1 && <polyline points={pts} fill="none" stroke={up ? '#089981' : '#f23645'} strokeWidth="1.6" strokeLinejoin="round" />}
    </svg>
  );
}

/**
 * "E se a entrada fosse noutro ponto do recuo?": o mesmo stop e alvo, com a entrada no centro, mais fundo ou mais raso.
 * O nível mede-se do extremo (0%) para a origem, onde está o stop (100%): 50% é o centro, 90% está quase no stop.
 */
function EntryWhatIf({ rows, base, onBase, net }: { rows: EntryRow[]; base: number; onBase: (v: number) => void; net: boolean }) {
  const best = rows.reduce<EntryRow | null>((b, r) => (r.trades && (!b || (net ? r.netTotalR > b.netTotalR : r.totalR > b.totalR)) ? r : b), null);
  const tone = (v: number | null) => (v === null ? undefined : v > 0 ? 'text-up' : v < 0 ? 'text-down' : undefined);
  return (
    <div className="mt-3 rounded-md border border-line p-3" data-testid="bt-entry">
      <div className="mb-3 text-[12px] font-semibold">{tr('E se a entrada fosse noutro ponto?')}</div>
      <div className="mb-3 flex items-center gap-2 text-[12px]">
        <span className="text-muted">{tr('A tua entrada está a')}</span>
        <select value={base} onChange={(e) => onBase(Number(e.target.value))} className="h-7 rounded border border-line bg-transparent px-1.5" aria-label={tr('A tua entrada está a')} data-testid="bt-entry-base">
          {BASE_LEVELS.map((l) => (
            <option key={l} value={l}>
              {pctLabel(l)}
            </option>
          ))}
        </select>
      </div>
      <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 text-[11px] tnum">
        <thead className="text-[11px] text-muted">
          <tr className="text-right">
            <th className="border-b border-line pr-1.5 pb-2 text-left font-normal whitespace-nowrap">{tr('Entrada')}</th>
            <th className="border-b border-line px-1.5 pb-2 font-normal whitespace-nowrap" title={tr('Alvo ÷ risco médio com esta entrada')}>
              RR
            </th>
            <th className="border-b border-line px-1.5 pb-2 font-normal whitespace-nowrap">{tr('Acerto')}</th>
            <th className="border-b border-line px-1.5 pb-2 font-normal whitespace-nowrap">{tr('R total')}</th>
            <th className="border-b border-line pb-2 pl-1.5 font-normal whitespace-nowrap" title={net ? tr('R médio depois de custos') : tr('R médio')}>
              {net ? tr('Líq.') : tr('R méd.')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const mine = Math.abs(r.level - base) < 1e-9;
            const per = net ? r.netAvgR : r.avgR;
            return (
              <tr key={r.level} className={cn('text-right', best === r && 'bg-hover font-semibold')} data-testid={`bt-entry-${r.level}`}>
                <td className="rounded-l py-2 pr-1.5 pl-1.5 text-left align-top">
                  <div className="whitespace-nowrap">
                    {pctLabel(r.level)}
                    {mine && <span className="ml-1 text-[10px] font-normal text-muted">{tr('(a tua)')}</span>}
                  </div>
                  <div className="mt-0.5 text-[10px] leading-tight font-normal whitespace-nowrap text-muted">{tr('{0} sem entrada', r.missed)}</div>
                </td>
                <td className="px-1.5 py-2 align-top">{r.rr === null ? '—' : `1:${r.rr.toFixed(2).replace('.', ',')}`}</td>
                <td className="px-1.5 py-2 align-top">{r.hitRate === null ? '—' : `${Math.round(r.hitRate * 100)}%`}</td>
                <td className={cn('px-1.5 py-2 align-top', tone(r.totalR))}>{r.trades ? `${signed(r.totalR, 1)}R` : '—'}</td>
                <td className={cn('rounded-r py-2 pr-1.5 pl-1.5 align-top', tone(per))}>{per === null ? '—' : `${signed(per)}R`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-faint">
        {tr('0% é o extremo do movimento e 100% a origem (onde está o stop): 50% é o centro, 90% está quase no stop. O stop e o alvo ficam nos mesmos preços; por isso entrar mais fundo dá mais RR, mas há mais caixas em que o preço não chega lá (não entrou). A entrada é uma ordem limite dentro da margem da caixa.')}
      </p>
    </div>
  );
}

/**
 * "E se o alvo fosse…?": as mesmas entradas e stops das caixas com outro RR. Só mexe no alvo, por isso mostra quanto
 * ganharias (ou perderias) com outro RR, sem refazer os trades.
 */
function WhatIf({ rows, net, beAt, beCost, beRows, onBe }: { rows: WhatIfRow[]; net: boolean; beAt: number; beCost: boolean; beRows: WhatIfRow[] | null; onBe: (at: number, withCost: boolean) => void }) {
  const best = rows.reduce<WhatIfRow | null>((b, r) => (r.trades && (!b || (net ? r.netTotalR > b.netTotalR : r.totalR > b.totalR)) ? r : b), null);
  const n = rows[0]?.trades ?? 0;
  const open = Math.max(...rows.map((r) => r.open));
  return (
    <div className="mt-3 rounded-md border border-line p-3" data-testid="bt-whatif">
      <div className="mb-2 text-[12px] font-semibold">{tr('E se o alvo fosse…?')}</div>
      <table className="w-full text-[11px] tnum [&_td]:py-1 [&_th]:pb-1.5">
        <thead className="text-muted">
          <tr className="text-right">
            <th className="text-left font-normal">{tr('Alvo')}</th>
            <th className="pl-2 font-normal">{tr('Acerto')}</th>
            <th className="pl-2 font-normal" title={tr('Acerto mínimo para não perder com este alvo')}>{tr('Mín.')}</th>
            <th className="pl-2 font-normal">{tr('R total')}</th>
            <th className="pl-2 font-normal">{tr('R médio')}</th>
            {net && <th className="pl-2 font-normal" title={tr('R médio depois de custos')}>{tr('Líq.')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.rr} className={cn('text-right', best === r && 'font-semibold')} data-testid={`bt-whatif-${r.rr}`}>
              <td className="text-left">{rrLabel(r.rr)}</td>
              <td>{r.hitRate === null ? '—' : `${Math.round(r.hitRate * 100)}%`}</td>
              <td className="text-muted">{Math.round(r.breakEven * 100)}%</td>
              <td className={r.totalR > 0 ? 'text-up' : r.totalR < 0 ? 'text-down' : undefined}>{r.trades ? `${signed(r.totalR, 1)}R` : '—'}</td>
              <td className={r.avgR === null ? undefined : r.avgR > 0 ? 'text-up' : 'text-down'}>{r.avgR === null ? '—' : `${signed(r.avgR)}R`}</td>
              {net && <td className={r.netAvgR === null ? undefined : r.netAvgR > 0 ? 'text-up' : 'text-down'}>{r.netAvgR === null ? '—' : `${signed(r.netAvgR)}R`}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]" data-testid="bt-be">
        <span className="font-medium">{tr('Breakeven')}</span>
        <select value={beAt} onChange={(e) => onBe(Number(e.target.value), beCost)} className="h-6 rounded border border-line bg-transparent px-1" aria-label={tr('Breakeven')} data-testid="bt-be-at">
          <option value={0}>{tr('Desligado')}</option>
          <option value={0.5}>{tr('aos 0,5R')}</option>
          <option value={0.75}>{tr('aos 0,75R')}</option>
          <option value={1}>{tr('aos 1R')}</option>
        </select>
        <label className={cn('flex items-center gap-1', beAt === 0 && 'opacity-50')}>
          <input type="checkbox" checked={beCost} disabled={beAt === 0} onChange={(e) => onBe(beAt, e.target.checked)} data-testid="bt-be-cost" />
          {tr('folga = custos')}
        </label>
      </div>
      {beRows && (
        <table className="mt-1 w-full text-[11px] tnum" data-testid="bt-be-table">
          <thead className="text-muted">
            <tr className="text-right">
              <th className="text-left font-normal">{tr('Com BE')}</th>
              <th className="pl-2 font-normal">{tr('Acerto')}</th>
              <th className="pl-2 font-normal" title={tr('Trades que saíram no breakeven')}>BE</th>
              <th className="pl-2 font-normal">{tr('R méd.')}</th>
              <th className="pl-2 font-normal" title={tr('Diferença no R médio contra o mesmo alvo sem breakeven')}>Δ</th>
            </tr>
          </thead>
          <tbody>
            {beRows.map((r, i) => {
              const base = rows[i];
              const avg = r.netAvgR;
              const delta = avg !== null && base?.netAvgR !== null && base?.netAvgR !== undefined ? avg - base.netAvgR : null;
              return (
                <tr key={r.rr} className="text-right" data-testid={`bt-be-${r.rr}`}>
                  <td className="text-left">{rrLabel(r.rr)}</td>
                  <td className="pl-2">{r.hitRate === null ? '—' : `${Math.round(r.hitRate * 100)}%`}</td>
                  <td className="pl-2">{r.scratches}</td>
                  <td className={cn('pl-2', avg === null ? undefined : avg > 0 ? 'text-up' : 'text-down')}>{avg === null ? '—' : `${signed(avg)}R`}</td>
                  <td className={cn('pl-2', delta === null ? undefined : delta > 0.005 ? 'text-up' : delta < -0.005 ? 'text-down' : 'text-muted')}>{delta === null ? '—' : signed(delta)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="mt-1.5 text-[10px] leading-snug text-faint">
        {beAt > 0 && `${tr('Breakeven: o stop passa para a entrada{0} na vela seguinte àquela em que o preço chega ao gatilho (hipótese prudente); os que saem no BE contam como fechados, não como ganhos.', beCost ? ` ${tr('mais os custos')}` : '')} `}
        {tr('Mesmas entradas, stops e velas ({0} trades); só muda o alvo, e a vela que toca no alvo e no stop conta o stop. Um alvo mais longo pode demorar mais do que a caixa.', n)}
        {open > 0 && ` ${tr('{0} ainda sem alvo nem stop nas velas que há.', open)}`}
        {n < 30 && ` ${tr('Com menos de 30 trades, a diferença entre linhas pode ser só sorte.')}`}
      </p>
    </div>
  );
}

/** Diário por sessão: em que sessão rendes mais e em qual menos (pela hora UTC da entrada). */
function Sessions({ j }: { j: SessionJournal }) {
  const total = j.rows.reduce((a, r) => a + r.trades, 0);
  return (
    <div className="mt-2 rounded-md border border-line p-2" data-testid="bt-sessions">
      <div className="mb-1 text-[11px] font-semibold">{tr('Diário por sessão')}</div>
      <table className="w-full text-[11px] tnum">
        <thead className="text-muted">
          <tr className="text-right">
            <th className="text-left font-normal">{tr('Sessão')}</th>
            <th className="pl-2 font-normal" title="Trades">{tr('Nº')}</th>
            <th className="pl-2 font-normal">{tr('Acerto')}</th>
            <th className="pl-2 font-normal">{tr('R tot.')}</th>
            <th className="pl-2 font-normal">{tr('R méd.')}</th>
          </tr>
        </thead>
        <tbody>
          {j.rows.map((r) => (
            <tr key={r.id} className={cn('text-right', (j.best === r.id || j.worst === r.id) && 'font-semibold')} data-testid={`bt-session-${r.id}`}>
              <td className="py-0.5 text-left leading-tight">
                {sessionLabel(r.id)}
                {j.best === r.id && <span className="ml-1 text-up" title={tr('A que mais rendeu (R médio)')}>▲</span>}
                {j.worst === r.id && <span className="ml-1 text-down" title={tr('A que menos rendeu (R médio)')}>▼</span>}
                <div className="text-[10px] font-normal text-muted">{sessionHours(r.id)} UTC</div>
              </td>
              <td className="pl-2">{r.trades}</td>
              <td className="pl-2">{r.hitRate === null ? '—' : `${Math.round(r.hitRate * 100)}%`}</td>
              <td className={cn('pl-2', r.totalR > 0 ? 'text-up' : r.totalR < 0 ? 'text-down' : undefined)}>{r.trades ? `${signed(r.totalR, 1)}R` : '—'}</td>
              <td className={cn('pl-2', r.avgR === null ? undefined : r.avgR > 0 ? 'text-up' : 'text-down')}>{r.avgR === null ? '—' : `${signed(r.avgR)}R`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1.5 text-[10px] leading-snug text-faint">
        {tr('Pela hora UTC em que a entrada foi tocada; as horas das sessões são aproximadas (mudam uma hora com o horário de verão). ▲ rendeu mais e ▼ rendeu menos, só entre sessões com {0} trades ou mais.', MIN_PER_SESSION)}
        {total < 30 && ` ${tr('Com menos de 30 trades, a diferença entre sessões pode ser só sorte.')}`}
      </p>
    </div>
  );
}

/** Estás a seguir as mesmas regras? Compara cada trade com o teu padrão (RR e tamanho do stop). */
function ConsistencyView({ c, tz }: { c: Consistency; tz: string }) {
  if (!c.enough) {
    return (
      <div className="mt-2 rounded-md border border-line p-2 text-[11px] text-muted" data-testid="bt-consistency">
        {tr('Precisa de pelo menos {0} trades fechados para avaliar a consistência (há {1}).', 5, c.total)}
      </div>
    );
  }
  const pct = Math.round((c.score ?? 0) * 100);
  const reason = (r: 'rr' | 'risk') => (r === 'rr' ? tr('RR diferente') : tr('stop fora do habitual'));
  return (
    <div className="mt-2 rounded-md border border-line p-2" data-testid="bt-consistency">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[11px] font-semibold">{tr('Estou a seguir as mesmas regras?')}</span>
        <span className={cn('text-[13px] font-semibold tnum', pct >= 85 ? 'text-up' : pct >= 60 ? 'text-warn' : 'text-down')} data-testid="bt-consistency-score">
          {pct}%
        </span>
      </div>
      <p className="text-[11px] text-muted">{tr('{0} de {1} trades seguem o teu padrão.', c.followed, c.total)}</p>
      <ul className="mt-1 space-y-0.5 text-[11px] tnum">
        <li>{tr('RR habitual')}: <b>1:{(c.medianRR ?? 0).toFixed(2).replace('.', ',')}</b></li>
        {c.medianRiskAtr !== null && <li>{tr('Stop habitual')}: <b>{c.medianRiskAtr.toFixed(1)} ATR</b></li>}
        {c.avgRFollowed !== null && <li>{tr('R médio nos que seguem o padrão')}: <b className={c.avgRFollowed >= 0 ? 'text-up' : 'text-down'}>{signed(c.avgRFollowed)}R</b></li>}
        {c.avgRDeviated !== null && <li>{tr('R médio nos que fogem')}: <b className={c.avgRDeviated >= 0 ? 'text-up' : 'text-down'}>{signed(c.avgRDeviated)}R</b></li>}
      </ul>
      {c.deviations.length > 0 && (
        <>
          <div className="mt-1.5 mb-0.5 text-[11px] text-muted">{tr('Trades que fogem ao padrão')}</div>
          <ul className="max-h-28 space-y-0.5 overflow-y-auto text-[11px]" data-testid="bt-deviations">
            {c.deviations.slice(0, 12).map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-hover">
                <span className="text-muted tnum">{fmtDateTime(d.fillTime, tz)}</span>
                <span className="truncate">{d.reasons.map(reason).join(' · ')}</span>
                <span className={cn('font-semibold tnum', d.r > 0 ? 'text-up' : 'text-down')}>{signed(d.r)}R</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-1.5 text-[10px] leading-snug text-faint">{tr('Só mede o que as caixas mostram: o RR e o tamanho do stop em ATR (um trade foge se o RR difere mais de 20% ou o stop é menos de metade ou mais do dobro do habitual). Não sabe onde entraste em relação à estrutura (por exemplo, a regra dos 50%).')}</p>
    </div>
  );
}

/** Semáforo da amostra: o acerto verdadeiro está num intervalo; só há "vantagem provada" se ele passar o mínimo para não perder. */
function ConfidenceView({ c }: { c: Confidence }) {
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const msg: Record<Confidence['verdict'], [string, string]> = {
    few: [tr('Poucos trades (menos de {0}): ainda não dá para concluir.', MIN_VERDICT), 'text-muted'],
    unproven: [tr('Vantagem ainda não provada: o acerto pode estar abaixo do mínimo.'), 'text-warn'],
    proven: [tr('Vantagem provada (95%): mesmo no pior caso o acerto passa o mínimo.'), 'text-up'],
    negative: [tr('Abaixo do mínimo: nem no melhor caso o acerto chega para não perder.'), 'text-down'],
  };
  return (
    <div className="mt-2 rounded-md border border-line p-2 text-[11px]" data-testid="bt-confidence">
      <div className="tnum">
        {tr('Acerto')} <b>{pct(c.hitRate)}</b> <span className="text-muted">({pct(c.lo)}–{pct(c.hi)})</span> · {tr('mínimo')} <b>{pct(c.breakEven)}</b>
      </div>
      <div className={cn('mt-0.5 font-medium', msg[c.verdict][1])} data-testid={`bt-verdict-${c.verdict}`}>
        {msg[c.verdict][0]}
      </div>
      <p className="mt-1 text-[10px] leading-snug text-faint">{tr('Intervalo de 95% para o acerto verdadeiro com {0} trades. O mínimo conta o RR habitual (1:{1}) e os custos.', c.n, c.medianRR.toFixed(2).replace('.', ','))}</p>
    </div>
  );
}

/** As primeiras contra as últimas operações: o resultado mantém-se com o tempo? */
function HalvesView({ h }: { h: Halves }) {
  const row = (label: string, r: Halves['first'], id: string) => (
    <tr className="text-right" data-testid={id}>
      <td className="text-left">{label}</td>
      <td className="pl-2">{r.trades}</td>
      <td className="pl-2">{r.hitRate === null ? '—' : `${Math.round(r.hitRate * 100)}%`}</td>
      <td className={cn('pl-2', r.netAvgR === null ? undefined : r.netAvgR > 0 ? 'text-up' : 'text-down')}>{r.netAvgR === null ? '—' : `${signed(r.netAvgR)}R`}</td>
    </tr>
  );
  let msg = '';
  if (!h.enough) msg = tr('Cada metade precisa de pelo menos {0} trades para comparar.', MIN_HALF);
  else if (h.delta !== null && h.delta < -0.15) msg = tr('A 2.ª metade rende {0}R a menos por trade: o resultado pode estar a perder força.', Math.abs(h.delta).toFixed(2));
  else if (h.delta !== null && h.delta > 0.15) msg = tr('A 2.ª metade rende {0}R a mais por trade.', h.delta.toFixed(2));
  else msg = tr('As duas metades dão resultados parecidos: o resultado mantém-se.');
  return (
    <div className="mt-2 rounded-md border border-line p-2" data-testid="bt-halves">
      <div className="mb-1 text-[11px] font-semibold">{tr('Primeira metade contra a segunda')}</div>
      <table className="w-full text-[11px] tnum">
        <thead className="text-muted">
          <tr className="text-right">
            <th className="text-left font-normal"></th>
            <th className="pl-2 font-normal" title="Trades">{tr('Nº')}</th>
            <th className="pl-2 font-normal">{tr('Acerto')}</th>
            <th className="pl-2 font-normal" title={tr('R médio depois de custos')}>{tr('R méd.')}</th>
          </tr>
        </thead>
        <tbody>
          {row(tr('1.ª metade'), h.first, 'bt-half-1')}
          {row(tr('2.ª metade'), h.second, 'bt-half-2')}
        </tbody>
      </table>
      <p className={cn('mt-1.5 text-[11px]', h.enough && h.delta !== null && h.delta < -0.15 ? 'text-warn' : 'text-muted')} data-testid="bt-halves-msg">
        {msg}
      </p>
      <p className="mt-1 text-[10px] leading-snug text-faint">{tr('Por data de fecho dos trades. Se afinaste a regra a olhar para os primeiros, a segunda metade é o teste a sério.')}</p>
    </div>
  );
}

/** Custo por trade: spread + comissão de ida e volta, na unidade do ativo. */
function CostRow({ sym, cost, custom }: { sym: NonNullable<ChartController['symbol']>; cost: Cost | null; custom: boolean }) {
  const mode = useSettings((s) => s.costMode);
  const override = useSettings((s) => s.costOverride);
  const set = useSettings((s) => s.set);
  const unit = cost?.unit ?? (sym.assetClass === 'forex' ? 'pips' : sym.assetClass === 'crypto' || sym.assetClass === 'stocks' ? 'pct' : 'price');
  const [txt, setTxt] = useState<string | null>(null);
  const shown = txt ?? (cost ? String(cost.value) : '');
  const commit = () => {
    const raw = (txt ?? '').trim().replace(',', '.');
    setTxt(null);
    const next = { ...override };
    if (!raw) delete next[sym.id];
    else {
      const v = Number(raw);
      if (!Number.isFinite(v) || v < 0) return;
      next[sym.id] = v;
    }
    set({ costOverride: next });
  };
  return (
    <div className="mt-2 rounded-md border border-line p-2 text-[11px]" data-testid="bt-costs">
      <div className="flex items-center gap-1.5">
        <span className="font-medium">{tr('Custo por trade')}</span>
        <input
          inputMode="decimal"
          value={shown}
          onChange={(e) => setTxt(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          placeholder="0"
          className="h-6 w-16 rounded border border-line bg-transparent px-1 text-right tnum"
          aria-label={tr('Custo por trade')}
          data-testid="bt-cost-input"
        />
        <span className="text-muted">{COST_UNIT_LABEL[unit]}</span>
        <select value={mode} onChange={(e) => set({ costMode: e.target.value as 'none' | 'ref' })} className="ml-auto h-6 rounded border border-line bg-transparent px-1" data-testid="bt-cost-mode" aria-label={tr('Origem do custo')}>
          <option value="ref">{tr('Referência')}</option>
          <option value="none">{tr('Sem custos')}</option>
        </select>
      </div>
      <p className="mt-1 text-[10px] leading-snug text-faint">
        {custom
          ? tr('O teu valor para este símbolo (ida e volta: spread + comissão). Apaga o campo para voltar à referência.')
          : cost
            ? tr('Referência de conta raw típica (ida e volta: spread + comissão), não a da tua corretora ou firma: confirma na especificação do símbolo e põe o teu valor.')
            : tr('Sem valor de referência para este símbolo: mede o spread + comissão (ida e volta) na tua plataforma e põe-no aqui.')}
      </p>
    </div>
  );
}

/** Resultado por item da checklist e por etiqueta: cumprir as regras compensa? em que contexto ganhas ou perdes? */
function RulesView({ j, tags, labelOf }: { j: RuleJournal; tags: TagRow[]; labelOf: (id: string) => string }) {
  const r = (v: number | null) => (v === null ? '—' : `${signed(v)}R`);
  const tone = (v: number | null) => (v === null ? undefined : v > 0 ? 'text-up' : 'text-down');
  if (j.filled === 0 && tags.length === 0) {
    return (
      <div className="mt-2 rounded-md border border-line p-2 text-[11px] text-muted" data-testid="bt-rules">
        {tr('Ainda sem regras marcadas. Seleciona uma caixa e usa o botão ✓ da barra para marcar a checklist e o contexto de cada entrada; aqui vês se cumprir as regras compensa.')}
      </div>
    );
  }
  return (
    <div className="mt-2 rounded-md border border-line p-2" data-testid="bt-rules">
      <div className="mb-1 text-[11px] font-semibold">{tr('Regras e etiquetas')}</div>
      {j.filled > 0 && (
        <>
          <p className="text-[11px]" data-testid="bt-rules-summary">
            {tr('{0} de {1} trades cumpriram a checklist completa ({2} preenchidas).', j.complete, j.total, j.filled)}
          </p>
          <p className="text-[11px] tnum">
            {tr('R médio líquido')}: {tr('completa')} <b className={tone(j.completeAvg)}>{r(j.completeAvg)}</b> · {tr('incompleta')} <b className={tone(j.incompleteAvg)}>{r(j.incompleteAvg)}</b>
          </p>
          <table className="mt-1 w-full text-[11px] tnum">
            <thead className="text-muted">
              <tr className="text-right">
                <th className="text-left font-normal">{tr('Item')}</th>
                <th className="pl-2 font-normal">{tr('Com ✓')}</th>
                <th className="pl-2 font-normal">{tr('Sem ✓')}</th>
              </tr>
            </thead>
            <tbody>
              {j.items.map((i) => (
                <tr key={i.id} className="text-right" data-testid={`bt-item-${i.id}`}>
                  <td className="py-0.5 text-left leading-tight">{labelOf(i.id)}</td>
                  <td className={cn('pl-2', tone(i.withAvg))}>{i.withN ? `${r(i.withAvg)} (${i.withN})` : '—'}</td>
                  <td className={cn('pl-2', tone(i.withoutAvg))}>{i.withoutN ? `${r(i.withoutAvg)} (${i.withoutN})` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {tags.length > 0 && (
        <table className="mt-2 w-full text-[11px] tnum" data-testid="bt-tags">
          <thead className="text-muted">
            <tr className="text-right">
              <th className="text-left font-normal">{tr('Contexto')}</th>
              <th className="pl-2 font-normal" title="Trades">{tr('Nº')}</th>
              <th className="pl-2 font-normal">{tr('Acerto')}</th>
              <th className="pl-2 font-normal">{tr('R méd.')}</th>
            </tr>
          </thead>
          <tbody>
            {tags.map((g) => (
              <tr key={g.tag} className="text-right" data-testid={`bt-tag-${g.tag}`}>
                <td className="text-left">{tr(g.tag)}</td>
                <td className="pl-2">{g.n}</td>
                <td className="pl-2">{g.hitRate === null ? '—' : `${Math.round(g.hitRate * 100)}%`}</td>
                <td className={cn('pl-2', tone(g.avgR))}>{r(g.avgR)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-1.5 text-[10px] leading-snug text-faint">{tr('R médio depois de custos. Com poucos trades por linha, a diferença pode ser só sorte.')}</p>
    </div>
  );
}

/** Simulador de avaliação de prop firm com os teus trades. */
function PropView({ trades }: { trades: BtTrade[] }) {
  const rules = useSettings((s) => s.propRules);
  const set = useSettings((s) => s.set);
  const days = useMemo(() => groupByDay(trades), [trades]);
  const run: PropRun | null = useMemo(() => (trades.length ? runProp(days, rules) : null), [days, rules, trades.length]);
  const odds: PropOdds | null = useMemo(() => propOdds(trades, rules), [trades, rules]);
  const pct = (v: number, d = 1) => `${v > 0 ? '+' : ''}${v.toFixed(d)}%`;
  const upd = (p: Partial<typeof rules>) => set({ propRules: { ...rules, ...p } });
  const field = (label: string, key: 'riskPct' | 'targetPct' | 'dailyPct' | 'maxPct', step: number) => (
    <label className="flex items-center justify-between gap-2 text-[11px]">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        step={step}
        value={rules[key]}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v) && v >= 0) upd({ [key]: v, preset: key === 'riskPct' ? rules.preset : 'custom' });
        }}
        className="h-6 w-16 rounded border border-line bg-transparent px-1 text-right tnum"
        data-testid={`bt-prop-${key}`}
      />
    </label>
  );
  const why = run?.reason === 'daily' ? tr('perda diária') : tr('perda máxima');
  return (
    <div className="mt-2 rounded-md border border-line p-2" data-testid="bt-prop">
      <div className="mb-1 text-[11px] font-semibold">{tr('Simulador de avaliação de prop firm')}</div>
      <select
        value={rules.preset}
        onChange={(e) => {
          const p = PROP_PRESETS.find((x) => x.id === e.target.value);
          if (p) upd({ preset: p.id, targetPct: p.targetPct, dailyPct: p.dailyPct, maxPct: p.maxPct });
          else upd({ preset: 'custom' });
        }}
        className="mb-1.5 h-6 w-full rounded border border-line bg-transparent px-1 text-[11px]"
        aria-label={tr('Regras')}
        data-testid="bt-prop-preset"
      >
        {PROP_PRESETS.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
        <option value="custom">{tr('Personalizado')}</option>
      </select>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1">
        {field(tr('Risco por trade %'), 'riskPct', 0.25)}
        {field(tr('Meta %'), 'targetPct', 1)}
        {field(tr('Perda diária %'), 'dailyPct', 0.5)}
        {field(tr('Perda máx. %'), 'maxPct', 0.5)}
      </div>
      {run && (
        <div className="mt-2 rounded bg-hover/60 p-1.5 text-[11px]" data-testid="bt-prop-run">
          {run.status === 'passed' && <b className="text-up">{tr('Passavas a meta ao fim de {0} trades e {1} dias.', run.trades, run.days)}</b>}
          {run.status === 'failed' && <b className="text-down">{tr('Falhavas por {0} ao trade {1} (dia {2}).', why, run.trades, run.days)}</b>}
          {run.status === 'running' && <b className="text-warn">{tr('Ainda sem meta nem violação: {0} nos {1} trades.', pct(run.finalPct), run.trades)}</b>}
          <div className="mt-0.5 text-muted tnum">
            {tr('Resultado {0} · pior dia {1} · maior queda {2}', pct(run.finalPct), pct(run.worstDayPct), `-${run.maxDdPct.toFixed(1)}%`)}
          </div>
        </div>
      )}
      <div className="mt-1.5 text-[11px]" data-testid="bt-prop-odds">
        {odds ? (
          <>
            <b>{tr('Simulação ({0} sequências dos teus dias):', odds.sims)}</b>{' '}
            <span className="tnum">
              {tr('passa {0}% · falha por perda diária {1}% · por perda máxima {2}% · não chega à meta {3}%', Math.round(odds.pass * 100), Math.round(odds.failDaily * 100), Math.round(odds.failMax * 100), Math.round(odds.timeout * 100))}
              {odds.medianDays !== null && ` · ${tr('mediana de {0} dias para passar', odds.medianDays)}`}
            </span>
          </>
        ) : (
          <span className="text-muted">{tr('A simulação precisa de pelo menos {0} trades em {1} dias diferentes.', MIN_PROP_TRADES, MIN_PROP_DAYS)}</span>
        )}
      </div>
      <p className="mt-1.5 text-[10px] leading-snug text-faint">
        {tr('Cada trade vale o risco % × o seu R líquido de custos. Perda diária sobre o saldo do início do dia (UTC) e perda máxima estática, em % da conta inicial; só vê trades fechados. As regras “ref.” são de fontes de terceiros sobre o Alpha Capital e podem estar desatualizadas (as fases e a base da perda diária variam por plano): confirma no site oficial. A simulação mistura os teus dias e não prevê o futuro.')}
      </p>
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: string; tone?: 'up' | 'down' }) {
  return (
    <div className="rounded-md bg-hover/60 px-2 py-1.5">
      <div className="text-[10px] text-muted">{label}</div>
      <div className={cn('text-[13px] font-semibold tnum', tone === 'up' && 'text-up', tone === 'down' && 'text-down')}>{value}</div>
    </div>
  );
}

/**
 * Contador do backtest pelas caixas de posição: um selo discreto (taxa de acerto, R total, trades) que abre um cartão
 * com o resumo, a curva de R e os últimos trades. Atualiza-se sozinho quando as caixas ou as velas mudam (também no replay).
 */
export function BacktestChip({ symbolId, ctrl }: { symbolId: string; ctrl: ChartController }) {
  const enabled = useSettings((s) => s.backtestChip);
  const tz = useSettings((s) => s.timezone);
  const drawings = useDrawings((s) => s.bySymbol[symbolId] ?? EMPTY);
  const [open, setOpen] = useState(false);
  const [be, setBe] = useState<{ at: number; withCost: boolean }>({ at: 0, withCost: true });
  const [entryBase, setEntryBase] = useState(0.5);
  const [view, setView] = useState<'whatif' | 'sessions' | 'consistency' | 'halves' | 'rules' | 'prop' | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const chipPos = useSettings((s) => s.backtestChipPos);
  const setSettings = useSettings((s) => s.set);
  const { drag, onGrip } = useDragPos(wrapRef, (p) => setSettings({ backtestChipPos: p }));
  const costMode = useSettings((s) => s.costMode);
  const checklist = useSettings((s) => s.checklist);
  const pauseLosses = useSettings((s) => s.pauseLosses);
  const pauseDayLossR = useSettings((s) => s.pauseDayLossR);
  const costOverride = useSettings((s) => s.costOverride);
  const [key, setKey] = useState('');
  useEffect(() => {
    const id = setInterval(() => {
      const b = ctrl.bars;
      const l = b[b.length - 1];
      const k = `${b.length}:${l?.time}:${l?.close}:${l?.high}:${l?.low}`;
      setKey((p) => (p === k ? p : k));
    }, 500);
    return () => clearInterval(id);
  }, [ctrl]);
  const sym = ctrl.symbol;
  const { cost, custom } = useMemo(() => resolveCost(sym, costMode, costOverride), [sym, costMode, costOverride]);
  const costFn = useMemo(() => (cost && sym ? (entry: number) => costInPrice(cost, sym, entry) : undefined), [cost, sym]);
  const stats: BtStats = useMemo(() => computeBacktest(drawings, ctrl.bars, { cost: costFn }), [drawings, ctrl, key, costFn]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => (open && view === 'whatif' ? whatIfRR(drawings, ctrl.bars, WHAT_IF_RR, { cost: costFn }) : null), [open, view, drawings, ctrl, key, costFn]); // eslint-disable-line react-hooks/exhaustive-deps
  const entryRows = useMemo(() => (open && view === 'whatif' ? whatIfEntry(drawings, ctrl.bars, ENTRY_LEVELS, entryBase, { cost: costFn }) : null), [open, view, drawings, ctrl, key, costFn, entryBase]); // eslint-disable-line react-hooks/exhaustive-deps
  const beRows = useMemo(() => (open && view === 'whatif' && be.at > 0 ? whatIfRR(drawings, ctrl.bars, WHAT_IF_RR, { cost: costFn, be: { atR: be.at, withCost: be.withCost } }) : null), [open, view, drawings, ctrl, key, costFn, be]); // eslint-disable-line react-hooks/exhaustive-deps
  const confidence = useMemo(() => (open ? sampleConfidence(stats.trades) : null), [open, stats]);
  const ruleJ = useMemo(() => (open && view === 'rules' ? ruleJournal(stats.trades, checklist) : null), [open, view, stats, checklist]);
  const tagsJ = useMemo(() => (open && view === 'rules' ? tagJournal(stats.trades) : null), [open, view, stats]);
  const lastBarTime = ctrl.bars.length ? ctrl.bars[ctrl.bars.length - 1].time : 0;
  const pause = useMemo(() => pauseCheck(stats.trades, lastBarTime, { losses: pauseLosses, dayLossR: pauseDayLossR }), [stats, lastBarTime, pauseLosses, pauseDayLossR]);
  // avisa uma vez por situação (trade novo que mantém ou agrava a situação)
  const warned = useRef('');
  const warnedAt = useRef(0);
  useEffect(() => {
    if (!pause.active) {
      warned.current = '';
      return;
    }
    if (warned.current === pause.key) return;
    warned.current = pause.key;
    // várias caixas a fechar de seguida (ex.: desenhar muitas de uma vez) não enchem o ecrã de avisos iguais
    if (Date.now() - warnedAt.current < 15_000) return;
    warnedAt.current = Date.now();
    toast(tr('Pára e revê: {0}', pause.byStreak ? tr('{0} perdas seguidas', pause.streak) : tr('o dia vai em {0}R', pause.dayR.toFixed(1))), {
      kind: 'warning',
      body: pause.byStreak && pause.byDay ? tr('E o dia vai em {0}R.', pause.dayR.toFixed(1)) : tr('Antes do próximo trade: seguiste as regras? Era a tua regra de entrada?'),
      duration: 7000,
    });
  }, [pause]);
  const halves = useMemo(() => (open && view === 'halves' ? compareHalves(stats.trades) : null), [open, view, stats]);
  const sessions = useMemo(() => (open && view === 'sessions' ? sessionJournal(stats.trades) : null), [open, view, stats]);
  const consistency = useMemo(() => (open && view === 'consistency' ? ruleConsistency(stats.trades) : null), [open, view, stats]);
  if (!enabled || stats.boxes === 0) return null;
  const closed = stats.trades.length;
  const tone = stats.totalR > 0 ? 'text-up' : stats.totalR < 0 ? 'text-down' : 'text-muted';
  const placed = drag ?? chipPos;
  // o cartão abre para a esquerda do selo; se o selo está perto da margem esquerda, abre para a direita
  const panelLeft = !!placed && placed.x < 310;
  return (
    <div ref={wrapRef} className={cn('absolute z-20 flex items-start gap-0.5', !placed && 'top-2 right-[76px]')} style={placed ? { left: placed.x, top: placed.y } : undefined} onPointerDown={(e) => e.stopPropagation()} data-testid="backtest">
      <span
        onPointerDown={onGrip}
        onDoubleClick={() => setSettings({ backtestChipPos: null })}
        className="flex h-7 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-faint hover:bg-hover active:cursor-grabbing"
        title={tr('Arrastar o selo (duplo toque para o repor)')}
        data-testid="backtest-grip"
      >
        <GripVertical size={14} />
      </span>
      <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title={tr('Resultado das caixas de posição (backtest): toque para ver o resumo e a curva')}
        className="flex h-7 items-center gap-1.5 rounded-full border border-line bg-elev/90 px-2.5 text-[11px] font-semibold shadow-sm active:bg-hover"
        data-testid="backtest-chip"
      >
        <BarChart3 size={13} className="text-muted" />
        {closed ? (
          <>
            <span className="tnum">{Math.round((stats.hitRate ?? 0) * 100)}%</span>
            <span className={cn('tnum', tone)}>{signed(stats.totalR, 1)}R</span>
            <span className="text-muted tnum">{closed}</span>
            {pause.active && <span title={tr('Pára e revê')} data-testid="bt-pause-chip">⏸</span>}
          </>
        ) : (
          <span className="text-muted">{stats.boxes} {stats.boxes === 1 ? tr('caixa') : tr('caixas')}</span>
        )}
      </button>
      {open && (
        <div className={cn('absolute top-9 max-h-[70vh] w-[300px] max-w-[calc(100vw-24px)] overflow-y-auto', panelLeft ? 'left-0' : 'right-0', 'rounded-lg border border-line bg-elev p-3 shadow-pop')} data-testid="backtest-panel">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-semibold">{tr('Backtest das caixas de posição')}</span>
            <button type="button" aria-label={tr('Fechar')} onClick={() => setOpen(false)} className="rounded p-1 text-muted hover:bg-hover hover:text-text">
              <X size={15} />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <Kpi label="Trades" value={`${closed}  (${stats.wins}G / ${stats.losses}P)`} />
            <Kpi label={tr('Acerto')} value={stats.hitRate === null ? '—' : `${(stats.hitRate * 100).toFixed(1)}%`} tone={stats.hitRate === null ? undefined : stats.hitRate >= 0.5 ? 'up' : 'down'} />
            <Kpi label={tr('R total')} value={closed ? `${signed(stats.totalR)}R` : '—'} tone={stats.totalR > 0 ? 'up' : stats.totalR < 0 ? 'down' : undefined} />
            <Kpi label={tr('R médio')} value={stats.avgR === null ? '—' : `${signed(stats.avgR)}R`} tone={stats.avgR === null ? undefined : stats.avgR > 0 ? 'up' : 'down'} />
            <Kpi label={tr('Fator de lucro')} value={stats.profitFactor === null ? '—' : stats.profitFactor.toFixed(2)} />
            <Kpi label="Drawdown" value={closed ? `${stats.maxDrawdownR.toFixed(2)}R` : '—'} />
            <Kpi label={tr('Perdas seguidas')} value={closed ? String(stats.maxLossStreak) : '—'} />
            <Kpi label={tr('À espera')} value={String(stats.pending)} />
            <Kpi label={tr('Sem entrada')} value={String(stats.missed)} />
          </div>
          {stats.avgCostR > 0 && closed > 0 && (
            <div className="mt-1.5 grid grid-cols-3 gap-1.5" data-testid="bt-net">
              <Kpi label={tr('Líquido (com custos)')} value={`${signed(stats.netR)}R`} tone={stats.netR > 0 ? 'up' : stats.netR < 0 ? 'down' : undefined} />
              <Kpi label={tr('Líquido por trade')} value={stats.netAvgR === null ? '—' : `${signed(stats.netAvgR)}R`} tone={stats.netAvgR === null ? undefined : stats.netAvgR > 0 ? 'up' : 'down'} />
              <Kpi label={tr('Custo por trade')} value={`${stats.avgCostR.toFixed(2)}R`} />
            </div>
          )}
          {pause.active && (
            <div className="mt-2 rounded-md border border-warn/60 bg-warn/10 px-2 py-1.5 text-[11px] text-warn" data-testid="bt-pause">
              ⏸ {pause.byStreak ? tr('{0} perdas seguidas', pause.streak) : tr('o dia vai em {0}R', pause.dayR.toFixed(1))}
              {pause.byStreak && pause.byDay ? ` · ${tr('o dia vai em {0}R', pause.dayR.toFixed(1))}` : ''}. {tr('Pára e revê antes do próximo trade.')}
            </div>
          )}
          {confidence && <ConfidenceView c={confidence} />}
          {sym && <CostRow sym={sym} cost={cost} custom={custom} />}
          {stats.open > 0 && <div className="mt-1.5 text-[11px] text-muted">{stats.open} {stats.open === 1 ? tr('caixa aberta') : tr('caixas abertas')} {tr('(entrou, ainda sem alvo nem stop).')}</div>}
          <div className="mt-2 text-[11px] text-muted">{tr('R acumulado')}</div>
          <Curve curve={stats.curve} />
          {closed > 0 && (
            <>
              <div className="mt-1 mb-1 text-[11px] text-muted">{tr('Últimos trades')}</div>
              <ul className="space-y-0.5 text-[12px]" data-testid="backtest-trades">
                {stats.trades
                  .slice(-8)
                  .reverse()
                  .map((t) => (
                    <li key={t.id} className="flex items-center justify-between rounded px-1.5 py-0.5 hover:bg-hover">
                      <span className="text-muted tnum">{fmtDateTime(t.endTime, tz)}</span>
                      <span>{t.long ? tr('Longa') : tr('Curta')}</span>
                      <span className={cn('font-semibold tnum', t.win ? 'text-up' : 'text-down')}>{signed(t.r)}R</span>
                    </li>
                  ))}
              </ul>
            </>
          )}
          {closed + stats.open > 0 && (
            <div className="mt-2 grid grid-cols-1 gap-1">
              {(
                [
                  ['whatif', tr('E se o alvo fosse…?')],
                  ['sessions', tr('Diário por sessão')],
                  ['consistency', tr('Estou a seguir as mesmas regras?')],
                  ['halves', tr('Primeira metade contra a segunda')],
                  ['rules', tr('Regras e etiquetas')],
                  ['prop', tr('Simulador de prop firm')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-expanded={view === id}
                  onClick={() => setView((v) => (v === id ? null : id))}
                  className="w-full rounded-md border border-line px-2 py-1 text-left text-[12px] font-medium hover:bg-hover"
                  data-testid={id === 'whatif' ? 'bt-whatif-toggle' : `bt-${id}-toggle`}
                >
                  {view === id ? '▲ ' : '▼ '}
                  {label}
                </button>
              ))}
            </div>
          )}
          {rows && <WhatIf rows={rows} net={stats.avgCostR > 0} beAt={be.at} beCost={be.withCost} beRows={beRows} onBe={(at, withCost) => setBe({ at, withCost })} />}
          {entryRows && <EntryWhatIf rows={entryRows} base={entryBase} onBase={setEntryBase} net={stats.avgCostR > 0} />}
          {halves && <HalvesView h={halves} />}
          {ruleJ && tagsJ && <RulesView j={ruleJ} tags={tagsJ} labelOf={(id) => tr(checklist.find((c) => c.id === id)?.label ?? id)} />}
          {open && view === 'prop' && <PropView trades={stats.trades} />}
          {sessions && <Sessions j={sessions} />}
          {consistency && <ConsistencyView c={consistency} tz={tz} />}
          {closed > 0 && (
            <button
              type="button"
              onClick={() => {
                const blob = new Blob([tradesToCsv(stats.trades, sym?.name ?? symbolId)], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `replayx-trades-${(sym?.name ?? 'simbolo').replace(/[^A-Za-z0-9]/g, '')}-${new Date().toISOString().slice(0, 10)}.csv`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
              className="mt-1 w-full rounded-md border border-line px-2 py-1 text-left text-[12px] font-medium hover:bg-hover"
              data-testid="bt-export"
            >
              ⬇ {tr('Exportar os trades (CSV)')}
            </button>
          )}
          <p className="mt-2 text-[10px] leading-snug text-faint">{tr('Conta só as caixas em que o preço tocou na entrada e depois chegou ao alvo (+RR) ou ao stop (−1R); se a mesma vela toca nos dois, conta o stop. Vale para este símbolo e para as velas até à margem direita de cada caixa.')}</p>
        </div>
      )}
      </div>
    </div>
  );
}
