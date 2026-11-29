'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpDown, Bell, Copy, Ellipsis, Eye, GripVertical, Lock, LockOpen, Settings2, Trash2, Send, Minus, Type } from 'lucide-react';
import { useDragPos } from '@/components/ui/useDragPos';
import { TemplateMenu } from './TemplateMenu';
import { BoxRules } from './BoxRules';
import { AngleMenu } from './AngleMenu';
import type { ChartController } from '@/chart/controller';
import { CHANNEL_DRAWINGS, LINE_DRAWINGS } from '@/core/alerts';
import { useDrawings } from '@/store/drawings';
import { useUi } from '@/store/ui';
import { toolDef } from '@/chart/drawings/tools';
import type { Drawing, DrawingStyle } from '@/chart/drawings/types';
import { ColorPicker } from '@/components/ui/ColorPicker';
import { Popover } from '@/components/ui/Popover';
import { MenuItem, MenuList } from '@/components/ui/Menu';
import { IconButton } from '@/components/ui/Button';
import { uid } from '@/lib/uid';
import { useSettings } from '@/store/settings';
import { flipPosition, positionSizing, sendPosition } from '@/trading/position';
import { useLotRule } from '@/trading/lotRule';
import { QtyStepper } from '@/components/ui/QtyStepper';
import { PctStepper } from '@/components/ui/PctStepper';
import { cn } from '@/components/ui/cn';
import { tr } from '@/i18n';

const DASH_ICONS = ['—', '- -', '···'];
const TEXT_TOOLS = new Set(['trendline', 'ray', 'extended', 'hline', 'hray', 'vline', 'rect', 'channel', 'arrowline', 'infoline', 'arrowup', 'arrowdown']);

