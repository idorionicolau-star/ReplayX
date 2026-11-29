'use client';
import { useRef, useState } from 'react';
import { ClipboardCheck, X } from 'lucide-react';
import { IconButton } from '@/components/ui/Button';
import { Popover } from '@/components/ui/Popover';
import { useDrawings } from '@/store/drawings';
import { useSettings } from '@/store/settings';
import { uid } from '@/lib/uid';
import type { Drawing } from '@/chart/drawings/types';
import { cn } from '@/components/ui/cn';
import { tr } from '@/i18n';

/**
 * Regras e etiquetas de uma caixa de posição: marcas o que cumpriste antes de entrar (checklist), o contexto (etiquetas) e
 * uma nota. O backtest usa isto para ver se cumprir as regras compensa e em que contexto ganhas ou perdes.
 */
export function BoxRules({ symbolId, d }: { symbolId: string; d: Drawing }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState(false);
  const checklist = useSettings((s) => s.checklist);
  const tagOptions = useSettings((s) => s.tagOptions);
  const set = useSettings((s) => s.set);
  const data = d.data!;
  const checks = data.checks ?? [];
  const tags = data.tags ?? [];
  const patch = (p: Partial<NonNullable<Drawing['data']>>) => useDrawings.getState().update(symbolId, d.id, { data: { ...data, ...p } });
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const done = checklist.filter((i) => checks.includes(i.id)).length;
  const addItem = () => {
    const label = prompt(tr('Novo item da checklist'))?.trim();
    if (label) set({ checklist: [...checklist, { id: uid('c'), label }] });
  };
  const addTag = () => {
    const label = prompt(tr('Nova etiqueta de contexto'))?.trim();
    if (label && !tagOptions.includes(label)) set({ tagOptions: [...tagOptions, label] });
  };
  return (
    <>
      <IconButton ref={ref} size="sm" label={tr('Regras e etiquetas desta caixa')} active={open || checks.length > 0 || tags.length > 0} onClick={() => setOpen((o) => !o)} data-testid="box-rules">
        <ClipboardCheck size={15} />
        {checks.length > 0 && <span className="ml-0.5 text-[10px] font-semibold tnum">{done}/{checklist.length}</span>}
      </IconButton>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} placement="bottom-end" className="w-[260px] p-2">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[12px] font-semibold">{tr('Regras antes de entrar')}</span>
          <button type="button" className="text-[11px] text-muted underline-offset-2 hover:underline" onClick={() => setEdit((e) => !e)} data-testid="box-rules-edit">
            {edit ? tr('Pronto') : tr('Editar listas')}
          </button>
        </div>
        <ul className="space-y-0.5" data-testid="box-checklist">
          {checklist.map((it) => (
            <li key={it.id} className="flex items-center gap-1.5">
              <label className="flex flex-1 cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-[12px] hover:bg-hover">
                <input type="checkbox" checked={checks.includes(it.id)} onChange={() => patch({ checks: toggle(checks, it.id) })} data-testid={`box-check-${it.id}`} />
                {tr(it.label)}
              </label>
              {edit && (
                <button type="button" aria-label={tr('Remover')} className="text-muted hover:text-down" onClick={() => set({ checklist: checklist.filter((x) => x.id !== it.id) })}>
                  <X size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
        {edit && (
          <button type="button" className="mt-1 text-[11px] text-accent" onClick={addItem}>
            + {tr('Adicionar item')}
          </button>
        )}
        <div className="mt-2 mb-1 text-[12px] font-semibold">{tr('Contexto')}</div>
        <div className="flex flex-wrap gap-1" data-testid="box-tags">
          {tagOptions.map((g) => (
            <span key={g} className="inline-flex items-center">
              <button
                type="button"
                onClick={() => patch({ tags: toggle(tags, g) })}
                className={cn('rounded-full border px-2 py-0.5 text-[11px]', tags.includes(g) ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:bg-hover')}
                data-testid={`box-tag-${g}`}
              >
                {tr(g)}
              </button>
              {edit && (
                <button type="button" aria-label={tr('Remover')} className="ml-0.5 text-muted hover:text-down" onClick={() => set({ tagOptions: tagOptions.filter((x) => x !== g) })}>
                  <X size={12} />
                </button>
              )}
            </span>
          ))}
          {edit && (
            <button type="button" className="px-1 text-[11px] text-accent" onClick={addTag}>
              + {tr('etiqueta')}
            </button>
          )}
        </div>
        {data.labelOffsets && Object.keys(data.labelOffsets).length > 0 && (
          <button type="button" className="mt-2 block text-[11px] text-muted underline-offset-2 hover:underline" onClick={() => patch({ labelOffsets: undefined })} data-testid="box-reset-labels">
            {tr('Repor a posição dos campos Alvo, Stop e RR')}
          </button>
        )}
        <input
          defaultValue={data.note ?? ''}
          onBlur={(e) => e.target.value.trim() !== (data.note ?? '') && patch({ note: e.target.value.trim() })}
          placeholder={tr('Nota (porque entrei?)')}
          className="mt-2 h-7 w-full rounded border border-line bg-transparent px-2 text-[12px]"
          data-testid="box-note"
        />
      </Popover>
    </>
  );
}
