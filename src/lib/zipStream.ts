import fs from 'fs';
import { sanitizeDownloadName } from './contentDisposition';

/**
 * Minimal streaming ZIP writer (APPNOTE 6.3): STORE only, files read and emitted
 * one at a time, so memory use does not grow with the archive size. CRC and sizes
 * are only known after a file has been read, so they follow it in a data
 * descriptor. ZIP64 records are emitted when a size or offset needs them.
 */

export interface ZipEntrySource {
    /** Desired entry name; sanitized and deduplicated by the writer. */
    name: string;
    /** File to read. The caller is responsible for authorizing and containing it. */
    path: string;
}

export interface ZipStreamOptions {
    /** Called for a file that cannot be opened; it is left out of the archive. */
    onSkip?: (source: ZipEntrySource, error: unknown) => void;
    /** Size/offset from which ZIP64 records are used (lowered by tests). */
    zip64Threshold?: number;
}

const ZIP32_LIMIT = 0xFFFFFFFF;
const CHUNK_BYTES = 64 * 1024;
// Bit 3: sizes/CRC in data descriptor. Bit 11: UTF-8 name.
const FLAGS = 0x0808;

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

/** Running CRC-32; pass the previous result to continue. */
export function crc32(data: Uint8Array, previous = 0): number {
    let c = ~previous >>> 0;
    for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8);
    return ~c >>> 0;
}

/**
 * A single harmless path component: no separators (hence no traversal or leading
 * "/"), nothing Windows cannot extract, never empty.
 */
