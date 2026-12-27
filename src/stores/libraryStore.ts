import { atom, map } from 'nanostores';
import { createSavedView, loadSavedViews, persistSavedViews, MAX_SAVED_VIEWS, type SavedView } from '../lib/savedViews';
import { DEFAULT_THEME, THEME_STORAGE_KEY, type Theme } from '../lib/theme';
import { clampZoom, getBrowserStorage, readSavedPreferences } from '../lib/preferences';
import { ScanClient, type ScanUiState } from '../lib/scanClient';
import { DEFAULT_CUSTOM_RATIO, cycleInclude, toggleExclude, type CustomRatio, type ShapeKey } from '../lib/itemFacets';

export interface Folder {
    id: string;
    name: string;
    description: string;
    children: Folder[];
    hasPassword?: boolean;
    passwordTips?: string;
    iconColor?: string;
}

export interface TagGroup {
    id: string;
    name: string;
    tags: string[];
    color?: string;
}

export type SortBy = 'modificationTime' | 'btime' | 'name' | 'ext' | 'size' | 'dimensions' | 'star' | 'duration';
export type SortOrder = 'asc' | 'desc';
export type LayoutMode = 'masonry' | 'justified' | 'grid';

export interface FilterState {
    search: string;
    folderId: string | null;
    includedTags: string[];
    excludedTags: string[];
    tagRule: 'all' | 'any';
    star?: 'unrated' | '1+' | '2+' | '3+' | '4+' | '5' | null;
    color: string | null;
    colorAccuracy: number;
    sortBy: SortBy;
    sortOrder: SortOrder;
    specialFilter: 'uncategorized' | 'untagged' | 'random' | 'trash' | null;
    randomSeed?: string | null;
    recursive: boolean;
    includedShapes: ShapeKey[];
    excludedShapes: ShapeKey[];
    /** Committed custom ratio (always sent so the Custom count exists before selection). */
    customRatio: CustomRatio;
    /** Lowercase extension keys, no dot; '' = no extension. */
    includedTypes: string[];
    excludedTypes: string[];
}

// State Atoms
export const selectionModeStore = atom<boolean>(false);
export const selectedIdsStore = atom<string[]>([]);
export const lastSelectedIdStore = atom<string | null>(null);
export const savedViewsStore = atom<SavedView[]>(loadSavedViews());

export function clearSelection() {
    selectedIdsStore.set([]);
    lastSelectedIdStore.set(null);
}

export function toggleSelectionMode() {
    selectionModeStore.set(!selectionModeStore.get());
    if (!selectionModeStore.get()) clearSelection();
}

export function toggleSelectItem(id: string) {
    const ids = selectedIdsStore.get();
    selectedIdsStore.set(ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]);
    lastSelectedIdStore.set(id);
}

export function selectRange(orderedIds: string[], targetId: string) {
    const anchor = lastSelectedIdStore.get();
    const start = anchor === null ? -1 : orderedIds.indexOf(anchor);
    const end = orderedIds.indexOf(targetId);
    if (end < 0) return;
    const range = start < 0 ? [targetId] : orderedIds.slice(Math.min(start, end), Math.max(start, end) + 1);
    selectedIdsStore.set([...new Set([...selectedIdsStore.get(), ...range])]);
    if (start < 0) lastSelectedIdStore.set(targetId);
}

export function selectAllLoaded(orderedIds: string[]) {
    selectedIdsStore.set([...new Set(orderedIds)]);
    lastSelectedIdStore.set(orderedIds.at(-1) ?? null);
}

function updateSavedViews(views: SavedView[]) {
    savedViewsStore.set(views);
    persistSavedViews(views);
}

export function saveCurrentView(name: string) {
    const view = createSavedView(name, { ...filtersStore.get() });
    updateSavedViews([view, ...savedViewsStore.get()].slice(0, MAX_SAVED_VIEWS));
}

