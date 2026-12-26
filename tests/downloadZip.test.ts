import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDownloadZipHandler, MAX_ZIP_BODY_BYTES } from '../src/lib/downloadZipHandler';
import type { AccessDeps, AccessItem, LockState } from '../src/lib/itemAccess';
import { unlockCookie } from '../src/lib/unlock';
import { crc32, createEntryNamer, createZipStream, sanitizeEntryName } from '../src/lib/zipStream';

const dirs: string[] = [];
afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true }); });

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-zip-'));
    dirs.push(dir);
    return dir;
}

/** Strict reader: walks EOCD -> central directory -> local headers and checks they agree. */
function readZip(zip: Buffer): { name: string; data: Buffer }[] {
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    let count = zip.readUInt16LE(end + 10);
    let cdSize = zip.readUInt32LE(end + 12);
    let at = zip.readUInt32LE(end + 16);
    let cdEnd = end;
    if (at === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
        expect(zip.readUInt32LE(end - 20)).toBe(0x07064b50);
        cdEnd = Number(zip.readBigUInt64LE(end - 12));
        expect(zip.readUInt32LE(cdEnd)).toBe(0x06064b50);
        count = Number(zip.readBigUInt64LE(cdEnd + 32));
        cdSize = Number(zip.readBigUInt64LE(cdEnd + 40));
        at = Number(zip.readBigUInt64LE(cdEnd + 48));
    }
    expect(at + cdSize).toBe(cdEnd);

    const entries: { name: string; data: Buffer }[] = [];
    for (let i = 0; i < count; i++) {
        expect(zip.readUInt32LE(at)).toBe(0x02014b50);
        expect(zip.readUInt16LE(at + 10)).toBe(0); // STORE
        const crc = zip.readUInt32LE(at + 16);
        let size = zip.readUInt32LE(at + 24);
        const nameLength = zip.readUInt16LE(at + 28);
        const extraLength = zip.readUInt16LE(at + 30);
        let offset = zip.readUInt32LE(at + 42);
        const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
        let extra = at + 46 + nameLength + 4;
        const next64 = () => { const v = Number(zip.readBigUInt64LE(extra)); extra += 8; return v; };
        const zip64 = size === 0xFFFFFFFF;
        if (zip64) { size = next64(); expect(next64()).toBe(size); }
        if (offset === 0xFFFFFFFF) offset = next64();

        expect(zip.readUInt32LE(offset)).toBe(0x04034b50);
        const dataStart = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
        expect(zip.toString('utf8', offset + 30, offset + 30 + zip.readUInt16LE(offset + 26))).toBe(name);
        const data = zip.subarray(dataStart, dataStart + size);
        expect(crc32(data)).toBe(crc);

        const descriptor = dataStart + size;
        expect(zip.readUInt32LE(descriptor)).toBe(0x08074b50);
        expect(zip.readUInt32LE(descriptor + 4)).toBe(crc);
        expect(zip64 ? Number(zip.readBigUInt64LE(descriptor + 8)) : zip.readUInt32LE(descriptor + 8)).toBe(size);

        entries.push({ name, data });
        at += 46 + nameLength + extraLength;
    }
    return entries;
}

const bytes = async (stream: ReadableStream<Uint8Array>) => Buffer.from(await new Response(stream).arrayBuffer());

const item = (id: string, name: string, folders: string[] = []): AccessItem => ({ id, name, ext: 'png', folders });
const items: Record<string, AccessItem> = {
    a: item('a', 'photo'),
    b: item('b', 'Photo'),
    c: item('c', 'фото'),
    locked: item('locked', 'secret', ['L']),
    gone: item('gone', 'gone'),
    slash: item('slash', '../../evil'),
};
const lockedState: LockState = {
    ready: true,
    folders: [{ id: 'L', password: 'pw', children: [] }],
    lockedFolderIds: new Set(['L'])
};

