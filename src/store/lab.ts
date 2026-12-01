import { create } from 'zustand';
import { labKey, loadLab, saveLab, type SavedLab } from '@/core/lab/client';

/**
 * Modelos do laboratório em memória (lidos do dispositivo quando é preciso) e o estado da aprendizagem automática do
 * replay. Um só a aprender de cada vez.
 */
interface LabState {
  results: Record<string, SavedLab | null>;
  running: string | null;
  /** Mensagem da aprendizagem automática do replay. */
  auto: string | null;
  version: number;
}

export const useLab = create<LabState>(() => ({ results: {}, running: null, auto: null, version: 0 }));

export function getLab(key: string): SavedLab | null {
  const s = useLab.getState();
  if (key in s.results) return s.results[key];
  const r = loadLab(key);
  useLab.setState({ results: { ...s.results, [key]: r } });
  return r;
}

export function putLab(key: string, r: SavedLab) {
  saveLab(key, r);
  useLab.setState((s) => ({ results: { ...s.results, [key]: r }, version: s.version + 1 }));
}

export { labKey };
