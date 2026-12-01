'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileUp, Trash2, X } from 'lucide-react';
import { useUi } from '@/store/ui';
import { useWorkspace } from '@/store/workspace';
import { addCsvSeries, csvTicker, initCsv, listCsv, removeCsvSeries, setCsvSync, syncFlag, type CsvMeta } from '@/core/feed/csv';
import { combineParsed, CSV_TFS, parseBarsCsv, type CsvParseResult } from '@/core/csvImport';
import type { AssetClass } from '@/core/types';
import { Spinner } from '@/components/ui/Spinner';
import { toast } from '@/components/ui/Toast';
import { useAuth } from '@/lib/auth';
import { removeFromCloud, syncCsvNow, useCsvSync } from '@/lib/csvCloud';
import { cn } from '@/components/ui/cn';
import { tr } from '@/i18n';

const CLASSES: { id: AssetClass; label: string }[] = [
  { id: 'forex', label: 'Forex' },
  { id: 'commodities', label: tr('Ouro e metais') },
  { id: 'indices', label: tr('Índices') },
  { id: 'crypto', label: tr('Cripto') },
  { id: 'stocks', label: tr('Ações') },
];

/** Fusos mais comuns (o servidor do MT5 costuma estar em UTC+2 no inverno e UTC+3 no verão). */
const OFFSETS: { v: number; label: string }[] = [
  { v: 0, label: 'UTC' },
  { v: 1, label: 'UTC+1' },
  { v: 2, label: tr('UTC+2 (servidor MT5 no inverno)') },
  { v: 3, label: tr('UTC+3 (servidor MT5 no verão)') },
  { v: 4, label: 'UTC+4' },
  { v: -4, label: 'UTC−4' },
  { v: -5, label: tr('UTC−5 (Nova Iorque no inverno)') },
  { v: -6, label: 'UTC−6' },
  { v: 8, label: 'UTC+8' },
];

const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

export function CsvImport() {
  const open = useUi((s) => s.csvImport);
  useEffect(() => {
    void initCsv();
  }, []);
  if (!open || typeof document === 'undefined') return null;
  return <CsvImportDialog />;
}

