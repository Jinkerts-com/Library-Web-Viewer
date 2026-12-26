import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMetaHandler, type MetaCache } from '../src/lib/metaHandler';
import { createLockHandler, createUnlockHandler, MAX_BODY_BYTES, type FolderLike } from '../src/lib/unlockHandlers';
import { unlockCookie } from '../src/lib/unlock';
import { createWatcherRouter, isHiddenLibraryPath, isLibraryReadable } from '../src/lib/watcherEvents';
import { createLibraryFixture, type LibraryFixture } from './helpers/libraryFixture';

describe("watcher removals while the library is unavailable", () => {
    let fx: LibraryFixture;
    let removed: string[];
    beforeEach(() => {
        fx = createLibraryFixture();
        fx.writeRootMetadata();
        fx.writeItem("A");
        removed = [];
    });
    afterEach(() => fx.cleanup());

    const remove = () => {
        const router = createWatcherRouter({
            libraryPath: fx.libraryPath,
            indexer: {
                itemChanged: async () => "applied",
                itemRemoved: async (id) => { removed.push(id); return "applied"; },
                refreshLibraryMetadata: async () => "applied"
            },
            invalidateCache: () => { },
            isLibraryAvailable: isLibraryReadable
        });
        router.onDirRemoved(path.join(fx.imagesDir, "A.info"));
        router.dispose();
    };

    test("a readable library applies the removal", () => {
        fx.removeItem("A");
        remove();
        expect(removed).toEqual(["A"]);
    });

    test("a missing images directory ignores it", () => {
        fs.rmSync(fx.imagesDir, { recursive: true, force: true });
        remove();
        expect(removed).toEqual([]);
    });

    test("a missing metadata.json ignores it", () => {
        fs.rmSync(path.join(fx.libraryPath, "metadata.json"));
        remove();
        expect(removed).toEqual([]);
    });

    test("a renamed library ignores it", () => {
        fs.renameSync(fx.libraryPath, `${fx.libraryPath}.moved`);
        remove();
        expect(removed).toEqual([]);
    });
});

describe("hidden path predicate", () => {
    const lib = path.join(os.tmpdir(), ".hidden-parent", "Library.library");

    test("dot folders above the library do not hide it", () => {
        expect(isHiddenLibraryPath(lib, lib)).toBe(false);
        expect(isHiddenLibraryPath(lib, path.dirname(lib))).toBe(false);
        expect(isHiddenLibraryPath(lib, path.join(lib, "metadata.json"))).toBe(false);
        expect(isHiddenLibraryPath(lib, path.join(lib, "images", "A.info", "a.png"))).toBe(false);
    });

    test("dot entries inside the library are ignored", () => {
        expect(isHiddenLibraryPath(lib, path.join(lib, ".DS_Store"))).toBe(true);
        expect(isHiddenLibraryPath(lib, path.join(lib, "images", "A.info", ".tmp"))).toBe(true);
        expect(isHiddenLibraryPath(lib, path.join(lib, "images", ".trash", "x"))).toBe(true);
    });
});

// ---- handlers -------------------------------------------------------------------

interface Folder extends FolderLike { children?: Folder[] }
const tree: Folder = { id: 'P', password: 'pw', children: [{ id: 'C1', password: 'c' }, { id: 'C2' }] };
const subtree = (f: Folder): string[] => [f.id, ...(f.children ?? []).flatMap(subtree)];
const findIn = (f: Folder, id: string): Folder | null =>
    f.id === id ? f : (f.children ?? []).map(c => findIn(c, id)).find(Boolean) ?? null;
const common = { guard: () => null, findFolder: (id: string) => findIn(tree, id), subtreeIds: subtree };

const post = (body: BodyInit, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    ({ request: new Request('http://lib.local/api/x', { method: 'POST', headers, body }) });
const cookiePair = (id: string, password?: string) => unlockCookie(id, { password }).split(';')[0];
const expectPrivate = (res: Response) => {
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('vary')).toBe('Cookie');
};

describe("re-locking a subtree", () => {
    test("expires every unlock cookie held inside the subtree, and only those", async () => {
        const cookie = [cookiePair('C1', 'c'), cookiePair('OTHER', 'o'), 'unlocked_C2=forged'].join('; ');
        const res = await createLockHandler(common)(post(JSON.stringify({ folderId: 'P' }), { 'content-type': 'application/json', cookie }));
        const cookies = res.headers.getSetCookie();
        expect(cookies.map(c => c.split('=')[0])).toEqual(['unlocked_P', 'unlocked_C1']);
        expect(cookies.every(c => c.includes('Max-Age=0'))).toBe(true);
        expectPrivate(res);
    });
});