function setup(state: LockState = lockedState, ensureLockState: () => Promise<void> = async () => { }) {
    const lib = path.join(tempDir(), 'Library.library');
    const write = (id: string, name: string, data: string | Buffer) => {
        const dir = path.join(lib, 'images', `${id}.info`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), data);
    };
    const big = Buffer.alloc(200_000, 7); // spans several read chunks
    write('a', 'photo.png', 'AAAA');
    write('b', 'Photo.png', big);
    write('c', 'фото.png', '');
    write('locked', 'secret.png', 'SECRET');
    write('slash', 'actual.png', 'SLASH');
    write('a', 'metadata.json', '{}');
    const access: AccessDeps = { getLockState: () => state, lookupItem: id => items[id] ?? null };
    const handler = createDownloadZipHandler({ access, ensureLockState, getLibraryPath: () => lib, log: { error: () => { } } });
    return { handler, big };
}

function post(handler: ReturnType<typeof setup>['handler'], body: unknown, headers: Record<string, string> = {}) {
    const request = new Request('http://app/api/download-zip', {
        method: 'POST',
        headers: { host: 'app', 'content-type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body)
    });
    return handler({ request } as any) as Promise<Response>;
}

describe('zipStream', () => {
    test('crc32 matches the standard check value, also incrementally', () => {
        expect(crc32(Buffer.from('123456789'))).toBe(0xCBF43926);
        expect(crc32(Buffer.from('56789'), crc32(Buffer.from('1234')))).toBe(0xCBF43926);
    });

    test('entry names cannot traverse and are deduplicated case-insensitively', () => {
        for (const bad of ['../../etc/passwd', '/abs.png', 'a\\b.png', 'C:\\x.png', '..', '.', '', 'CON.png', 'x. ']) {
            const safe = sanitizeEntryName(bad);
            expect(safe).not.toMatch(/[\/\\:]/);
            expect(['', '.', '..']).not.toContain(safe);
            expect(safe).not.toMatch(/^con\.|[. ]$/i);
        }
        const namer = createEntryNamer();
        expect(['a.png', 'A.png', 'a (2).png', 'a.png', 'readme', 'readme'].map(namer))
            .toEqual(['a.png', 'A (2).png', 'a (2) (2).png', 'a (3).png', 'readme', 'readme (2)']);
    });

    test('unopenable files are left out and the archive stays valid', async () => {
        const dir = tempDir();
        fs.writeFileSync(path.join(dir, 'ok'), 'ok');
        const skipped: string[] = [];
        const zip = await bytes(createZipStream(
            [{ name: 'missing', path: path.join(dir, 'nope') }, { name: 'ok', path: path.join(dir, 'ok') }],
            { onSkip: source => skipped.push(source.name) }
        ));
        expect(skipped).toEqual(['missing']);
        expect(readZip(zip).map(e => e.name)).toEqual(['ok']);
    });

    test('emits consistent ZIP64 records past the threshold', async () => {
        const dir = tempDir();
        fs.writeFileSync(path.join(dir, 'one'), 'x'.repeat(100));
        fs.writeFileSync(path.join(dir, 'two'), 'yy');
        const zip = await bytes(createZipStream(
            [{ name: 'one', path: path.join(dir, 'one') }, { name: 'two', path: path.join(dir, 'two') }],
            { zip64Threshold: 50 }
        ));
        expect(readZip(zip).map(e => [e.name, e.data.toString()])).toEqual([['one', 'x'.repeat(100)], ['two', 'yy']]);
    });

    test('cancelling mid-file releases the file', async () => {
        const file = path.join(tempDir(), 'big');
        fs.writeFileSync(file, Buffer.alloc(300_000, 1));
        const reader = createZipStream([{ name: 'big', path: file }]).getReader();
        await reader.read();
        await reader.read();
        await reader.cancel();
        expect(() => fs.unlinkSync(file)).not.toThrow();
    });
});

describe('POST /api/download-zip', () => {
    test('streams a valid ZIP with exact contents, deduplicated names and private headers', async () => {
        const { handler, big } = setup();
        const res = await post(handler, { ids: ['a', 'b', 'c', 'slash'] }, { origin: 'http://app' });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/zip');
        expect(res.headers.get('content-disposition')).toBe('attachment; filename="library-selection.zip"');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(res.headers.get('vary')).toBe('Cookie');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');

        const zip = Buffer.from(await res.arrayBuffer());
        expect(zip.readUInt32LE(0)).toBe(0x04034b50);
        const entries = readZip(zip);
        expect(entries.map(e => e.name)).toEqual(['photo.png', 'Photo (2).png', 'фото.png', 'actual.png']);
        expect(entries[0].data.toString()).toBe('AAAA');
        expect(entries[1].data.equals(big)).toBe(true);
        expect(entries[2].data.length).toBe(0);
        expect(entries[3].data.toString()).toBe('SLASH');
    });

    test('locked, unknown and fileless items are excluded', async () => {
        const res = await post(setup().handler, { ids: ['locked', 'a', 'nope', 'gone'] });
        expect(res.status).toBe(200);
        const zip = Buffer.from(await res.arrayBuffer());
        expect(readZip(zip).map(e => e.name)).toEqual(['photo.png']);
        expect(zip.includes('SECRET')).toBe(false);
    });

    test('an unlock cookie admits the locked item', async () => {
        const cookie = unlockCookie('L', { password: 'pw' }).split(';')[0];
        const res = await post(setup().handler, { ids: ['locked'] }, { cookie });
        expect(res.status).toBe(200);
        expect(readZip(Buffer.from(await res.arrayBuffer()))[0].data.toString()).toBe('SECRET');
    });

    test('404 when nothing readable is authorized', async () => {
        const res = await post(setup().handler, { ids: ['locked', 'nope', 'gone'] });
        expect(res.status).toBe(404);
        expect(res.headers.get('cache-control')).toBe('private, no-store');
    });

    test('503 when lock state is not ready or cannot be loaded', async () => {
        const unready = setup({ ...lockedState, ready: false });
        expect((await post(unready.handler, { ids: ['a'] })).status).toBe(503);
        const failing = setup(lockedState, async () => { throw new Error('boom'); });
        expect((await post(failing.handler, { ids: ['a'] })).status).toBe(503);
    });

    test('400 on invalid, empty, duplicate or over-limit ids', async () => {
        const { handler } = setup();
        const bad: unknown[] = [
            'not json', 'null', [], {}, { ids: 'a' }, { ids: [] }, { ids: [1] }, { ids: [''] },
            { ids: ['../a'] }, { ids: ['a', 'a'] }, { ids: Array.from({ length: 201 }, (_, i) => `i${i}`) }
        ];
        for (const body of bad) expect((await post(handler, body)).status).toBe(400);
        expect((await post(handler, { ids: ['a'] }, { 'content-type': 'text/plain' })).status).toBe(400);
        const max = ['a', ...Array.from({ length: 199 }, (_, i) => `i${i}`)];
        const maxRes = await post(handler, { ids: max });
        expect(maxRes.status).toBe(200);
        await maxRes.body?.cancel();
    });

    test('413 on an oversized body, with or without a truthful Content-Length', async () => {
        const { handler } = setup();
        const body = JSON.stringify({ ids: ['a'], pad: 'x'.repeat(MAX_ZIP_BODY_BYTES) });
        expect((await post(handler, body)).status).toBe(413);
        expect((await post(handler, body, { 'content-length': '10' })).status).toBe(413);
    });

    test('403 on cross-origin requests', async () => {
        const { handler } = setup();
        expect((await post(handler, { ids: ['a'] }, { origin: 'http://evil.example' })).status).toBe(403);
        expect((await post(handler, { ids: ['a'] }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    });
});
