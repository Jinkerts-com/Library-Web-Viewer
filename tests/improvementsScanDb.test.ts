import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SCAN_READ_CONCURRENCY } from '../src/lib/scan';
import { ensureSchema } from '../src/lib/schema';
import { createLibraryFixture, type LibraryFixture } from './helpers/libraryFixture';

let fx: LibraryFixture;
beforeEach(() => { fx = createLibraryFixture(); });
afterEach(() => { fx.cleanup(); });

const OLD_SECONDS = 1_000_000;

describe("meta_mtime / meta_size change detection", () => {
    test("stored on upsert; unchanged files are skipped", async () => {
        fx.writeItem("A");
        await fx.createIndexer().scan();

        const stat = fs.statSync(fx.itemMetaPath("A"));
        expect(fx.getRow("A")!.meta_mtime).toBe(stat.mtimeMs);
        expect(fx.getRow("A")!.meta_size).toBe(stat.size);

        const again = await fx.createIndexer().scan();
        expect(again.skipped).toBe(1);
        expect(again.upserts).toBe(0);
    });

    test("an edit carrying an older mtime is re-read", async () => {
        fx.writeItem("A", { name: "v1" });
        await fx.createIndexer().scan();

        fx.writeItem("A", { name: "v2" }); // same size
        fs.utimesSync(fx.itemMetaPath("A"), OLD_SECONDS, OLD_SECONDS);
        const result = await fx.createIndexer().scan();

        expect(result.upserts).toBe(1);
        expect(fx.getRow("A")!.name).toBe("v2");
    });

    test("a size change alone is re-read", async () => {
        fx.writeItem("A", { name: "v1" });
        fs.utimesSync(fx.itemMetaPath("A"), OLD_SECONDS, OLD_SECONDS);
        await fx.createIndexer().scan();

        fx.writeItem("A", { name: "a longer name" });
        fs.utimesSync(fx.itemMetaPath("A"), OLD_SECONDS, OLD_SECONDS);
        await fx.createIndexer().scan();

        expect(fx.getRow("A")!.name).toBe("a longer name");
    });

    test("watcher upserts store the stamp too", async () => {
        fx.writeItem("A");
        await fx.createIndexer().itemChanged("A");
        const result = await fx.createIndexer().scan();
        expect(result.skipped).toBe(1);
    });

    test("rows without a stamp are re-read once, keeping media unless the file looks newer", async () => {
        fx.writeItem("SAME");
        fx.writeItem("NEWER");
        fx.seedRow("SAME", { last_scanned: Date.now() + 60_000 });
        fx.seedRow("NEWER", { last_scanned: 1000 });

        const result = await fx.createIndexer().scan();

        expect(result.upserts).toBe(2);
        expect(fx.invalidated).toEqual(["NEWER"]);
        expect(fx.getRow("SAME")!.meta_size).toBeGreaterThan(0);
    });

    test("an existing database gains the columns without losing rows", () => {
        const db = new Database(":memory:");
        db.run("CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT, modificationTime INTEGER, last_scanned INTEGER)");
        db.run("INSERT INTO items (id, name, last_scanned) VALUES ('X', 'x', 5)");
        ensureSchema(db);
        ensureSchema(db);
        expect(db.query("SELECT name, meta_mtime, meta_size FROM items").get()).toEqual({ name: "x", meta_mtime: null, meta_size: null });
        db.close();
    });
});

describe("read concurrency", () => {
    test(`never exceeds ${SCAN_READ_CONCURRENCY} files in flight`, async () => {
        for (let i = 0; i < 100; i++) fx.writeItem(`I${i}`);
        let inFlight = 0, peak = 0;
        const result = await fx.createIndexer({
            fs: {
                readFile: async (p) => {
                    peak = Math.max(peak, ++inFlight);
                    await Bun.sleep(1);
                    inFlight--;
                    return fs.promises.readFile(p, "utf8");
                }
            }
        }).scan();

        expect(result.upserts).toBe(100);
        expect(peak).toBe(SCAN_READ_CONCURRENCY);
    });
});

