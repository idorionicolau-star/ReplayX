'use client';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { createReplaySync, type ReplayBridge, type ReplayShare } from '@/core/replaySync';
import { replay, useReplay } from '@/replay/engine';
import { useWorkspace } from '@/store/workspace';
import { useSettings } from '@/store/settings';
import { toast } from '@/components/ui/Toast';
import { uid } from './uid';
import { tr } from '@/i18n';

/**
 * Ligação do replay à conta (Firestore, replayx_users/{uid}/state/replay): o estado do replay (vela, símbolo, timeframe,
 * velocidade, a tocar) sobe de 2 em 2 s e chega ao outro aparelho em tempo real (onSnapshot). Ver `core/replaySync.ts`.
 */

let stop: (() => void) | null = null;

function local(): Omit<ReplayShare, 'dev' | 'at'> {
  const rs = useReplay.getState();
  const ws = useWorkspace.getState();
  const cfg = ws.charts[ws.active] ?? ws.charts[0];
  const on = rs.active && !rs.selecting && rs.cursor !== null;
  // fora do replay não se partilha símbolo nem timeframe (cada aparelho navega à sua maneira)
  return { active: on, cursor: on ? rs.cursor : null, start: on ? rs.start : null, playing: on && rs.playing, speedMs: rs.speedMs, stepTf: rs.stepTf, symbolId: on ? cfg.symbolId : '', tf: on ? cfg.tf : '' };
}

let lastToast = 0;

async function apply(r: ReplayShare): Promise<void> {
  const rs = useReplay.getState();
  if (!r.active) {
    if (rs.active) replay.exit();
    return;
  }
  replay.pause();
  const ws = useWorkspace.getState();
  const cfg = ws.charts[ws.active] ?? ws.charts[0];
  const symbolChanged = !!cfg && (cfg.symbolId !== r.symbolId || cfg.tf !== r.tf);
  if (symbolChanged && r.symbolId) ws.updateChart(ws.active, { symbolId: r.symbolId, tf: r.tf });
  useReplay.setState({ speedMs: r.speedMs, stepTf: r.stepTf, active: true, selecting: false, start: r.start, ended: false, error: null });
  if (r.cursor !== null && (rs.cursor !== r.cursor || !rs.active || symbolChanged)) await replay.moveTo(r.cursor);
  // o gráfico troca de símbolo num efeito do React: reaplica o cursor quando já trocou
  if (symbolChanged) setTimeout(() => void replay.refresh(), 700);
  if (Date.now() - lastToast > 60_000) {
    lastToast = Date.now();
    toast(tr('Replay sincronizado com outro aparelho da conta.'), { kind: 'info', duration: 2500 });
  }
}

export function startReplaySync(uidStr: string) {
  stopReplaySync();
  const device = uid('d');
  const ref = doc(db(), 'replayx_users', uidStr, 'state', 'replay');
  const on = () => useSettings.getState().liveSync;
  const bridge: ReplayBridge = {
    device,
    now: () => Date.now(),
    read: local,
    apply: (r) => (on() ? apply(r) : undefined),
    write: (s) => {
      if (!on()) return;
      void setDoc(ref, { data: JSON.stringify(s), updatedAt: s.at, savedAt: Date.now() }).catch(() => undefined);
    },
    busy: () => useReplay.getState().busy,
  };
  const sync = createReplaySync(bridge);
  let first = true;
  const unsubSnap = onSnapshot(
    ref,
    (snap) => {
      if (snap.metadata.hasPendingWrites || !snap.exists()) {
        first = false;
        return;
      }
      try {
        const r = JSON.parse((snap.data() as { data: string }).data) as ReplayShare;
        const initial = first;
        first = false;
        if (on()) void sync.remote(r, initial);
      } catch {
        /* documento ilegível: ignora */
      }
    },
    () => undefined,
  );
  let wasBusy = useReplay.getState().busy;
  const unsubReplay = useReplay.subscribe((s) => {
    sync.localChanged();
    if (wasBusy && !s.busy) sync.idle();
    wasBusy = s.busy;
  });
  const unsubWs = useWorkspace.subscribe(() => sync.localChanged());
  stop = () => {
    sync.stop();
    unsubSnap();
    unsubReplay();
    unsubWs();
  };
}

export function stopReplaySync() {
  stop?.();
  stop = null;
}
