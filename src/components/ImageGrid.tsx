import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Masonry from 'react-masonry-css';
import Modal from './Modal';
import { selectionModeStore, selectedIdsStore, toggleSelectItem, selectRange, selectAllLoaded, clearSelection } from '../stores/libraryStore';
import { useStore } from '@nanostores/react';
import { findProtectedFolder } from '../lib/folderPaths';
import { foldersStore, filtersStore, layoutStore, zoomLevelStore, lockedFoldersStore, unlockedFoldersStore, relevantTagsStore, relevantTagCountsStore, libraryReadyStore, gridRevisionStore, scanStateStore, fetchMetadata, shapeCountsStore, typeCountsStore, type FilterState } from '../stores/libraryStore';
import { parseUrlState, serializeUrlState, type UrlViewState } from '../lib/urlState';
import { GridRequestController, facetContextKeys, resolveSelection } from '../lib/gridRequests';
import type { GridState } from '../lib/gridRequests';
import { ModalNavigation } from '../lib/modalNavigation';
import type { NavStatus } from '../lib/modalNavigation';
import LockScreen from './LockScreen';
import { thumbnailUrl } from '../lib/mediaUrls';
import type { LibraryItem } from '../lib/itemTypes';

// Client-side fallback when the thumbnail request itself fails; must differ
// from the original URL so onError can't re-request the same failing endpoint.
const FALLBACK_THUMB = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="100%" height="100%" fill="#e4e4e7"/><circle cx="80" cy="75" r="12" fill="#a1a1aa"/><path d="M55 135l30-35 25 28 15-15 25 22H55z" fill="#a1a1aa"/></svg>'
);

type Item = LibraryItem;

const INITIAL_GRID_STATE: GridState<Item> = {
    items: [], loading: false, error: null, hasMore: true, page: 1, totalItems: null, generation: 0, enabled: true,
};

const sameStringList = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((value, index) => value === b[index]);

function sameFilters(a: FilterState, b: FilterState): boolean {
    return a.search === b.search
        && a.folderId === b.folderId
        && a.specialFilter === b.specialFilter
        && a.star === b.star
        && a.color === b.color
        && a.colorAccuracy === b.colorAccuracy
        && a.tagRule === b.tagRule
        && a.sortBy === b.sortBy
        && a.sortOrder === b.sortOrder
        && a.recursive === b.recursive
        && (a.randomSeed ?? null) === (b.randomSeed ?? null)
        && sameStringList(a.includedTags, b.includedTags)
        && sameStringList(a.excludedTags, b.excludedTags)
        && sameStringList(a.includedShapes, b.includedShapes)
        && sameStringList(a.excludedShapes, b.excludedShapes)
        && sameStringList(a.includedTypes, b.includedTypes)
        && sameStringList(a.excludedTypes, b.excludedTypes)
        && a.customRatio.width === b.customRatio.width
        && a.customRatio.height === b.customRatio.height;
}

function filtersFromUrl(
    parsed: Partial<UrlViewState>,
    base: Required<FilterState>,
    resetMissing: boolean,
): Required<FilterState> {
    const fallback: Required<FilterState> = resetMissing
        ? {
            ...base,
            search: '',
            folderId: null,
            includedTags: [],
            excludedTags: [],
            tagRule: 'all',
            star: null,
            color: null,
            colorAccuracy: 60,
            sortBy: 'modificationTime',
            sortOrder: 'desc',
            specialFilter: null,
            randomSeed: null,
            includedShapes: [],
            excludedShapes: [],
            includedTypes: [],
            excludedTypes: [],
        }
        : base;
    return {
        ...fallback,
        ...(parsed.folderId !== undefined ? { folderId: parsed.folderId } : {}),
        ...(parsed.specialFilter !== undefined ? { specialFilter: parsed.specialFilter } : {}),
        ...(parsed.search !== undefined ? { search: parsed.search } : {}),
        ...(parsed.includedTags !== undefined ? { includedTags: [...parsed.includedTags] } : {}),
        ...(parsed.excludedTags !== undefined ? { excludedTags: [...parsed.excludedTags] } : {}),
        ...(parsed.tagRule !== undefined ? { tagRule: parsed.tagRule } : {}),
        ...(parsed.color !== undefined ? { color: parsed.color } : {}),
        ...(parsed.colorAccuracy !== undefined ? { colorAccuracy: parsed.colorAccuracy } : {}),
        ...(parsed.shapes !== undefined ? { includedShapes: [...parsed.shapes] } : {}),
        ...(parsed.excludedShapes !== undefined ? { excludedShapes: [...parsed.excludedShapes] } : {}),
        ...(parsed.types !== undefined ? { includedTypes: [...parsed.types] } : {}),
        ...(parsed.excludedTypes !== undefined ? { excludedTypes: [...parsed.excludedTypes] } : {}),
        // Exact ratings accepted by the URL/API are stored as-is by the filter state.
        ...(parsed.star !== undefined ? { star: parsed.star as FilterState['star'] } : {}),
        ...(parsed.sortBy !== undefined ? { sortBy: parsed.sortBy } : {}),
        ...(parsed.sortOrder !== undefined ? { sortOrder: parsed.sortOrder } : {}),
    };
}

