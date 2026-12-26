import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseFolderMembership } from '../src/lib/itemAccess';
import { signFolderId, getUnlockedFolderIds } from '../src/lib/unlock';
import { createLibraryFixture, type LibraryFixture } from './helpers/libraryFixture';

describe("item metadata coercion", () => {
    let fx: LibraryFixture;
    beforeEach(() => { fx = createLibraryFixture(); });
    afterEach(() => fx.cleanup());

    const writeMalformed = (id: string) => fx.writeRawMetadata(id, JSON.stringify({
        name: { toString: 1 }, ext: ['png'], size: { n: 1 }, modificationTime: '1700000000000',
        btime: 'soon', width: '640', height: null, star: [5], duration: '1.5', isDeleted: 'false',
        annotation: { a: 1 }, tags: 'nope', folders: 'F', palettes: {}
    }));

    test("malformed fields are normalized and do not fail the batch", async () => {
        fx.writeItem("A");
        writeMalformed("B");
        fx.writeItem("C");

        const result = await fx.createIndexer().scan();

        expect(result.status).toBe("complete");
        expect(result.upserts).toBe(3);
        expect(fx.rowIds()).toEqual(["A", "B", "C"]);
        expect(fx.getRow("B")).toMatchObject({
            name: "", ext: "", size: null, modificationTime: 1_700_000_000_000, btime: 1_700_000_000_000,
            width: 640, height: 0, star: 0, duration: 1.5, isDeleted: 0, description: "",
            tags: "[]", palettes: "[]"
        });
        // Malformed membership must not turn into "folderless"
        expect(parseFolderMembership(fx.getRow("B")!.folders)).toBeNull();
    });

    test("the watcher path accepts the same malformed item", async () => {
        writeMalformed("B");
        expect(await fx.createIndexer().itemChanged("B")).toBe("applied");
    });

    test("an item whose upsert throws is reported and retried; the rest of its batch commits", async () => {
        fx.seedRow("B", { name: "Old" });
        fx.db.run(`CREATE TRIGGER reject_bad BEFORE INSERT ON items WHEN new.id = 'B'
                   BEGIN SELECT RAISE(ABORT, 'corrupt item'); END`);
        for (const id of ["A", "B", "C"]) fx.writeItem(id);

        const result = await fx.createIndexer().scan();

        expect(result.status).toBe("partial");
        expect(result.failures.map(f => f.id)).toEqual(["B"]);
        expect(result.upserts).toBe(2);
        expect(result.scanned).toBe(2);
        expect(fx.rowIds()).toEqual(["A", "B", "C"]);
        expect(fx.getRow("B")).toMatchObject({ name: "Old", last_scanned: 0 });
    });
});

describe("schema indexes", () => {
    test("case-insensitive name index replaces the description index", () => {
        const fx = createLibraryFixture();
        const names = (fx.db.query("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map(r => r.name);
        expect(names).toContain("idx_items_name_nocase");
        expect(names).not.toContain("idx_description");
        fx.cleanup();
    });
});

describe("trimmed unlock cookies", () => {
    const request = (value: string) => new Request("http://localhost/x", { headers: { cookie: `unlocked_F=${value}` } });
    const full = signFolderId('F', 'pw');

    test.each([undefined, null, ''])("rejected when the current password is %p", (password) => {
        for (const value of [full, full.split('.')[0]]) {
            expect(getUnlockedFolderIds(request(value), () => password).size).toBe(0);
        }
    });

    test("a bound cookie for the current password is still accepted", () => {
        expect([...getUnlockedFolderIds(request(full), () => 'pw')]).toEqual(['F']);
        expect(getUnlockedFolderIds(request(full.split('.')[0]), () => 'pw').size).toBe(0);
    });
});

// db.ts reads LIBRARY_PATH and the working directory at import, so this runs in a child process
describe("db.ts wiring", () => {
    test("tag cache skips unknown membership, and a late-mounted library gets watched", async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lwv-r2-'));
        try {
            const libraryPath = path.join(root, 'Library.library');
            const script = path.join(root, 'scenario.ts');
            fs.writeFileSync(script, `
                import fs from 'fs';
                import path from 'path';
                const db = await import(${JSON.stringify(path.resolve(import.meta.dir, '../src/lib/db.ts'))});
                const libraryPath = process.env.LIBRARY_PATH!;
                const atBoot = !!global.libraryWatcher;

                const add = (id: string, folders: string) =>
                    db.db.run("INSERT INTO items (id, tags, folders) VALUES (?, ?, ?)", [id, JSON.stringify([id]), folders]);
                add('ok', '[]'); add('object', '{}'); add('broken', '['); add('mixed', '[1]'); add('locked', '["F"]');
                db.folderCache.lockedFolderIds = new Set(['F']);
                db.folderCache.lastUpdated = 1;
                db.updateTagCache();
                const tags = db.folderCache.allTags;

                fs.mkdirSync(path.join(libraryPath, 'images'), { recursive: true });
                fs.writeFileSync(path.join(libraryPath, 'metadata.json'), JSON.stringify({ folders: [] }));
                await db.performLibraryScan();
                const recovered = !!global.libraryWatcher;
                console.log('RESULT:' + JSON.stringify({ atBoot, tags, recovered }));
                await db.closeResources();
                process.exit(0);
            `);
            const child = Bun.spawn([process.execPath, script], {
                cwd: root,
                env: { ...process.env, LIBRARY_PATH: libraryPath, DISABLE_WATCHER: 'false' },
                stdout: 'pipe', stderr: 'pipe'
            });
            const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
            const line = out.split('\n').find(l => l.startsWith('RESULT:'));
            if (!line) throw new Error(`scenario failed:\n${out}\n${err}`);
            expect(JSON.parse(line.slice('RESULT:'.length))).toEqual({ atBoot: false, tags: ['ok'], recovered: true });
        } finally {
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    }, 30_000);
});
