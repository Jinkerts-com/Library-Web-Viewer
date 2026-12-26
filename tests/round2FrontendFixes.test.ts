import { expect, test } from 'bun:test';
import {
    fetchMetadata, filtersStore, metaErrorStore, tagsStore, toggleTag, toggleTagExclude,
    foldersStore, tagCountsStore, tagsGroupsStore, lockedFoldersStore, unlockedFoldersStore,
} from '../src/stores/libraryStore';

test('each tag action publishes one consistent selection', () => {
    const previous = filtersStore.get();
    filtersStore.set({ ...previous, includedTags: [], excludedTags: [] });
    const changes: string[][][] = [];
    const stop = filtersStore.listen(s => changes.push([s.includedTags, s.excludedTags]));
    try {
        toggleTag('rose');
        toggleTagExclude('rose');
        toggleTag('rose');
        toggleTagExclude('rose');
        toggleTagExclude('rose');
        expect(changes).toEqual([
            [['rose'], []], [[], ['rose']], [[], []], [[], ['rose']], [[], []],
        ]);
    } finally {
        stop();
        filtersStore.set(previous);
    }
});

test('failed metadata refresh preserves cached data and retry clears the error', async () => {
    const original = globalThis.fetch;
    const restore = [tagsStore, foldersStore, tagCountsStore, tagsGroupsStore,
        lockedFoldersStore, unlockedFoldersStore, metaErrorStore].map(store => {
        const value = store.get();
        return () => store.set(value as never);
    });
    try {
        tagsStore.set(['cached']);
        globalThis.fetch = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
        await fetchMetadata();
        expect(metaErrorStore.get()).toBeTruthy();
        expect(tagsStore.get()).toEqual(['cached']);
        globalThis.fetch = (async () => Response.json({ tags: ['fresh'] })) as unknown as typeof fetch;
        await fetchMetadata();
        expect(tagsStore.get()).toEqual(['fresh']);
        expect(metaErrorStore.get()).toBeNull();
    } finally {
        globalThis.fetch = original;
        restore.forEach(reset => reset());
    }
});
