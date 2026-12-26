import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { ensureSchema } from '../src/lib/schema';
import type { FolderNode, LockState } from '../src/lib/itemAccess';
import { lockedFolderIdsForRequest } from '../src/lib/itemAccess';
import { createItemsHandler } from '../src/lib/itemsHandler';
import { createUnlockHandler, type FolderLike } from '../src/lib/unlockHandlers';

const opened: Database[] = [];
afterEach(() => { while (opened.length) opened.pop()!.close(); });

function setupItems() {
    const db = new Database(":memory:");
    opened.push(db);
    ensureSchema(db);
    const state: LockState = { ready: true, folders: [], lockedFolderIds: new Set() };
    const handler = createItemsHandler({
        db,
        ensureLockState: async () => { },
        getLockState: () => state,
        subtreeFolderIds: () => null
    });
    for (let i = 0; i < 30; i++) {
        const id = `item-${String(i).padStart(2, '0')}`;
        db.query(`INSERT INTO items (id, name, ext, size, modificationTime, tags, folders)
                  VALUES (?, ?, 'png', 1, ?, '[]', '[]')`).run(id, id, 1000 + i);
    }
    const get = async (query: string) => {
        const res = await handler({ request: new Request(`http://localhost/api/items?${query}`) } as any) as Response;
        return { res, body: await res.json() as any };
    };
    return { get };
}

async function orderedIds(get: (q: string) => Promise<{ body: any }>, baseQuery: string, limit: number, pages: number) {
    const ids: string[] = [];
    for (let page = 1; page <= pages; page++) {
        const { body } = await get(`${baseQuery}&limit=${limit}&page=${page}`);
        ids.push(...body.items.map((i: any) => i.id));
    }
    return ids;
}

describe("seeded random pagination", () => {
    test("same seed yields complete, disjoint, stable pages; a different seed changes order", async () => {
        const { get } = setupItems();
        const q = "specialFilter=random&seed=alpha";
        const first = await orderedIds(get, q, 7, 5);
        expect(first).toHaveLength(30);
        expect(new Set(first).size).toBe(30);
        const again = await orderedIds(get, q, 7, 5);
        expect(again).toEqual(first);
        // no duplicates across individual pages either
        const page2 = (await get(`${q}&limit=10&page=2`)).body.items.map((i: any) => i.id);
        expect(page2.every((id: string) => first.includes(id))).toBe(true);

        const other = await orderedIds(get, "specialFilter=random&seed=beta", 7, 5);
        expect(other).toHaveLength(30);
        expect(new Set(other).size).toBe(30);
        expect(other).not.toEqual(first);
    });

    test("sortBy=random also supports deterministic seed pagination", async () => {
        const { get } = setupItems();
        const a = await orderedIds(get, "sortBy=random&seed=42", 10, 3);
        const b = await orderedIds(get, "sortBy=random&seed=42", 10, 3);
        expect(a).toHaveLength(30);
        expect(new Set(a).size).toBe(30);
        expect(a).toEqual(b);
    });

    test("seed without random sort does not disturb normal ordering", async () => {
        const { get } = setupItems();
        const withSeed = (await get("sortBy=name&sortOrder=asc&seed=anything&limit=30")).body.items.map((i: any) => i.id);
        const without = (await get("sortBy=name&sortOrder=asc&limit=30")).body.items.map((i: any) => i.id);
        expect(withSeed).toEqual(without);
    });
});

interface TestFolder extends FolderLike { children?: TestFolder[] }

describe("password-bound unlock cookies", () => {
    const folder: TestFolder = { id: 'locked', password: 'old-password', children: [] };
    const state: LockState = {
        ready: true,
        folders: [folder as FolderNode],
        lockedFolderIds: new Set(['locked'])
    };
    const findFolder = (id: string): TestFolder | null => id === folder.id ? folder : null;
    const unlock = createUnlockHandler<TestFolder>({
        guard: () => null,
        findFolder,
        subtreeIds: (f) => [f.id]
    });
    const requestWithCookie = (cookie: string) =>
        new Request("http://localhost/api/items", { headers: { cookie } });

    test("cookie stops unlocking after the folder password changes", async () => {
        const res = await unlock({
            request: new Request("http://localhost/api/unlock", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ folderId: 'locked', password: 'old-password' })
            })
        });
        expect(res.status).toBe(200);
        const cookie = res.headers.get('set-cookie')!.split(';')[0];

        const before = lockedFolderIdsForRequest(state, requestWithCookie(cookie))!;
        expect(before.has('locked')).toBe(false);

        folder.password = 'new-password';
        const after = lockedFolderIdsForRequest(state, requestWithCookie(cookie))!;
        expect(after.has('locked')).toBe(true);

        // unlocking with the new password works again
        const res2 = await unlock({
            request: new Request("http://localhost/api/unlock", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ folderId: 'locked', password: 'new-password' })
            })
        });
        expect(res2.status).toBe(200);
        const cookie2 = res2.headers.get('set-cookie')!.split(';')[0];
        expect(lockedFolderIdsForRequest(state, requestWithCookie(cookie2))!.has('locked')).toBe(false);

        // Stripping the password-bound suffix cannot bypass password verification
        const truncated = cookie2.split('.')[0];
        expect(lockedFolderIdsForRequest(state, requestWithCookie(truncated))!.has('locked')).toBe(true);
    });
});
