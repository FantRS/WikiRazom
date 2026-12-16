// Відтворюване джерело лише для тестових сценаріїв, без втручання в генерацію ключів.
export const seed = process.env.WIKI_LOAD_SEED;
export function randomStream(stream: number): () => number {
    if (seed === undefined) return Math.random;
    if (!/^\d{1,9}$/.test(seed)) throw Error("WIKI_LOAD_SEED має містити від 1 до 9 цифр");
    let state = (Number(seed) ^ stream) >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
