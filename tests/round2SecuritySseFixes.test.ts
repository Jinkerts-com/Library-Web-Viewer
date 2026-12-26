import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isAllowedHost, onRequest, parseAllowedHosts } from '../src/middleware';
import { createStatusStream } from '../src/lib/sseStream';
import { createOriginalHandler, createPreviewHandler, createThumbnailHandler } from '../src/lib/mediaHandlers';
import type { AccessDeps, AccessItem, LockState } from '../src/lib/itemAccess';

describe('middleware /api/health exemption', () => {
    const original = process.env.ALLOWED_HOSTS;
    afterEach(() => {
        if (original === undefined) delete process.env.ALLOWED_HOSTS;
        else process.env.ALLOWED_HOSTS = original;
    });

    const ctx = (url: string, host: string): { request: Request } => ({
        request: new Request(url, { headers: { host } }),
    });

    test('/api/health is allowed even when the loopback host is not in ALLOWED_HOSTS', async () => {
        process.env.ALLOWED_HOSTS = 'library.example.com';
        for (const host of ['127.0.0.1:4321', '[::1]:4321', 'localhost:4321']) {
            let called = false;
            const res = await onRequest(ctx('http://127.0.0.1:4321/api/health', host), async () => {
                called = true;
                return new Response('{"status":"ok"}', { headers: { 'Content-Type': 'application/json' } });
            });
            expect(called).toBe(true);
            expect(res.status).toBe(200);
            expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
        }
    });

    test('/api/health exemption is path-specific', async () => {
        process.env.ALLOWED_HOSTS = 'library.example.com';
        let called = false;
        const res = await onRequest(ctx('http://127.0.0.1:4321/api/healthz', '127.0.0.1:4321'), async () => {
            called = true;
            return new Response('ok');
        });
        expect(res.status).toBe(403);
        expect(called).toBe(false);
    });
});

describe('ALLOWED_HOSTS bare IPv6 normalization', () => {
    test('bare IPv6 allowlist entries are normalized to bracketed form and match Host headers', () => {
        expect(parseAllowedHosts('::1')).toEqual(['[::1]']);
        expect(parseAllowedHosts('::1, 2001:db8::1, library.example')).toEqual([
            '[::1]',
            '[2001:db8::1]',
            'library.example',
        ]);
        expect(isAllowedHost('[::1]:4321', '::1')).toBe(true);
        expect(isAllowedHost('[2001:db8::1]:4321', '2001:db8::1')).toBe(true);
        expect(isAllowedHost('[::2]:4321', '::1')).toBe(false);
    });
});

describe('SSE live abort settles pending reads', () => {
    test('aborting the live request signal closes the stream and resolves a pending read()', async () => {
        const emitter = new EventEmitter();
        const ac = new AbortController();
        let closes = 0;
        const reader = createStatusStream({
            emitter,
            getStatus: () => ({ isScanning: false, scannedCount: 0 }),
            signal: ac.signal,
            onClose: () => { closes++; },
        }).getReader();

        // Initial status message.
        await reader.read();

        // A read that is waiting for the next live event must settle on abort.
        const pending = reader.read();
        ac.abort();

        const outcome = await Promise.race([
            pending.then((r) => ({ state: 'resolved', r })),
            new Promise<{ state: 'pending' }>((resolve) => setTimeout(() => resolve({ state: 'pending' }), 250)),
        ]);

        expect(outcome.state).toBe('resolved');
        if (outcome.state === 'resolved') {
            expect(outcome.r.done).toBe(true);
        }
        expect(emitter.listenerCount('progress')).toBe(0);
        expect(emitter.listenerCount('complete')).toBe(0);
        expect(closes).toBe(1);
    });
});

describe('media error response cache headers', () => {
    const items: Record<string, AccessItem> = {
        open: { id: 'open', name: 'open', ext: 'png', folders: [] },
    };
    const readyState: LockState = { ready: true, folders: [], lockedFolderIds: new Set() };
    const notReadyState: LockState = { ready: false, folders: [], lockedFolderIds: new Set() };
    const access: AccessDeps = { getLockState: () => readyState, lookupItem: (id) => items[id] ?? null };

    const dirs: string[] = [];
    afterEach(() => {
        while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
    });

    function expectPrivateErrorHeaders(res: Response) {
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        expect(res.headers.get('Vary')).toBe('Cookie');
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }

    const request = (url = 'http://localhost/x') => new Request(url);
    const invoke = (handler: any, params: Record<string, string>, req = request()) =>
        handler({ params, request: req } as any) as Promise<Response>;

    test('400 invalid path', async () => {
        const handler = createOriginalHandler({ access, getLibraryPath: () => '/nonexistent' });
        const res = await invoke(handler, { path: 'open.info/bad%20name.png' });
        expect(res.status).toBe(400);
        expectPrivateErrorHeaders(res);
    });

    test('404 denied and missing-original responses', async () => {
        const thumbDenied = createThumbnailHandler({ access, generateThumbnail: async () => Buffer.from('x') });
        const deniedRes = await invoke(thumbDenied, { id: 'nope' });
        expect(deniedRes.status).toBe(404);
        expectPrivateErrorHeaders(deniedRes);

        const previewMissing = createPreviewHandler({ access, generatePreview: async () => null });
        const previewRes = await invoke(previewMissing, { id: 'open' });
        expect(previewRes.status).toBe(404);
        expectPrivateErrorHeaders(previewRes);

        const original = createOriginalHandler({ access, getLibraryPath: () => '/nonexistent' });
        const missingRes = await invoke(original, { path: 'open.info/missing.png' });
        expect(missingRes.status).toBe(404);
        expectPrivateErrorHeaders(missingRes);
    });

    test('409 ambiguous original', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-r2-'));
        dirs.push(root);
        const lib = path.join(root, 'Library.library');
        const dir = path.join(lib, 'images', 'open.info');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'one.png'), '1');
        fs.writeFileSync(path.join(dir, 'two.png'), '2');
        const handler = createOriginalHandler({ access, getLibraryPath: () => lib });
        const res = await invoke(handler, { path: 'open.info/missing.png' }, request('http://localhost/x?recover=1'));
        expect(res.status).toBe(409);
        expectPrivateErrorHeaders(res);
    });

    test('503 not-ready authorization', async () => {
        const notReady: AccessDeps = { getLockState: () => notReadyState, lookupItem: (id) => items[id] ?? null };
        const handler = createThumbnailHandler({ access: notReady, generateThumbnail: async () => Buffer.from('x') });
        const res = await invoke(handler, { id: 'open' });
        expect(res.status).toBe(503);
        expectPrivateErrorHeaders(res);
    });

    test('500 preview generation error', async () => {
        const handler = createPreviewHandler({
            access,
            generatePreview: async () => { throw new Error('boom'); },
            log: { error() { } },
        });
        const res = await invoke(handler, { id: 'open' });
        expect(res.status).toBe(500);
        expectPrivateErrorHeaders(res);
    });
});