function toUrlViewState(filters: FilterState, itemId: string | null): UrlViewState {
    return {
        folderId: filters.folderId,
        specialFilter: filters.specialFilter,
        search: filters.search,
        includedTags: filters.includedTags,
        excludedTags: filters.excludedTags,
        tagRule: filters.tagRule,
        color: filters.color,
        colorAccuracy: filters.colorAccuracy,
        shapes: filters.includedShapes,
        excludedShapes: filters.excludedShapes,
        types: filters.includedTypes,
        excludedTypes: filters.excludedTypes,
        star: filters.star,
        sortBy: filters.sortBy,
        sortOrder: filters.sortOrder,
        itemId,
    };
}

// The negative left margin cancels the first column's padding (pl-4).
export function masonryColumns(width: number, zoom: number, gap = 16): number {
    const target = zoom > 0 ? zoom : 200;
    return Math.max(1, Math.floor((width + gap) / (target + gap)));
}

interface ImageGridProps {
    initialLayout?: string;
}

const MAX_ZIP_BATCH_SIZE = 200;

function BulkActions({ ids, orderedIds }: { ids: string[]; orderedIds: string[] }) {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function download() {
        setLoading(true);
        setError(null);
        try {
            const batches: string[][] = [];
            for (let i = 0; i < ids.length; i += MAX_ZIP_BATCH_SIZE) {
                batches.push(ids.slice(i, i + MAX_ZIP_BATCH_SIZE));
            }
            for (let i = 0; i < batches.length; i++) {
                const response = await fetch('/api/download-zip', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids: batches[i] }),
                });
                if (!response.ok) {
                    if (response.status === 404) throw new Error('No accessible files found in selection.');
                    if (response.status === 413) throw new Error('Selection request too large.');
                    throw new Error(`Download failed (${response.status}).`);
                }
                const url = URL.createObjectURL(await response.blob());
                const link = document.createElement('a');
                link.href = url;
                link.download = batches.length === 1
                    ? 'library-selection.zip'
                    : `library-selection-part-${i + 1}.zip`;
                try {
                    link.click();
                } finally {
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                }
            }
        } catch (err) {
            setError(err instanceof Error && err.message ? err.message : 'Download failed. Try again.');
        } finally {
            setLoading(false);
        }
    }

    return (
        <div role="group" aria-label="Selection actions" className="fixed bottom-5 left-1/2 -translate-x-1/2 z-30 flex w-max max-w-[95vw] flex-wrap items-center justify-center gap-2 rounded-2xl bg-zinc-900 p-2 text-xs font-medium text-white shadow-xl ring-1 ring-white/15 dark:bg-zinc-800">
            <span className="px-2" aria-live="polite">{ids.length} selected</span>
            <button type="button" className="rounded-lg p-2 hover:bg-white/10" onClick={() => selectAllLoaded(orderedIds)}>Select All</button>
            <button type="button" className="rounded-lg p-2 hover:bg-white/10" onClick={clearSelection}>Clear</button>
            <button type="button" disabled={loading} className="rounded-lg bg-blue-600 px-3 py-2 hover:bg-blue-500 disabled:opacity-60" onClick={download}>
                {loading ? 'Downloading…' : 'Download ZIP'}
            </button>
            {error && <span role="alert" className="basis-full text-center text-red-300">{error}</span>}
        </div>
    );
}