export function DrawingToolbarFloat({ symbolId, ctrl }: { symbolId: string; ctrl: ChartController }) {
  const sel = useDrawings((s) => (s.selected?.symbolId === symbolId ? s.selected.id : null));
  const d = useDrawings((s) => (sel ? s.bySymbol[symbolId]?.find((x) => x.id === sel) : undefined));
  const widthRef = useRef<HTMLButtonElement>(null);
  const [widthOpen, setWidthOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const nearNew = useSettings((s) => s.floatNearMouse && !s.stayInDrawingMode);
  const nearClick = useSettings((s) => s.floatOnSelect);
  const boxRef = useRef<HTMLDivElement>(null);
  const fixedPos = useSettings((s) => s.floatBarPos);
  const setSettings = useSettings((s) => s.set);
  const { drag, onGrip } = useDragPos(boxRef, (p) => setSettings({ floatBarPos: p }));
  const [pos, setPos] = useState<{ id: string; left: number; top: number } | null>(null);
  const anchor = d && ctrl.floatAnchor?.id === d.id ? ctrl.floatAnchor : null;
  const nearMouse = anchor?.kind === 'click' ? nearClick : nearNew;
  // recém-terminado: a barra abre junto ao rato (no último clique), dentro do gráfico e sem tapar o ponto
  useLayoutEffect(() => {
    const box = boxRef.current;
    const host = box?.parentElement;
    if (!box || !host || !anchor || !nearMouse) {
      setPos(null);
      return;
    }
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const W = host.clientWidth;
    const H = host.clientHeight;
    const gap = window.matchMedia('(pointer: coarse)').matches ? 34 : 14;
    let left = anchor.x + gap;
    if (left + w > W - 8) left = anchor.x - w - gap;
    left = Math.max(8, Math.min(W - w - 8, left));
    let top = anchor.y - h - gap;
    if (top < 8) top = anchor.y + gap;
    top = Math.max(8, Math.min(H - h - 8, top));
    setPos({ id: anchor.id, left, top });
  }, [anchor, nearMouse, d?.id]);
  if (!d) return null;
  const def = toolDef(d.type);
  const st = useDrawings.getState();
  const setStyle = (patch: Partial<DrawingStyle>) => {
    st.update(symbolId, d.id, { style: { ...d.style, ...patch } });
    st.rememberStyle(d.type, patch);
  };
  const clone = () => {
    const shift = (d.points[1]?.time ?? d.points[0].time) - d.points[0].time || 0;
    const copy: Drawing = { ...structuredClone(d), id: uid('d'), createdAt: Date.now(), points: d.points.map((p) => ({ ...p, time: p.time + Math.abs(shift) * 0.25 })) };
    st.add(symbolId, copy);
    st.select({ symbolId, id: copy.id });
  };
  const isPosition = d.type === 'long' || d.type === 'short';
  const textTool = d.type === 'text' || d.type === 'note';
  const hasFill = d.style.fill !== undefined && d.type !== 'fib' && d.type !== 'fibext' && !isPosition;

  // a posição que escolheste (arrastando a pega) ganha à de origem e à junto do rato, até a repores com duplo clique na pega
  const placed = drag ?? fixedPos;
  const near = !placed && pos && pos.id === d.id;
  return (
    <div ref={boxRef} data-testid="drawing-float" data-near-mouse={near ? 'true' : undefined} className={cn('absolute z-20 flex max-w-[calc(100%-16px)] overflow-x-auto items-center gap-0.5 rounded-lg border border-line bg-elev p-1 shadow-pop', !placed && !near && 'top-12 left-1/2 -translate-x-1/2')} style={placed ? { left: placed.x, top: placed.y } : near && pos ? { left: pos.left, top: pos.top } : undefined} onPointerDown={(e) => e.stopPropagation()}>
      <span
        onPointerDown={onGrip}
        onDoubleClick={() => setSettings({ floatBarPos: null })}
        className="flex h-7 w-4 shrink-0 cursor-grab touch-none items-center justify-center text-faint active:cursor-grabbing"
        title={tr('Arrastar a barra (duplo toque para a repor)')}
        data-testid="float-grip"
      >
        <GripVertical size={14} />
      </span>
      <TemplateMenu symbolId={symbolId} d={d} compact />
      {!isPosition && <ColorPicker value={d.style.color} isAuto={d.style.color === 'auto'} onReset={() => setStyle({ color: 'auto' })} onChange={(c) => setStyle({ color: c })} label={tr('Cor da linha')} />}
      {hasFill && <ColorPicker value={d.style.fill || 'rgba(41,98,255,0.15)'} onChange={(c) => setStyle({ fill: c })} withAlpha label={tr('Preenchimento')} />}
      {textTool && <ColorPicker value={d.style.textColor ?? d.style.color} onChange={(c) => setStyle({ textColor: c })} label={tr('Cor do texto')} />}
      {!isPosition && !textTool && (
        <>
          <button ref={widthRef} type="button" title={tr('Espessura')} onClick={() => setWidthOpen((o) => !o)} className="flex h-7 items-center gap-1 rounded-md px-2 text-xs hover:bg-hover">
            <Minus size={14} strokeWidth={d.style.width + 1} /> {d.style.width}px
          </button>
          <Popover anchor={widthRef} open={widthOpen} onClose={() => setWidthOpen(false)} className="p-1">
            {[1, 2, 3, 4].map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => {
                  setStyle({ width: w });
                  setWidthOpen(false);
                }}
                className="flex h-8 w-28 items-center gap-2 rounded px-2 text-xs hover:bg-hover"
              >
                <span className="block w-12 rounded bg-text" style={{ height: w }} /> {w}px
              </button>
            ))}
          </Popover>
          <button type="button" title={tr('Estilo da linha')} onClick={() => setStyle({ dash: ((d.style.dash + 1) % 3) as 0 | 1 | 2 })} className="h-7 rounded-md px-2 font-mono text-xs hover:bg-hover">
            {DASH_ICONS[d.style.dash]}
          </button>
        </>
      )}
      {isPosition && d.data && <PositionControls symbolId={symbolId} d={d} />}
      {isPosition && d.data && <BoxRules symbolId={symbolId} d={d} />}
      {!d.pane && (LINE_DRAWINGS.has(d.type) || CHANNEL_DRAWINGS.has(d.type)) && (
        <IconButton size="sm" label={tr('Adicionar alerta neste desenho')} onClick={() => useUi.getState().set({ alertDraft: { symbolId, drawingId: d.id } })}>
          <Bell size={15} />
        </IconButton>
      )}
      {TEXT_TOOLS.has(d.type) && (
        <IconButton size="sm" label={tr('Texto na linha')} active={!!d.style.text} onClick={() => useUi.getState().set({ drawingSettings: { symbolId, id: d.id, tab: 'text' } })}>
          <Type size={15} />
        </IconButton>
      )}
      <AngleMenu symbolId={symbolId} d={d} ctrl={ctrl} />
      <IconButton ref={moreRef} size="sm" label={tr('Mais opções')} active={moreOpen} onClick={() => setMoreOpen((o) => !o)} data-testid="drawing-more">
        <Ellipsis size={16} />
      </IconButton>
      <Popover anchor={moreRef} open={moreOpen} onClose={() => setMoreOpen(false)} placement="bottom-end">
        <MenuList className="w-[210px]">
          <MenuItem icon={<Settings2 size={15} />} label={tr('Definições…')} onClick={() => (setMoreOpen(false), useUi.getState().set({ drawingSettings: { symbolId, id: d.id } }))} />
          <MenuItem icon={d.locked ? <Lock size={15} /> : <LockOpen size={15} />} label={d.locked ? tr('Desbloquear') : tr('Bloquear')} onClick={() => (setMoreOpen(false), st.update(symbolId, d.id, { locked: !d.locked }))} />
          <MenuItem icon={<Eye size={15} />} label={tr('Ocultar')} onClick={() => (setMoreOpen(false), st.update(symbolId, d.id, { hidden: true }))} />
          <MenuItem icon={<Copy size={15} />} label={tr('Clonar')} onClick={() => (setMoreOpen(false), clone())} />
        </MenuList>
      </Popover>
      <IconButton size="sm" label={tr('Remover (Delete)')} onClick={() => st.remove(symbolId, d.id)} className="hover:text-down">
        <Trash2 size={15} />
      </IconButton>
    </div>
  );
}

