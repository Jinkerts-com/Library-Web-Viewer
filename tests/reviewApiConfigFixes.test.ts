import { afterEach, describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "events";
import { Database } from "bun:sqlite";
import { ensureSchema } from "../src/lib/schema";
import type { LockState } from "../src/lib/itemAccess";
import { createItemsHandler, GENERIC_ERROR_MESSAGE } from "../src/lib/itemsHandler";
import { previewUrl, thumbnailUrl } from "../src/lib/mediaUrls";
import { getPlaceholderResponse } from "../src/lib/placeholder";

const opened: Database[] = [];
afterEach(() => { while (opened.length) opened.pop()!.close(); });

const state: LockState = { ready: true, folders: [], lockedFolderIds: new Set() };

function setup(opts: { db?: { query(sql: string): { get(...p: any[]): unknown; all(...p: any[]): unknown[] } } } = {}) {
    const db = new Database(":memory:");
    opened.push(db);
    ensureSchema(db);
    const handler = createItemsHandler({
        db: opts.db ?? db,
        ensureLockState: async () => { },
        getLockState: () => state,
        subtreeFolderIds: () => null,
        log: { error() { } }
    });
    const insert = (id: string, c: Record<string, unknown> = {}) => {
        const row: Record<string, unknown> = {
            id, name: id, ext: "png", size: 1, modificationTime: 1000, btime: 1000, width: 10, height: 10,
            tags: "[]", folders: "[]", description: "", palettes: "[]", star: 0, duration: null, isDeleted: 0, last_scanned: 1, ...c
        };
        const keys = Object.keys(row);
        db.query(`INSERT INTO items (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map(k => row[k] as any));
    };
    const get = async (query = "") => {
        const res = await handler({ request: new Request(`http://localhost/api/items?${query}`) } as any) as Response;
        return { res, body: await res.json() as any };
    };
    return { db, insert, get };
}

describe("/api/items sortBy prototype keys", () => {
    test("prototype keys fall back to default sort instead of erroring", async () => {
        const t = setup();
        t.insert("old", { modificationTime: 1 });
        t.insert("mid", { modificationTime: 2 });
        t.insert("new", { modificationTime: 3 });

        const baseline = await t.get("sortBy=modificationTime&sortOrder=desc");
        expect(baseline.res.status).toBe(200);
        expect(baseline.body.items.map((i: any) => i.id)).toEqual(["new", "mid", "old"]);

        for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
            const { res, body } = await t.get(`sortBy=${encodeURIComponent(key)}&sortOrder=desc`);
            expect(res.status).toBe(200);
            expect(body.items.map((i: any) => i.id)).toEqual(["new", "mid", "old"]);
        }
    });
});

describe("/api/items search wildcard escaping", () => {
    test("literal %, _ and backslash are matched as characters, not wildcards", async () => {
        const t = setup();
        t.insert("percent", { name: "100% done" });
        t.insert("nopercent", { name: "100X done" });
        t.insert("underscore", { name: "a_b" });
        t.insert("nounderscore", { name: "axb" });
        t.insert("slash", { name: "a\\b" });
        t.insert("noslash", { name: "ab" });

        const ids = async (search: string) =>
            (await t.get(`search=${encodeURIComponent(search)}`)).body.items.map((i: any) => i.id).sort();

        expect(await ids("%")).toEqual(["percent"]);
        expect(await ids("_")).toEqual(["underscore"]);
        expect(await ids("\\")).toEqual(["slash"]);
        expect(await ids("100%")).toEqual(["percent"]);
        expect(await ids("a_b")).toEqual(["underscore"]);
    });
});

describe("/api/items cache headers", () => {
    const expectPrivateNoStore = (res: Response) => {
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(res.headers.get("vary")).toBe("Cookie");
    };

    test("success responses are private, no-store and vary on Cookie", async () => {
        const t = setup();
        t.insert("a");
        const { res } = await t.get();
        expect(res.status).toBe(200);
        expectPrivateNoStore(res);
    });

    test("error responses keep the same cache headers", async () => {
        const t = setup({ db: { query() { throw new Error("boom"); } } });
        const { res, body } = await t.get();
        expect(res.status).toBe(500);
        expect(body).toEqual({ error: GENERIC_ERROR_MESSAGE });
        expectPrivateNoStore(res);
    });

    test("503 not-ready response keeps the same cache headers", async () => {
        const db = new Database(":memory:");
        opened.push(db);
        ensureSchema(db);
        const handler = createItemsHandler({
            db, ensureLockState: async () => { },
            getLockState: () => ({ ready: false, folders: [], lockedFolderIds: new Set() }),
            subtreeFolderIds: () => null
        });
        const res = await handler({ request: new Request("http://localhost/api/items") } as any) as Response;
        expect(res.status).toBe(503);
        expectPrivateNoStore(res);
    });
});

describe("/api/status cache headers", () => {
    test("status response is no-store", async () => {
        mock.module("../src/lib/db", () => ({
            scanEmitter: new EventEmitter(),
            getScanStatus: () => ({ isScanning: false, scannedCount: 0, status: "idle" }),
            db: { query: () => ({ get: () => ({ c: 0 }) }) }
        }));
        const { GET } = await import("../src/pages/api/status");
        const res = await GET();
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
    });
});

describe("media URL id encoding", () => {
    test("thumbnailUrl and previewUrl percent-encode item ids", () => {
        const id = "folder/item 1?x=2#y%z";
        const encoded = encodeURIComponent(id);
        expect(thumbnailUrl(id)).toBe(`/api/thumbnail/${encoded}?v=2`);
        expect(previewUrl(id)).toBe(`/api/preview/${encoded}?v=2`);
        expect(thumbnailUrl(id)).not.toContain("/item");
        expect(previewUrl(id)).not.toContain("?x=2#");
    });

    test("plain ids are unchanged", () => {
        expect(thumbnailUrl("ID1")).toBe("/api/thumbnail/ID1?v=2");
        expect(previewUrl("ID1")).toBe("/api/preview/ID1?v=2");
    });
});

describe("placeholder SVG headers", () => {
    test("sets nosniff and strict sandbox CSP", () => {
        const res = getPlaceholderResponse();
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe("image/svg+xml");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    });
});
