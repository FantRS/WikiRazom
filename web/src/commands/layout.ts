// Keyboard layout repair for the palette: a query typed on the wrong layout (Latin keys while Ukrainian was meant,
// or the reverse) is turned into the other script, so "ntvf" finds "тема". Positions follow the ЙЦУКЕН and QWERTY rows.

const LATIN = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const CYRILLIC = "йцукенгшщзхїфівапролджєячсмитьбюґ";

const LATIN_TO_CYRILLIC = new Map<string, string>();
const CYRILLIC_TO_LATIN = new Map<string, string>();
for (let index = 0; index < LATIN.length; index++) {
    LATIN_TO_CYRILLIC.set(LATIN[index], CYRILLIC[index]);
    CYRILLIC_TO_LATIN.set(CYRILLIC[index], LATIN[index]);
}

/**
 * The same text as if it had been typed on the other layout. Every character maps to its key's letter on the other
 * layout; characters without a key (digits, spaces, Cyrillic outside the keys) stay as they are. Expects lower case.
 */
export function swapLayout(text: string): string {
    let out = "";
    for (const char of text) {
        out += LATIN_TO_CYRILLIC.get(char) ?? CYRILLIC_TO_LATIN.get(char) ?? char;
    }
    return out;
}