function CsvImportDialog() {
  const close = () => useUi.getState().set({ csvImport: false });
  const [files, setFiles] = useState<{ name: string; text: string }[] | null>(null);
  const [progress, setProgress] = useState('');
  const [fileName, setFileName] = useState('');
  const [name, setName] = useState('');
  const [cls, setCls] = useState<AssetClass>('forex');
  const [offset, setOffset] = useState(0);
  const [tf, setTf] = useState<string>('');
  const [res, setRes] = useState<CsvParseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [doneKey, setDoneKey] = useState('');
  const [fileId, setFileId] = useState(0);
  const [saving, setSaving] = useState(false);
  const [cloud, setCloud] = useState(false);
  const user = useAuth((s) => s.user);
  const canCloud = !!user && !user.guest;
  const cloudStatus = useCsvSync();
  const [mine, setMine] = useState<CsvMeta[]>([]);
  const [sure, setSure] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    void initCsv().then(() => setMine(listCsv()));
  }, []);
  useEffect(refresh, [refresh]);

  // lê outra vez quando muda o fuso ou o intervalo (deixa o ecrã respirar antes: ficheiros grandes demoram)
  useEffect(() => {
    if (files === null) return;
    const key = `${fileId}|${offset}|${tf}`;
    let alive = true;
    const run = async () => {
      await new Promise((r) => setTimeout(r, 30));
      const parts: { name: string; res: CsvParseResult }[] = [];
      for (let i = 0; i < files.length; i++) {
        if (!alive) return;
        if (files.length > 1) setProgress(tr('A ler o ficheiro {0} de {1}…', i + 1, files.length));
        await new Promise((r) => setTimeout(r, 0)); // deixa o ecrã mostrar o progresso
        parts.push({ name: files[i].name, res: parseBarsCsv(files[i].text, { utcOffsetHours: offset, tf: tf || undefined }) });
      }
      if (!alive) return;
      setRes(combineParsed(parts));
      setProgress('');
      setDoneKey(key);
    };
    void run();
    return () => {
      alive = false;
    };
  }, [files, offset, tf, fileId]);
  const busy = loading || (files !== null && doneKey !== `${fileId}|${offset}|${tf}`);

  const pick = async (list: FileList | null) => {
    const picked = list ? [...list] : [];
    if (!picked.length) return;
    setLoading(true);
    setRes(null);
    try {
      const read: { name: string; text: string }[] = [];
      for (let i = 0; i < picked.length; i++) {
        if (picked.length > 1) setProgress(tr('A abrir o ficheiro {0} de {1}…', i + 1, picked.length));
        read.push({ name: picked[i].name, text: await picked[i].text() });
      }
      read.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      setFileName(read.length > 1 ? tr('{0} ficheiros', read.length) : read[0].name);
      setName(csvTicker(read[0].name.replace(/\.[^.]+$/, '')));
      setTf('');
      setFiles(read);
      setFileId((n) => n + 1);
    } catch {
      toast(tr('Não consegui abrir o ficheiro.'), { kind: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const ticker = csvTicker(name);
  const effTf = tf || res?.tf || '';
  const canSave = !busy && !!res && !res.error && res.bars.length > 1 && !!ticker && !!effTf && !saving;

  const save = async () => {
    if (!res || !canSave) return;
    setSaving(true);
    try {
      const { info, merged } = await addCsvSeries({ name: ticker, assetClass: cls, tf: effTf, bars: res.bars, precision: res.precision, hasVolume: res.hasVolume });
      if (canCloud) {
        if (cloud) setCsvSync(info.ticker, true);
        if (cloud || syncFlag(info.ticker).sync) void syncCsvNow();
      }
      toast(merged ? tr('{0}: velas juntadas às que já tinha.', info.name) : tr('{0} importado: {1} velas.', info.name, res.bars.length.toLocaleString('pt-PT')), { kind: 'success' });
      useWorkspace.getState().setSymbol(info.id, useUi.getState().symbolSearch.chart);
      close();
    } catch {
      toast(tr('Não consegui guardar (sem espaço no navegador?).'), { kind: 'error' });
      setSaving(false);
    }
  };

  const del = async (m: CsvMeta) => {
    if (sure !== m.ticker) {
      setSure(m.ticker);
      return;
    }
    // se estava na nuvem, apaga-se de lá também (antes de perder o interruptor)
    if (m.sync) await removeFromCloud(m.ticker).catch(() => toast(tr('Não consegui apagar da nuvem: apague-a depois, ligado à internet.'), { kind: 'error' }));
    await removeCsvSeries(m.ticker);
    setSure(null);
    refresh();
  };

  const toggleSync = (m: CsvMeta, on: boolean) => {
    setCsvSync(m.ticker, on);
    refresh();
    if (on) void syncCsvNow().then(refresh);
  };

  const field = 'h-8 rounded-md border border-line bg-bg px-2 text-[13px] outline-none focus:border-accent';

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-2 pt-[5vh] sm:p-6 sm:pt-[8vh]" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="flex max-h-[88vh] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-line bg-elev shadow-pop animate-pop" role="dialog" aria-label={tr('Importar velas (CSV)')} data-testid="csv-dialog">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
          <FileUp size={18} className="text-muted" />
          <div className="flex-1 text-[15px] font-semibold">{tr('Importar velas (CSV)')}</div>
          <button type="button" aria-label={tr('Fechar')} onClick={close} className="rounded-md p-1 text-muted hover:bg-hover hover:text-text">
            <X size={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-[13px]">
          <p className="text-muted">
            {tr('Um ou vários ficheiros de velas (OHLC), por exemplo um por ano, exportados do MetaTrader 5 (Ver → Símbolos → Barras → Exportar), TradingView e outros. Fica só neste dispositivo: não é enviado a nenhum servidor.')}
          </p>
          <div>
            <input ref={fileRef} type="file" multiple accept=".csv,.txt,text/csv,text/plain" className="hidden" data-testid="csv-file" onChange={(e) => void pick(e.target.files)} />
            <button type="button" onClick={() => fileRef.current?.click()} className="h-9 rounded-md bg-accent px-4 text-[13px] font-semibold text-on-accent hover:bg-accent-hover">
              {fileName ? tr('Escolher outros ficheiros') : tr('Escolher ficheiros CSV')}
            </button>
            {fileName && <span className="ml-3 text-muted">{fileName}</span>}
            {busy && <Spinner size={14} className="ml-3 inline text-muted" />}
            {busy && progress && <span className="ml-2 text-muted" data-testid="csv-progress">{progress}</span>}
          </div>

          {res?.error && (
            <div className="rounded-md border border-line bg-hover p-3 text-down" data-testid="csv-error">
              {res.error}
            </div>
          )}

          {res && !res.error && (
            <div className="space-y-3" data-testid="csv-preview">
              <div className="rounded-md border border-line bg-hover p-3">
                <div className="font-semibold" data-testid="csv-summary">
                  {tr('{0} velas · {1} → {2}', res.bars.length.toLocaleString('pt-PT'), day(res.bars[0].time), day(res.bars[res.bars.length - 1].time))}
                </div>
                <div className="text-muted">{tr('{0} casas decimais · volume: {1}', res.precision, res.hasVolume ? tr('sim') : tr('não'))}</div>
                {res.warnings.map((w) => (
                  <div key={w} className="mt-1 text-warn">
                    {w}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-muted">{tr('Nome do símbolo')}</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} className={field} data-testid="csv-name" maxLength={24} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted">{tr('Tipo de ativo')}</span>
                  <select value={cls} onChange={(e) => setCls(e.target.value as AssetClass)} className={field} data-testid="csv-class">
                    {CLASSES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted">{tr('Intervalo das velas')}</span>
                  <select value={effTf} onChange={(e) => setTf(e.target.value)} className={field} data-testid="csv-tf">
                    {!effTf && <option value="">{tr('Escolha…')}</option>}
                    {CSV_TFS.map((c) => (
                      <option key={c.tf} value={c.tf}>
                        {c.tf}
                        {c.tf === res.tf && !tf ? ` (${tr('deduzido')})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted">{tr('Hora do ficheiro')}</span>
                  <select value={offset} onChange={(e) => setOffset(Number(e.target.value))} className={field} data-testid="csv-offset">
                    {OFFSETS.map((o) => (
                      <option key={o.v} value={o.v}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-[12px] text-muted">
                {tr('A hora do MT5 é a do servidor da corretora, não a sua. Se as sessões (Londres, Nova Iorque) ficarem desencontradas, volte a importar com outro fuso. Importe o intervalo mais fino que tiver (M1): os maiores montam-se a partir dele.')}
              </p>
              <label className={cn('flex items-center gap-2 text-[12px]', !canCloud && 'opacity-50')} title={canCloud ? undefined : tr('Entre na sua conta para sincronizar.')}>
                <input type="checkbox" checked={cloud && canCloud} disabled={!canCloud} onChange={(e) => setCloud(e.target.checked)} data-testid="csv-cloud" />
                {tr('Sincronizar com a minha conta (para abrir no telemóvel)')}
              </label>
              <button type="button" disabled={!canSave} onClick={() => void save()} className={cn('h-9 rounded-md px-4 text-[13px] font-semibold text-on-accent', canSave ? 'bg-accent hover:brightness-110' : 'bg-accent/40')} data-testid="csv-save">
                {saving ? tr('A guardar…') : tr('Importar e abrir')}
              </button>
            </div>
          )}

          {mine.length > 0 && (
            <div className="border-t border-line pt-3">
              <div className="mb-2 text-[11px] font-semibold tracking-wide text-muted uppercase">{tr('Já importados')}</div>
              {cloudStatus.state === 'error' && cloudStatus.message && (
                <div className="mb-2 text-[12px] text-warn" data-testid="csv-cloud-error">
                  {cloudStatus.message}
                </div>
              )}
              {cloudStatus.state === 'syncing' && <div className="mb-2 text-[12px] text-muted">{tr('A sincronizar com a conta…')}</div>}
              {mine.map((m) => (
                <div key={m.id} className="flex h-9 items-center gap-3" data-testid={`csv-row-${m.ticker}`}>
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left hover:underline"
                    onClick={() => {
                      useWorkspace.getState().setSymbol(m.id, useUi.getState().symbolSearch.chart);
                      close();
                    }}
                  >
                    <b>{m.name}</b> <span className="text-muted">{m.tf} · {m.count.toLocaleString('pt-PT')} · {day(m.from)} → {day(m.to)}</span>
                  </button>
                  <label className={cn('flex shrink-0 items-center gap-1 text-[11px]', !canCloud && 'opacity-50')} title={canCloud ? tr('Guarda uma cópia comprimida na sua conta, só sua') : tr('Entre na sua conta para sincronizar.')}>
                    <input type="checkbox" checked={m.sync} disabled={!canCloud} onChange={(e) => toggleSync(m, e.target.checked)} data-testid={`csv-sync-${m.ticker}`} />
                    {tr('Sincronizar')}
                  </label>
                  <button type="button" onClick={() => void del(m)} className={cn('flex items-center gap-1 rounded px-2 py-1 text-[12px]', sure === m.ticker ? 'bg-down text-white' : 'text-muted hover:bg-hover hover:text-text')} aria-label={tr('Apagar')}>
                    <Trash2 size={14} />
                    {sure === m.ticker ? tr('Confirmar') : ''}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
