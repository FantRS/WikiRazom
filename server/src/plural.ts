/**
 * Ukrainian plural form for a count: "1 день", "2 дні", "5 днів", "21 день", "22 дні". Same rule as pluralUk in
 * web/src/format.ts; a copy here keeps the server free of a web import.
 */
export function pluralUk(n: number, one: string, few: string, many: string): string {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
}