const VALID_SORT_BY: ReadonlySet<SortBy> = new Set([
    'btime', 'modificationTime', 'name', 'ext', 'size', 'dimensions', 'star', 'duration'
]);
const VALID_SPECIAL: ReadonlySet<NonNullable<FilterState['specialFilter']>> = new Set([
    'uncategorized', 'untagged', 'random', 'trash'
]);
const VALID_STARS: ReadonlySet<NonNullable<FilterState['star']>> = new Set([
    'unrated', '1+', '2+', '3+', '4+', '5'
]);

function stringArray(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    return value.filter((v): v is string => typeof v === 'string');
}

function sanitizeSavedFilters(raw: Record<string, unknown>): Partial<FilterState> {
    const out: Partial<FilterState> = {};
    if (raw.search === '' || typeof raw.search === 'string') out.search = raw.search;
    if (raw.folderId === null || typeof raw.folderId === 'string') out.folderId = raw.folderId;
    if (typeof raw.recursive === 'boolean') out.recursive = raw.recursive;
    if (raw.specialFilter === null || (typeof raw.specialFilter === 'string' && VALID_SPECIAL.has(raw.specialFilter as NonNullable<FilterState['specialFilter']>))) {
        out.specialFilter = raw.specialFilter as FilterState['specialFilter'];
    }
    const incTags = stringArray(raw.includedTags);
    if (incTags) out.includedTags = incTags;
    const excTags = stringArray(raw.excludedTags);
    if (excTags) out.excludedTags = excTags;
    if (raw.tagRule === 'all' || raw.tagRule === 'any') out.tagRule = raw.tagRule;
    if (raw.color === null || typeof raw.color === 'string') out.color = raw.color;
    if (typeof raw.colorAccuracy === 'number' && Number.isFinite(raw.colorAccuracy)) {
        out.colorAccuracy = Math.min(100, Math.max(0, raw.colorAccuracy));
    }
    const incShapes = stringArray(raw.includedShapes);
    if (incShapes) out.includedShapes = incShapes as ShapeKey[];
    const excShapes = stringArray(raw.excludedShapes);
    if (excShapes) out.excludedShapes = excShapes as ShapeKey[];
    const incTypes = stringArray(raw.includedTypes);
    if (incTypes) out.includedTypes = incTypes;
    const excTypes = stringArray(raw.excludedTypes);
    if (excTypes) out.excludedTypes = excTypes;
    if (raw.star === null || (typeof raw.star === 'string' && VALID_STARS.has(raw.star as NonNullable<FilterState['star']>))) {
        out.star = raw.star as FilterState['star'];
    }
    if (typeof raw.sortBy === 'string' && VALID_SORT_BY.has(raw.sortBy as SortBy)) {
        out.sortBy = raw.sortBy as SortBy;
    }
    if (raw.sortOrder === 'asc' || raw.sortOrder === 'desc') out.sortOrder = raw.sortOrder;
    if (raw.customRatio && typeof raw.customRatio === 'object') {
        const { width, height } = raw.customRatio as { width?: unknown; height?: unknown };
        if (typeof width === 'number' && Number.isInteger(width) && width >= 1 && width <= 10000
            && typeof height === 'number' && Number.isInteger(height) && height >= 1 && height <= 10000) {
            out.customRatio = { width, height };
        }
    }
    return out;
}

export function applySavedView(view: SavedView) {
    const safe = sanitizeSavedFilters(view.filters);
    filtersStore.set({ ...filtersStore.get(), ...safe });
}

export function deleteSavedView(id: string) {
    updateSavedViews(savedViewsStore.get().filter(view => view.id !== id));
}

