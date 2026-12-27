import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

/**
 * Two temporary libraries, neither matching LIBRARY_PATH, so both are served by
 * isolated contexts and the production db.ts is never involved. cwd moves to the
 * temp root so their databases and caches are disposable too.
 */

const ENV_KEYS = ['LIBRARIES', 'LIBRARY_PATH', 'DISABLE_WATCHER', 'SCAN_COOLDOWN_SECONDS'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
const savedCwd = process.cwd();

let root = '';
let closeAllLibraries: () => Promise<void>;
let routes: Record<string, any>;

async function makeLibrary(name: string, color: { r: number; g: number; b: number }) {
    const dir = path.join(root, `${name}.library`);
    const itemDir = path.join(dir, 'images', 'ITEM.info');
    fs.mkdirSync(itemDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({
        folders: [{ id: `F_${name}`, name: `${name} folder`, children: [], password: Buffer.from(`pw-${name}`).toString('base64') }]
    }));
    fs.writeFileSync(path.join(itemDir, 'metadata.json'), JSON.stringify({
        id: 'ITEM', name: `${name}-pic`, ext: 'png', size: 1, modificationTime: 1, tags: [`tag-${name}`], folders: []
    }));
    await sharp({ create: { width: 8, height: 8, channels: 3, background: color } })
        .png().toFile(path.join(itemDir, `${name}-pic.png`));
    return dir;
}

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-multi-'));
    const alpha = await makeLibrary('Alpha', { r: 255, g: 0, b: 0 });
    const beta = await makeLibrary('Beta', { r: 0, g: 0, b: 255 });
    process.env.LIBRARIES = `Alpha=${alpha};Beta=${beta}`;
    delete process.env.LIBRARY_PATH;
    process.env.DISABLE_WATCHER = 'true';
    process.env.SCAN_COOLDOWN_SECONDS = '0';
    process.chdir(root);

    ({ closeAllLibraries } = await import('../src/lib/libraryRegistry'));
    routes = {
        libraries: (await import('../src/pages/api/libraries')).GET,
        select: (await import('../src/pages/api/libraries/select')).POST,
        items: (await import('../src/pages/api/items')).GET,
        meta: (await import('../src/pages/api/meta')).GET,
        stats: (await import('../src/pages/api/stats')).GET,
        status: (await import('../src/pages/api/status')).GET,
        stream: (await import('../src/pages/api/status/stream')).GET,
        health: (await import('../src/pages/api/health')).GET,
        scan: (await import('../src/pages/api/scan')).POST,
        unlock: (await import('../src/pages/api/unlock')).POST,
        zip: (await import('../src/pages/api/download-zip')).POST,
        thumbnail: (await import('../src/pages/api/thumbnail/[id]')).GET,
        preview: (await import('../src/pages/api/preview/[id]')).GET,
        original: (await import('../src/pages/images/[...path]')).GET
    };
});

afterAll(async () => {
    await closeAllLibraries?.();
    process.chdir(savedCwd);
    for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
    }
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Windows may hold SQLite briefly */ }
});

function call(route: string, lib: string | null, options: { body?: unknown; params?: Record<string, string>; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { host: 'localhost', ...options.headers };
    if (lib) headers.cookie = `lwv_library=${lib}`;
    const request = new Request(`http://localhost/api/${route}`, options.body === undefined ? { headers } : {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(options.body)
    });
    return routes[route]({ request, params: options.params ?? {}, clientAddress: '127.0.0.1' }) as Promise<Response>;
}

async function waitForScan(lib: string) {
    for (let i = 0; i < 200; i++) {
        const status = await (await call('status', lib)).json();
        if (!status.isScanning && status.finishedAt) return status;
        await Bun.sleep(25);
    }
    throw new Error('scan did not finish');
}

describe('library list and selection', () => {
    test('GET /api/libraries lists ids and names without leaking paths', async () => {
        const res = await call('libraries', null);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({
            libraries: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }],
            activeLibraryId: 'alpha'
        });
        expect(text).not.toContain('.library');
        expect(text).not.toContain(path.basename(root));
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(res.headers.get('vary')).toBe('Cookie');
        expect((await (await call('libraries', 'beta')).json()).activeLibraryId).toBe('beta');
    });

    test('POST select sets the cookie for a known library', async () => {
        const res = await call('select', null, { body: { libraryId: 'beta' } });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ activeLibraryId: 'beta' });
        expect(res.headers.get('set-cookie')).toBe('lwv_library=beta; Path=/; SameSite=Lax');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
    });

    test('POST select rejects unknown ids, bad bodies and cross-origin requests', async () => {
        const unknown = await call('select', null, { body: { libraryId: 'nope' } });
        expect(unknown.status).toBe(404);
        expect(unknown.headers.get('set-cookie')).toBeNull();
        expect((await call('select', null, { body: {} })).status).toBe(400);
        const cross = await call('select', null, { body: { libraryId: 'beta' }, headers: { origin: 'http://evil.example' } });
        expect(cross.status).toBe(403);
        expect(cross.headers.get('set-cookie')).toBeNull();
    });
});

