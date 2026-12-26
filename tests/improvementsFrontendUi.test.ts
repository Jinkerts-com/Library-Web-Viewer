import { afterEach, expect, test } from 'bun:test';
import { buildItemsUrl } from '../src/lib/gridRequests';
import {
    clearActiveFilters, clearFilters, filtersStore, setFolderId, setSpecialFilter,
} from '../src/stores/libraryStore';

const initialFilters = filtersStore.get();
const originalRandom = Math.random;

afterEach(() => {
    Math.random = originalRandom;
    filtersStore.set(initialFilters);
});

const seedParam = (page = 1) =>
    new URL(buildItemsUrl(filtersStore.get(), page), 'http://localhost').searchParams.get('seed');

test('switching to Random sets the view and its seed in one update', () => {
    filtersStore.set({ ...initialFilters, folderId: 'photos', search: 'rose' });
    let updates = 0;
    const unsubscribe = filtersStore.listen(() => { updates++; });
    setSpecialFilter('random');
    unsubscribe();
    expect(updates).toBe(1);
    expect(filtersStore.get()).toMatchObject({ specialFilter: 'random', folderId: null, search: '' });
    expect(filtersStore.get().randomSeed).toMatch(/^[1-9]\d*$/);
});

test('reshuffling always changes the seed, even when the generator repeats', () => {
    for (const value of [0, 0.5, 1 - Number.EPSILON]) {
        Math.random = () => value;
        setSpecialFilter('random');
        const first = filtersStore.get().randomSeed;
        setSpecialFilter('random');
        const second = filtersStore.get().randomSeed;
        expect(second).not.toBe(first);
        expect(Number(second)).toBeGreaterThan(0);
        expect(Number(second)).toBeLessThanOrEqual(2147483647);
    }
});

test('every page of a Random view sends the same seed', () => {
    setSpecialFilter('random');
    const seed = filtersStore.get().randomSeed;
    expect(seed).not.toBeNull();
    expect(seedParam(1)).toBe(seed);
    expect(seedParam(2)).toBe(seed);
});

test('the seed is only sent in Random mode', () => {
    for (const specialFilter of ['trash', 'untagged', 'uncategorized', null] as const) {
        filtersStore.set({ ...initialFilters, specialFilter, randomSeed: '42' });
        expect(seedParam()).toBeNull();
    }
    filtersStore.set({ ...initialFilters, specialFilter: 'random', randomSeed: null });
    expect(seedParam()).toBeNull();
});

test('leaving Random drops the seed', () => {
    for (const leave of [() => setFolderId('photos'), clearFilters, () => setSpecialFilter('trash')]) {
        setSpecialFilter('random');
        leave();
        expect(filtersStore.get().randomSeed).toBeNull();
    }
});

test('Clear filters keeps the current folder and resets filters in one update', () => {
    filtersStore.set({
        ...initialFilters, folderId: 'photos', search: 'rose', color: '#ff0000', sortBy: 'name',
        includedTags: ['a'], excludedTags: ['b'], includedTypes: ['png'], excludedShapes: ['square'],
    });
    let updates = 0;
    const unsubscribe = filtersStore.listen(() => { updates++; });
    clearActiveFilters();
    unsubscribe();
    expect(updates).toBe(1);
    expect(filtersStore.get()).toEqual({ ...initialFilters, folderId: 'photos', sortBy: 'name' });
});

test('Clear filters keeps a Random view and its order', () => {
    setSpecialFilter('random');
    const { randomSeed } = filtersStore.get();
    filtersStore.setKey('search', 'rose');
    clearActiveFilters();
    expect(filtersStore.get()).toMatchObject({ specialFilter: 'random', randomSeed, search: '' });
});
