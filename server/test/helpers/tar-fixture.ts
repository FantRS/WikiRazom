/**
 * Inputs for the tar volume and timing tests: 50 MB of incompressible bytes as one entry, and 100 000 one-byte entries.
 * tar-volume.test.ts checks results on this data; perf-tar.test.ts times the same calls.
 */

export const MB = 1024 * 1024;
export const TINY_COUNT = 100_000;

/** Deterministic pseudo-random bytes (xorshift), so the archive is the same on every run. */
export function noise(size: number): Buffer {
    const out = Buffer.allocUnsafe(size);
    let x = 0x9e3779b9;
    for (let i = 0; i < size; i++) {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        out[i] = x & 0xff;
    }
    return out;
}

/** TINY_COUNT entries, each one byte: the digit `i % 10`. */
export function tinyEntries(): { name: string; data: Buffer }[] {
    return Array.from({ length: TINY_COUNT }, (_, i) => ({ name: `studio/files/f${i}.txt`, data: Buffer.from(String(i % 10)) }));
}
