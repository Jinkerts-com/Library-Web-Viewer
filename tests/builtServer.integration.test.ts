import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * End-to-end HTTP integration checks against the REAL built Astro standalone
 * server (`dist/server/entry.mjs`). The server runs in a disposable temp
 * working directory with a disposable Eagle-style `.library` fixture, so the
 * workspace `db/` and any real library are never touched.
 *
 * Locally, if the server has not been built yet the suite is skipped rather
 * than failing unrelated test runs. In CI (`CI=true`) a missing build is a
 * failure: the workflows must build before running tests so this suite runs.
 */

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'dist', 'server', 'entry.mjs');
const HAS_BUILT_SERVER = fs.existsSync(SERVER_ENTRY);
if (process.env.CI === 'true' && !HAS_BUILT_SERVER) {
    throw new Error(
        `Built server is missing at ${SERVER_ENTRY}. CI must run "bun run build" before "bun test".`
    );
}
const describeBuilt = HAS_BUILT_SERVER ? describe : describe.skip;

const SECRET_FOLDER_ID = 'FOLDER_SECRET';
const SECRET_PASSWORD = 'open-sesame';
const OPEN_FOLDER_ID = 'FOLDER_OPEN';

// 1x1 transparent PNG
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
);

function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            if (!address || typeof address === 'string') {
                server.close();
                reject(new Error('Could not determine an ephemeral port'));
                return;
            }
            const { port } = address;
            server.close((error) => error ? reject(error) : resolve(port));
        });
    });
}

interface RawHttpResponse {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: string;
}

