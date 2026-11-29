'use client';
import { useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

export interface Pos {
  x: number;
  y: number;
}

/**
 * Arrastar um elemento dentro do pai (posição em px a partir do canto superior esquerdo do pai). Devolve a posição
 * durante o arrasto (`drag`) e o gestor para a pega. Ao largar chama `onCommit` com a posição final (só se mexeu).
 */
export function useDragPos(elRef: RefObject<HTMLElement | null>, onCommit: (p: Pos) => void) {
  const [drag, setDrag] = useState<Pos | null>(null);
  const onGrip = (e: ReactPointerEvent) => {
    const el = elRef.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    e.preventDefault();
    e.stopPropagation();
    const pr = parent.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    let last: Pos = { x: r.left - pr.left, y: r.top - pr.top };
    let moved = false;
    const move = (ev: PointerEvent) => {
      moved = true;
      last = {
        x: Math.max(0, Math.min(Math.max(0, pr.width - r.width), ev.clientX - pr.left - dx)),
        y: Math.max(0, Math.min(Math.max(0, pr.height - r.height), ev.clientY - pr.top - dy)),
      };
      setDrag(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDrag(null);
      if (moved) onCommit(last);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return { drag, onGrip };
}
