import type { Database, Statement } from "bun:sqlite";
import fs from 'fs';
import path from 'path';

/**
 * Library indexing logic, isolated from production wiring.
 *
 * This module must stay free of import-time side effects: it does not open a
 * database, read the environment, touch the cache directories or start a
 * watcher. Everything it needs is injected via IndexerDeps (see db.ts for the
 * production composition and tests/ for fixture-based usage).
 */

export interface Item {
    id: string;
    name: string;
    ext: string;
    size: number;
    modificationTime: number;
    btime?: number;
    width?: number;
    height?: number;
    tags?: string[];
    folders?: string[];
    annotation?: string;
    palettes?: any[];
    star?: number;
    duration?: number;
    isDeleted?: boolean;
    [key: string]: any;
}

/** Filesystem operations the indexer uses; override individual ones to inject failures. */
export interface ScanFs {
    readFile(filePath: string): Promise<string>;
    readdir(dirPath: string): Promise<string[]>;
    stat(filePath: string): Promise<{ mtimeMs: number; size: number }>;
    exists(filePath: string): boolean;
}

export interface Logger {
    info(...args: any[]): void;
    error(...args: any[]): void;
    verbose(...args: any[]): void;
}

export interface ScanProgress {
    scannedCount: number;
    total: number;
}

export interface IndexerDeps {
    db: Database;
    libraryPath: string;
    /** Drops generated thumbnails/previews for an item. */
    invalidateCache: (id: string) => void;
    onProgress?: (progress: ScanProgress) => void;
    /** Receives the parsed library-level metadata.json (folders, tag groups). Return false when it was rejected. */
    onLibraryMetadata?: (metadata: any) => boolean | void;
    /** Called after the index changed (end of a scan, after a watcher mutation). */
    onIndexChanged?: (source: 'scan' | 'watcher') => void;
    /** Fail a scan when the library-level metadata.json is missing (set in production). */
    requireLibraryMetadata?: boolean;
    fs?: Partial<ScanFs>;
    logger?: Logger;
    now?: () => number;
    batchSize?: number;
}

export type ScanStatus = 'complete' | 'partial' | 'failed' | 'busy';

/** Machine-readable failure category; `error` keeps the raw (server-side only) detail. */
export type ScanErrorCode = 'images_unavailable' | 'library_metadata_invalid' | 'internal';

export interface ScanResult {
    status: ScanStatus;
    /** Total top-level `.info` directories found (0 when the inventory failed). */
    total: number;
    /** Items re-read and upserted plus unchanged items confirmed. */
    scanned: number;
    upserts: number;
    skipped: number;
    /** Present `.info` directories whose metadata could not be read/parsed. Their rows are preserved. */
    failures: { id: string; error: string }[];
    /** Rows actually deleted because their `.info` directory is gone. */
    removed: number;
    /** Raw failure detail; may contain filesystem paths, so it must not be sent to clients. */
    error?: string;
    errorCode?: ScanErrorCode;
}

const defaultFs: ScanFs = {
    readFile: (p) => fs.promises.readFile(p, "utf8"),
    readdir: (p) => fs.promises.readdir(p),
    stat: (p) => fs.promises.stat(p),
    exists: (p) => fs.existsSync(p),
};

const silentLogger: Logger = { info() { }, error() { }, verbose() { } };

/**
 * Reporting must never change control flow: a logger that throws would otherwise
 * escape from places such as the scan-release path and leave `scanning` stuck.
 * The indexer therefore only ever talks to a logger wrapped by this function.
 */
export function nonThrowingLogger<L extends Partial<Logger>>(logger: L): L {
    const guarded: Partial<Logger> = {};
    for (const level of ['info', 'error', 'verbose'] as const) {
        if (typeof logger[level] !== 'function') continue;
        guarded[level] = (...args: any[]) => {
            try {
                logger[level]!(...args);
            } catch {
                // swallow: logging is best-effort
            }
        };
    }
    return guarded as L;
}

/** Item metadata is untrusted: anything that is not a primitive text value becomes "". */
function toText(value: unknown): string {
    if (typeof value === 'string') return value;
    return typeof value === 'number' || typeof value === 'boolean' ? String(value) : "";
}

