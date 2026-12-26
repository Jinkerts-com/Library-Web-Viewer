import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createItemsHandler } from '../src/lib/itemsHandler';
import { LibraryIndexer } from '../src/lib/scan';
import { ensureSchema } from '../src/lib/schema';
import { createLibraryFixture, type LibraryFixture } from './helpers/libraryFixture';

const opened: Database[] = [];
let fx: LibraryFixture | undefined;
afterEach(() => {
    while (opened.length) opened.pop()!.close();
    fx?.cleanup();
    fx = undefined;
});

const memory = () => {
    const db = new Database(":memory:");
    opened.push(db);
    return db;
};

const derived = (db: Database) => ({
    tags: db.query("SELECT item_id, tag FROM item_tags ORDER BY item_id, tag").values() as unknown[][],
    folders: db.query("SELECT item_id, folder_id FROM item_folders ORDER BY item_id, folder_id").values() as unknown[][],
    fts: db.query("SELECT item_id, name, annotation FROM items_fts ORDER BY item_id").values() as unknown[][]
});

const search = async (db: Database, term: string) => {
    const handler = createItemsHandler({
        db,
        ensureLockState: async () => { },
        getLockState: () => ({ ready: true, folders: [], lockedFolderIds: new Set<string>() }),
        subtreeFolderIds: () => null
    });
    const res = await handler({ request: new Request(`http://localhost/api/items?search=${encodeURIComponent(term)}`) } as any) as Response;
    return ((await res.json()) as { items: { id: string }[] }).items.map(i => i.id).sort();
};

describe("derived tag/folder/search indexes", () => {
    test("indexer upsert and removal keep them in sync and report one removal", async () => {
        fx = createLibraryFixture();
        fx.writeRootMetadata();
        fx.writeItem("A");
        const db = memory();
        ensureSchema(db);
        const indexer = new LibraryIndexer({ db, libraryPath: fx.libraryPath, invalidateCache: () => { } });
        const metaPath = path.join(fx.imagesDir, "A.info", "metadata.json");
        const write = (c: object) => fs.writeFileSync(metaPath, JSON.stringify({ name: "Sunset", ext: "png", size: 1, ...c }));

        write({ tags: ["red", "red", "sky"], folders: ["F1", "F2"], annotation: "evening" });
        await indexer.scan();
        expect(derived(db)).toEqual({
            tags: [["A", "red"], ["A", "sky"]], folders: [["A", "F1"], ["A", "F2"]], fts: [["A", "Sunset", "evening"]]
        });

        write({ name: "Dawn", tags: ["blue"], folders: [] });
        await indexer.itemChanged("A");
        expect(derived(db)).toEqual({ tags: [["A", "blue"]], folders: [], fts: [["A", "Dawn", ""]] });
        expect(await search(db, "Sunset")).toEqual([]);
        expect(await search(db, "Daw")).toEqual(["A"]);

        fs.rmSync(path.join(fx.imagesDir, "A.info"), { recursive: true });
        const result = await indexer.scan();
        indexer.dispose();
        expect(result.removed).toBe(1);
        expect(derived(db)).toEqual({ tags: [], folders: [], fts: [] });
    });

    test("INSERT OR REPLACE and malformed columns leave no stale or bogus rows", () => {
        const db = memory();
        ensureSchema(db);
        db.run(`INSERT INTO items (id, name, tags, folders) VALUES ('A', 'a', '["old"]', '["F"]')`);
        db.run(`INSERT OR REPLACE INTO items (id, name, tags, folders) VALUES ('A', 'b', '{"x":"y"}', '[1, "G", "G"')`);
        expect(derived(db)).toEqual({ tags: [], folders: [], fts: [["A", "b", null]] });
    });

    test("existing databases are backfilled once", () => {
        const db = memory();
        ensureSchema(db);
        for (const name of ["insert", "update", "delete"]) db.run(`DROP TRIGGER items_derived_${name}`);
        for (const table of ["item_tags", "item_folders", "items_fts", "items_fts_ids"]) db.run(`DROP TABLE ${table}`);
        db.run(`INSERT INTO items (id, name, tags, folders, description) VALUES ('A', 'a', '["t", 2]', '["F"]', 'note')`);
        db.run(`INSERT INTO items (id, name, tags, folders) VALUES ('B', 'b', 'broken', NULL)`);

        ensureSchema(db);
        ensureSchema(db);
        expect(derived(db)).toEqual({ tags: [["A", "t"]], folders: [["A", "F"]], fts: [["A", "a", "note"], ["B", "b", null]] });
    });

    test("search keeps literal LIKE semantics with and without the trigram prefilter", async () => {
        const db = memory();
        ensureSchema(db);
        const add = (id: string, name: string, tags: string[] = []) =>
            db.query("INSERT INTO items (id, name, tags, folders, description) VALUES (?, ?, ?, '[]', '')").run(id, name, JSON.stringify(tags));
        add("pct", "100% done");
        add("under", "a_b-c");
        add("quote", 'say "hi"', ["Cityscape"]);
        add("accent", "ÉCOLE");
        add("plain", "100 done axb");

        expect(await search(db, "0% d")).toEqual(["pct"]);
        expect(await search(db, "a_b")).toEqual(["under"]);
        expect(await search(db, '"hi"')).toEqual(["quote"]);
        expect(await search(db, "tysca")).toEqual(["quote"]);
        expect(await search(db, "%")).toEqual(["pct"]);
        expect(await search(db, "école")).toEqual([]); // LIKE folds ASCII case only
    });
});

describe("startLibraryWatcher", () => {
    test("import does not watch when disabled; repeated starts share one watcher", async () => {
        fx = createLibraryFixture();
        fx.writeRootMetadata();
        fx.writeItem("A");
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-watch-'));
        try {
            const script = path.join(root, 'scenario.ts');
            fs.writeFileSync(script, `
                const db = await import(${JSON.stringify(path.resolve(import.meta.dir, '../src/lib/db.ts'))});
                const before = !!global.libraryWatcher;
                const first = db.startLibraryWatcher();
                const same = !!first && db.startLibraryWatcher() === first;
                await db.closeResources();
                const afterClose = db.startLibraryWatcher() ?? null;
                console.log('RESULT:' + JSON.stringify({ before, same, afterClose }));
                process.exit(0);
            `);
            const child = Bun.spawn([process.execPath, script], {
                cwd: root,
                env: { ...process.env, LIBRARY_PATH: fx.libraryPath, DISABLE_WATCHER: 'true' },
                stdout: 'pipe', stderr: 'pipe'
            });
            const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
            const line = out.split('\n').find(l => l.startsWith('RESULT:'));
            if (!line) throw new Error(`scenario failed:\n${out}\n${err}`);
            expect(JSON.parse(line.slice('RESULT:'.length))).toEqual({ before: false, same: true, afterClose: null });
        } finally {
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    }, 20_000);
});