describe.each([
    ['unlock', createUnlockHandler(common)],
    ['lock', createLockHandler(common)]
])("%s request body guard", (_name, handler) => {
    const valid = JSON.stringify({ folderId: 'P', password: 'pw' });
    const huge = JSON.stringify({ folderId: 'P', password: 'pw', pad: 'x'.repeat(MAX_BODY_BYTES) });

    test("accepts JSON with a charset parameter", async () => {
        const res = await handler(post(valid, { 'content-type': 'Application/JSON; charset=utf-8' }));
        expect(res.status).toBe(200);
        expectPrivate(res);
    });

    test("413 for an oversized body, and for an oversized declared length", async () => {
        expect((await handler(post(huge))).status).toBe(413);
        const declared = await handler(post(valid, { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) }));
        expect(declared.status).toBe(413);
        expect(declared.headers.getSetCookie()).toEqual([]);
    });

    test("413 for an oversized stream that declares no length", async () => {
        const chunk = new Uint8Array(16 * 1024);
        const stream = new ReadableStream({ pull(c) { c.enqueue(chunk); } }); // endless
        expect((await handler(post(stream))).status).toBe(413);
    });

    test("400 for a non-JSON content type or a non-object body", async () => {
        const wrongType = await handler(post(valid, { 'content-type': 'text/plain' }));
        expect(wrongType.status).toBe(400);
        expect(wrongType.headers.getSetCookie()).toEqual([]);
        expect((await handler(post('null'))).status).toBe(400);
        expect((await handler(post('{'))).status).toBe(400);
    });
});

describe("meta response headers", () => {
    test("is private and varies by cookie", async () => {
        const cache: MetaCache = { folders: [], allTags: [], tagCounts: {}, tagsGroups: [], lockedFolderIds: new Set(), lastUpdated: 1 };
        const handler = createMetaHandler({ ensureLockState: async () => { }, getCache: () => cache, findFolder: () => null, subtreeIds: () => [] });
        expectPrivate(await handler({ request: new Request('http://lib.local/api/meta') }));
    });
});

// ---- production wiring (db.ts) -------------------------------------------------

// db.ts reads LIBRARY_PATH and the working directory at import, so it runs in a
// child process against a temporary library under a dot folder.
describe("db.ts wiring", () => {
    test("tag cache fails closed, refilters on publish, a dot-folder library is watched, and removals are guarded", async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-db-'));
        try {
            const libraryPath = path.join(root, '.hidden', 'Library.library');
            const writeItem = (id: string, tags: string[], folders: string[]) => {
                const dir = path.join(libraryPath, 'images', `${id}.info`);
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ id, name: id, ext: 'png', size: 1, tags, folders }));
            };
            const writeRoot = (password: string) => fs.writeFileSync(path.join(libraryPath, 'metadata.json'),
                JSON.stringify({ folders: [{ id: 'F', name: 'F', password }] }));
            writeItem('A', ['public'], []);
            writeItem('B', ['secret'], ['F']);
            writeRoot('');

            const script = path.join(root, 'scenario.ts');
            fs.writeFileSync(script, `
                import fs from 'fs';
                import path from 'path';
                const db = await import(${JSON.stringify(path.resolve(import.meta.dir, '../src/lib/db.ts'))});
                const libraryPath = process.env.LIBRARY_PATH!;
                db.db.run("INSERT INTO items (id, tags, folders) VALUES ('seed', '[\\"early\\"]', '[]')");
                db.updateTagCache();
                const unready = [...db.folderCache.allTags];

                await db.performLibraryScan();
                const open = [...db.folderCache.allTags];

                fs.writeFileSync(path.join(libraryPath, 'metadata.json'), ${JSON.stringify(JSON.stringify({ folders: [{ id: 'F', name: 'F', password: 'cHc=' }] }))});
                const during: string[][] = [];
                db.scanEmitter.on('progress', () => during.push([...db.folderCache.allTags]));
                await db.performLibraryScan();

                await new Promise(r => setTimeout(r, 1500)); // initial watcher walk
                const dir = path.join(libraryPath, 'images', 'C.info');
                fs.mkdirSync(dir);
                fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ id: 'C', name: 'C', ext: 'png', size: 1, tags: [], folders: [] }));
                let watched = false;
                for (let i = 0; i < 100 && !watched; i++) {
                    await new Promise(r => setTimeout(r, 100));
                    watched = !!db.db.query("SELECT 1 FROM items WHERE id = 'C'").get();
                }
                // Library looks unavailable: a removal must not drop the row
                fs.rmSync(path.join(libraryPath, 'metadata.json'));
                fs.rmSync(dir, { recursive: true });
                await new Promise(r => setTimeout(r, 1500));
                const kept = !!db.db.query("SELECT 1 FROM items WHERE id = 'C'").get();
                console.log('RESULT:' + JSON.stringify({ unready, open, during, watched, kept }));
                await db.closeResources();
                process.exit(0);
            `);

            const child = Bun.spawn([process.execPath, script], {
                cwd: root,
                env: { ...process.env, LIBRARY_PATH: libraryPath, WATCH_POLL_INTERVAL_MS: '200' },
                stdout: 'pipe', stderr: 'pipe'
            });
            const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
            const line = out.split('\n').find(l => l.startsWith('RESULT:'));
            if (!line) throw new Error(`scenario failed:\n${out}\n${err}`);
            const result = JSON.parse(line.slice('RESULT:'.length));

            expect(result.unready).toEqual([]);
            expect(result.open).toEqual(['public', 'secret']);
            expect(result.during.length).toBeGreaterThan(0);
            for (const tags of result.during) expect(tags).not.toContain('secret');
            expect(result.watched).toBe(true);
            expect(result.kept).toBe(true);
        } finally {
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    }, 30_000);
});
