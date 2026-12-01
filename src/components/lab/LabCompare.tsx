'use client';
import { useMemo, useRef, useState } from 'react';
import type { SymbolInfo } from '@/core/types';
import { dataFeed } from '@/core/feed/datafeed';
import { resolveSymbol } from '@/core/symbols';
import { cancelLab, listLabs } from '@/core/lab/client';
import { learnMarket, type labCost } from '@/core/lab/run';
import { labKey, putLab, useLab } from '@/store/lab';
import { cn } from '@/components/ui/cn';
import { tr } from '@/i18n';

/**
 * Comparar mercados e timeframes: cada mercado funciona de maneira diferente, e o mesmo mercado noutro timeframe
 * também. Mostra todos os modelos aprendidos lado a lado e aprende o mercado atual em vários timeframes de seguida.
 */

const TFS = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];
const signed = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;

export function LabCompare({ sym, cost, max }: { sym: SymbolInfo; cost: ReturnType<typeof labCost>; max: number }) {
  const version = useLab((s) => s.version);
  const running = useLab((s) => s.running);
  const [pick, setPick] = useState<string[]>(['5m', '15m', '30m', '1h']);
  const [status, setStatus] = useState<string | null>(null);
  const stopRef = useRef(false);

  const rows = useMemo(() => {
    void version;
    return listLabs()
      .filter((x) => !x.key.endsWith('|replay'))
      .map(({ key, res }) => {
        const [symbolId, tf] = key.split('|');
        const conf = res.rules.filter((r) => r.status === 'confirmed').length;
        const s = res.system;
        const tone = conf > 0 && s.mean > 0 && s.p < 0.05 && s.n >= 30 ? 'up' : s.mean > 0 ? 'warn' : 'down';
        return { key, name: resolveSymbol(symbolId).name, tf, res, conf, tone };
      })
      .sort((a, b) => (a.tone === b.tone ? b.res.system.mean - a.res.system.mean : a.tone === 'up' ? -1 : b.tone === 'up' ? 1 : a.tone === 'warn' ? -1 : 1));
  }, [version]);

  const supported = TFS.filter((tf) => dataFeed().supports(sym, tf));

  const runAll = async () => {
    if (running) return;
    stopRef.current = false;
    const list = pick.filter((tf) => supported.includes(tf));
    for (let i = 0; i < list.length && !stopRef.current; i++) {
      const tf = list[i];
      const key = labKey(sym.id, tf);
      useLab.setState({ running: key });
      setStatus(tr('A aprender {0} {1} ({2} de {3})…', sym.name, tf, i + 1, list.length));
      try {
        const r = await learnMarket(sym, tf, max, cost);
        if (r.ok) putLab(key, r.res);
        else setStatus(`${tf}: ${r.error}`);
      } catch {
        /* cancelado ou falhou: segue para o próximo */
      } finally {
        useLab.setState({ running: null });
      }
    }
    setStatus(stopRef.current ? tr('Parado.') : tr('Feito: compare na tabela.'));
  };

  const stop = () => {
    stopRef.current = true;
    cancelLab();
    useLab.setState({ running: null });
  };

  return (
    <div className="space-y-3" data-testid="lab-compare">
      <div className="rounded-md border border-line p-2.5 text-[12px]">
        <div className="mb-1.5 font-semibold">{tr('Aprender {0} em vários timeframes', sym.name)}</div>
        <div className="flex flex-wrap items-center gap-2">
          {TFS.map((tf) => (
            <label key={tf} className={cn('flex items-center gap-1', !supported.includes(tf) && 'opacity-40')}>
              <input
                type="checkbox"
                disabled={!supported.includes(tf) || !!running}
                checked={pick.includes(tf) && supported.includes(tf)}
                onChange={(e) => setPick((p) => (e.target.checked ? [...p, tf] : p.filter((x) => x !== tf)))}
                data-testid={`lab-cmp-${tf}`}
              />
              {tf}
            </label>
          ))}
          {running ? (
            <button type="button" onClick={stop} className="ml-auto h-7 rounded border border-line px-2.5 hover:bg-hover">
              {tr('Parar')}
            </button>
          ) : (
            <button type="button" onClick={() => void runAll()} disabled={!pick.length} className="ml-auto h-7 rounded-md bg-accent px-3 font-semibold text-on-accent hover:bg-accent-hover" data-testid="lab-cmp-run">
              {tr('Aprender os escolhidos')}
            </button>
          )}
        </div>
        {status && (
          <div className="mt-1.5 text-[11px] text-muted" data-testid="lab-cmp-status">
            {status}
          </div>
        )}
      </div>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-[12px] tnum" data-testid="lab-cmp-table">
            <thead className="text-[11px] text-muted">
              <tr className="text-right">
                <th className="border-b border-line pr-2 pb-1.5 text-left font-normal">{tr('Mercado')}</th>
                <th className="border-b border-line px-2 pb-1.5 font-normal">{tr('Trades')}</th>
                <th className="border-b border-line px-2 pb-1.5 font-normal">{tr('Acerto')}</th>
                <th className="border-b border-line px-2 pb-1.5 font-normal">{tr('R por trade')}</th>
                <th className="border-b border-line px-2 pb-1.5 font-normal">{tr('R total')}</th>
                <th className="border-b border-line px-2 pb-1.5 font-normal" title={tr('Regras confirmadas fora da amostra')}>
                  {tr('Regras')}
                </th>
                <th className="border-b border-line pb-1.5 pl-2 text-left font-normal">{tr('Veredicto')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="text-right" data-testid="lab-cmp-row">
                  <td className="py-1.5 pr-2 text-left whitespace-nowrap">
                    <b>{r.name}</b> <span className="text-muted">{r.tf}</span>
                  </td>
                  <td className="px-2 py-1.5">{r.res.system.n}</td>
                  <td className="px-2 py-1.5">{r.res.system.n ? `${Math.round((r.res.system.wins / r.res.system.n) * 100)}%` : '—'}</td>
                  <td className={cn('px-2 py-1.5 font-semibold', r.res.system.mean > 0 ? 'text-up' : 'text-down')}>{signed(r.res.system.mean)}R</td>
                  <td className={cn('px-2 py-1.5', r.res.system.total > 0 ? 'text-up' : 'text-down')}>{signed(r.res.system.total)}R</td>
                  <td className="px-2 py-1.5">{r.conf}</td>
                  <td className={cn('py-1.5 pl-2 text-left whitespace-nowrap', r.tone === 'up' ? 'text-up' : r.tone === 'warn' ? 'text-warn' : 'text-down')}>
                    {r.tone === 'up' ? tr('vantagem com prova') : r.tone === 'warn' ? tr('promissor, sem prova') : tr('sem vantagem')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-md border border-line p-3 text-[12px] text-muted">{tr('Ainda não há mercados aprendidos.')}</div>
      )}
      <p className="text-[11px] leading-relaxed text-faint">
        {tr('Cada linha é o sistema a operar só com o que sabia em cada momento, já com custos. Um mercado ou timeframe sem vantagem não é para operar com estas regras, por melhor que pareça noutro.')}
      </p>
    </div>
  );
}