export const foldersStore = atom<Folder[]>([]);
export const tagsStore = atom<string[]>([]);
export const tagCountsStore = atom<Record<string, number>>({});
// Tags present in the current view context (folder/special filter); null = no context yet
export const relevantTagsStore = atom<string[] | null>(null);
export const relevantTagCountsStore = atom<Record<string, number> | null>(null);
export const tagsGroupsStore = atom<TagGroup[]>([]);
export const lockedFoldersStore = atom<Set<string>>(new Set());
export const unlockedFoldersStore = atom<Set<string>>(new Set()); // Session unlocks (matches server cookie)
// Server lock metadata readiness (/api/meta `ready`); null = not reported yet.
// The grid refreshes when this changes, since /api/items answers 503 until ready.
export const libraryReadyStore = atom<boolean | null>(null);
// Bumped when server data changed under the current view (e.g. a rescan finished);
// the grid reloads page 1 through its controller without touching filters.
export const gridRevisionStore = atom<number>(0);
export const bumpGridRevision = () => gridRevisionStore.set(gridRevisionStore.get() + 1);
export const layoutStore = atom<LayoutMode>('masonry');
export const sidebarOpenStore = atom<boolean>(false);
export const themeStore = atom<Theme>(DEFAULT_THEME);
export const zoomLevelStore = atom<number>(200); // Pixels, e.g. 50 to 600
export const recentColorsStore = atom<string[]>([]); // Array of hex codes

// Filter Map
export const filtersStore = map<Required<FilterState>>({
    search: '',
    folderId: null,
    includedTags: [],
    excludedTags: [],
    tagRule: 'all',
    star: null,
    color: null,
    colorAccuracy: 60, // Default threshold
    sortBy: 'modificationTime',
    sortOrder: 'desc',
    specialFilter: null,
    randomSeed: null,
    recursive: false,
    includedShapes: [],
    excludedShapes: [],
    customRatio: DEFAULT_CUSTOM_RATIO,
    includedTypes: [],
    excludedTypes: []
});

// Facet counts for the current view context; null = unavailable (loading,
// failed, or a view that does not fetch) — never the previous context's counts.
export const shapeCountsStore = atom<Record<ShapeKey, number> | null>(null);
export const typeCountsStore = atom<Record<string, number> | null>(null);

// Actions
export const setSidebarOpen = (open: boolean) => sidebarOpenStore.set(open);
export const toggleSidebar = () => sidebarOpenStore.set(!sidebarOpenStore.get());
export const setZoom = (zoom: number) => {
    if (!Number.isFinite(zoom)) return;
    zoom = clampZoom(zoom);
    zoomLevelStore.set(zoom);
    try { localStorage.setItem('library_zoom', zoom.toString()); } catch { /* storage blocked: session-only */ }
};

