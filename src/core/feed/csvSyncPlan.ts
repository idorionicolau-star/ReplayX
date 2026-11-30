/**
 * Que séries importadas sobem para a nuvem e quais descem, comparando o que há neste dispositivo com o que há na conta.
 * Datas = `savedAt` (quando a série foi guardada). `syncedAt` é o `savedAt` da cópia da nuvem com que este dispositivo
 * ficou igual da última vez: sem ele, não se sabe se algum dos lados mudou.
 */
export interface LocalItem {
  ticker: string;
  savedAt: number;
  sync: boolean;
  syncedAt?: number;
}

export interface RemoteItem {
  ticker: string;
  savedAt: number;
}

export type SyncAction = { type: 'upload' | 'download' | 'unsync'; ticker: string };

export function planCsvSync(local: readonly LocalItem[], remote: readonly RemoteItem[]): SyncAction[] {
  const actions: SyncAction[] = [];
  const rem = new Map(remote.map((r) => [r.ticker, r]));
  const loc = new Map(local.map((l) => [l.ticker, l]));
  // na nuvem e não aqui: é de outro aparelho da mesma conta, traz-se
  for (const r of remote) if (!loc.has(r.ticker)) actions.push({ type: 'download', ticker: r.ticker });
  for (const l of local) {
    if (!l.sync) continue;
    const r = rem.get(l.ticker);
    if (!r) {
      // já esteve sincronizada e desapareceu da nuvem (apagada noutro aparelho): não se apaga aqui, só deixa de sincronizar
      actions.push(l.syncedAt ? { type: 'unsync', ticker: l.ticker } : { type: 'upload', ticker: l.ticker });
      continue;
    }
    const localChanged = l.syncedAt === undefined || l.savedAt > l.syncedAt;
    const remoteChanged = l.syncedAt === undefined || r.savedAt !== l.syncedAt;
    if (localChanged && remoteChanged) {
      // os dois mudaram (ou é a primeira vez): ganha a mais recente
      if (l.savedAt !== r.savedAt) actions.push({ type: l.savedAt > r.savedAt ? 'upload' : 'download', ticker: l.ticker });
    } else if (localChanged) actions.push({ type: 'upload', ticker: l.ticker });
    else if (remoteChanged) actions.push({ type: 'download', ticker: l.ticker });
  }
  return actions;
}