export default function ImageGrid({ initialLayout = 'masonry' }: ImageGridProps) {
    const filters = useStore(filtersStore);
    const layout = useStore(layoutStore);
    const zoom = useStore(zoomLevelStore);
    const folders = useStore(foldersStore);
    const lockedFolders = useStore(lockedFoldersStore);
    const unlockedFolders = useStore(unlockedFoldersStore);
    const isLockedView = !!filters.folderId && lockedFolders.has(filters.folderId) && !unlockedFolders.has(filters.folderId);

    const protectedFolder = isLockedView ? findProtectedFolder(folders, filters.folderId) : null;
    const libraryReady = useStore(libraryReadyStore);
    const scan = useStore(scanStateStore);
    const isScanning = scan.phase === 'running' || scan.phase === 'requesting';
    const contextKey = `${[...unlockedFolders].sort().join(',')}|${String(libraryReady)}|${isLockedView}`;
    const contextKeyRef = useRef(contextKey);
    contextKeyRef.current = contextKey;

    // Request ownership, pagination and errors live in GridRequestController;
    // this component only mirrors its state.
    const [grid, setGrid] = useState<GridState<Item>>(INITIAL_GRID_STATE);
    // The controller is owned by the effect run below (not by render), so its
    // lifetime is exactly one effect instance; the ref only exposes the live one.
    const controllerRef = useRef<GridRequestController<Item> | null>(null);
    const facetKeysRef = useRef<{ shape: string | null; type: string | null }>({ shape: null, type: null });
    const { items, loading, error: gridError, hasMore } = grid;
    const selectionMode = useStore(selectionModeStore);
    const selectedIds = useStore(selectedIdsStore);
    const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
    const orderedIds = useMemo(() => items.map(item => item.id), [items]);
    useEffect(() => clearSelection(), [filters.folderId, filters.specialFilter]);

    // Modal selection is tracked by id so it can't point at a different item
    // after the result set changes; it closes if the item is no longer present.
    const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
    const selectedItemIndex = resolveSelection(items, selectedItemId);

    // Next/previous across page boundaries (see modalNavigation.ts). The ref
    // mirrors the selection so controller callbacks never read a stale closure.
    const selectedIdRef = useRef<string | null>(null);
    selectedIdRef.current = selectedItemId;
    const [navStatus, setNavStatus] = useState<NavStatus | null>(null);
    const navRef = useRef<ModalNavigation<Item> | null>(null);
    if (!navRef.current) {
        navRef.current = new ModalNavigation<Item>({
            select: id => { selectedIdRef.current = id; setSelectedItemId(id); },
            onStatus: setNavStatus,
        });
    }
    const nav = navRef.current;

    // URL state restoration is coordinated across the filter-context effect: a
    // shared link's itemId must survive the filter change that loads its view.
    const pendingUrlSelectionRef = useRef<{ filters: Required<FilterState>; itemId: string | null; contextKey: string } | null>(null);
    const initializedUrlRef = useRef(false);
    const [urlReady, setUrlReady] = useState(false);

    const applyUrlState = useCallback((search: string, resetMissing: boolean) => {
        const parsed = parseUrlState(search);
        const current = filtersStore.get();
        const next = filtersFromUrl(parsed, current, resetMissing);
        const changed = !sameFilters(current, next);
        const hasParsedFilters = Object.keys(parsed).some(key => key !== 'itemId');
        const itemId = parsed.itemId ?? null;
        if (changed || hasParsedFilters) {
            pendingUrlSelectionRef.current = { filters: next, itemId, contextKey: contextKeyRef.current };
            filtersStore.set(next);
        }
        selectedIdRef.current = itemId;
        setSelectedItemId(itemId);
    }, []);

    useEffect(() => {
        if (initializedUrlRef.current) return;
        initializedUrlRef.current = true;
        if (typeof window !== 'undefined') {
            applyUrlState(window.location.search, false);
        }
        setUrlReady(true);
    }, [applyUrlState]);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const handlePopState = () => {
            applyUrlState(window.location.search, true);
        };
        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, [applyUrlState]);

    // Measured content width, shared by masonry and justified rows
    const containerRef = useRef<HTMLDivElement>(null);
    const [containerWidth, setContainerWidth] = useState(0);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const measure = () => {
            const style = window.getComputedStyle(el);
            setContainerWidth(Math.max(0, el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', measure);
            return () => window.removeEventListener('resize', measure);
        }
        const observer = new ResizeObserver(entries => {
            setContainerWidth(entries[0].contentRect.width);
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // Every new context (filters, unlock/re-lock, lock-metadata readiness)
    // bumps the controller's generation, aborts in-flight requests and
    // refetches page 1. unlockedFolders is a dependency so locked items appear
    // or vanish immediately, even in "All"; libraryReady because /api/items
    // answers 503 until lock metadata has loaded.
    // Each effect run creates its own controller and its cleanup disposes it
    // (abort + invalidate), so a departing instance can never publish state or
    // contextual tags, on unmount, context change, or Strict Mode replay.
    useEffect(() => {
        nav.cancel();
        // Facet counts belong to a context; drop them as soon as their own
        // context changes so previous-context counts are never shown. Toggling
        // a shape only changes the type context (and vice versa), so the other
        // dimension keeps its still-valid counts while page 1 reloads.
        const keys = facetContextKeys(filters, `${[...unlockedFolders].sort().join(',')}|${libraryReady}`);
        if (facetKeysRef.current.shape !== keys.shape) shapeCountsStore.set(null);
        if (facetKeysRef.current.type !== keys.type) typeCountsStore.set(null);
        facetKeysRef.current = keys;
        const controller: GridRequestController<Item> = new GridRequestController<Item>({
            fetchFn: (url, init) => fetch(url, init),
            onChange: state => {
                setGrid(state);
                nav.observe(selectedIdRef.current, controller);
            },
            // Multi-page navigation continues only once the request slot is free
            onSettled: () => nav.settled(selectedIdRef.current, controller),
            // The API reports which tags exist in the current view context
            onContextTags: (tags, counts) => {
                relevantTagsStore.set(tags);
                relevantTagCountsStore.set(counts);
            },
            onFacets: update => {
                if (update.shape !== undefined) shapeCountsStore.set(update.shape);
                if (update.type !== undefined) typeCountsStore.set(update.type);
            },
        });
        controllerRef.current = controller;
        controller.refresh(filters, !isLockedView);
        return () => {
            nav.cancel();
            controller.dispose();
            if (controllerRef.current === controller) controllerRef.current = null;
        };
    }, [filters, unlockedFolders, libraryReady, isLockedView]);

    // Context changes normally close the modal, except when they came from a
    // URL restore/popstate that explicitly selects an item in the new view.
    const prevContextRef = useRef({ filters, contextKey });
    useEffect(() => {
        const prev = prevContextRef.current;
        const changed = prev.filters !== filters || prev.contextKey !== contextKey;
        prevContextRef.current = { filters, contextKey };
        if (!changed) return;
        const pending = pendingUrlSelectionRef.current;
        if (pending && pending.contextKey === contextKey && sameFilters(filters, pending.filters)) {
            pendingUrlSelectionRef.current = null;
            selectedIdRef.current = pending.itemId;
            setSelectedItemId(pending.itemId);
            return;
        }
        pendingUrlSelectionRef.current = null;
        selectedIdRef.current = null;
        setSelectedItemId(null);
    }, [filters, contextKey]);

    // Mirror filter + modal selection state into the query string. The initial
    // render waits for URL restoration so it can never overwrite a shared link.
    useEffect(() => {
        if (!urlReady || typeof window === 'undefined') return;
        const query = serializeUrlState(toUrlViewState(filters, selectedIdRef.current));
        const nextSearch = query ? `?${query}` : '';
        if (window.location.search === nextSearch) return;
        const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
        window.history.replaceState(null, '', nextUrl);
    }, [filters, selectedItemId, urlReady]);

    // Any selection change (close, another item) cancels a pending intent
    useEffect(() => {
        nav.observe(selectedItemId, controllerRef.current);
    }, [selectedItemId]);

    // A finished rescan bumps the revision: reload page 1 on the live controller
    // (new generation, in-flight work aborted) with the filters unchanged.
    const gridRevision = useStore(gridRevisionStore);
    const seenRevisionRef = useRef(gridRevision);
    useEffect(() => {
        if (seenRevisionRef.current === gridRevision) return;
        seenRevisionRef.current = gridRevision;
        // The reloaded result set may not contain the open item: close the modal
        setSelectedItemId(null);
        nav.cancel();
        controllerRef.current?.reload();
    }, [gridRevision]);

    const handleRetry = () => {
        controllerRef.current?.retry();
        // A not-ready library never reports ready on its own; re-check it
        if (!libraryReady) void fetchMetadata();
    };

    const handleObserver = useCallback((entries: IntersectionObserverEntry[]) => {
        const target = entries[0];
        if (target.isIntersecting) controllerRef.current?.loadMore();
        // Re-subscribes (and re-fires if still visible) when loading/error state changes
    }, [loading, hasMore, gridError]);

    useEffect(() => {
        const option = {
            root: null,
            rootMargin: "800px",
            threshold: 0.1
        };
        const observer = new IntersectionObserver(handleObserver, option);
        const sentinel = document.getElementById('react-sentinel');
        if (sentinel) observer.observe(sentinel);
        return () => { if (sentinel) observer.unobserve(sentinel); }
    }, [handleObserver]);


    const handleItemClick = (item: Item) => {
        if (resolveSelection(items, item.id) !== null) {
            setSelectedItemId(item.id);
        }
    };

    const handleCloseModal = () => {
        nav.cancel();
        setSelectedItemId(null);
    };

    const handleNext = () => { nav.navigate('next', selectedIdRef.current, controllerRef.current); };
    const handlePrev = () => { nav.navigate('previous', selectedIdRef.current, controllerRef.current); };
    const handleRetryNav = () => { nav.retry(controllerRef.current); };
    const handleCancelNav = () => nav.cancel();

    // Navigation is possible with several items, or while more pages could add some.
    // Wrap neighbours are only handed over (for preloading) once the list is
    // exhausted, i.e. when they are actually known.
    const canNavigate = selectedItemIndex !== null && (items.length > 1 || hasMore);
    const nextItem = selectedItemIndex === null ? null
        : selectedItemIndex < items.length - 1 ? items[selectedItemIndex + 1]
        : !hasMore && items.length > 1 ? items[0] : null;
    const prevItem = selectedItemIndex === null ? null
        : selectedItemIndex > 0 ? items[selectedItemIndex - 1]
        : !hasMore && items.length > 1 ? items[items.length - 1] : null;


    // Justified layout: pack items into rows at their real aspect ratios, then
    // scale each row's height so it exactly fills the container width (no
    // cropping). Greedy: a row is closed once shrinking it to fit drops the
    // row height to the target or below.
    const JUSTIFIED_GAP = 6;
    const justifiedRows = useMemo(() => {
        if (layout !== 'justified' || !containerWidth) return null;
        const targetHeight = zoom || 200;
        const rows: { items: Item[]; height: number; start: number }[] = [];
        let row: Item[] = [];
        let arSum = 0;
        let start = 0;

        items.forEach((item, i) => {
            const ar = (item.width || 200) / (item.height || 200);
            row.push(item);
            arSum += ar;
            const gaps = (row.length - 1) * JUSTIFIED_GAP;
            const rowHeight = (containerWidth - gaps) / arSum;
            if (rowHeight <= targetHeight) {
                rows.push({ items: row, height: rowHeight, start });
                start = i + 1;
                row = [];
                arSum = 0;
            }
        });

        if (row.length) {
            // Trailing row: keep the target height instead of stretching to fill
            const gaps = (row.length - 1) * JUSTIFIED_GAP;
            rows.push({ items: row, height: Math.min(targetHeight, (containerWidth - gaps) / arSum), start });
        }
        return rows;
    }, [layout, items, containerWidth, zoom]);


    const renderItem = (item: Item, index: number, rowHeight?: number) => {
        const isVideo = ['mp4', 'webm', 'mov'].includes(item.ext.toLowerCase());
        const isAudio = ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'].includes(item.ext.toLowerCase());
        const thumbUrl = thumbnailUrl(item.id);

        const style: React.CSSProperties = {};

        if (layout === 'justified') {
            const height = rowHeight ?? (zoom || 200);
            const ar = (item.width || 200) / (item.height || 200);
            style.width = `${ar * height}px`;
            style.height = `${height}px`;
            style.flexShrink = 0;
        }

        const isPriority = index < 10;
        const isHighPriority = index < 4;

        return (
            <div
                key={item.id}
                className={`grid-item block w-full group relative overflow-hidden rounded-lg shadow-sm hover:shadow-md cursor-pointer bg-zinc-200 dark:bg-zinc-800 transition-all duration-200 ${layout === 'masonry' ? 'mb-4' : ''}`}
                style={style}
            >
                <input type="checkbox" aria-label={`Select ${item.name}`} checked={selected.has(item.id)}
                    onChange={event => {
                        if ((event.nativeEvent as MouseEvent).shiftKey) selectRange(orderedIds, item.id);
                        else toggleSelectItem(item.id);
                    }}
                    className={`absolute left-1.5 top-1.5 z-10 size-5 cursor-pointer accent-blue-600 shadow-sm transition-opacity ${selectionMode || selected.has(item.id) ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`} />
                <button type="button" className="block w-full h-full cursor-pointer" onClick={event => {
                    if (event.shiftKey) selectRange(orderedIds, item.id);
                    else if (selectionMode || event.ctrlKey || event.metaKey) toggleSelectItem(item.id);
                    else handleItemClick(item);
                }}>
                <span className={`absolute inset-0 rounded-lg pointer-events-none transition-colors ${selected.has(item.id)
                    ? 'ring-2 ring-inset ring-blue-500' : 'border-2 border-transparent group-hover:border-blue-500'}`}></span>

                <img
                    src={thumbUrl}
                    alt={item.name}
                    width={item.width}
                    height={item.height}
                    className="w-full h-full object-cover block"
                    loading={isPriority ? "eager" : "lazy"}
                    decoding="async"
                    fetchPriority={isHighPriority ? "high" : "auto"}
                    onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = FALLBACK_THUMB;
                    }}
                    style={{
                        ...(layout === 'justified' ? { height: '100%', width: '100%', objectFit: 'cover' } : {}),
                        ...(layout === 'masonry' ? { height: 'auto', width: '100%' } : {}),
                        ...(layout === 'grid' ? { aspectRatio: '1/1', width: '100%', objectFit: 'cover' } : {})
                    }}
                />

                {isVideo && (
                    <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 bg-black/40 backdrop-blur-sm rounded-full flex items-center justify-center pointer-events-none">
                        <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white ml-0.5" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                    </span>
                )}
                {isAudio && (
                    <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 bg-black/40 backdrop-blur-sm rounded-full flex items-center justify-center pointer-events-none">
                        <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" aria-hidden="true"><path d="M12 3v9.28a4.39 4.39 0 0 0-1.5-.28 4.5 4.5 0 1 0 4.5 4.5V6h3V3z" /></svg>
                    </span>
                )}

                <span className="absolute bottom-1 right-1 px-1.5 py-0.5 bg-black/60 rounded text-[10px] text-white font-medium uppercase opacity-0 group-hover:opacity-100 transition-opacity">
                    {item.ext}
                </span>
                </button>
            </div>
        );
    };

    return (
        <div ref={containerRef} className="w-full min-h-full p-4">
            {isScanning && !isLockedView && (
                <div
                    role="status"
                    aria-live="polite"
                    className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-blue-200 dark:border-blue-800/70 bg-blue-50/90 dark:bg-blue-950/60 px-4 py-3 text-sm text-blue-900 dark:text-blue-100 shadow-sm"
                >
                    <span className="h-4 w-4 shrink-0 rounded-full border-2 border-blue-400/40 border-t-blue-500 animate-spin" aria-hidden="true" />
                    <div className="flex-1 min-w-0">
                        <span className="font-semibold">
                            {scan.phase === 'requesting'
                                ? 'Starting library scan…'
                                : scan.scannedCount > 0
                                    ? `Indexing library… (${scan.scannedCount.toLocaleString()} items scanned so far)`
                                    : 'Indexing library…'}
                        </span>
                        <span className="ml-2 text-blue-700/90 dark:text-blue-200/80">
                            Not all items are visible yet — this view will refresh automatically when scanning finishes.
                        </span>
                    </div>
                </div>
            )}
            {selectedIds.length > 0 && !isLockedView && <BulkActions ids={selectedIds} orderedIds={orderedIds} />}
            {isLockedView ? (
                <LockScreen key={protectedFolder?.id ?? filters.folderId} protectedFolder={protectedFolder} />
            ) : items.length === 0 && gridError ? (
                <div className="w-full h-[60vh] flex flex-col items-center justify-center text-zinc-500" role="alert">
                    <h3 className="text-xl font-medium text-zinc-700 dark:text-zinc-300 mb-1">Couldn't load images</h3>
                    <p className="text-sm mb-4">{gridError.message}</p>
                    <button type="button" onClick={handleRetry} className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm hover:bg-blue-500">Retry</button>
                </div>
            ) : items.length === 0 && !loading && isScanning ? (
                <div className="w-full h-[60vh] flex flex-col items-center justify-center text-center text-zinc-500 dark:text-zinc-400 px-4" role="status" aria-live="polite">
                    <span className="h-10 w-10 mb-4 rounded-full border-4 border-blue-400/30 border-t-blue-500 animate-spin" aria-hidden="true" />
                    <h3 className="text-xl font-medium text-zinc-700 dark:text-zinc-200 mb-1">
                        {scan.scannedCount > 0
                            ? `Scanning library… (${scan.scannedCount.toLocaleString()} items indexed)`
                            : 'Scanning library…'}
                    </h3>
                    <p className="text-sm max-w-md">Your items are being indexed for the first time and will appear automatically once the scan completes.</p>
                </div>
            ) : items.length === 0 && !loading ? (
                <div className="w-full h-[60vh] flex flex-col items-center justify-center text-zinc-500">
                    <svg className="w-16 h-16 mb-4 text-zinc-300 dark:text-zinc-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" />
                    </svg>
                    <h3 className="text-xl font-medium text-zinc-700 dark:text-zinc-300 mb-1">No images found</h3>
                    <p className="text-sm">Try adjusting your filters or search terms.</p>
                </div>
            ) : layout === 'justified' ? (
                <div className="flex flex-col" style={{ gap: JUSTIFIED_GAP }}>
                    {justifiedRows?.map(row => (
                        <div key={row.items[0].id} className="flex" style={{ gap: JUSTIFIED_GAP }}>
                            {row.items.map((item, i) => renderItem(item, row.start + i, row.height))}
                        </div>
                    ))}
                </div>
            ) : layout === 'grid' ? (
                <div
                    className="grid gap-4"
                    style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${zoom}px), 1fr))` }}
                >
                    {items.map((item, i) => renderItem(item, i))}
                </div>
            ) : (
                <Masonry
                    breakpointCols={masonryColumns(containerWidth, zoom)}
                    className="flex w-auto -ml-4"
                    columnClassName="pl-4 bg-clip-padding"
                >
                    {items.map((item, i) => renderItem(item, i))}
                </Masonry>
            )}

            <div id="react-sentinel" className="h-10 w-full flex justify-center items-center mt-4">
                {loading && <div role="status"><span className="sr-only">Loading items</span><div className="border-4 border-zinc-200 border-t-blue-500 rounded-full w-8 h-8 animate-spin" /></div>}
                {gridError && items.length > 0 && (
                    <div className="flex items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400" role="alert">
                        <span>{gridError.message}</span>
                        <button type="button" onClick={handleRetry} className="px-3 py-1 rounded-lg bg-blue-600 text-white hover:bg-blue-500">Retry</button>
                    </div>
                )}
            </div>

            <Modal
                item={selectedItemIndex !== null ? items[selectedItemIndex] : null}
                nextItem={nextItem}
                prevItem={prevItem}
                isOpen={selectedItemIndex !== null}
                onClose={handleCloseModal}
                onNext={handleNext}
                onPrev={handlePrev}
                hasNext={canNavigate}
                hasPrev={canNavigate}
                navStatus={navStatus}
                onRetryNav={handleRetryNav}
                onCancelNav={handleCancelNav}
            />
        </div>
    );
}
