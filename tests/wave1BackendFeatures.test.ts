import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { ensureSchema } from '../src/lib/schema';
import type { FolderNode, LockState } from '../src/lib/itemAccess';
import { createItemsHandler } from '../src/lib/itemsHandler';
import { createStatsHandler } from '../src/lib/statsHandler';
import { unlockCookie } from '../src/lib/unlock';

const folderTree: FolderNode[] = [
    { id: "open", children: [] },
    { id: "secret", password: "pw", children: [{ id: "secretChild", children: [] }] }
];

const opened: Database[] = [];
afterEach(() => { while (opened.length) opened.pop()!.close(); });

function setup(opts: { locked?: string[]; ready?: boolean } = {}) {
    const db = new Database(":memory:");
    opened.push(db);
    ensureSchema(db);
    const state: LockState = { ready: opts.ready ?? true, folders: folderTree, lockedFolderIds: new Set(opts.locked ?? []) };
    const deps = { db, ensureLockState: async () => { }, getLockState: () => state, log: { error: () => { } } };
    const items = createItemsHandler({ ...deps, subtreeFolderIds: () => null });
    const stats = createStatsHandler(deps);
    const insert = (id: string, c: Record<string, unknown> = {}) => {
        const row: Record<string, unknown> = {
            id, name: id, ext: "png", size: 1, modificationTime: 1000, btime: 1000, width: 10, height: 10,
            tags: "[]", folders: "[]", description: "", palettes: "[]", star: 0, isDeleted: 0, last_scanned: 1, ...c
        };
        const keys = Object.keys(row);
        db.query(`INSERT INTO items (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map(k => row[k] as any));
    };
    const call = async (handler: typeof items, path: string, cookieIds: string[] = []) => {
        const cookie = cookieIds.map(i => unlockCookie(i, { password: "pw" }).split(';')[0]).join('; ');
        const res = await handler({ request: new Request(`http://localhost${path}`, cookie ? { headers: { cookie } } : {}) } as any) as Response;
        return { res, body: await res.json() as any };
    };
    return {
        insert,
        items: (query: string) => call(items, `/api/items?${query}`),
        stats: (cookieIds?: string[]) => call(stats, "/api/stats", cookieIds)
    };
}

describe("/api/items star filter", () => {
    function rated() {
        const t = setup();
        t.insert("none", { star: null });
        t.insert("zero", { star: 0 });
        t.insert("three", { star: 3 });
        t.insert("four", { star: 4 });
        t.insert("five", { star: 5 });
        return t;
    }
    const ids = (body: any) => body.items.map((i: any) => i.id).sort();

    test("unrated, exact and minimum ratings", async () => {
        const t = rated();
        expect(ids((await t.items("star=unrated")).body)).toEqual(["none", "zero"]);
        expect(ids((await t.items("star=4")).body)).toEqual(["four"]);
        const min = (await t.items("star=4%2B")).body;
        expect(ids(min)).toEqual(["five", "four"]);
        expect(min.totalItems).toBe(2);
        expect(min.typeCounts).toEqual({ png: 2 });
        // A literal "+" decodes to a space
        expect(ids((await t.items("star=4+")).body)).toEqual(["five", "four"]);
        expect((await t.items("")).body.totalItems).toBe(5);
    });

    test("invalid values are rejected", async () => {
        const t = rated();
        for (const bad of ["99", "0", "6", "0%2B", "4%2B%2B", "abc", ""]) {
            expect((await t.items(`star=${bad}`)).res.status).toBe(400);
        }
    });
});

describe("/api/stats", () => {
    function library(opts: Parameters<typeof setup>[0] = {}) {
        const t = setup(opts);
        t.insert("a", { size: 10, ext: "PNG", tags: '["x","y"]', folders: '["open"]', star: 4 });
        t.insert("b", { size: 20, tags: '["x"]', star: null });
        t.insert("hidden", { size: 100, ext: "jpg", tags: '["secretTag"]', folders: '["secretChild","secret"]', star: 5 });
        t.insert("corrupt", { size: 1000, ext: "gif", folders: "not json", star: 1 });
        t.insert("trashed", { size: 5000, tags: '["x"]', isDeleted: 1, star: 2 });
        return t;
    }

    test("locked, unparsable and deleted items are excluded from every count", async () => {
        const { res, body } = await library({ locked: ["secret", "secretChild"] }).stats();
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(res.headers.get("vary")).toBe("Cookie");
        expect(body).toEqual({
            totalItems: 2,
            totalBytes: 30,
            topExtensions: [{ ext: "png", count: 2 }],
            topTags: [{ tag: "x", count: 2 }, { tag: "y", count: 1 }],
            ratedCounts: { "0": 1, "1": 0, "2": 0, "3": 0, "4": 1, "5": 0 }
        });
    });

    test("an unlock cookie restores that folder's items", async () => {
        const { body } = await library({ locked: ["secret", "secretChild"] }).stats(["secret"]);
        // With no lock left, the corrupt-membership row is visible again (same rule as /api/items)
        expect(body.totalItems).toBe(4);
        expect(body.totalBytes).toBe(1130);
        expect(body.ratedCounts["5"]).toBe(1);
        expect(body.topTags).toContainEqual({ tag: "secretTag", count: 1 });
    });

    test("fails closed until lock state is ready", async () => {
        const { res, body } = await library({ ready: false }).stats();
        expect(res.status).toBe(503);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(body).toEqual({ error: "Library is not ready" });
    });

    test("top lists are capped and the empty library is all zeros", async () => {
        const empty = (await setup().stats()).body;
        expect(empty.totalItems).toBe(0);
        expect(empty.totalBytes).toBe(0);
        const t = setup();
        for (let i = 0; i < 20; i++) t.insert(`i${i}`, { ext: `e${i}`, tags: JSON.stringify([`t${i}`]) });
        const { body } = await t.stats();
        expect(body.topExtensions).toHaveLength(10);
        expect(body.topTags).toHaveLength(15);
    });
});
