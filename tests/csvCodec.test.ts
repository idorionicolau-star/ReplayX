import { describe, expect, it } from 'vitest';
import { CHUNK_BYTES, decodeSeries, encodeSeries, joinChunks, packSeries, splitChunks, unpackSeries } from '@/core/feed/csvCodec';
import type { Bar } from '@/core/types';

/** M1 de forex com fins de semana: passeio aleatório determinístico com 5 casas. */
function series(n: number, vol = false): Bar[] {
  const out: Bar[] = [];
  let t = Date.UTC(2024, 0, 2, 0, 0) / 1000;
  let p = 1.27;
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  for (let i = 0; i < n; i++) {
    const wd = new Date(t * 1000).getUTCDay();
    if (wd === 6) t += 2 * 86400;
    else if (wd === 0 && new Date(t * 1000).getUTCHours() < 22) t += 22 * 3600;
    const o = p;
    p = Math.round((p + rnd() * 0.0006) * 1e5) / 1e5;
    const hi = Math.round((Math.max(o, p) + Math.abs(rnd()) * 0.0003) * 1e5) / 1e5;
    const lo = Math.round((Math.min(o, p) - Math.abs(rnd()) * 0.0003) * 1e5) / 1e5;
    const b: Bar = { time: t, open: Math.round(o * 1e5) / 1e5, high: hi, low: lo, close: p };
    if (vol) b.volume = Math.floor(100 + Math.abs(rnd()) * 900);
    out.push(b);
    t += 60;
  }
  return out;
}

describe('codec das velas importadas (nuvem)', () => {
  it('ida e volta sem perdas, com e sem volume, e com diferentes casas decimais', () => {
    for (const vol of [false, true]) {
      const bars = series(5000, vol);
      expect(unpackSeries(packSeries(bars, 5))).toEqual(bars);
    }
    const jpy: Bar[] = [{ time: 1700000000, open: 155.123, high: 155.2, low: 155.0, close: 155.15 }, { time: 1700000060, open: 155.15, high: 155.31, low: 155.1, close: 155.12 }];
    expect(unpackSeries(packSeries(jpy, 3))).toEqual(jpy);
    // precisão sugerida curta demais: sobe até ficar exato
    expect(unpackSeries(packSeries(jpy, 0))).toEqual(jpy);
    expect(unpackSeries(packSeries([], 5))).toEqual([]);
  });

  it('comprime muito: M1 com 100 mil velas em poucas centenas de KB', async () => {
    const bars = series(100_000);
    const gz = await encodeSeries(bars, 5);
    // 100 mil velas × 48 B = 4,8 MB em memória; aqui perto de 4 B por vela
    expect(gz.length).toBeLessThan(600_000);
    expect(await decodeSeries(gz)).toEqual(bars);
  });

  it('parte em pedaços de 800 KB e junta de volta; recusa dados truncados', async () => {
    const gz = await encodeSeries(series(20000), 5);
    const big = new Uint8Array(CHUNK_BYTES * 2 + 123).map((_, i) => i % 251);
    const parts = splitChunks(big);
    expect(parts.map((p) => p.length)).toEqual([CHUNK_BYTES, CHUNK_BYTES, 123]);
    expect(Buffer.compare(joinChunks(parts), big)).toBe(0); // (toEqual em 1,6 milhões de bytes é lento)
    expect(splitChunks(new Uint8Array(0))).toHaveLength(1);
    expect(() => unpackSeries(packSeries(series(10), 5).slice(0, 12))).toThrow();
    expect((await decodeSeries(joinChunks(splitChunks(gz, 1000)))).length).toBe(20000);
  });
});