describe("fast-fail on unusable root metadata", () => {
    async function expectNoInventory(overrides: Parameters<LibraryFixture["createIndexer"]>[0]) {
        fx.seedRow("KEEP");
        fx.writeItem("NEW");
        let listed = 0;
        const result = await fx.createIndexer({
            ...overrides,
            fs: { readdir: async (p) => { listed++; return fs.promises.readdir(p); } }
        }).scan();

        expect(result.status).toBe("failed");
        expect(result.errorCode).toBe("library_metadata_invalid");
        expect(listed).toBe(0);
        expect(fx.rowIds()).toEqual(["KEEP"]);
        expect(fx.invalidated).toEqual([]);
    }

    test("missing, when required", async () => {
        await expectNoInventory({ requireLibraryMetadata: true });
    });

    test("rejected by the hook", async () => {
        fx.writeRootMetadata({ folders: "nope" });
        await expectNoInventory({ onLibraryMetadata: () => false });
    });

    test("index change hook reports its source", async () => {
        const sources: string[] = [];
        fx.writeItem("A");
        const indexer = fx.createIndexer({ onIndexChanged: (source) => sources.push(source) });
        await indexer.scan();
        await indexer.itemChanged("A");
        expect(sources).toEqual(["scan", "watcher"]);
    });
});

// db.ts reads LIBRARY_PATH and the working directory at import, so these run in a child process
describe("production wiring", () => {
    async function runScenario(body: string) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-imp-'));
        try {
            const libraryPath = path.join(root, 'Library.library');
            fs.mkdirSync(libraryPath);
            const script = path.join(root, 'scenario.ts');
            fs.writeFileSync(script, `
                import fs from 'fs';
                import path from 'path';
                const db = await import(${JSON.stringify(path.resolve(import.meta.dir, '../src/lib/db.ts'))});
                const libraryPath = process.env.LIBRARY_PATH!;
                ${body}
                await db.closeResources();
                process.exit(0);
            `);
            const child = Bun.spawn([process.execPath, script], {
                cwd: root, env: { ...process.env, LIBRARY_PATH: libraryPath }, stdout: 'pipe', stderr: 'pipe'
            });
            const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
            const line = out.split('\n').find(l => l.startsWith('RESULT:'));
            if (!line) throw new Error(`scenario failed:\n${out}\n${err}`);
            return JSON.parse(line.slice('RESULT:'.length));
        } finally {
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    }

    test("scheduled tag cache updates are deferred and coalesced; an immediate one supersedes them", async () => {
        const result = await runScenario(`
            const add = (id: string) => db.db.run("INSERT INTO items (id, tags, folders) VALUES (?, ?, '[]')", [id, JSON.stringify([id])]);
            db.folderCache.lastUpdated = 1;
            add('a');
            db.scheduleTagCacheUpdate();
            db.scheduleTagCacheUpdate();
            const before = db.folderCache.allTags;
            await Bun.sleep(db.TAG_CACHE_DEBOUNCE_MS + 150);
            const after = db.folderCache.allTags;

            add('b');
            db.scheduleTagCacheUpdate();
            db.updateTagCache();
            const immediate = db.folderCache.allTags;
            await Bun.sleep(db.TAG_CACHE_DEBOUNCE_MS + 150);
            const unchanged = db.folderCache.allTags === immediate;
            console.log('RESULT:' + JSON.stringify({ before, after, immediate, unchanged }));
        `);
        expect(result).toEqual({ before: [], after: ['a'], immediate: ['a', 'b'], unchanged: true });
    }, 30_000);

    test("ensureLockState loads root metadata directly and backs off after failures", async () => {
        const result = await runScenario(`
            const { ensureLockState, LOCK_RETRY_INTERVAL_MS } = await import(${JSON.stringify(path.resolve(import.meta.dir, '../src/lib/mediaAccess.ts'))});
            let now = 1_000_000;
            Date.now = () => now;
            const ready = () => db.folderCache.lastUpdated > 0;
            const write = () => fs.writeFileSync(path.join(libraryPath, 'metadata.json'), JSON.stringify({ folders: [] }));
            const states: boolean[] = [];
            const step = async (advance: number) => { now += advance; await ensureLockState(); states.push(ready()); };

            await step(0);                          // missing: first failure
            await step(LOCK_RETRY_INTERVAL_MS);     // second failure, delay doubles
            write();
            await step(LOCK_RETRY_INTERVAL_MS);     // still backing off
            await step(LOCK_RETRY_INTERVAL_MS);     // loads
            console.log('RESULT:' + JSON.stringify(states));
        `);
        expect(result).toEqual([false, false, false, true]);
    }, 30_000);
});
