import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AccessDeps, AccessItem, LockState } from '../src/lib/itemAccess';
import { createOriginalHandler } from '../src/lib/mediaHandlers';
import { ifRangeMatches } from '../src/lib/httpRange';
import {
    DEFAULT_SSE_MAX_CONNECTIONS,
    createStatusStream,
    getActiveSseConnectionCount,
    resolveSseMaxConnections,
    tryAcquireSseConnection,
} from '../src/lib/sseStream';

mock.module('../src/lib/db', () => ({
    scanEmitter: new EventEmitter(),
    getScanStatus: () => ({ isScanning: false, scannedCount: 0 }),
    db: { query: () => ({ get: () => ({ c: 0 }) }) },
}));
const { GET: statusStreamGET } = await import('../src/pages/api/status/stream');

const dirs: string[] = [];
afterEach(() => {
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const DATA = '0123456789abcdefghijklmnopqrstuvwxyz';
const items: Record<string, AccessItem> = {
    pic: { id: 'pic', name: 'a', ext: 'png', folders: [] },
};
const state: LockState = { ready: true, folders: [], lockedFolderIds: new Set() };
const access: AccessDeps = { getLockState: () => state, lookupItem: id => items[id] ?? null };

function setupHandler() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-ifrange-'));
    dirs.push(root);
    const lib = path.join(root, 'Library.library');
    const dir = path.join(lib, 'images', 'pic.info');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.png'), DATA);
    const handler = createOriginalHandler({ access, getLibraryPath: () => lib });
    const get = (headers: Record<string, string> = {}) =>
        handler({
            params: { path: 'pic.info/a.png' },
            request: new Request('http://l/x', { method: 'GET', headers }),
        } as any) as Promise<Response>;
    return { get };
}

describe('SSE connection cap', () => {
    let previous: string | undefined;
    beforeEach(() => {
        previous = process.env.SSE_MAX_CONNECTIONS;
        process.env.SSE_MAX_CONNECTIONS = '1';
    });
    afterEach(() => {
        if (previous === undefined) delete process.env.SSE_MAX_CONNECTIONS;
        else process.env.SSE_MAX_CONNECTIONS = previous;
    });

    test('returns 503 with Retry-After and no-store at the cap, then releases the slot on cancel', async () => {
        const request = () => new Request('http://l/api/status/stream');

        const first = await statusStreamGET({ request: request() } as any) as Response;
        expect(first.status).toBe(200);
        const reader = first.body!.getReader();
        await reader.read();
        expect(getActiveSseConnectionCount()).toBe(1);

        const second = await statusStreamGET({ request: request() } as any) as Response;
        expect(second.status).toBe(503);
        expect(second.headers.get('Retry-After')).toBe('5');
        expect(second.headers.get('Cache-Control')).toBe('no-store');
        await second.body?.cancel();

        await reader.cancel();
        expect(getActiveSseConnectionCount()).toBe(0);

        const third = await statusStreamGET({ request: request() } as any) as Response;
        expect(third.status).toBe(200);
        const thirdReader = third.body!.getReader();
        await thirdReader.read();
        await thirdReader.cancel();
        expect(getActiveSseConnectionCount()).toBe(0);
    });

    test('releases the slot when the request aborts before the stream starts', async () => {
        const ac = new AbortController();
        ac.abort();
        const res = await statusStreamGET({
            request: new Request('http://l/api/status/stream', { signal: ac.signal }),
        } as any) as Response;
        expect(res.status).toBe(200);
        await res.body?.cancel().catch(() => { });
        expect(getActiveSseConnectionCount()).toBe(0);
    });

    test('onClose runs exactly once across abort/cancel/error paths', async () => {
        const emitter = new (await import('events')).EventEmitter();
        let closes = 0;
        const ac = new AbortController();
        const reader = createStatusStream({
            emitter,
            getStatus: () => ({ isScanning: false }),
            signal: ac.signal,
            onClose: () => { closes++; },
        }).getReader();
        await reader.read();
        ac.abort();
        await reader.cancel();
        expect(closes).toBe(1);

        let failingCloses = 0;
        const failing = createStatusStream({
            emitter,
            getStatus: () => { throw new Error('boom'); },
            onClose: () => { failingCloses++; },
        }).getReader();
        await failing.read().catch(() => { });
        await failing.cancel().catch(() => { });
        expect(failingCloses).toBe(1);
    });

    test('SSE max connection limit defaults, clamps and ignores junk', () => {
        expect(resolveSseMaxConnections(undefined)).toBe(DEFAULT_SSE_MAX_CONNECTIONS);
        expect(resolveSseMaxConnections('')).toBe(DEFAULT_SSE_MAX_CONNECTIONS);
        expect(resolveSseMaxConnections('abc')).toBe(DEFAULT_SSE_MAX_CONNECTIONS);
        expect(resolveSseMaxConnections('1.5')).toBe(DEFAULT_SSE_MAX_CONNECTIONS);
        expect(resolveSseMaxConnections('0')).toBe(1);
        expect(resolveSseMaxConnections('-5')).toBe(1);
        expect(resolveSseMaxConnections('25')).toBe(25);
        expect(resolveSseMaxConnections('999999')).toBe(1000);

        const slots = [tryAcquireSseConnection(2), tryAcquireSseConnection(2)];
        expect(slots.every(Boolean)).toBe(true);
        expect(tryAcquireSseConnection(2)).toBeNull();
        slots.forEach(release => release!());
        slots[0]!(); // idempotent
        expect(getActiveSseConnectionCount()).toBe(0);
    });
});

describe('If-Range support', () => {
    test('pure matching rules: strong ETag exact, weak rejected, Last-Modified date exact', () => {
        const lastModifiedMs = Date.UTC(2024, 0, 2, 3, 4, 5);
        const v = { etag: '"abc"', lastModifiedMs };
        expect(ifRangeMatches(undefined, v)).toBe(true);
        expect(ifRangeMatches('"abc"', v)).toBe(true);
        expect(ifRangeMatches('"def"', v)).toBe(false);
        expect(ifRangeMatches('W/"abc"', v)).toBe(false);
        expect(ifRangeMatches(new Date(lastModifiedMs).toUTCString(), v)).toBe(true);
        expect(ifRangeMatches(new Date(lastModifiedMs + 5000).toUTCString(), v)).toBe(false);
        expect(ifRangeMatches('not-a-date', v)).toBe(false);
        expect(ifRangeMatches('*', v)).toBe(false);
        expect(ifRangeMatches('"abc"', { etag: 'W/"abc"' })).toBe(false);
    });

    test('handler: matching ETag -> 206; mismatched or weak ETag -> 200 full', async () => {
        const { get } = setupHandler();
        const baseline = await get();
        const etag = baseline.headers.get('ETag')!;
        expect(etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
        await baseline.arrayBuffer();

        const matched = await get({ range: 'bytes=0-4', 'if-range': etag });
        expect(matched.status).toBe(206);
        expect(matched.headers.get('Content-Range')).toBe(`bytes 0-4/${DATA.length}`);
        expect(await matched.text()).toBe(DATA.slice(0, 5));

        const mismatched = await get({ range: 'bytes=0-4', 'if-range': '"other-tag"' });
        expect(mismatched.status).toBe(200);
        expect(mismatched.headers.get('Content-Range')).toBeNull();
        expect(mismatched.headers.get('Content-Length')).toBe(String(DATA.length));
        expect(await mismatched.text()).toBe(DATA);

        const weak = await get({ range: 'bytes=0-4', 'if-range': `W/${etag}` });
        expect(weak.status).toBe(200);
        expect(weak.headers.get('Content-Range')).toBeNull();
        expect(await weak.text()).toBe(DATA);
    });

    test('handler: matching Last-Modified -> 206; mismatched Last-Modified -> 200 full', async () => {
        const { get } = setupHandler();
        const baseline = await get();
        const lastModified = baseline.headers.get('Last-Modified')!;
        expect(lastModified).toBeTruthy();
        await baseline.arrayBuffer();

        const matched = await get({ range: 'bytes=2-5', 'if-range': lastModified });
        expect(matched.status).toBe(206);
        expect(matched.headers.get('Content-Range')).toBe(`bytes 2-5/${DATA.length}`);
        expect(await matched.text()).toBe(DATA.slice(2, 6));

        const mismatchDate = new Date(Date.parse(lastModified) - 1000).toUTCString();
        const mismatched = await get({ range: 'bytes=2-5', 'if-range': mismatchDate });
        expect(mismatched.status).toBe(200);
        expect(mismatched.headers.get('Content-Range')).toBeNull();
        expect(await mismatched.text()).toBe(DATA);
    });
});
