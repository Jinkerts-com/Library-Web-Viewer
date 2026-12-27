/// <reference types="bun" />
import { Database } from 'bun:sqlite';
import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import chokidar, { type FSWatcher } from 'chokidar';
import sharp from 'sharp';
import { ExifTool, exiftoolPath as discoverExiftoolPath } from 'exiftool-vendored';
import { parseLibrariesEnv, resolveLibraryId, type LibraryEntry } from './librariesConfig';
import { parseFolderMembership, type AccessDeps, type AccessItem, type FolderNode } from './itemAccess';
import { createLockInitializer, lockStateFromCache, publishLockSnapshot } from './lockSnapshot';
import { MediaGenerationCoordinator, resolveThumbnailSettings } from './mediaCache';
import {
    isAuxiliaryItemFile, isLibraryThumbnailFile, isSafeItemId, realFileInside, resolveCacheFile, resolveItemDir
} from './mediaPaths';
import { createCooldown, readNonNegativeInt, type Cooldown } from './rateLimit';
import { LibraryIndexer, type Logger } from './scan';
import { createScanService, safeEmit, type ScanStatusSnapshot, type StartScanResult } from './scanLifecycle';
import { ensureSchema } from './schema';
import { resolveSseListenerLimit, resolveWatchPollInterval } from './sseStream';
import { createWatcherRouter, isHiddenLibraryPath, isLibraryReadable } from './watcherEvents';

/**
 * Per-library access to everything the API/media routes need.
 *
 * The library matching LIBRARY_PATH (or the only one in a legacy setup) is
 * served by the existing singletons in db.ts / mediaAccess.ts / thumbnailUtils.ts,
 * so single-library behavior is unchanged. Every other library gets its own
 * database, lock state, scanner, watcher and media cache under
 * db/libraries/<id>/.
 *
 * Primary modules are imported on demand: db.ts opens a database and starts a
 * watcher as a side effect of being loaded.
 */

export interface PublicLibrary {
    id: string;
    name: string;
}

export interface LibraryContext {
    id: string;
    getLibraryPath: () => string;
    db: Database;
    getFolderCache: () => CacheState;
    findFolder: (id: string) => CacheFolder | null;
    subtreeIds: (folder: CacheFolder) => Set<string>;
    ensureLockState: () => Promise<void>;
    /** Run before unlock/lock so a not-yet-loaded library knows its folders. */
    prepareFolders: () => Promise<void>;
    access: AccessDeps;
    /** Emits this library's scan 'progress' and 'complete' events. */
    emitter: EventEmitter;
    getScanStatus: () => ScanStatusSnapshot;
    startLibraryScan: () => StartScanResult;
    scanCooldown: Cooldown;
    generateThumbnail: (id: string) => Promise<Buffer | null>;
    generatePreview: (id: string, ext: string) => Promise<Buffer | null>;
    cachedMediaMtime: (kind: 'thumbnail' | 'preview', id: string) => number | null;
}

export type CacheFolder = FolderNode & { password?: string; children?: CacheFolder[] };

export interface CacheState {
    folders: CacheFolder[];
    lockedFolderIds: Set<string>;
    allTags: string[];
    tagCounts: Record<string, number>;
    tagsGroups: any[];
    lastUpdated: number;
}

type IsolatedContext = LibraryContext & { close: () => Promise<void> };

declare global {
    var __libraryContexts: Map<string, IsolatedContext> | undefined;
}

// Survives dev-server module reloads, so watchers and handles are not duplicated
const isolated: Map<string, IsolatedContext> = globalThis.__libraryContexts ?? (globalThis.__libraryContexts = new Map());

/** Ids and display names only: filesystem paths must never reach a client. */
export function listPublicLibraries(): PublicLibrary[] {
    return parseLibrariesEnv().map(({ id, name }) => ({ id, name }));
}

export function getActiveLibraryId(request: Request): string | null {
    return resolveLibraryId(request, parseLibrariesEnv());
}

