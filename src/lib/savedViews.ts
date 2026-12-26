/** Persistence helpers for saved smart views (client-side, storage failures are safe). */

export interface SavedView {
    id: string;
    name: string;
    filters: Record<string, unknown>;
    createdAt: number;
}

export const SAVED_VIEWS_STORAGE_KEY = 'library_saved_views';
export const MAX_SAVED_VIEWS = 50;

function getStorage(): Storage | null {
    try {
        const storage = (globalThis as { localStorage?: Storage }).localStorage;
        return storage ?? null;
    } catch {
        return null; // storage blocked by security policy
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidSavedView(value: unknown): value is SavedView {
    if (!isPlainObject(value)) return false;
    return (
        typeof value.id === 'string' &&
        value.id.trim().length > 0 &&
        typeof value.name === 'string' &&
        isPlainObject(value.filters) &&
        typeof value.createdAt === 'number' &&
        Number.isFinite(value.createdAt)
    );
}

/** Reads saved views defensively: blocked/corrupt/malformed storage yields an empty list. */
export function loadSavedViews(): SavedView[] {
    const storage = getStorage();
    if (!storage) return [];

    let raw: string | null;
    try {
        raw = storage.getItem(SAVED_VIEWS_STORAGE_KEY);
    } catch {
        return [];
    }
    if (!raw) return [];

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return []; // corrupt JSON
    }
    if (!Array.isArray(parsed)) return [];

    const views: SavedView[] = [];
    for (const entry of parsed) {
        if (isValidSavedView(entry)) {
            views.push(entry);
            if (views.length >= MAX_SAVED_VIEWS) break;
        }
    }
    return views;
}

/** Writes saved views, swallowing quota/security errors. */
export function persistSavedViews(views: SavedView[]): void {
    const storage = getStorage();
    if (!storage) return;
    try {
        const capped = Array.isArray(views) ? views.slice(0, MAX_SAVED_VIEWS) : [];
        storage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify(capped));
    } catch {
        // quota exceeded or storage blocked: keep in-memory only
    }
}

let idCounter = 0;

function generateId(): string {
    const cryptoObj = (globalThis as { crypto?: Crypto }).crypto;
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
        return `view-${cryptoObj.randomUUID()}`;
    }
    idCounter += 1;
    return `view-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createSavedView(name: string, filters: Record<string, unknown>): SavedView {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    return {
        id: generateId(),
        name: trimmed || 'Saved View',
        filters: { ...filters },
        createdAt: Date.now(),
    };
}
