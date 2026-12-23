/**
 * Minimal POSIX ustar reader and writer for backup archives. Only regular files are written; the reader
 * accepts regular files and directories and refuses everything else (see readTar). Names longer than
 * 100 bytes use the ustar prefix field (up to 255 bytes).
 */

export interface TarEntry {
    name: string;
    data: Buffer;
}

const BLOCK = 512;

function splitName(name: string): { name: string; prefix: string } {
    if (Buffer.byteLength(name) <= 100) return { name, prefix: "" };
    // Split at a slash so that the tail fits into 100 bytes and the head into 155.
    const parts = name.split("/");
    for (let i = parts.length - 1; i > 0; i--) {
        const prefix = parts.slice(0, i).join("/");
        const rest = parts.slice(i).join("/");
        if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100) return { name: rest, prefix };
    }
    throw new Error(`Шлях завеликий для архіву: ${name}`);
}

function writeString(buf: Buffer, offset: number, length: number, value: string): void {
    buf.write(value, offset, Math.min(Buffer.byteLength(value), length), "utf8");
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
    // length includes the trailing NUL; digits fill the rest with leading zeros.
    const digits = value.toString(8).padStart(length - 1, "0");
    if (digits.length > length - 1) throw new Error("Розмір файлу не вміщається в заголовок tar");
    buf.write(digits + "\0", offset, length, "ascii");
}

export function tarHeader(file: string, size: number): Buffer {
    const { name, prefix } = splitName(file);
    const header = Buffer.alloc(BLOCK, 0);
    writeString(header, 0, 100, name);
    writeOctal(header, 100, 8, 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Некоректний розмір файлу tar");
    // Числове поле GNU base-256 дає місце великим дампам без додаткових записів у tar.
    if (size >= 8 * 1024 ** 3) {
        header[124] = 0x80;
        header.writeBigUInt64BE(BigInt(size), 128);
    } else writeOctal(header, 124, 12, size);
    writeOctal(header, 136, 12, Math.floor(Date.now() / 1000));
    header.fill(0x20, 148, 156); // checksum field counts as spaces while summing
    header.write("0", 156, 1, "ascii"); // regular file
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    writeString(header, 345, 155, prefix);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    return header;
}

export function writeTar(entries: TarEntry[]): Buffer {
    const chunks: Buffer[] = [];
    for (const entry of entries) {
        const header = tarHeader(entry.name, entry.data.length);
        chunks.push(header, entry.data);
        const pad = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
        if (pad) chunks.push(Buffer.alloc(pad, 0));
    }
    chunks.push(Buffer.alloc(BLOCK * 2, 0)); // end-of-archive marker
    return Buffer.concat(chunks);
}

/**
 * Reads an archive strictly. Throws on anything that is not a complete, well-formed archive:
 *  - a truncated entry, a partial header block at the end, or a missing end-of-archive marker;
 *  - a bad header checksum;
 *  - a duplicate name (the same name twice is refused, never last-wins);
 *  - links (typeflag 1 hard, 2 symbolic), devices and FIFOs (3, 4, 6), and pax/GNU extension headers
 *    (x, g, L, K) or any unknown typeflag: none of these can be restored safely, so they are refused.
 * Directory entries (typeflag 5) are skipped. Regular files are typeflag '0' or NUL.
 */
export function readTar(buf: Buffer): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    let offset = 0;
    let sawEnd = false;
    while (offset < buf.length) {
        if (offset + BLOCK > buf.length) {
            throw new Error(`Архів обірвано: неповний заголовок файлу (залишок ${buf.length - offset} байт з ${BLOCK})`);
        }
        const header = buf.subarray(offset, offset + BLOCK);
        if (header.every((b) => b === 0)) {
            sawEnd = true;
            break;
        }
        const { name, size, directory } = parseTarHeader(header);
        offset += BLOCK;
        if (size > buf.length - offset) throw new Error(`Архів обірвано посеред файлу ${name}`);
        if (!directory) {
            if (out.has(name)) throw new Error(`Повторний запис у архіві: ${name}`);
            out.set(name, Buffer.from(buf.subarray(offset, offset + size)));
        }
        offset += Math.ceil(size / BLOCK) * BLOCK;
    }
    if (!sawEnd) throw new Error("Архів обірвано: відсутній кінець архіву (end-of-archive marker)");
    return out;
}

/** Спільна перевірка заголовків для потокового та буферного читання. */
export function parseTarHeader(header: Buffer) {
    if (header.length !== BLOCK) throw new Error("Архів обірвано: неповний заголовок tar");
    const magic = header.toString("ascii", 257, 262);
    if (magic !== "ustar") throw new Error("Це не архів tar (немає заголовка ustar)");
    const stored = parseInt(header.toString("ascii", 148, 154).replace(/\0.*$/s, "").trim(), 8);
    const check = Buffer.from(header);
    check.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of check) sum += byte;
    if (sum !== stored) throw new Error("Пошкоджений заголовок tar (контрольна сума не збігається)");
    const cut = (start: number, end: number): string => header.toString("utf8", start, end).replace(/\0.*$/s, "");
    const prefix = cut(345, 500);
    const name = prefix ? `${prefix}/${cut(0, 100)}` : cut(0, 100);
    let size: number;
    if (header[124] === 0x80 && header.readUIntBE(125, 3) === 0) {
        size = Number(header.readBigUInt64BE(128));
    } else {
        const field = header.toString("latin1", 124, 136).replace(/\0+$/, "").trim();
        if (!/^[0-7]*$/.test(field)) throw new Error("Некоректне поле розміру tar");
        size = parseInt(field || "0", 8);
    }
    if (!Number.isSafeInteger(size)) throw new Error("Завеликий розмір файлу tar");
    const typeByte = header[156];
    if (typeByte === 0x30 || typeByte === 0x00 || typeByte === 0x35) return { name, size, directory: typeByte === 0x35 };
    if (typeByte === 0x31 || typeByte === 0x32) {
        throw new Error(`Архів містить ${typeByte === 0x31 ? "жорсткі посилання" : "символічні посилання"} (${name}); такі записи не підтримуються і відхиляються`);
    } else if (typeByte === 0x33 || typeByte === 0x34 || typeByte === 0x36) {
        throw new Error(`Архів містить пристрій або канал (${name}); такі записи не підтримуються і відхиляються`);
    } else if (typeByte === 0x78 || typeByte === 0x67 || typeByte === 0x4c || typeByte === 0x4b) {
        throw new Error(`Архів містить розширений заголовок tar (${name}; pax або GNU long name); такі архіви не підтримуються`);
    } else {
        throw new Error(`Архів містить запис невідомого типу (${name}, typeflag ${String.fromCharCode(typeByte)}); такі записи відхиляються`);
    }
}