/** Posição longa/curta: inverter direção, calcular o lote (manual ou pelo risco e pelo stop) e enviar a ordem. */
function PositionControls({ symbolId, d }: { symbolId: string; d: Drawing }) {
  const rule = useLotRule(symbolId);
  const setTrading = useSettings((s) => s.setTrading);
  const defaultQty = useSettings((s) => s.trading.defaultQty);
  const defaultSizing = useSettings((s) => s.trading.sizing);
  const data = d.data!;
  const sizing = data.sizing ?? defaultSizing;
  const sz = positionSizing(symbolId, d);
  const long = d.type === 'long';
  const patch = (p: Partial<typeof data>) => useDrawings.getState().update(symbolId, d.id, { data: { ...data, ...p } });
  const seg = 'h-7 px-2 text-[11px] font-semibold';
  return (
    <>
      <IconButton size="sm" label={long ? tr('Compra: tocar para inverter para venda') : tr('Venda: tocar para inverter para compra')} onClick={() => flipPosition(symbolId, d)} data-testid="position-flip" className={long ? 'text-up' : 'text-down'}>
        <ArrowUpDown size={15} />
      </IconButton>
      <div className="flex overflow-hidden rounded-md border border-line" title={tr('Como calcular o lote')}>
        <button type="button" onClick={() => (patch({ sizing: 'qty', qty: sz?.qty ?? defaultQty }), setTrading({ sizing: 'qty' }))} className={cn(seg, sizing === 'qty' ? 'bg-accent text-on-accent' : 'hover:bg-hover')} data-testid="position-mode-lot">
          {tr('Lote')}
        </button>
        <button type="button" onClick={() => (patch({ sizing: 'risk' }), setTrading({ sizing: 'risk' }))} className={cn(seg, sizing === 'risk' ? 'bg-accent text-on-accent' : 'hover:bg-hover')} data-testid="position-mode-risk">
          {tr('Risco')}
        </button>
      </div>
      {sizing === 'qty' ? (
        <QtyStepper value={sz?.qty ?? defaultQty} rule={rule} onChange={(v) => (patch({ qty: v }), setTrading({ defaultQty: v }))} className="scale-90" />
      ) : (
        <PctStepper value={data.riskPct} onChange={(v) => (patch({ riskPct: v }), setTrading({ defaultRiskPct: v }))} />
      )}
      {sz && (
        <span className="px-1 text-[11px] whitespace-nowrap text-muted tnum" data-testid="position-info" title={tr('Mínimo {0} · passo {1} · máximo {2}', rule.min, rule.step, rule.max)}>
          {tr('Lote')} <b className="text-text">{sz.qtyText}</b> {tr('· risco')} <b className={sz.minExceeds ? 'text-warn' : 'text-text'}>{sz.risk.toFixed(2)}</b> ({sz.riskPct.toFixed(2)}%)
        </span>
      )}
      <button
        type="button"
        onClick={() => sendPosition(symbolId, d)}
        className={cn('flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold whitespace-nowrap text-white hover:brightness-110', long ? 'bg-up' : 'bg-down')}
        title={sz ? tr('{0}: envia a ordem com este stop e alvo', sz.label) : tr('Enviar ordem')}
        data-testid="position-send"
      >
        <Send size={13} /> {sz && sz.kind !== 'market' ? tr('Enviar {0}', sz.kind === 'limit' ? 'limite' : 'stop') : tr('Enviar')}
      </button>
    </>
  );
}
