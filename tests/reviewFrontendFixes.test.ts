import { afterEach, expect, test } from 'bun:test';
import { readSavedPreferences } from '../src/lib/preferences';
import {
    fetchMetadata, filtersStore, markFoldersLocked, markFoldersUnlocked,
    setFolderId, setZoom, unlockedFoldersStore, zoomLevelStore,
} from '../src/stores/libraryStore';

const initialFilters = filtersStore.get();
const initialZoom = zoomLevelStore.get();
const initialUnlocked = unlockedFoldersStore.get();
const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
    filtersStore.set(initialFilters);
    zoomLevelStore.set(initialZoom);
    unlockedFoldersStore.set(initialUnlocked);
});

test('folder selection clears each special view in one notification', () => {
    for (const specialFilter of ['random', 'trash', 'uncategorized', 'untagged'] as const) {
        filtersStore.set({ ...initialFilters, search: 'rose', specialFilter });
        const updates: unknown[] = [];
        const unsubscribe = filtersStore.listen(value => updates.push(value));
        setFolderId('photos');
        unsubscribe();
        expect(updates).toEqual([{ ...initialFilters, search: 'rose', folderId: 'photos', specialFilter: null }]);
    }
});

for (const unlocking of [true, false]) {
    test('late metadata cannot undo ' + (unlocking ? 'unlock' : 'relock'), async () => {
        const staleIds = unlocking ? [] : ['photos'];
        unlockedFoldersStore.set(new Set(staleIds));
        let respond!: (response: Response) => void;
        const pending = new Promise<Response>(resolve => { respond = resolve; });
        globalThis.fetch = (() => pending) as unknown as typeof fetch;
        const loading = fetchMetadata();
        if (unlocking) markFoldersUnlocked(['photos']);
        else markFoldersLocked(['photos']);
        respond(Response.json({ unlockedFolderIds: staleIds }));
        await loading;
        expect(unlockedFoldersStore.get().has('photos')).toBe(unlocking);
    });
}

test('both saved and live zoom respect the grid limits', () => {
    for (const [input, expected] of [[0, 50], [175, 175], [999, 350]]) {
        const saved = readSavedPreferences({ getItem: key => key === 'library_zoom' ? String(input) : null });
        expect(saved.zoom).toBe(expected);
        setZoom(input);
        expect(zoomLevelStore.get()).toBe(expected);
    }
    setZoom(NaN);
    expect(zoomLevelStore.get()).toBe(350);
});