export async function getLibraryContext(request: Request): Promise<LibraryContext> {
    const libraries = parseLibrariesEnv();
    const activeId = resolveLibraryId(request, libraries);
    const entry = libraries.find(l => l.id === activeId);
    if (!entry || isPrimary(entry)) return getPrimaryContext(entry?.id ?? 'default');

    const key = `${entry.id}\0${path.resolve(entry.path)}`;
    let context = isolated.get(key);
    if (!context) {
        context = createIsolatedContext(entry);
        isolated.set(key, context);
    }
    return context;
}

/** Releases the additional libraries. The primary one is owned by db.ts (closeResources). */
export async function closeAllLibraries(): Promise<void> {
    const open = [...isolated.values()];
    isolated.clear();
    await Promise.allSettled(open.map(context => context.close()));
    const tool = exiftool;
    exiftool = undefined;
    await tool?.end();
}

function isPrimary(entry: LibraryEntry): boolean {
    const configured = process.env.LIBRARY_PATH?.trim();
    return !!configured && path.resolve(configured) === path.resolve(entry.path);
}

// ---- Primary library ---------------------------------------------------------

async function getPrimaryContext(id: string): Promise<LibraryContext> {
    const [primary, media, thumbnails, guards] = await Promise.all([
        import('./db'), import('./mediaAccess'), import('./thumbnailUtils'), import('./requestGuards')
    ]);
    return {
        id,
        getLibraryPath: () => primary.libraryPath,
        db: primary.db,
        getFolderCache: () => primary.folderCache,
        findFolder: (folderId) => primary.findFolderById(primary.folderCache.folders, folderId),
        subtreeIds: (folder) => primary.getAllSubFolderIds(folder as any),
        ensureLockState: media.ensureLockState,
        prepareFolders: async () => { },
        access: media.productionAccessDeps,
        emitter: primary.scanEmitter,
        getScanStatus: primary.getScanStatus,
        startLibraryScan: primary.startLibraryScan,
        scanCooldown: guards.scanCooldown,
        generateThumbnail: thumbnails.generateThumbnail,
        generatePreview: thumbnails.generatePreview,
        cachedMediaMtime: thumbnails.cachedMediaMtime
    };
}

// ---- Additional libraries ----------------------------------------------------

function findFolderIn(folders: CacheFolder[], id: string): CacheFolder | null {
    for (const folder of folders) {
        if (folder.id === id) return folder;
        const found = folder.children ? findFolderIn(folder.children, id) : null;
        if (found) return found;
    }
    return null;
}

function subtreeOf(folder: CacheFolder, into = new Set<string>()): Set<string> {
    into.add(folder.id);
    folder.children?.forEach(child => subtreeOf(child, into));
    return into;
}

const LOCK_RETRY_INTERVAL_MS = 3000;
const LOCK_RETRY_MAX_MS = 60_000;
const TAG_CACHE_DEBOUNCE_MS = 200;

