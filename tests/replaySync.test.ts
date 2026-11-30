import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReplaySync, FRESH_MS, IDLE_DEBOUNCE_MS, PLAY_THROTTLE_MS, type ReplayShare } from '@/core/replaySync';

type Local = Omit<ReplayShare, 'dev' | 'at'>;
const base: Local = { active: true, cursor: 1000, start: 900, playing: false, speedMs: 1000, stepTf: null, symbolId: 'DERIV:R_75', tf: '15m' };

function setup(device = 'pc') {
  let local: Local = { ...base };
  let busy = false;
  const writes: ReplayShare[] = [];
  const applied: ReplayShare[] = [];
  const bridge = {
    device,
    now: () => Date.now(),
    read: () => local,
    apply: async (r: ReplayShare) => {
      applied.push(r);
      local = { active: r.active, cursor: r.cursor, start: r.start, playing: false, speedMs: r.speedMs, stepTf: r.stepTf, symbolId: r.symbolId, tf: r.tf };
    },
    write: (s: ReplayShare) => void writes.push(s),
    busy: () => busy,
  };
  const sync = createReplaySync(bridge);
  return { sync, writes, applied, set: (p: Partial<Local>) => (local = { ...local, ...p }), get: () => local, setBusy: (v: boolean) => (busy = v) };
}
const remoteOf = (p: Partial<ReplayShare> = {}): ReplayShare => ({ ...base, dev: 'phone', at: Date.now(), ...p });

describe('replay em tempo real entre aparelhos', () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_700_000_000_000 }));
  afterEach(() => vi.useRealTimers());

  it('parado: agrupa mexidas seguidas e envia o estado final quase logo', () => {
    const t = setup();
    t.set({ cursor: 1100 });
    t.sync.localChanged();
    t.set({ cursor: 1200 });
    t.sync.localChanged();
    vi.advanceTimersByTime(IDLE_DEBOUNCE_MS - 1);
    expect(t.writes).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(t.writes).toHaveLength(1);
    expect(t.writes[0]).toMatchObject({ cursor: 1200, dev: 'pc' });
  });

  it('a tocar rápido: no máximo uma escrita de 2 em 2 segundos, com o cursor mais recente; ao parar envia logo', () => {
    const t = setup();
    t.set({ playing: true });
    for (let i = 1; i <= 50; i++) {
      t.set({ cursor: 1000 + i * 60 });
      t.sync.localChanged();
      vi.advanceTimersByTime(100); // 10 passos por segundo
    }
    // 5 s → 2 escritas (aos 2 s e aos 4 s), e não 50
    expect(t.writes.length).toBe(2);
    expect(t.writes[1].cursor).toBeGreaterThan(t.writes[0].cursor as number);
    t.set({ playing: false });
    t.sync.localChanged();
    vi.advanceTimersByTime(IDLE_DEBOUNCE_MS + 1);
    expect(t.writes.at(-1)).toMatchObject({ playing: false, cursor: 4000 });
    expect(PLAY_THROTTLE_MS).toBe(2000);
  });

  it('o eco das próprias escritas e o estado igual não geram escritas', async () => {
    const t = setup();
    t.set({ cursor: 1500 });
    t.sync.localChanged();
    vi.advanceTimersByTime(IDLE_DEBOUNCE_MS + 1);
    expect(t.writes).toHaveLength(1);
    await t.sync.remote({ ...t.writes[0] }); // o que escrevi volta pela nuvem
    expect(t.applied).toHaveLength(0);
    t.sync.localChanged(); // nada mudou
    vi.advanceTimersByTime(5000);
    expect(t.writes).toHaveLength(1);
  });

  it('o outro aparelho mexeu: aplica, para de tocar aqui e não devolve eco', async () => {
    const t = setup();
    t.set({ playing: true });
    await t.sync.remote(remoteOf({ cursor: 5000, playing: true, tf: '5m' }));
    expect(t.applied).toHaveLength(1);
    expect(t.get()).toMatchObject({ cursor: 5000, tf: '5m', playing: false });
    t.sync.localChanged(); // o replay local reagiu à mudança
    vi.advanceTimersByTime(5000);
    expect(t.writes).toHaveLength(0);
  });

  it('ignora estados mais antigos do que o último aplicado e ganha quem mexeu por último', async () => {
    const t = setup();
    const now = Date.now();
    await t.sync.remote(remoteOf({ at: now + 10, cursor: 7000 }));
    await t.sync.remote(remoteOf({ at: now + 5, cursor: 6000 })); // chegou fora de ordem
    expect(t.get().cursor).toBe(7000);
    // eu mexo agora; chega um estado do outro aparelho de ANTES do meu gesto: não o apaga
    vi.setSystemTime(now + 1000);
    t.set({ cursor: 8000 });
    t.sync.localChanged();
    await t.sync.remote(remoteOf({ at: now + 500, cursor: 7500 }));
    expect(t.get().cursor).toBe(8000);
    vi.advanceTimersByTime(IDLE_DEBOUNCE_MS + 1);
    expect(t.writes.at(-1)!.cursor).toBe(8000);
  });

  it('ao abrir a app só adota o replay de outro aparelho se for recente; o antigo fica só como referência', async () => {
    const t = setup();
    await t.sync.remote(remoteOf({ at: Date.now() - FRESH_MS - 1000, cursor: 9999 }), true);
    expect(t.applied).toHaveLength(0);
    await t.sync.remote(remoteOf({ at: Date.now() - 60_000, cursor: 4242 }), true);
    expect(t.applied).toHaveLength(1);
    expect(t.get().cursor).toBe(4242);
  });

  it('com um passo a meio espera e aplica o mais recente quando fica livre; o próprio aparelho é ignorado', async () => {
    const t = setup();
    t.setBusy(true);
    const now = Date.now();
    await t.sync.remote(remoteOf({ at: now + 1, cursor: 2000 }));
    await t.sync.remote(remoteOf({ at: now + 2, cursor: 3000 }));
    await t.sync.remote(remoteOf({ at: now + 3, cursor: 1, dev: 'pc' })); // o meu
    expect(t.applied).toHaveLength(0);
    t.setBusy(false);
    t.sync.idle();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.applied.map((a) => a.cursor)).toEqual([3000]);
  });

  it('terminar o replay no outro aparelho propaga-se (active=false)', async () => {
    const t = setup();
    await t.sync.remote(remoteOf({ active: false, cursor: null, start: null }));
    expect(t.get().active).toBe(false);
  });

  it('depois de parar não envia nem aplica nada', async () => {
    const t = setup();
    t.sync.stop();
    t.set({ cursor: 1 });
    t.sync.localChanged();
    await t.sync.remote(remoteOf({ cursor: 9 }));
    vi.advanceTimersByTime(5000);
    expect(t.writes).toHaveLength(0);
    expect(t.applied).toHaveLength(0);
  });
});