/** Finite number (numeric strings included), else null. */
function toNumber(value: unknown): number | null {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function toArrayJson(value: unknown): string {
    return JSON.stringify(Array.isArray(value) ? value : []);
}

const INFO_SUFFIX = ".info";

/** Most item metadata files a scan stats/reads at once. */
export const SCAN_READ_CONCURRENCY = 32;

type FileStamp = { mtimeMs: number; size: number };

/** `Promise.all(items.map(fn))` with at most `limit` calls in flight; results keep input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next++;
            results[index] = await fn(items[index]);
        }
    }));
    return results;
}

/** Removes the trailing `.info` only (never an earlier occurrence). Null if the name has no such suffix. */
export function itemIdFromDirName(dirName: string): string | null {
    return dirName.endsWith(INFO_SUFFIX) ? dirName.slice(0, -INFO_SUFFIX.length) : null;
}

const UPSERT_SQL = `INSERT INTO items (id, name, ext, size, modificationTime, btime, width, height, tags, folders, description, palettes, star, duration, isDeleted, last_scanned, meta_mtime, meta_size)
VALUES ($id, $name, $ext, $size, $modificationTime, $btime, $width, $height, $tags, $folders, $description, $palettes, $star, $duration, $isDeleted, $last_scanned, $meta_mtime, $meta_size)
ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    ext = excluded.ext,
    size = excluded.size,
    modificationTime = excluded.modificationTime,
    btime = excluded.btime,
    width = excluded.width,
    height = excluded.height,
    tags = excluded.tags,
    folders = excluded.folders,
    description = excluded.description,
    palettes = excluded.palettes,
    star = excluded.star,
    duration = excluded.duration,
    isDeleted = excluded.isDeleted,
    last_scanned = excluded.last_scanned,
    meta_mtime = excluded.meta_mtime,
    meta_size = excluded.meta_size`;

type PendingMutation = 'upsert' | 'remove';

/** A watcher event deferred by a running scan, plus everyone awaiting its eventual outcome. */
interface QueuedMutation {
    kind: PendingMutation;
    waiters: Array<(outcome: MutationOutcome) => void>;
}

/**
 * Result of a watcher-originated mutation. `unreadable` means the file could not
 * be read/parsed right now (typically a write in progress): the indexed row is
 * untouched and flagged for the next scan, and the caller may retry soon.
 * While a scan owns the indexer the event is queued and the returned promise stays
 * pending until the replay after the scan, then resolves with the REAL outcome, so
 * callers retry replay failures exactly like direct ones.
 */
export type MutationOutcome = 'applied' | 'unreadable' | 'failed';

/** Result of re-reading the library-level metadata.json (resolved after the replay if a scan was running). */
export type LibraryRefreshOutcome = 'applied' | 'missing' | 'unreadable' | 'rejected';

export class LibraryIndexer {
    private readonly fsOps: ScanFs;
    private readonly log: Logger;
    private readonly now: () => number;
    private readonly batchSize: number;
    private scanning = false;
    private scanned = 0;
    /** Watcher events that arrived during a scan, replayed (last event per id wins) once it finishes. */
    private pending = new Map<string, QueuedMutation>();
    /** Serializes watcher-originated mutations so they never overlap each other or a scan. */
    private chain: Promise<void> = Promise.resolve();
    /** Library metadata changed during a scan: re-read it once the scan finishes. */
    private rootPending = false;
    /** Callers awaiting the outcome of the deferred library metadata reload. */
    private rootWaiters: Array<(outcome: LibraryRefreshOutcome) => void> = [];

    constructor(private readonly deps: IndexerDeps) {
        this.fsOps = { ...defaultFs, ...deps.fs };
        this.log = nonThrowingLogger(deps.logger ?? silentLogger);
        this.now = deps.now ?? Date.now;
        this.batchSize = deps.batchSize ?? 1000;
    }

    get isScanning() {
        return this.scanning;
    }

    get scannedCount() {
        return this.scanned;
    }

    private get imagesDir() {
        return path.join(this.deps.libraryPath, "images");
    }

    private metadataPathFor(id: string) {
        return path.join(this.imagesDir, id + INFO_SUFFIX, "metadata.json");
    }

    private statements = new Map<string, Statement>();

    private stmt(sql: string): Statement {
        let s = this.statements.get(sql);
        if (!s) {
            s = this.deps.db.prepare(sql);
            this.statements.set(sql, s);
        }
        return s;
    }

    /** Finalizes cached prepared statements so the database file can be closed/removed (tests, shutdown). */
    dispose() {
        for (const s of this.statements.values()) s.finalize();
        this.statements.clear();
    }

    /** Explicit BEGIN/COMMIT (bun's db.transaction keeps the database file locked on Windows after close). */
    private inTransaction(fn: () => void) {
        const { db } = this.deps;
        db.run("BEGIN");
        try {
            fn();
            db.run("COMMIT");
        } catch (error) {
            try {
                db.run("ROLLBACK");
            } catch (rollbackError) {
                // Keep both diagnostics; the original failure stays the primary message
                const original = error instanceof Error ? error.message : String(error);
                const rollback = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                throw new Error(`${original} (rollback also failed: ${rollback})`, { cause: error });
            }
            throw error;
        }
    }

    private upsertItem(item: Item, lastScanned: number, stamp: FileStamp | null) {
        const modificationTime = toNumber(item.modificationTime);
        const isDeleted: unknown = item.isDeleted;
        this.stmt(UPSERT_SQL).run({
            $id: item.id,
            $name: toText(item.name),
            $ext: toText(item.ext),
            $size: toNumber(item.size),
            $modificationTime: modificationTime,
            $btime: toNumber(item.btime) || modificationTime || 0,
            $width: toNumber(item.width) ?? 0,
            $height: toNumber(item.height) ?? 0,
            $tags: toArrayJson(item.tags),
            // Membership drives folder locks: a malformed value is stored as-is so readers
            // deny it, never rewritten to "folderless".
            $folders: JSON.stringify(item.folders ?? []),
            $description: toText(item.annotation),
            $palettes: toArrayJson(item.palettes),
            $star: toNumber(item.star) ?? 0,
            $duration: toNumber(item.duration) ?? 0,
            $isDeleted: isDeleted && isDeleted !== 'false' && isDeleted !== '0' ? 1 : 0,
            $last_scanned: lastScanned,
            $meta_mtime: stamp?.mtimeMs ?? null,
            $meta_size: stamp?.size ?? null
        });
    }

    /** Forces the next scan to re-read `id` regardless of the file's mtime, without touching content. */
    private markForRetry(id: string) {
        this.stmt("UPDATE items SET last_scanned = 0 WHERE id = ?").run(id);
    }

    /**
     * Cache invalidation deliberately runs inside the surrounding transaction,
     * before the row changes. It cannot be rolled back, so a failed batch may
     * leave rows untouched but derived caches dropped; that is the safe direction
     * (caches are regenerated on demand, whereas invalidating after commit could
     * leave stale caches if the process dies between commit and invalidation).
     */
    private deleteItem(id: string): number {
        this.deps.invalidateCache(id);
        // `changes` also counts rows written by the derived-index triggers (see schema.ts)
        return this.stmt("DELETE FROM items WHERE id = ?").run(id).changes ? 1 : 0;
    }

    async scan(): Promise<ScanResult> {
        const result: ScanResult = {
            status: 'failed', total: 0, scanned: 0, upserts: 0, skipped: 0, failures: [], removed: 0
        };

        if (this.scanning) {
            this.log.verbose("Skipping scan; one is already running.");
            return { ...result, status: 'busy' };
        }
        this.scanning = true;
        this.scanned = 0;

        try {
            // Let in-flight watcher mutations land before we snapshot anything
            await this.chain;

            await this.runScan(result);
        } catch (error) {
            this.log.error("Scan error:", error);
            result.status = 'failed';
            result.error = error instanceof Error ? error.message : String(error);
            result.errorCode ??= 'internal';
        } finally {
            // Events that arrived while scanning are applied now, against fresh file
            // contents; scan ownership is released inside the same routine.
            await this.drainAndRelease();
        }

        try {
            this.deps.onIndexChanged?.('scan');
        } catch (error) {
            this.log.error("Index change hook failed:", error);
        }
        return result;
    }

    private async runScan(result: ScanResult) {
        const { libraryPath } = this.deps;
        this.log.info("Starting background library scan... (Bun Optimized)");

        const mainMetadataPath = path.join(libraryPath, "metadata.json");
        if (this.fsOps.exists(mainMetadataPath)) {
            let mainMetadata: any;
            try {
                mainMetadata = JSON.parse(await this.fsOps.readFile(mainMetadataPath));
                if (mainMetadata === null || typeof mainMetadata !== "object" || Array.isArray(mainMetadata)) {
                    throw new Error("Library metadata.json is not a JSON object");
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.log.error(`[SCAN] Library metadata.json is unreadable or malformed; leaving the index untouched. ${message}`);
                result.status = 'failed';
                result.error = message;
                result.errorCode = 'library_metadata_invalid';
                return;
            }
            // A rejected document means a misconfigured library: stop before any inventory work
            if (this.deps.onLibraryMetadata?.(mainMetadata) === false) {
                result.status = 'failed';
                result.error = "Library metadata.json was rejected";
                result.errorCode = 'library_metadata_invalid';
                return;
            }
        } else if (this.deps.requireLibraryMetadata && this.fsOps.exists(this.imagesDir)) {
            // (A missing images directory is reported by the inventory step below instead)
            this.log.error("[SCAN] Library metadata.json not found; leaving the index untouched.");
            result.status = 'failed';
            result.error = "Library metadata.json not found";
            result.errorCode = 'library_metadata_invalid';
            return;
        }

        // 1. Inventory. Everything destructive depends on this succeeding.
        let infoFolderNames: string[];
        try {
            if (!this.fsOps.exists(this.imagesDir)) {
                throw new Error(`Images directory not found: ${this.imagesDir}`);
            }
            const allNames = await this.fsOps.readdir(this.imagesDir);
            // readdir order is filesystem-defined (ext4 is hash-ordered); sort so batches are deterministic
            infoFolderNames = allNames.filter((name) => name.endsWith(INFO_SUFFIX)).sort();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.log.error(`[SCAN] Could not enumerate ${this.imagesDir}; leaving the index untouched (no cleanup). ${message}`);
            result.status = 'failed';
            result.error = message;
            result.errorCode = 'images_unavailable';
            return;
        }

        // Presence is established here, independent of whether metadata parses later
        const presentIds = new Set<string>();
        for (const name of infoFolderNames) presentIds.add(itemIdFromDirName(name)!);
        result.total = infoFolderNames.length;
        this.log.info(`[SCAN] Found ${infoFolderNames.length} item folders.`);

        type IndexedRow = { id: string; last_scanned: number; meta_mtime: number | null; meta_size: number | null };
        const rows = this.stmt("SELECT id, last_scanned, meta_mtime, meta_size FROM items").all() as IndexedRow[];
        const existingItemMap = new Map(rows.map(r => [r.id, r]));

        const now = this.now();
        const queryTouch = this.stmt(`UPDATE items SET last_scanned = $now WHERE id = $id`);

        for (let i = 0; i < infoFolderNames.length; i += this.batchSize) {
            const batchFolders = infoFolderNames.slice(i, i + this.batchSize);

            const results = await mapLimit(batchFolders, SCAN_READ_CONCURRENCY, async (folderName) => {
                const id = itemIdFromDirName(folderName)!;
                const metaPath = path.join(this.imagesDir, folderName, "metadata.json");

                try {
                    const stats = await this.fsOps.stat(metaPath);
                    const row = existingItemMap.get(id);

                    // last_scanned = 0 flags a forced re-read (failed read, schema change).
                    // Any difference counts: synced edits can carry an older mtime.
                    if (row?.last_scanned && row.meta_mtime === stats.mtimeMs && row.meta_size === stats.size) {
                        return { type: 'skipped' as const, id };
                    }

                    const item = JSON.parse(await this.fsOps.readFile(metaPath)) as Item;
                    item.id = id;
                    // Rows indexed before the stamp columns existed are re-read once; keep their
                    // generated media unless the mtime says the file changed, to avoid a mass rebuild.
                    const keepCache = !!row?.last_scanned && row.meta_mtime === null && stats.mtimeMs < row.last_scanned;
                    return { type: 'upsert' as const, id, item, stamp: stats, keepCache };
                } catch (e) {
                    this.log.verbose("Failed to read/stat metadata for", id, e);
                    return { type: 'failed' as const, id, error: e instanceof Error ? e.message : String(e) };
                }
            });

            const upserts: { item: Item; stamp: FileStamp; keepCache: boolean }[] = [];
            const touches: string[] = [];
            for (const r of results) {
                if (r.type === 'upsert') upserts.push(r);
                else if (r.type === 'skipped') touches.push(r.id);
                else result.failures.push({ id: r.id, error: r.error });
            }

            // Failed ids keep their indexed content but get last_scanned = 0, so the
            // next scan re-reads them even if the file's mtime is older than the old marker.
            const failedIds = results.flatMap(r => r.type === 'failed' ? [r.id] : []);
            const upsertFailures: ScanResult['failures'] = [];
            this.inTransaction(() => {
                for (const { item, stamp, keepCache } of upserts) {
                    if (!keepCache) this.deps.invalidateCache(item.id);
                    try {
                        this.upsertItem(item, now, stamp);
                    } catch (e) {
                        // Some errors (disk full, I/O) abort the whole transaction: fail the batch then
                        if (!this.deps.db.inTransaction) throw e;
                        this.log.verbose("Failed to index", item.id, e);
                        upsertFailures.push({ id: item.id, error: e instanceof Error ? e.message : String(e) });
                        this.markForRetry(item.id);
                    }
                }
                for (const id of touches) {
                    queryTouch.run({ $now: now, $id: id });
                }
                for (const id of failedIds) this.markForRetry(id);
            });

            const upserted = upserts.length - upsertFailures.length;
            result.failures.push(...upsertFailures);
            result.upserts += upserted;
            result.skipped += touches.length;
            this.scanned += upserted + touches.length;
            result.scanned = this.scanned;

            if (i % (this.batchSize * 5) === 0 || (i + this.batchSize >= infoFolderNames.length)) {
                this.log.info(`[SCAN] Processed ${this.scanned}/${infoFolderNames.length} (Upsert: ${result.upserts}, Skipped: ${result.skipped}, Failed: ${result.failures.length})`);
            }
            this.deps.onProgress?.({ scannedCount: this.scanned, total: infoFolderNames.length });
        }

        // 2. Cleanup: only rows whose .info directory is absent from the inventory
        this.log.info(`[SCAN] Batch processing complete. Cleaning up removed items...`);
        const cleanupStart = Date.now();
        const currentIds = (this.stmt("SELECT id FROM items").all() as { id: string }[]).map(r => r.id);
        const absentIds = currentIds.filter(id => !presentIds.has(id));
        let removed = 0;
        this.inTransaction(() => {
            for (const id of absentIds) removed += this.deleteItem(id);
        });
        result.removed = removed; // published only once the cleanup committed
        this.log.info(`[SCAN] Cleanup complete in ${Date.now() - cleanupStart}ms (deleted ${result.removed} rows)`);

        if (result.failures.length) {
            const sample = result.failures.slice(0, 5).map(f => f.id).join(", ");
            this.log.error(`[SCAN] ${result.failures.length} item(s) had unreadable or unindexable metadata and were left unchanged (will retry next scan): ${sample}${result.failures.length > 5 ? ", ..." : ""}`);
        }
        this.log.info(`[SCAN] ${result.failures.length ? 'Completed with failures' : 'Complete'}. Total: ${this.scanned}, Upserts: ${result.upserts}, Skipped: ${result.skipped}, Failed: ${result.failures.length}, Removed: ${result.removed}`);

        result.status = result.failures.length ? 'partial' : 'complete';
    }

    /** Watcher entry point: a metadata.json for `id` was added/changed. */
    itemChanged(id: string): Promise<MutationOutcome> {
        return this.submit(id, 'upsert');
    }

    /** Watcher entry point: the `.info` directory for `id` was removed. */
    itemRemoved(id: string): Promise<MutationOutcome> {
        return this.submit(id, 'remove');
    }

    /**
     * Watcher entry point: the library-level metadata.json changed. Re-reads and
     * republishes it (folders/passwords/tag groups) without a rescan. Unreadable or
     * rejected content keeps the previous snapshot; the caller may retry.
     */
    refreshLibraryMetadata(): Promise<LibraryRefreshOutcome> {
        if (this.scanning) {
            this.rootPending = true;
            return new Promise<LibraryRefreshOutcome>(resolve => { this.rootWaiters.push(resolve); });
        }
        const run = this.chain.then(() => this.applyLibraryMetadata());
        this.chain = run.then(() => { }, () => { });
        return run;
    }

    private submit(id: string, kind: PendingMutation): Promise<MutationOutcome> {
        if (this.scanning) {
            return new Promise<MutationOutcome>(resolve => {
                const queued = this.pending.get(id);
                if (queued) {
                    queued.kind = kind; // last event wins; every caller shares the outcome
                    queued.waiters.push(resolve);
                } else {
                    this.pending.set(id, { kind, waiters: [resolve] });
                }
            });
        }
        const run = this.chain.then(() => this.applyMutation(id, kind));
        this.chain = run.then(() => { }, () => { });
        return run;
    }

    private async applyLibraryMetadata(): Promise<LibraryRefreshOutcome> {
        const mainMetadataPath = path.join(this.deps.libraryPath, "metadata.json");
        if (!this.fsOps.exists(mainMetadataPath)) return 'missing';
        let metadata: any;
        try {
            metadata = JSON.parse(await this.fsOps.readFile(mainMetadataPath));
            if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
                throw new Error("Library metadata.json is not a JSON object");
            }
        } catch (error) {
            this.log.error("[WATCHER] Library metadata.json is unreadable or malformed; keeping the previous lock state.", error);
            return 'unreadable';
        }
        try {
            if (this.deps.onLibraryMetadata?.(metadata) === false) return 'rejected';
            this.deps.onIndexChanged?.('watcher');
        } catch (error) {
            this.log.error("[WATCHER] Library metadata hook failed:", error);
            return 'rejected';
        }
        this.log.info("[WATCHER] Library metadata reloaded.");
        return 'applied';
    }

    /**
     * Applies queued watcher events, then releases scan ownership. The "queue is
     * empty" check and `scanning = false` share one synchronous segment (no await
     * in between), so an event can never be queued after the final check and
     * stranded: it either lands in `pending` before the check and is drained, or
     * arrives after the release and takes the normal serial path in submit().
     */
    private async drainAndRelease() {
        for (; ;) {
            if (!this.pending.size && !this.rootPending) {
                this.scanning = false;
                return;
            }
            if (this.rootPending) {
                this.rootPending = false;
                const waiters = this.rootWaiters;
                this.rootWaiters = [];
                let outcome: LibraryRefreshOutcome = 'unreadable';
                try {
                    outcome = await this.applyLibraryMetadata();
                } catch (error) {
                    this.log.error("Failed replaying queued library metadata event:", error);
                }
                for (const resolve of waiters) resolve(outcome);
            }
            const batch = [...this.pending];
            this.pending.clear();
            for (const [id, { kind, waiters }] of batch) {
                let outcome: MutationOutcome = 'failed';
                try {
                    outcome = await this.applyMutation(id, kind);
                } catch (error) {
                    this.log.error("Failed replaying queued watcher event:", id, error);
                }
                for (const resolve of waiters) resolve(outcome);
            }
        }
    }

    private async applyMutation(id: string, kind: PendingMutation): Promise<MutationOutcome> {
        try {
            if (kind === 'remove') {
                this.deleteItem(id);
                this.log.info(`[WATCHER] Removed item: ${id}`);
            } else {
                let item: Item;
                // Stat before reading: a write in between leaves a stale stamp, so the next
                // scan re-reads. A failed stat stores none, which has the same effect.
                const stamp = await this.fsOps.stat(this.metadataPathFor(id)).catch(() => null);
                try {
                    item = JSON.parse(await this.fsOps.readFile(this.metadataPathFor(id))) as Item;
                } catch (e) {
                    // Unreadable now: keep whatever is indexed and force the next scan to retry
                    this.log.error(`[WATCHER ERROR] Failed to read metadata for ${id}; existing row left unchanged`, e);
                    this.markForRetry(id);
                    return 'unreadable';
                }
                item.id = id;
                this.deps.invalidateCache(id);
                this.upsertItem(item, this.now(), stamp);
                this.log.info(`[WATCHER] Updated item: ${id} (${toText(item.name)})`);
            }
            // During a scan the end-of-scan hook covers this
            if (!this.scanning) this.deps.onIndexChanged?.('watcher');
            return 'applied';
        } catch (e) {
            this.log.error(`[WATCHER ERROR] Failed to apply ${kind} for item ${id}`, e);
            return 'failed';
        }
    }
}