function createIsolatedContext(entry: LibraryEntry): IsolatedContext {
    const libraryPath = path.normalize(entry.path);
    const baseDir = path.join(process.cwd(), 'db', 'libraries', entry.id);
    const thumbnailDir = path.join(baseDir, 'cache', 'thumbnails');
    const previewDir = path.join(baseDir, 'cache', 'previews');
    fs.mkdirSync(thumbnailDir, { recursive: true });
    fs.mkdirSync(previewDir, { recursive: true });

    const db = new Database(path.join(baseDir, 'library.db'), { create: true });
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 3000;');
    ensureSchema(db);

    const tag = `[LIBRARY ${entry.id}]`;
    const logger: Logger = {
        info: (...args) => console.log(tag, ...args),
        error: (...args) => console.error(tag, ...args),
        verbose: (...args) => { if (process.env.VERBOSE === 'true') console.log(tag, ...args); }
    };

    const cache: CacheState = {
        folders: [], lockedFolderIds: new Set(), allTags: [], tagCounts: {}, tagsGroups: [], lastUpdated: 0
    };
    let closed = false;
    let tagTimer: ReturnType<typeof setTimeout> | undefined;
    let watcher: FSWatcher | undefined;

    // Same fail-closed rules as db.ts updateTagCache
    function updateTagCache() {
        clearTimeout(tagTimer);
        tagTimer = undefined;
        if (closed) return;
        cache.allTags = [];
        cache.tagCounts = {};
        if (cache.lastUpdated === 0) return;
        startWatcher();
        try {
            const rows = db.query('SELECT tags, folders FROM items WHERE COALESCE(isDeleted, 0) = 0').all() as { tags: string; folders: string }[];
            const locked = cache.lockedFolderIds;
            const counts: Record<string, number> = {};
            for (const row of rows) {
                try {
                    if (locked.size) {
                        const folders = parseFolderMembership(row.folders);
                        if (!folders || folders.some(f => locked.has(f))) continue;
                    }
                    const tags = JSON.parse(row.tags);
                    if (Array.isArray(tags)) tags.forEach((t: string) => { counts[t] = (counts[t] || 0) + 1; });
                } catch { }
            }
            cache.allTags = Object.keys(counts).sort();
            cache.tagCounts = counts;
        } catch (error) {
            logger.error('Error updating tag cache:', error);
        }
    }

    // ---- media

    const coordinator = new MediaGenerationCoordinator(4);
    const settings = resolveThumbnailSettings(process.env, (message) => console.warn(tag, message));

    function invalidateCache(id: string) {
        coordinator.invalidate(id);
        for (const dir of [thumbnailDir, previewDir]) {
            const file = resolveCacheFile(dir, id);
            if (!file) continue;
            try {
                fs.rmSync(file, { force: true });
            } catch (error) {
                logger.error(`Failed to delete cache for ${id}:`, error);
            }
        }
    }

    async function generate(
        kind: 'thumbnail' | 'preview', id: string, produce: (itemDir: string, files: string[]) => Promise<Buffer | null>
    ): Promise<Buffer | null> {
        if (!isSafeItemId(id)) return null;
        const cacheFile = resolveCacheFile(kind === 'thumbnail' ? thumbnailDir : previewDir, id);
        if (!cacheFile) return null;
        try {
            return await fs.promises.readFile(cacheFile);
        } catch { /* miss */ }
        const itemDir = resolveItemDir(libraryPath, id);
        if (!itemDir || !fs.existsSync(itemDir)) return null;
        return coordinator.generate(kind, id, cacheFile, async () => {
            try {
                return await produce(itemDir, (await fs.promises.readdir(itemDir)).sort());
            } catch (error) {
                logger.error(`Error processing ${kind} for ${id}:`, error);
                return null;
            }
        });
    }

    /** Contained regular file directly inside the item directory, or null. */
    function sourcePath(itemDir: string, name: string | undefined): string | null {
        if (!name) return null;
        const real = realFileInside(path.join(libraryPath, 'images'), path.join(itemDir, name));
        return real && path.dirname(real) === fs.realpathSync(itemDir) ? real : null;
    }

    const generateThumbnail = (id: string) => generate('thumbnail', id, async (itemDir, files) => {
        const source = sourcePath(itemDir, files.find(isLibraryThumbnailFile)
            ?? files.find(f => /\.(jpe?g|png|webp|bmp|tiff?|gif|avif)$/i.test(f)));
        if (!source) return null;
        return sharp(source).rotate().resize({ height: settings.height }).webp({ quality: settings.quality }).toBuffer();
    });

    const toPreview = (input: string | Buffer, angle?: number) =>
        sharp(input).rotate(angle).resize({ width: 2560, withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();

    const generatePreview = async (id: string, ext: string) => {
        if (!ext) return null;
        return generate('preview', id, async (itemDir, files) => {
            const source = sourcePath(itemDir, files.find(f =>
                path.extname(f).toLowerCase() === `.${ext.toLowerCase()}` && !isAuxiliaryItemFile(f)));
            if (!source) return null;
            try {
                return await toPreview(source);
            } catch (error: any) {
                if (!error?.message?.includes('unsupported image format')) throw error;
                const embedded = await extractRawPreview(source, path.join(previewDir, `_temp_${id}_${process.pid}_${Math.random().toString(36).slice(2)}.jpg`));
                if (embedded) return toPreview(embedded.buffer, embedded.angle);
                const fallback = sourcePath(itemDir, files.find(isLibraryThumbnailFile));
                return fallback ? toPreview(fallback) : null;
            }
        });
    };

    const cachedMediaMtime = (kind: 'thumbnail' | 'preview', id: string) => {
        const file = resolveCacheFile(kind === 'thumbnail' ? thumbnailDir : previewDir, id);
        try {
            return file ? fs.statSync(file).mtimeMs : null;
        } catch {
            return null;
        }
    };

    // ---- indexing

    const emitter = new EventEmitter();
    emitter.setMaxListeners(resolveSseListenerLimit(process.env.SSE_MAX_LISTENERS));

    const indexer = new LibraryIndexer({
        db,
        libraryPath,
        invalidateCache,
        logger,
        requireLibraryMetadata: true,
        onProgress: ({ scannedCount, total }) => {
            safeEmit(emitter, 'progress', { scannedCount, total, isScanning: true, status: 'scanning' }, logger);
        },
        onLibraryMetadata: (metadata) => {
            const result = publishLockSnapshot(cache, metadata);
            if (!result.ok) {
                logger.error(`Library metadata.json is invalid (${result.reason}); keeping the previous lock state.`);
                return false;
            }
            updateTagCache();
            return true;
        },
        onIndexChanged: (source) => {
            if (source === 'scan') updateTagCache();
            else tagTimer ??= setTimeout(updateTagCache, TAG_CACHE_DEBOUNCE_MS);
        }
    });

    // Tracked so close() never pulls the database out from under a running scan
    let running: Promise<unknown> = Promise.resolve();
    const scanService = createScanService({
        indexer: {
            scan: () => {
                const scan = indexer.scan();
                running = scan.catch(() => { });
                return scan;
            },
            get isScanning() { return indexer.isScanning; },
            get scannedCount() { return indexer.scannedCount; }
        },
        getLibraryPath: () => libraryPath,
        emitter,
        logger
    });

    const router = createWatcherRouter({
        libraryPath, indexer, invalidateCache, isLibraryAvailable: isLibraryReadable, logger
    });

    function startWatcher() {
        if (watcher || closed || process.env.DISABLE_WATCHER === 'true') return;
        const imagesDir = path.join(libraryPath, 'images');
        if (!fs.existsSync(imagesDir)) return;
        const interval = resolveWatchPollInterval(process.env.WATCH_POLL_INTERVAL_MS);
        try {
            watcher = chokidar.watch([imagesDir, path.join(libraryPath, 'metadata.json')], {
                ignored: (p) => isHiddenLibraryPath(libraryPath, p),
                persistent: true,
                ignoreInitial: true,
                usePolling: true,
                interval,
                binaryInterval: interval
            });
            watcher
                .on('add', (p) => router.onFileEvent(p, 'add'))
                .on('change', (p) => router.onFileEvent(p, 'change'))
                .on('unlink', (p) => router.onFileEvent(p, 'unlink'))
                .on('unlinkDir', (p) => router.onDirRemoved(p))
                .on('error', (error) => logger.error('Watcher error:', error));
        } catch (error) {
            logger.error('Could not start the watcher:', error);
        }
    }

    // ---- lock state (same backoff as mediaAccess.ts)

    let failedAttempts = 0;
    let nextAttemptAt = 0;
    const ensureLockState = createLockInitializer(
        () => cache.lastUpdated > 0,
        async () => {
            try {
                const metadata = JSON.parse(await fs.promises.readFile(path.join(libraryPath, 'metadata.json'), 'utf8'));
                const result = publishLockSnapshot(cache, metadata);
                if (!result.ok) throw new Error(result.reason);
            } catch (error) {
                nextAttemptAt = Date.now() + Math.min(LOCK_RETRY_INTERVAL_MS * 2 ** failedAttempts++, LOCK_RETRY_MAX_MS);
                logger.error("Could not load lock state from the library's metadata.json:", error);
                return;
            }
            failedAttempts = 0;
            nextAttemptAt = 0;
            updateTagCache();
            void scanService.performLibraryScan();
        },
        () => !closed && Date.now() >= nextAttemptAt
    );

    const access: AccessDeps = {
        getLockState: () => lockStateFromCache(cache),
        lookupItem: (id): AccessItem | null => {
            const row = db.query('SELECT id, name, ext, folders FROM items WHERE id = ?').get(id) as
                { id: string; name: string; ext: string; folders: string | null } | null;
            if (!row) return null;
            const folders = parseFolderMembership(row.folders);
            return folders ? { id: row.id, name: row.name, ext: row.ext, folders } : null;
        }
    };

    return {
        id: entry.id,
        getLibraryPath: () => libraryPath,
        db,
        getFolderCache: () => cache,
        findFolder: (id) => findFolderIn(cache.folders, id),
        subtreeIds: (folder) => subtreeOf(folder),
        ensureLockState,
        prepareFolders: ensureLockState,
        access,
        emitter,
        getScanStatus: scanService.getScanStatus,
        startLibraryScan: scanService.startLibraryScan,
        scanCooldown: createCooldown({ ms: readNonNegativeInt(process.env.SCAN_COOLDOWN_SECONDS, 10) * 1000 }),
        generateThumbnail,
        generatePreview,
        cachedMediaMtime,
        close: async () => {
            closed = true;
            clearTimeout(tagTimer);
            router.dispose();
            await watcher?.close();
            await running;
            indexer.dispose();
            db.close();
        }
    };
}

// ---- RAW previews (thumbnailUtils.ts keeps its ExifTool instance private) ----

const EXIFTOOL_TIMEOUT_MS = 10_000;
let exiftool: ExifTool | undefined;

async function resolveExiftoolPath(): Promise<string | null> {
    if (process.env.EXIFTOOL_PATH) return path.resolve(process.env.EXIFTOOL_PATH);
    const binary = process.platform === 'win32' ? 'exiftool.exe' : 'exiftool';
    for (const root of [process.cwd(), path.dirname(process.execPath)]) {
        const sidecar = path.join(root, 'vendor', 'exiftool', binary);
        if (fs.existsSync(sidecar)) return sidecar;
    }
    try {
        return await discoverExiftoolPath();
    } catch {
        return null;
    }
}

/** The embedded JPEG of a RAW file and its rotation, or null when none can be extracted. */
async function extractRawPreview(source: string, temp: string): Promise<{ buffer: Buffer; angle?: number } | null> {
    try {
        if (!exiftool) {
            const binary = await resolveExiftoolPath();
            if (!binary || !fs.existsSync(binary)) return null;
            exiftool ??= new ExifTool({
                exiftoolPath: binary,
                taskTimeoutMillis: EXIFTOOL_TIMEOUT_MS,
                spawnTimeoutMillis: EXIFTOOL_TIMEOUT_MS,
                taskRetries: 0
            });
        }
        const tool = exiftool;
        for (const extract of [
            () => tool.extractPreview(source, temp),
            () => tool.extractJpgFromRaw(source, temp),
            () => tool.extractThumbnail(source, temp)
        ]) {
            try {
                await extract();
            } catch (error: any) {
                if (/timeout|timed out/i.test(String(error?.message))) return null;
                continue;
            }
            const buffer = await fs.promises.readFile(temp);
            let angle: number | undefined;
            try {
                const orientation = String(((await tool.readRaw(source)) as any).Orientation || '');
                if (orientation.includes('90 CW')) angle = 90;
                else if (orientation.includes('180')) angle = 180;
                else if (orientation.includes('270 CW')) angle = 270;
            } catch { }
            return { buffer, angle };
        }
        return null;
    } catch {
        return null;
    } finally {
        await fs.promises.rm(temp, { force: true });
    }
}

export type { ScanStatusSnapshot };
