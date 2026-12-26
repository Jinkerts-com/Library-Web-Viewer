import fs from 'fs';
import path from 'path';
import { db, folderCache, libraryPath, performLibraryScan, updateTagCache } from './db';
import { createLockInitializer, lockStateFromCache, publishLockSnapshot } from './lockSnapshot';
import { parseFolderMembership, type AccessDeps, type AccessItem, type LockState } from './itemAccess';

/** Production wiring of itemAccess: live folder cache + SQLite lookup. */

export function getLockState(): LockState {
    return lockStateFromCache(folderCache);
}

export function lookupItem(id: string): AccessItem | null {
    const row = db.query("SELECT id, name, ext, folders FROM items WHERE id = ?").get(id) as
        { id: string; name: string; ext: string; folders: string | null } | null;
    if (!row) return null;
    const folders = parseFolderMembership(row.folders);
    if (!folders) return null; // unparsable membership: fail closed
    return { id: row.id, name: row.name, ext: row.ext, folders };
}

export const productionAccessDeps: AccessDeps = { getLockState, lookupItem };

/**
 * Makes one best-effort attempt to load lock metadata when it is not ready, by
 * reading only the library's root metadata.json (not by waiting for a scan).
 * Overlapping requests coalesce into one attempt; after a failure, sequential
 * requests wait out an exponential backoff (LOCK_RETRY_INTERVAL_MS doubling up
 * to LOCK_RETRY_MAX_MS) before the next one. Once lock metadata has loaded
 * (even a legitimately folderless library) no further attempt is made. Callers
 * must still check readiness afterwards: a failed attempt leaves it unready
 * and protected content denied.
 */
export const LOCK_RETRY_INTERVAL_MS = 3000;
export const LOCK_RETRY_MAX_MS = 60_000;

let failedAttempts = 0;
let nextAttemptAt = 0;

async function loadLockState() {
    try {
        const metadata = JSON.parse(await fs.promises.readFile(path.join(libraryPath, 'metadata.json'), 'utf8'));
        const result = publishLockSnapshot(folderCache, metadata);
        if (!result.ok) throw new Error(result.reason);
    } catch (error) {
        nextAttemptAt = Date.now() + Math.min(LOCK_RETRY_INTERVAL_MS * 2 ** failedAttempts++, LOCK_RETRY_MAX_MS);
        console.error("Could not load lock state from the library's metadata.json:", error);
        return;
    }
    failedAttempts = 0;
    nextAttemptAt = 0;
    updateTagCache();
    // Refresh the index in the background; clients follow it through the scan status stream
    void performLibraryScan();
}

export const ensureLockState = createLockInitializer(
    () => folderCache.lastUpdated > 0,
    loadLockState,
    () => !!libraryPath && Date.now() >= nextAttemptAt
);
