/**
 * Replay em tempo real entre aparelhos (mesma conta). O que se partilha é pequeno: se há replay, a vela (cursor), o
 * símbolo, o timeframe, a velocidade e se está a tocar. Os dois aparelhos mandam: quem mexeu por último ganha e o outro
 * segue (um aparelho a tocar não deixa o outro tocar também: o que segue só acompanha o cursor).
 */
export interface ReplayShare {
  /** Aparelho que escreveu (para ignorar o próprio eco). */
  dev: string;
  /** Quando (ms) mudou no aparelho de origem. */
  at: number;
  active: boolean;
  cursor: number | null;
  start: number | null;
  /** O aparelho de origem está a tocar. */
  playing: boolean;
  speedMs: number;
  stepTf: string | null;
  symbolId: string;
  tf: string;
}

/** Enquanto toca atualiza-se de 2 em 2 segundos; parado, quase logo (agrupa gestos seguidos). */
export const PLAY_THROTTLE_MS = 2000;
export const IDLE_DEBOUNCE_MS = 300;
/** Ao abrir a app só se adota o replay de outro aparelho se for recente. */
export const FRESH_MS = 12 * 3600_000;

export interface ReplayBridge {
  device: string;
  now(): number;
  /** Estado local atual (sem `dev` e `at`). */
  read(): Omit<ReplayShare, 'dev' | 'at'>;
  /** Aplica o estado de outro aparelho. */
  apply(remote: ReplayShare): Promise<void> | void;
  /** Envia o estado local para a conta. */
  write(share: ReplayShare): void;
  /** O replay está a meio de um passo: espera para aplicar. */
  busy(): boolean;
}

const keyOf = (s: Omit<ReplayShare, 'dev' | 'at'>) => JSON.stringify([s.active, s.cursor, s.start, s.playing, s.speedMs, s.stepTf, s.symbolId, s.tf]);

export function createReplaySync(b: ReplayBridge) {
  let lastKey = '';
  let lastLocalAt = 0;
  let lastAppliedAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let applying = false;
  let pending: ReplayShare | null = null;
  let stopped = false;

  const flush = () => {
    timer = null;
    if (stopped) return;
    const s = b.read();
    lastKey = keyOf(s);
    b.write({ ...s, dev: b.device, at: b.now() });
  };

  /** Chamar sempre que o estado local pode ter mudado (cursor, símbolo, timeframe, velocidade…). */
  const localChanged = () => {
    if (applying || stopped) return;
    const s = b.read();
    if (keyOf(s) === lastKey) return;
    lastLocalAt = b.now();
    if (s.playing) {
      if (!timer) timer = setTimeout(flush, PLAY_THROTTLE_MS); // não se adia: cada 2 s sai o mais recente
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, IDLE_DEBOUNCE_MS);
  };

  /** Chega o estado de outro aparelho (já sem o eco das próprias escritas). `initial`: é o que já lá estava ao abrir. */
  const remote = async (r: ReplayShare, initial = false): Promise<void> => {
    if (stopped || r.dev === b.device) return;
    if (initial && b.now() - r.at > FRESH_MS) {
      lastAppliedAt = r.at; // fica como ponto de partida, sem mexer neste aparelho
      return;
    }
    if (r.at <= lastAppliedAt || r.at < lastLocalAt) return; // mais antigo, ou eu mexi depois: ganho eu
    if (b.busy() || applying) {
      pending = r;
      return;
    }
    applying = true;
    try {
      await b.apply(r);
    } finally {
      applying = false;
    }
    lastAppliedAt = r.at;
    lastKey = keyOf(b.read()); // o que ficou aqui já é o que lá está: nada a devolver
    const next = pending;
    pending = null;
    if (next && next.at > lastAppliedAt) await remote(next);
  };

  /** O replay acabou um passo: aplica o que ficou à espera. */
  const idle = () => {
    if (pending && !b.busy() && !applying) {
      const next = pending;
      pending = null;
      void remote(next);
    }
  };

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  };

  return { localChanged, remote, idle, stop };
}