describeBuilt('built Astro standalone server end-to-end HTTP integration', () => {
    let tempRoot = '';
    let libraryPath = '';
    let workDir = '';
    let port = 0;
    let baseUrl = '';
    let server: ReturnType<typeof Bun.spawn> | null = null;
    let serverLogs = '';

    function drainStream(stream: ReadableStream<Uint8Array> | null | undefined) {
        if (!stream) return;
        void (async () => {
            const reader = stream.getReader();
            const decoder = new TextDecoder();
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    serverLogs += decoder.decode(value, { stream: true });
                    if (serverLogs.length > 100_000) serverLogs = serverLogs.slice(-50_000);
                }
            } catch {
                // stream closes when the child is terminated
            }
        })();
    }

    function writeFixture() {
        const imagesDir = path.join(libraryPath, 'images');
        fs.mkdirSync(imagesDir, { recursive: true });
        fs.mkdirSync(workDir, { recursive: true });

        const now = 1_700_000_000_000;
        fs.writeFileSync(path.join(libraryPath, 'metadata.json'), JSON.stringify({
            folders: [
                {
                    id: OPEN_FOLDER_ID,
                    name: 'Open Folder',
                    description: '',
                    children: [],
                    modificationTime: now,
                    tags: []
                },
                {
                    id: SECRET_FOLDER_ID,
                    name: 'Protected Folder',
                    description: '',
                    children: [],
                    modificationTime: now,
                    tags: [],
                    // Eagle stores folder passwords Base64-encoded in metadata.json
                    password: Buffer.from(SECRET_PASSWORD, 'utf8').toString('base64')
                }
            ],
            tagsGroups: []
        }));

        const writeItem = (id: string, name: string, folders: string[], tags: string[]) => {
            const dir = path.join(imagesDir, `${id}.info`);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({
                id,
                name,
                ext: 'png',
                size: TINY_PNG.length,
                modificationTime: now,
                btime: now,
                width: 1,
                height: 1,
                tags,
                folders,
                annotation: '',
                palettes: [],
                star: 0,
                duration: 0,
                isDeleted: false
            }));
            fs.writeFileSync(path.join(dir, `${name}.png`), TINY_PNG);
        };

        writeItem('ITEM_OPEN', 'open-sample', [OPEN_FOLDER_ID], ['public-tag']);
        writeItem('ITEM_SECRET', 'secret-sample', [SECRET_FOLDER_ID], ['secret-tag']);
    }

    async function waitForServerReady(timeoutMs = 20_000) {
        const deadline = Date.now() + timeoutMs;
        let lastError = '';
        while (Date.now() < deadline) {
            if (server && server.exitCode !== null) {
                throw new Error(`Built server exited early with code ${server.exitCode}\n${serverLogs}`);
            }
            try {
                const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
                if (res.status === 200) return;
                lastError = `health returned ${res.status}`;
                await res.arrayBuffer().catch(() => { });
            } catch (error) {
                lastError = error instanceof Error ? error.message : String(error);
            }
            await Bun.sleep(100);
        }
        throw new Error(`Built server did not become healthy (${lastError})\n${serverLogs}`);
    }

    async function waitForInitialScan(timeoutMs = 20_000) {
        const deadline = Date.now() + timeoutMs;
        let lastStatus = '';
        while (Date.now() < deadline) {
            const res = await fetch(`${baseUrl}/api/status`);
            const text = await res.text();
            lastStatus = `${res.status} ${text}`;
            if (res.status === 200) {
                try {
                    const status = JSON.parse(text) as {
                        isScanning?: boolean;
                        outcome?: string | null;
                        totalItems?: number;
                    };
                    if (!status.isScanning && status.outcome === 'success' && status.totalItems === 2) {
                        return;
                    }
                } catch {
                    // keep polling until timeout
                }
            }
            await Bun.sleep(100);
        }
        throw new Error(`Initial library scan did not complete (${lastStatus})\n${serverLogs}`);
    }

    function rawRequest(
        rawPath: string,
        options: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}
    ): Promise<RawHttpResponse> {
        return new Promise((resolve, reject) => {
            const req = http.request(
                {
                    host: '127.0.0.1',
                    port,
                    path: rawPath,
                    method: options.method ?? 'GET',
                    headers: options.headers
                },
                (res) => {
                    const chunks: Buffer[] = [];
                    res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                    res.on('end', () => resolve({
                        status: res.statusCode ?? 0,
                        headers: res.headers,
                        body: Buffer.concat(chunks).toString('utf8')
                    }));
                }
            );
            req.on('error', reject);
            if (options.body !== undefined) req.write(options.body);
            req.end();
        });
    }

    function setCookies(res: Response): string[] {
        const headers = res.headers as Headers & { getSetCookie?: () => string[] };
        if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
        const raw = res.headers.get('set-cookie');
        return raw ? [raw] : [];
    }

    function expectSecurityHeaders(res: Response) {
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('x-frame-options')).toBe('DENY');
        expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    }

    function expectPrivateCacheHeaders(res: Response) {
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(res.headers.get('vary')).toBe('Cookie');
    }

    beforeAll(async () => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-built-e2e-'));
        libraryPath = path.join(tempRoot, 'Fixture.library');
        workDir = path.join(tempRoot, 'work');
        writeFixture();

        port = await getFreePort();
        baseUrl = `http://127.0.0.1:${port}`;

        server = Bun.spawn([process.execPath, SERVER_ENTRY], {
            cwd: workDir,
            env: {
                ...process.env,
                LIBRARY_PATH: libraryPath,
                HOST: '127.0.0.1',
                PORT: String(port),
                ALLOWED_HOSTS: '',
                VERBOSE: 'false',
                COOKIE_SECURE: 'false',
                UNLOCK_RATE_LIMIT: '100',
                UNLOCK_RATE_WINDOW_SECONDS: '60',
                SCAN_RATE_LIMIT: '100',
                SCAN_RATE_WINDOW_SECONDS: '60',
                SCAN_COOLDOWN_SECONDS: '0'
            },
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe'
        });
        drainStream(((server as any).stdout ?? null) as ReadableStream<Uint8Array> | null);
        drainStream(((server as any).stderr ?? null) as ReadableStream<Uint8Array> | null);

        await waitForServerReady();

        // Reading meta loads lock metadata and kicks off the initial library scan.
        const metaRes = await fetch(`${baseUrl}/api/meta`);
        await metaRes.arrayBuffer();
        expect(metaRes.status).toBe(200);
        await waitForInitialScan();
    }, 45_000);

    afterAll(async () => {
        const child = server;
        server = null;
        if (child && child.exitCode === null) {
            try { child.kill(); } catch { /* already gone */ }
            const exited = await Promise.race([
                child.exited.then(() => true),
                Bun.sleep(4000).then(() => false)
            ]);
            if (!exited) {
                if (process.platform === 'win32' && child.pid) {
                    try {
                        Bun.spawnSync(['taskkill', '/pid', String(child.pid), '/T', '/F'], {
                            stdout: 'ignore',
                            stderr: 'ignore'
                        });
                    } catch { /* best effort */ }
                } else {
                    try { child.kill('SIGKILL'); } catch { /* best effort */ }
                }
                await Promise.race([child.exited, Bun.sleep(2000)]);
            }
        }
        if (tempRoot) {
            try {
                fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
            } catch (error) {
                console.error('Failed to remove temp dir:', tempRoot, error);
            }
        }
    }, 30_000);

    test('GET /api/health returns 200 with global security headers', async () => {
        const res = await fetch(`${baseUrl}/api/health`);
        expect(res.status).toBe(200);
        expectSecurityHeaders(res);
        const body = await res.json() as any;
        expect(body.status).toBe('ok');
    }, 20_000);

    test('GET /api/meta and /api/items are private/no-store and respect folder locks', async () => {
        const metaRes = await fetch(`${baseUrl}/api/meta`);
        expect(metaRes.status).toBe(200);
        expectPrivateCacheHeaders(metaRes);
        expectSecurityHeaders(metaRes);
        const meta = await metaRes.json() as any;
        expect(meta.ready).toBe(true);
        expect(meta.lockedFolderIds).toContain(SECRET_FOLDER_ID);
        expect(meta.unlockedFolderIds).toEqual([]);
        const secretFolder = meta.folders.find((folder: any) => folder.id === SECRET_FOLDER_ID);
        expect(secretFolder).toBeTruthy();
        expect(secretFolder.hasPassword).toBe(true);
        expect(secretFolder.password).toBeUndefined();

        const itemsRes = await fetch(`${baseUrl}/api/items`);
        expect(itemsRes.status).toBe(200);
        expectPrivateCacheHeaders(itemsRes);
        expectSecurityHeaders(itemsRes);
        const items = await itemsRes.json() as any;
        expect(items.totalItems).toBe(1);
        expect(items.items.map((item: any) => item.id)).toEqual(['ITEM_OPEN']);
        expect(items.relevantTags).not.toContain('secret-tag');
    }, 20_000);

    test('encoded path traversal is rejected', async () => {
        const res = await rawRequest('/images/%2e%2e/metadata.json');
        expect([400, 404]).toContain(res.status);
        expect(res.body).not.toContain('FOLDER_SECRET');
        expect(res.body).not.toContain('secret-tag');
    }, 20_000);

    test('unlock rejects wrong origin and oversized bodies, unlocks with HttpOnly cookie, and lock revokes it', async () => {
        // Wrong origin: 403 and no unlock cookie
        const wrongOrigin = await rawRequest('/api/unlock', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: 'http://evil.example'
            },
            body: JSON.stringify({ folderId: SECRET_FOLDER_ID, password: SECRET_PASSWORD })
        });
        expect(wrongOrigin.status).toBe(403);
        expect(wrongOrigin.headers['set-cookie']).toBeUndefined();

        // Oversized body (> 64 KiB): 413
        const oversizedBody = JSON.stringify({
            folderId: SECRET_FOLDER_ID,
            password: SECRET_PASSWORD,
            padding: 'x'.repeat(70 * 1024)
        });
        const oversized = await rawRequest('/api/unlock', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(oversizedBody))
            },
            body: oversizedBody
        });
        expect(oversized.status).toBe(413);

        // Valid password: 200 + HttpOnly session cookie
        const unlockRes = await fetch(`${baseUrl}/api/unlock`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: baseUrl
            },
            body: JSON.stringify({ folderId: SECRET_FOLDER_ID, password: SECRET_PASSWORD })
        });
        expect(unlockRes.status).toBe(200);
        const unlockBody = await unlockRes.json() as any;
        expect(unlockBody.success).toBe(true);
        expect(unlockBody.unlockedIds).toContain(SECRET_FOLDER_ID);

        const unlockCookies = setCookies(unlockRes);
        expect(unlockCookies.length).toBeGreaterThan(0);
        const unlockCookie = unlockCookies[0];
        const unlockPair = unlockCookie.split(';')[0];
        expect(unlockPair.startsWith(`unlocked_${SECRET_FOLDER_ID}=`)).toBe(true);
        expect(unlockPair.length).toBeGreaterThan(`unlocked_${SECRET_FOLDER_ID}=`.length);
        expect(unlockCookie).toMatch(/\bHttpOnly\b/i);
        expect(unlockCookie).toMatch(/\bPath=\//i);
        expect(unlockCookie).toMatch(/\bSameSite=Lax\b/i);

        // Cookie unlocks the protected folder in /api/meta and exposes its item in /api/items
        const unlockedMetaRes = await fetch(`${baseUrl}/api/meta`, {
            headers: { cookie: unlockPair }
        });
        expect(unlockedMetaRes.status).toBe(200);
        expectPrivateCacheHeaders(unlockedMetaRes);
        const unlockedMeta = await unlockedMetaRes.json() as any;
        expect(unlockedMeta.unlockedFolderIds).toContain(SECRET_FOLDER_ID);

        const unlockedItemsRes = await fetch(`${baseUrl}/api/items`, {
            headers: { cookie: unlockPair }
        });
        expect(unlockedItemsRes.status).toBe(200);
        expectPrivateCacheHeaders(unlockedItemsRes);
        const unlockedItems = await unlockedItemsRes.json() as any;
        expect(unlockedItems.totalItems).toBe(2);
        expect(unlockedItems.items.map((item: any) => item.id).sort()).toEqual(['ITEM_OPEN', 'ITEM_SECRET']);

        // Lock: response expires the unlock cookie
        const lockRes = await fetch(`${baseUrl}/api/lock`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: baseUrl,
                cookie: unlockPair
            },
            body: JSON.stringify({ folderId: SECRET_FOLDER_ID })
        });
        expect(lockRes.status).toBe(200);
        const lockBody = await lockRes.json() as any;
        expect(lockBody.success).toBe(true);
        expect(lockBody.lockedIds).toContain(SECRET_FOLDER_ID);
        const lockCookies = setCookies(lockRes);
        const expireCookie = lockCookies.find(c => c.startsWith(`unlocked_${SECRET_FOLDER_ID}=`));
        expect(expireCookie).toBeTruthy();
        expect(expireCookie).toMatch(/Max-Age=0/i);
        expect(expireCookie).toMatch(/HttpOnly/i);

        // Browser applies the expiry cookie, so subsequent requests are locked again
        const lockedMetaRes = await fetch(`${baseUrl}/api/meta`);
        expect(lockedMetaRes.status).toBe(200);
        const lockedMeta = await lockedMetaRes.json() as any;
        expect(lockedMeta.unlockedFolderIds).toEqual([]);

        const lockedItemsRes = await fetch(`${baseUrl}/api/items`);
        expect(lockedItemsRes.status).toBe(200);
        const lockedItems = await lockedItemsRes.json() as any;
        expect(lockedItems.totalItems).toBe(1);
        expect(lockedItems.items.map((item: any) => item.id)).toEqual(['ITEM_OPEN']);
    }, 30_000);
});
