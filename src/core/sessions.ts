import { tr } from '@/i18n';

/**
 * Sessões de negociação (aproximadas, em UTC; mudam uma hora com o horário de verão, por isso são só um guia):
 * Ásia 00–07, Londres 07–12, Londres + Nova Iorque 12–16 (a de mais volume), Nova Iorque 16–21 e fora de horas 21–24.
 */
export type SessionId = 'asia' | 'london' | 'overlap' | 'ny' | 'off';

export const SESSION_IDS: readonly SessionId[] = ['asia', 'london', 'overlap', 'ny', 'off'];

const STARTS: { id: SessionId; from: number }[] = [
  { id: 'asia', from: 0 },
  { id: 'london', from: 7 },
  { id: 'overlap', from: 12 },
  { id: 'ny', from: 16 },
  { id: 'off', from: 21 },
];

/** Sessão a que pertence um instante (segundos UNIX), pela hora UTC. */
export function sessionOf(timeSec: number): SessionId {
  const h = new Date(timeSec * 1000).getUTCHours();
  let cur: SessionId = 'asia';
  for (const s of STARTS) if (h >= s.from) cur = s.id;
  return cur;
}

export function sessionLabel(id: SessionId): string {
  switch (id) {
    case 'asia':
      return tr('Ásia');
    case 'london':
      return tr('Londres');
    case 'overlap':
      return tr('Londres + Nova Iorque');
    case 'ny':
      return tr('Nova Iorque');
    case 'off':
      return tr('Fora de horas');
  }
}

/** Horas UTC da sessão, para mostrar ao lado do nome (ex.: "07–12"). */
export function sessionHours(id: SessionId): string {
  const i = STARTS.findIndex((s) => s.id === id);
  const to = i + 1 < STARTS.length ? STARTS[i + 1].from : 24;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(STARTS[i].from)}–${p(to)}`;
}
