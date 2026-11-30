import type { Bar } from '../types';

/**
 * Formato compacto para levar as velas importadas para a nuvem: números inteiros em "varint" (diferenças entre velas)
 * e gzip por cima. Um M1 de 1 milhão de velas fica em poucos MB (a memória usa ~48 MB). Sem perdas: os preços voltam
 * exatamente como estavam (até 10 casas decimais).
 */

const VERSION = 1;

class Writer {
  private buf = new Uint8Array(1 << 16);
  private n = 0;
  private ensure(extra: number) {
    if (this.n + extra <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.n + extra));
    next.set(this.buf);
    this.buf = next;
  }
  byte(b: number) {
    this.ensure(1);
    this.buf[this.n++] = b;
  }
  /** Inteiro sem sinal (até 2^53) em 7 bits por byte. */
  uvar(v: number) {
    this.ensure(9);
    while (v >= 128) {
      this.buf[this.n++] = (v % 128) | 128;
      v = Math.floor(v / 128);
    }
    this.buf[this.n++] = v;
  }
  /** Inteiro com sinal (zigzag). */
  svar(v: number) {
    this.uvar(v < 0 ? -v * 2 - 1 : v * 2);
  }
  bytes(): Uint8Array {
    return this.buf.slice(0, this.n);
  }
}

class Reader {
  private i = 0;
  constructor(private readonly b: Uint8Array) {}
  byte(): number {
    if (this.i >= this.b.length) throw new Error('csv: dados truncados');
    return this.b[this.i++];
  }
  uvar(): number {
    let v = 0;
    let mul = 1;
    for (;;) {
      const x = this.byte();
      v += (x & 127) * mul;
      if (x < 128) return v;
      mul *= 128;
    }
  }
  svar(): number {
    const z = this.uvar();
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
  }
}

/** Menor número de casas (até 10) em que todos os preços ficam exatos. */
function exactPrecision(bars: readonly Bar[], hint: number): number {
  let p = Math.max(0, Math.min(10, hint));
  for (const b of bars) {
    for (const v of [b.open, b.high, b.low, b.close]) {
      while (p < 10 && Math.round(v * 10 ** p) / 10 ** p !== v) p++;
    }
    if (p >= 10) break;
  }
  return p;
}

/** Velas → bytes (antes do gzip). */
export function packSeries(bars: readonly Bar[], precisionHint = 2): Uint8Array {
  const p = exactPrecision(bars, precisionHint);
  const scale = 10 ** p;
  const hasVol = bars.some((b) => typeof b.volume === 'number');
  const w = new Writer();
  w.byte(VERSION);
  w.byte(p);
  w.byte(hasVol ? 1 : 0);
  w.uvar(bars.length);
  let prevT = 0;
  let prevC = 0;
  for (const b of bars) {
    const o = Math.round(b.open * scale);
    const h = Math.round(b.high * scale);
    const l = Math.round(b.low * scale);
    const c = Math.round(b.close * scale);
    w.svar(b.time - prevT);
    w.svar(o - prevC);
    w.svar(c - o);
    w.uvar(Math.max(0, h - Math.max(o, c)));
    w.uvar(Math.max(0, Math.min(o, c) - l));
    if (hasVol) w.uvar(Math.max(0, Math.round(b.volume ?? 0)));
    prevT = b.time;
    prevC = c;
  }
  return w.bytes();
}

export function unpackSeries(data: Uint8Array): Bar[] {
  const r = new Reader(data);
  if (r.byte() !== VERSION) throw new Error('csv: versão desconhecida');
  const p = r.byte();
  const hasVol = r.byte() === 1;
  const n = r.uvar();
  const scale = 10 ** p;
  const out: Bar[] = new Array<Bar>(n);
  let t = 0;
  let prevC = 0;
  for (let i = 0; i < n; i++) {
    t += r.svar();
    const o = prevC + r.svar();
    const c = o + r.svar();
    const h = Math.max(o, c) + r.uvar();
    const l = Math.min(o, c) - r.uvar();
    const bar: Bar = { time: t, open: o / scale, high: h / scale, low: l / scale, close: c / scale };
    if (hasVol) bar.volume = r.uvar();
    out[i] = bar;
    prevC = c;
  }
  return out;
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const src = new Blob([data as BlobPart]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(src).arrayBuffer());
}

/** Velas → bytes comprimidos, prontos para enviar. */
export async function encodeSeries(bars: readonly Bar[], precisionHint = 2): Promise<Uint8Array> {
  return pipe(packSeries(bars, precisionHint), new CompressionStream('gzip'));
}

export async function decodeSeries(data: Uint8Array): Promise<Bar[]> {
  return unpackSeries(await pipe(data, new DecompressionStream('gzip')));
}

/** O Firestore aceita ~1 MB por documento: partimos em pedaços de 800 KB. */
export const CHUNK_BYTES = 800_000;

export function splitChunks(data: Uint8Array, size = CHUNK_BYTES): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < data.length; i += size) out.push(data.slice(i, i + size));
  return out.length ? out : [new Uint8Array(0)];
}

export function joinChunks(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