export const toggleTheme = () => {
    const newTheme = themeStore.get() === 'light' ? 'dark' : 'light';
    themeStore.set(newTheme);
    try {
        localStorage.setItem(THEME_STORAGE_KEY, newTheme);
    } catch (e) { /* storage blocked: toggle still applies for this session */ }
    if (newTheme === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
};


// Actions
export const metaErrorStore = atom<string | null>(null);
export interface PublicLibrary {
    id: string;
    name: string;
}

export const librariesStore = atom<PublicLibrary[]>([]);
export const activeLibraryIdStore = atom<string | null>(null);
let librariesGeneration = 0;

export async function fetchLibraries() {
    const generation = ++librariesGeneration;
    const res = await fetch('/api/libraries');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (generation !== librariesGeneration) return;
    activeLibraryIdStore.set(data.activeLibraryId ?? data.activeId ?? null);
    librariesStore.set(data.libraries);
}

export async function switchLibrary(libraryId: string) {
    const res = await fetch('/api/libraries/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ libraryId }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    ++librariesGeneration;
    activeLibraryIdStore.set(libraryId);
    getScanClient().reconnect();
    clearSelection();
    clearFilters();
    bumpGridRevision();
    await fetchMetadata();
}

let metadataGeneration = 0;
export async function fetchMetadata() {
    const generation = ++metadataGeneration;
    try {
        const res = await fetch('/api/meta');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (generation !== metadataGeneration) return;
        if (typeof data.ready === 'boolean' && data.ready !== libraryReadyStore.get()) {
            libraryReadyStore.set(data.ready);
        }
        foldersStore.set(data.folders || []);
        tagsStore.set(data.tags || []);
        tagCountsStore.set(data.tagCounts || {});
        tagsGroupsStore.set(data.tagsGroups || []);
        lockedFoldersStore.set(new Set(data.lockedFolderIds || []));
        // Only replace the set when membership actually changed, so listeners
        // (e.g. the grid's refetch effect) don't fire for an identical set
        const nextUnlocked = new Set<string>(data.unlockedFolderIds || []);
        const currUnlocked = unlockedFoldersStore.get();
        if (nextUnlocked.size !== currUnlocked.size || [...nextUnlocked].some(id => !currUnlocked.has(id))) {
            unlockedFoldersStore.set(nextUnlocked);
        }
        metaErrorStore.set(null);
    } catch (err) {
        if (generation !== metadataGeneration) return;
        metaErrorStore.set('Could not load library details.');
        console.error('Failed to fetch metadata:', err);
    }
}

// Rescan: one shared client (event stream + status polling + cooldown) for every
// component that shows or triggers scans.
export const scanStateStore = atom<ScanUiState>({
    phase: 'idle', scannedCount: 0, totalItems: null, notice: null,
    cooldownSeconds: 0, polling: false, canStart: true,
});

let scanClient: ScanClient | null = null;
function getScanClient(): ScanClient {
    if (!scanClient) {
        scanClient = new ScanClient({
            fetchFn: (url, init) => fetch(url, init),
            createEventSource: url => (typeof EventSource === 'undefined' ? null : new EventSource(url)),
            schedule: (fn, ms) => {
                const id = setTimeout(fn, ms);
                return () => clearTimeout(id);
            },
            now: () => Date.now(),
            // Metadata first so lock state is fresh before the grid reloads.
            onScanComplete: async () => {
                await fetchMetadata();
                bumpGridRevision();
            },
            onChange: state => scanStateStore.set(state),
        });
    }
    return scanClient;
}

/** Mount-time subscription; returns the detach function (closes stream/polling when last). */
export const attachScanMonitor = (): (() => void) => getScanClient().attach();
export const startLibraryRescan = (): Promise<void> => getScanClient().start();
export const dismissScanNotice = (): void => getScanClient().dismissNotice();

export function setSearch(search: string) {
    filtersStore.setKey('search', search);
}

export function setFolderId(folderId: string | null) {
    filtersStore.set({ ...filtersStore.get(), folderId, specialFilter: null, randomSeed: null });
}

export function setSortBy(sortBy: SortBy) {
    filtersStore.setKey('sortBy', sortBy);
}

export function setSortOrder(sortOrder: SortOrder) {
    filtersStore.setKey('sortOrder', sortOrder);
}

export function setLayout(layout: LayoutMode) {
    layoutStore.set(layout);
    try { localStorage.setItem('library_layout', layout); } catch { /* storage blocked: session-only */ }
}

export function toggleTag(tag: string) {
    const s = filtersStore.get();
    const next = cycleInclude({ included: s.includedTags, excluded: s.excludedTags }, tag);
    filtersStore.set({ ...s, includedTags: next.included, excludedTags: next.excluded });
}

export function toggleTagExclude(tag: string) {
    const s = filtersStore.get();
    const next = toggleExclude({ included: s.includedTags, excluded: s.excludedTags }, tag);
    filtersStore.set({ ...s, includedTags: next.included, excludedTags: next.excluded });
}

// Shape / type filters. Each action replaces include+exclude in ONE store update
// so no intermediate contradictory state is ever observed or fetched.
export function toggleShape(key: ShapeKey) {
    const s = filtersStore.get();
    const next = cycleInclude({ included: s.includedShapes, excluded: s.excludedShapes }, key);
    filtersStore.set({ ...s, includedShapes: next.included, excludedShapes: next.excluded });
}

export function toggleShapeExclude(key: ShapeKey) {
    const s = filtersStore.get();
    const next = toggleExclude({ included: s.includedShapes, excluded: s.excludedShapes }, key);
    filtersStore.set({ ...s, includedShapes: next.included, excludedShapes: next.excluded });
}

export function toggleType(key: string) {
    const s = filtersStore.get();
    const next = cycleInclude({ included: s.includedTypes, excluded: s.excludedTypes }, key);
    filtersStore.set({ ...s, includedTypes: next.included, excludedTypes: next.excluded });
}

export function toggleTypeExclude(key: string) {
    const s = filtersStore.get();
    const next = toggleExclude({ included: s.includedTypes, excluded: s.excludedTypes }, key);
    filtersStore.set({ ...s, includedTypes: next.included, excludedTypes: next.excluded });
}

export function clearShapeFilter() {
    filtersStore.set({ ...filtersStore.get(), includedShapes: [], excludedShapes: [] });
}

export function clearTypeFilter() {
    filtersStore.set({ ...filtersStore.get(), includedTypes: [], excludedTypes: [] });
}

/** Commit a validated custom ratio (the pair changes atomically). */
export function setCustomRatio(ratio: CustomRatio) {
    const current = filtersStore.get().customRatio;
    if (current.width === ratio.width && current.height === ratio.height) return;
    filtersStore.setKey('customRatio', { width: ratio.width, height: ratio.height });
}

export function clearFilters() {
    setSpecialFilter(null);
}

/** Switch view and reset filters. Selecting Random again reshuffles (always a new seed). */
export function setSpecialFilter(specialFilter: FilterState['specialFilter']) {
    const max = 2147483647;
    let randomSeed: string | null = null;
    if (specialFilter === 'random') {
        const seed = Math.floor(Math.random() * max) + 1;
        randomSeed = String(seed) === filtersStore.get().randomSeed ? String(seed % max + 1) : String(seed);
    }
    resetFilters({ folderId: null, specialFilter, randomSeed });
}

/** Reset search and filters but stay in the current folder / special view. */
export function clearActiveFilters() {
    resetFilters({});
}

function resetFilters(view: Partial<Pick<FilterState, 'folderId' | 'specialFilter' | 'randomSeed'>>) {
    // One update for every reset field (sort preferences are kept: they are
    // usually persistent choices)
    filtersStore.set({
        ...filtersStore.get(),
        search: '',
        ...view,
        includedTags: [],
        excludedTags: [],
        tagRule: 'all',
        star: null,
        color: null,
        colorAccuracy: 60,
        includedShapes: [],
        excludedShapes: [],
        customRatio: DEFAULT_CUSTOM_RATIO,
        includedTypes: [],
        excludedTypes: [],
    });
}

export function addRecentColor(hex: string) {
    const current = recentColorsStore.get();
    const filtered = current.filter(c => c !== hex);
    // Keep max 10 recent colors
    recentColorsStore.set([hex, ...filtered].slice(0, 10));
    try { localStorage.setItem('library_recent_colors', JSON.stringify(recentColorsStore.get())); } catch { /* storage blocked: session-only */ }
}

export function markFoldersUnlocked(ids: string[]) {
    ++metadataGeneration;
    const next = new Set(unlockedFoldersStore.get());
    ids.forEach(id => next.add(id));
    unlockedFoldersStore.set(next);
}

export function markFoldersLocked(ids: string[]) {
    ++metadataGeneration;
    const next = new Set(unlockedFoldersStore.get());
    ids.forEach(id => next.delete(id));
    unlockedFoldersStore.set(next);
}

export function toggleRecursive() {
    const current = filtersStore.get().recursive;
    filtersStore.setKey('recursive', !current);
}

// Initial client-side setup
if (typeof window !== 'undefined') {
    // Theme first and independent of storage: the inline head bootstrap in index.astro
    // already resolved saved > env > dark onto the root class.
    themeStore.set(document.documentElement.classList.contains('dark') ? 'dark' : 'light');

    // Every storage read is guarded; blocked storage keeps the defaults.
    const saved = readSavedPreferences(getBrowserStorage());
    if (saved.layout) layoutStore.set(saved.layout);
    if (saved.zoom !== null) zoomLevelStore.set(saved.zoom);
    if (saved.recentColors) recentColorsStore.set(saved.recentColors);
}