describe('isolated libraries follow the lwv_library cookie', () => {
    test('items, meta, stats and status are distinct', async () => {
        for (const [lib, name] of [['alpha', 'Alpha'], ['beta', 'Beta']]) {
            await call('meta', lib); // first access loads lock state and starts a scan
            expect((await waitForScan(lib)).totalItems).toBe(1);

            const items = await (await call('items', lib)).json();
            expect(items.items.map((i: any) => i.name)).toEqual([`${name}-pic`]);

            const meta = await (await call('meta', lib)).json();
            expect(meta.folders.map((f: any) => f.id)).toEqual([`F_${name}`]);
            expect(meta.tags).toEqual([`tag-${name}`]);

            const stats = await (await call('stats', lib)).json();
            expect(stats.topTags).toEqual([{ tag: `tag-${name}`, count: 1 }]);

            expect(fs.existsSync(path.join(root, 'db', 'libraries', lib, 'library.db'))).toBe(true);
        }
    });

    test('thumbnails, previews, originals and ZIPs come from the selected library', async () => {
        for (const [lib, name, channel] of [['alpha', 'Alpha', 0], ['beta', 'Beta', 2]] as const) {
            for (const route of ['thumbnail', 'preview'] as const) {
                const res = await call(route, lib, { params: { id: 'ITEM' } });
                expect(res.status).toBe(200);
                expect(res.headers.get('content-type')).toBe('image/webp');
                const { channels } = await sharp(Buffer.from(await res.arrayBuffer())).stats();
                expect(channels[channel].mean).toBeGreaterThan(200);
                expect(fs.existsSync(path.join(root, 'db', 'libraries', lib, 'cache', `${route}s`, 'ITEM.webp'))).toBe(true);
            }

            const original = await call('original', lib, { params: { path: `ITEM.info/${name}-pic.png` } });
            expect(original.status).toBe(200);
            expect(Buffer.from(await original.arrayBuffer())).toEqual(
                fs.readFileSync(path.join(root, `${name}.library`, 'images', 'ITEM.info', `${name}-pic.png`)));

            const zip = await call('zip', lib, { body: { ids: ['ITEM'] } });
            expect(zip.status).toBe(200);
            expect(Buffer.from(await zip.arrayBuffer()).toString('latin1')).toContain(`${name}-pic.png`);
        }
    });

    test('unlock and scan act on the selected library', async () => {
        const wrong = await call('unlock', 'alpha', { body: { folderId: 'F_Beta', password: 'pw-Beta' } });
        expect(wrong.status).toBe(404);
        const ok = await call('unlock', 'beta', { body: { folderId: 'F_Beta', password: 'pw-Beta' } });
        expect(ok.status).toBe(200);

        const scan = await call('scan', 'beta', { body: {} });
        expect(scan.status).toBe(200);
        expect((await waitForScan('beta')).outcome).toBe('success');
    });
});

describe('review fixes', () => {
    test('POST select stops reading an oversized streamed body', async () => {
        let pulls = 0;
        let cancelled = false;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulls++;
                controller.enqueue(new Uint8Array(1024));
            },
            cancel() { cancelled = true; }
        }, { highWaterMark: 0 });
        const res = await routes.select({
            request: new Request('http://localhost/api/libraries/select', {
                method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body
            })
        });
        expect(res.status).toBe(413);
        expect(cancelled).toBe(true);
        expect(pulls).toBeLessThan(10);
    });

    test('status stream follows the selected library', async () => {
        const { getLibraryContext } = await import('../src/lib/libraryRegistry');
        const of = (lib: string) => getLibraryContext(new Request(`http://localhost/?lib=${lib}`));
        const [alpha, beta] = [await of('alpha'), await of('beta')];
        const before = [alpha.emitter.listenerCount('progress'), beta.emitter.listenerCount('progress')];

        const res = await routes.stream({
            request: new Request('http://localhost/api/status/stream', { headers: { cookie: 'lwv_library=beta' } })
        });
        expect(res.headers.get('vary')).toBe('Cookie');
        const reader = res.body!.getReader();
        await reader.read();
        expect(alpha.emitter.listenerCount('progress')).toBe(before[0]);
        expect(beta.emitter.listenerCount('progress')).toBe(before[1] + 1);
        await reader.cancel();
    });

    test('health covers every configured library', async () => {
        const ok = await routes.health({});
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ status: 'ok', checks: { library: 'ok', database: 'ok' } });

        const configured = process.env.LIBRARIES;
        const logError = console.error;
        console.error = () => { };
        try {
            process.env.LIBRARIES = `${configured};Gone=${path.join(root, 'gone.library')}`;
            const broken = await routes.health({});
            expect(broken.status).toBe(503);
            expect(await broken.json()).toEqual({ status: 'unavailable', checks: { library: 'unavailable', database: 'ok' } });
        } finally {
            process.env.LIBRARIES = configured;
            console.error = logError;
        }
    });
});
