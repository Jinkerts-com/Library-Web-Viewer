import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
    createSavedView,
    loadSavedViews,
    persistSavedViews,
    SAVED_VIEWS_STORAGE_KEY,
    type SavedView,
} from '../src/lib/savedViews';

class MemoryStorage {
    private map = new Map<string, string>();
    throwOnGet = false;
    throwOnSet = false;

    getItem(key: string): string | null {
        if (this.throwOnGet) throw new Error('blocked');
        return this.map.has(key) ? this.map.get(key)! : null;
    }
    setItem(key: string, value: string): void {
        if (this.throwOnSet) throw new Error('quota exceeded');
        this.map.set(key, String(value));
    }
    removeItem(key: string): void {
        this.map.delete(key);
    }
    clear(): void {
        this.map.clear();
    }
    key(index: number): string | null {
        return Array.from(this.map.keys())[index] ?? null;
    }
    get length(): number {
        return this.map.size;
    }
}

const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function installStorage(storage: unknown): void {
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get: () => storage,
    });
}

function restoreStorage(): void {
    if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
    } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
    }
}

describe('savedViews', () => {
    let storage: MemoryStorage;

    beforeEach(() => {
        storage = new MemoryStorage();
        installStorage(storage);
    });

    afterEach(() => {
        restoreStorage();
    });

    test('storage key constant is stable', () => {
        expect(SAVED_VIEWS_STORAGE_KEY).toBe('library_saved_views');
    });

    test('createSavedView trims names and falls back when blank', () => {
        const named = createSavedView('  Favorites  ', { search: 'cat' });
        expect(named.name).toBe('Favorites');
        expect(named.filters).toEqual({ search: 'cat' });
        expect(typeof named.id).toBe('string');
        expect(named.id.length).toBeGreaterThan(0);
        expect(Number.isFinite(named.createdAt)).toBe(true);

        const blank = createSavedView('   ', {});
        expect(blank.name).toBe('Saved View');

        const empty = createSavedView('', {});
        expect(empty.name).toBe('Saved View');
    });

    test('createSavedView generates unique IDs', () => {
        const ids = new Set<string>();
        for (let i = 0; i < 100; i++) {
            const view = createSavedView(`View ${i}`, {});
            ids.add(view.id);
        }
        expect(ids.size).toBe(100);
    });

    test('load returns [] when nothing stored', () => {
        expect(loadSavedViews()).toEqual([]);
    });

    test('persist/load round-trip preserves views', () => {
        const views: SavedView[] = [
            createSavedView('Recent', { star: '3+', sortBy: 'name' }),
            createSavedView('Videos', { types: ['mp4'], excludedTypes: ['jpg'] }),
        ];
        persistSavedViews(views);
        expect(loadSavedViews()).toEqual(views);
    });

    test('corrupt JSON yields []', () => {
        storage.setItem(SAVED_VIEWS_STORAGE_KEY, '{not valid json');
        expect(loadSavedViews()).toEqual([]);
    });

    test('non-array JSON yields []', () => {
        storage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify({ id: 'x' }));
        expect(loadSavedViews()).toEqual([]);
    });

    test('malformed entries are filtered out', () => {
        storage.setItem(
            SAVED_VIEWS_STORAGE_KEY,
            JSON.stringify([
                { id: 'ok', name: 'Ok', filters: {}, createdAt: 123 },
                { id: 42, name: 'Bad id', filters: {}, createdAt: 123 },
                { id: 'no-name', filters: {}, createdAt: 123 },
                { id: 'no-filters', name: 'X', createdAt: 123 },
                { id: 'array-filters', name: 'X', filters: [], createdAt: 123 },
                { id: 'null-filters', name: 'X', filters: null, createdAt: 123 },
                { id: 'bad-date', name: 'X', filters: {}, createdAt: 'now' },
                { id: 'nan-date', name: 'X', filters: {}, createdAt: NaN },
                null,
                'string-entry',
                ['array-entry'],
            ])
        );
        expect(loadSavedViews()).toEqual([
            { id: 'ok', name: 'Ok', filters: {}, createdAt: 123 },
        ]);
    });

    test('load caps at 50 views', () => {
        const many: SavedView[] = Array.from({ length: 75 }, (_, i) => ({
            id: `id-${i}`,
            name: `View ${i}`,
            filters: { index: i },
            createdAt: i,
        }));
        storage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify(many));
        const loaded = loadSavedViews();
        expect(loaded).toHaveLength(50);
        expect(loaded[0].id).toBe('id-0');
        expect(loaded[49].id).toBe('id-49');
    });

    test('blocked localStorage getter yields [] and persist is a no-op', () => {
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            get: () => {
                throw new Error('SecurityError');
            },
        });
        expect(loadSavedViews()).toEqual([]);
        expect(() => persistSavedViews([createSavedView('X', {})])).not.toThrow();
    });

    test('throwing getItem yields []', () => {
        storage.throwOnGet = true;
        expect(loadSavedViews()).toEqual([]);
    });

    test('throws on setItem are swallowed', () => {
        storage.throwOnSet = true;
        expect(() => persistSavedViews([createSavedView('X', {})])).not.toThrow();
        storage.throwOnSet = false;
        expect(loadSavedViews()).toEqual([]);
    });

    test('missing localStorage yields [] and persist is a no-op', () => {
        delete (globalThis as { localStorage?: unknown }).localStorage;
        expect(loadSavedViews()).toEqual([]);
        expect(() => persistSavedViews([createSavedView('X', {})])).not.toThrow();
    });
});