export function sanitizeEntryName(name: unknown): string {
    let s = sanitizeDownloadName(name).replace(/[:*?"<>|]/g, '_').replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(s)) s = `_${s}`;
    return s || 'download';
}

/** Returns a namer giving each entry a unique (case-insensitive) name: "a.png", "a (2).png", ... */
export function createEntryNamer(): (name: unknown) => string {
    const used = new Set<string>();
    return (name) => {
        const safe = sanitizeEntryName(name);
        const dot = safe.lastIndexOf('.');
        const stem = dot > 0 ? safe.slice(0, dot) : safe;
        const ext = dot > 0 ? safe.slice(dot) : '';
        let candidate = safe;
        for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
        used.add(candidate.toLowerCase());
        return candidate;
    };
}

/** Little-endian record builder: [byteWidth, value] pairs followed by raw bytes. */
function record(fields: [2 | 4 | 8, number][], ...tail: Uint8Array[]): Uint8Array {
    const head = Buffer.alloc(fields.reduce((sum, [width]) => sum + width, 0));
    let at = 0;
    for (const [width, value] of fields) {
        if (width === 2) head.writeUInt16LE(value, at);
        else if (width === 4) head.writeUInt32LE(value, at);
        else head.writeBigUInt64LE(BigInt(value), at);
        at += width;
    }
    return tail.length ? Buffer.concat([head, ...tail]) : head;
}

function dosDateTime(date: Date): { time: number; date: number } {
    const year = date.getFullYear();
    if (!(year >= 1980)) return { time: 0, date: (1 << 5) | 1 };
    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
        date: ((Math.min(year, 2107) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
}

interface WrittenEntry {
    name: Uint8Array;
    crc: number;
    size: number;
    offset: number;
    time: number;
    date: number;
    zip64: boolean;
}

async function* zipChunks(sources: Iterable<ZipEntrySource>, options: ZipStreamOptions): AsyncGenerator<Uint8Array, void, void> {
    const limit = options.zip64Threshold ?? ZIP32_LIMIT;
    const nameFor = createEntryNamer();
    const entries: WrittenEntry[] = [];
    let offset = 0;
    const emit = (chunk: Uint8Array) => {
        offset += chunk.byteLength;
        return chunk;
    };

    for (const source of sources) {
        let handle: fs.promises.FileHandle | undefined;
        try {
            let stat: fs.Stats;
            try {
                handle = await fs.promises.open(source.path, 'r');
                stat = await handle.stat();
                if (!stat.isFile()) throw new Error('not a regular file');
            } catch (error) {
                options.onSkip?.(source, error);
                continue;
            }

            const name = Buffer.from(nameFor(source.name), 'utf8');
            const zip64 = stat.size >= limit;
            const { time, date } = dosDateTime(stat.mtime);
            const start = offset;
            const extra = zip64 ? record([[2, 0x0001], [2, 16], [8, 0], [8, 0]]) : new Uint8Array(0);
            const placeholderSize = zip64 ? ZIP32_LIMIT : 0;
            yield emit(record([
                [4, 0x04034b50], [2, zip64 ? 45 : 20], [2, FLAGS], [2, 0], [2, time], [2, date],
                [4, 0], [4, placeholderSize], [4, placeholderSize], [2, name.length], [2, extra.length]
            ], name, extra));

            let crc = 0;
            let size = 0;
            // Never read past the stat size: it decided the record format above
            while (size < stat.size) {
                const buffer = new Uint8Array(Math.min(CHUNK_BYTES, stat.size - size));
                const { bytesRead } = await handle.read(buffer, 0, buffer.length, size);
                if (bytesRead === 0) break;
                const chunk = buffer.subarray(0, bytesRead);
                crc = crc32(chunk, crc);
                size += bytesRead;
                yield emit(chunk);
            }

            const width = zip64 ? 8 : 4;
            yield emit(record([[4, 0x08074b50], [4, crc], [width, size], [width, size]]));
            entries.push({ name, crc, size, offset: start, time, date, zip64 });
        } finally {
            await handle?.close().catch(() => { });
        }
    }

    const directoryStart = offset;
    for (const entry of entries) {
        const bigOffset = entry.offset >= limit;
        const values = [...(entry.zip64 ? [entry.size, entry.size] : []), ...(bigOffset ? [entry.offset] : [])];
        const extra = values.length
            ? record([[2, 0x0001], [2, values.length * 8], ...values.map(v => [8, v] as [8, number])])
            : new Uint8Array(0);
        const version = values.length ? 45 : 20;
        const size = entry.zip64 ? ZIP32_LIMIT : entry.size;
        yield emit(record([
            [4, 0x02014b50], [2, 45], [2, version], [2, FLAGS], [2, 0], [2, entry.time], [2, entry.date],
            [4, entry.crc], [4, size], [4, size], [2, entry.name.length], [2, extra.length],
            [2, 0], [2, 0], [2, 0], [4, 0], [4, bigOffset ? ZIP32_LIMIT : entry.offset]
        ], entry.name, extra));
    }
    const directorySize = offset - directoryStart;

    const bigCount = entries.length >= 0xFFFF;
    const bigSize = directorySize >= limit;
    const bigStart = directoryStart >= limit;
    if (bigCount || bigSize || bigStart) {
        const zip64End = offset;
        yield emit(record([
            [4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0],
            [8, entries.length], [8, entries.length], [8, directorySize], [8, directoryStart]
        ]));
        yield emit(record([[4, 0x07064b50], [4, 0], [8, zip64End], [4, 1]]));
    }
    const count = bigCount ? 0xFFFF : entries.length;
    yield emit(record([
        [4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count],
        [4, bigSize ? ZIP32_LIMIT : directorySize], [4, bigStart ? ZIP32_LIMIT : directoryStart], [2, 0]
    ]));
}

/** Pull-based ZIP stream: files are only read as fast as the consumer takes them. */
export function createZipStream(sources: Iterable<ZipEntrySource>, options: ZipStreamOptions = {}): ReadableStream<Uint8Array> {
    const chunks = zipChunks(sources, options);
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            const { done, value } = await chunks.next();
            if (done) controller.close();
            else controller.enqueue(value);
        },
        async cancel() {
            await chunks.return(); // runs the generator's finally: closes the open file
        }
    });
}
