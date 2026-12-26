import React, { useState, useRef, useEffect } from 'react';
import { useStore } from '@nanostores/react';
import {
    filtersStore,
    selectionModeStore,
    toggleSelectionMode,
    sidebarOpenStore,
    clearActiveFilters,
    toggleShape,
    toggleType,
    layoutStore,
    themeStore,
    toggleTheme,
    toggleSidebar,
    setSearch,
    setSortBy,
    setSortOrder,
    setLayout,
    toggleTag,
    zoomLevelStore,
    setZoom,
    type SortBy,
    addRecentColor,
    foldersStore,
    setFolderId
} from '../stores/libraryStore';

import LibraryColorPicker from './LibraryColorPicker';
import ShortcutHelpModal from './ShortcutHelpModal';
import StarFilter, { ratingLabels } from './StarFilter';
import ShapeFilter from './ShapeFilter';
import TypeFilter from './TypeFilter';
import TagFilterPopover from './TagFilterPopover';
import { buildBreadcrumbs } from '../lib/folderPaths';

// Icons
const ColorPaletteIcon = () => (
    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
        <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
        <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
        <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
        <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
    </svg>
);


export default function Header() {
    const selectionMode = useStore(selectionModeStore);
    const filters = useStore(filtersStore);
    const layout = useStore(layoutStore);
    const zoom = useStore(zoomLevelStore);
    const theme = useStore(themeStore);
    const folders = useStore(foldersStore);
    const crumbs = buildBreadcrumbs(folders, filters);

    const [isTagPopoverOpen, setIsTagPopoverOpen] = useState(false);
    const [isColorPopoverOpen, setIsColorPopoverOpen] = useState(false);
    const [isViewOptionsOpen, setIsViewOptionsOpen] = useState(false);
    useEffect(() => {
        if (!isViewOptionsOpen) return;
        const dismiss = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setIsViewOptionsOpen(false);
        };
        document.addEventListener('keydown', dismiss);
        return () => document.removeEventListener('keydown', dismiss);
    }, [isViewOptionsOpen]);

    const popoverRef = useRef<HTMLDivElement>(null);
    const colorPopoverRef = useRef<HTMLDivElement>(null);

    const [filterBarOpen, setFilterBarOpen] = useState(true);
    const [openFacet, setOpenFacet] = useState<'shape' | 'types' | 'star' | null>(null);
    const setFacetOpen = (which: 'shape' | 'types' | 'star') => (open: boolean) => {
        setOpenFacet(open ? which : null);
        if (open) {
            setIsTagPopoverOpen(false);
            setIsColorPopoverOpen(false);
        }
    };
    const facetChips = (
        <>
            <ShapeFilter open={openFacet === 'shape'} onOpenChange={setFacetOpen('shape')} />
            <StarFilter open={openFacet === 'star'} onOpenChange={setFacetOpen('star')} />
            <TypeFilter open={openFacet === 'types'} onOpenChange={setFacetOpen('types')} />
        </>
    );

    // Close popover when clicking outside
    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
                setIsTagPopoverOpen(false);
            }
            if (colorPopoverRef.current && !colorPopoverRef.current.contains(event.target as Node)) {
                setIsColorPopoverOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
        };
    }, []);

    const sidebarOpen = useStore(sidebarOpenStore);
    const searchRef = useRef<HTMLInputElement>(null);
    const [helpOpen, setHelpOpen] = useState(false);
    useEffect(() => {
        const handleShortcut = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.key === 'Escape' && isColorPopoverOpen) {
                setIsColorPopoverOpen(false);
                colorPopoverRef.current?.querySelector('button')?.focus();
                return;
            }
            if (event.key !== '/' && event.key !== '?') return;
            const target = event.target;
            if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
            if (document.querySelector('dialog[open]')) return;
            event.preventDefault();
            setOpenFacet(null);
            setIsTagPopoverOpen(false);
            setIsColorPopoverOpen(false);
            setIsViewOptionsOpen(false);
            if (event.key === '?') setHelpOpen(true);
            else if (!document.querySelector('[aria-modal="true"]')) searchRef.current?.focus();
        };
        window.addEventListener('keydown', handleShortcut);
        return () => window.removeEventListener('keydown', handleShortcut);
    }, [isColorPopoverOpen]);

    const [searchDraft, setSearchDraft] = useState(filters.search);
    useEffect(() => {
        setSearchDraft(filters.search);
    }, [filters.search, filters.specialFilter, filters.randomSeed]);

    useEffect(() => {
        if (searchDraft === filters.search) return;
        const timer = setTimeout(() => setSearch(searchDraft), 200);
        return () => clearTimeout(timer);
    }, [searchDraft, filters.search]);

    const clearSearch = () => {
        setSearchDraft('');
        setSearch('');
    };
    const chips: { label: string; remove: () => void }[] = [];
    if (filters.search) chips.push({ label: `Search: ${filters.search}`, remove: clearSearch });
    if (filters.star) chips.push({ label: `Rating: ${ratingLabels[filters.star]}`, remove: () => filtersStore.setKey('star', null) });
    if (filters.color) chips.push({ label: `Color: ${filters.color}`, remove: () => filtersStore.setKey('color', null) });
    function addChips<T extends string>(kind: string, values: T[], toggle: (value: T) => void) {
        for (const value of values) {
            chips.push({ label: `${kind}: ${value || 'No extension'}`, remove: () => toggle(value) });
        }
    }
    addChips('Tag', filters.includedTags, toggleTag);
    addChips('Excluded tag', filters.excludedTags, toggleTag);
    addChips('Shape', filters.includedShapes, toggleShape);
    addChips('Excluded shape', filters.excludedShapes, toggleShape);
    addChips('Type', filters.includedTypes, toggleType);
    addChips('Excluded type', filters.excludedTypes, toggleType);

    return (
        <header className="w-full bg-white dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-700 box-border z-20 sticky top-0">
        <div className="w-full h-14 flex items-center px-2 md:px-4 gap-1 md:gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)]">
            {/* Left: Breadcrumbs */}
            <div className="flex flex-1 min-w-0 items-center gap-1">
                <button type="button"
                    className="md:hidden p-2 -ml-2 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-md"
                    onClick={() => toggleSidebar()}
                    aria-expanded={sidebarOpen}
                    aria-controls="library-sidebar"
                    title="Toggle Sidebar"
                    aria-label="Toggle sidebar"
                >
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16"></path></svg>
                </button>
                <nav aria-label="Breadcrumb" className="min-w-0">
                    <ol className="flex items-center gap-1 text-sm md:text-base font-semibold text-zinc-800 dark:text-zinc-100 min-w-0">
                        {crumbs.map((crumb, i) => (
                            <li key={crumb.key} className="hidden sm:flex last:flex items-center gap-1 min-w-0">
                                {i > 0 && <span className="hidden sm:inline text-zinc-400 font-normal" aria-hidden="true">/</span>}
                                {crumb.navigable ? (
                                    <button
                                        type="button"
                                        onClick={() => setFolderId(crumb.folderId)}
                                        className="truncate max-w-[10rem] rounded px-1 text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                                    >
                                        {crumb.label}
                                    </button>
                                ) : (
                                    <span className="truncate max-w-[16rem] px-1" aria-current={crumb.current ? 'page' : undefined}>
                                        {crumb.label}
                                    </span>
                                )}
                            </li>
                        ))}
                    </ol>
                </nav>
                <button type="button" aria-pressed={selectionMode} onClick={toggleSelectionMode}
                    className={`shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${selectionMode
                        ? 'bg-blue-600 text-white' : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700'}`}>
                    Select
                </button>
            </div>

            {/* Zoom Slider */}
            <div className="hidden lg:flex shrink-0 items-center gap-1.5">
                <button
                    type="button"
                    onClick={() => setZoom(zoom - 25)}
                    disabled={zoom <= 50}
                    className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Zoom out"
                    aria-label="Zoom out"
                >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 12H9m12 0a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                </button>
                <input
                    type="range"
                    min="50"
                    max="600"
                    value={zoom}
                    onChange={(e) => setZoom(parseInt(e.target.value))}
                    className="w-24 h-1 bg-zinc-200 dark:bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-blue-500"
                    title="Zoom"
                    aria-label="Thumbnail size"
                />
                <button
                    type="button"
                    onClick={() => setZoom(zoom + 25)}
                    disabled={zoom >= 600}
                    className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Zoom in"
                    aria-label="Zoom in"
                >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 9v3m0 0v3m0-3h3m-3 0H9m12 0a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                </button>
            </div>

            {/* Right: Controls */}
            <div className="flex items-center justify-end gap-1 md:gap-2">

                {/* Desktop Controls (Hidden below xl so tablet headers never crowd) */}
                <div className="hidden xl:flex items-center gap-3">
                    {/* Layout Toggle */}
                    <div className="flex bg-zinc-100 dark:bg-zinc-800 rounded p-0.5">
                        <button type="button"
                            className={`p-1.5 rounded ${layout === 'masonry' ? 'bg-white dark:bg-zinc-800 shadow-sm text-blue-500' : 'text-zinc-500 hover:text-zinc-700 dark:text-zinc-400'}`}
                            onClick={() => setLayout('masonry')}
                            title="Waterfall"
                            aria-label="Waterfall layout"
                            aria-pressed={layout === 'masonry'}
                        >
                            <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h6v12H3zm8 0h6v6h-6zm0 8h6v4h-6zm8-8h6v4h-6zm0 6h6v6h-6z" opacity="1" /></svg>
                        </button>
                        <button type="button"
                            className={`p-1.5 rounded ${layout === 'justified' ? 'bg-white dark:bg-zinc-800 shadow-sm text-blue-500' : 'text-zinc-500 hover:text-zinc-700 dark:text-zinc-400'}`}
                            onClick={() => setLayout('justified')}
                            title="Justified"
                            aria-label="Justified layout"
                            aria-pressed={layout === 'justified'}
                        >
                            <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18v4H3zm0 6h8v4H3zm10 0h8v4h-8zm-10 6h18v4H3z" /></svg>
                        </button>
                        <button type="button"
                            className={`p-1.5 rounded ${layout === 'grid' ? 'bg-white dark:bg-zinc-800 shadow-sm text-blue-500' : 'text-zinc-500 hover:text-zinc-700 dark:text-zinc-400'}`}
                            onClick={() => setLayout('grid')}
                            title="Grid"
                            aria-label="Grid layout"
                            aria-pressed={layout === 'grid'}
                        >
                            <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h4v4H4zm6 0h4v4h-4zm6 0h4v4h-4zM4 10h4v4H4zm6 0h4v4h-4zm6 0h4v4h-4zM4 16h4v4H4zm6 0h4v4h-4zm6 0h4v4h-4z" /></svg>
                        </button>
                    </div>

                    {/* Sort */}
                    <select
                        value={filters.sortBy}
                        onChange={(e) => setSortBy(e.target.value as SortBy)}
                        className="bg-transparent dark:bg-zinc-900 text-sm font-medium text-zinc-600 dark:text-zinc-300 focus:outline-none cursor-pointer"
                        aria-label="Sort by"
                    >
                        <option className="dark:bg-zinc-900" value="btime">Date Added</option>
                        <option className="dark:bg-zinc-900" value="modificationTime">Date Modified</option>
                        <option className="dark:bg-zinc-900" value="name">Title</option>
                        <option className="dark:bg-zinc-900" value="ext">Extension</option>
                        <option className="dark:bg-zinc-900" value="size">File Size</option>
                        <option className="dark:bg-zinc-900" value="dimensions">Dimensions</option>
                        <option className="dark:bg-zinc-900" value="star">Rating</option>
                        <option className="dark:bg-zinc-900" value="duration">Duration</option>
                    </select>

                    <button type="button"
                        onClick={() => setSortOrder(filters.sortOrder === 'asc' ? 'desc' : 'asc')}
                        className="p-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded text-zinc-600 dark:text-zinc-300"
                        title={filters.sortOrder === 'asc' ? 'Ascending' : 'Descending'}
                        aria-label={filters.sortOrder === 'asc' ? 'Sort ascending' : 'Sort descending'}
                    >
                        {filters.sortOrder === 'asc' ? (
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 20h18M5 14l7-7 7 7" /></svg>
                        ) : (
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 4h18M5 10l7 7 7-7" /></svg>
                        )}
                    </button>
                </div>

                <button type="button" aria-label="Toggle filter bar" title="Toggle filter bar"
                    aria-controls="library-filters" aria-expanded={filterBarOpen}
                    className={`p-2 rounded-md ${filterBarOpen || chips.length
                        ? 'bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400'
                        : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                    onClick={() => {
                        setOpenFacet(null);
                        setIsColorPopoverOpen(false);
                        setIsTagPopoverOpen(false);
                        setFilterBarOpen(open => !open);
                    }}
                >
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                        <path d="M3 4h18l-7 9v6l-4 2v-8z" />
                    </svg>
                </button>

                {/* Search Bar */}
                <div className="w-[38vw] sm:w-48 2xl:w-56 relative">
                    <input
                        type="text"
                        ref={searchRef}
                        aria-keyshortcuts="/"
                        placeholder="Search..."
                        className="w-full py-1.5 text-sm pl-8 pr-8 bg-zinc-100 dark:bg-zinc-800 border-none rounded-md text-zinc-800 dark:text-zinc-100 focus:ring-2 focus:ring-blue-500 focus:bg-white dark:focus:bg-zinc-950 transition-colors"
                        value={searchDraft}
                        onChange={(e) => setSearchDraft(e.target.value)}
                        aria-label="Search library"
                    />
                    <button type="button" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"
                        onClick={() => setHelpOpen(true)}
                        className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded text-sm font-semibold text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700">?</button>
                    {helpOpen && <ShortcutHelpModal onClose={() => setHelpOpen(false)} />}
                    <svg className="w-4 h-4 pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path></svg>
                </div>

                {/* Mobile / Tablet View Options Trigger */}
                <div className="xl:hidden relative">
                    <button type="button"
                        className={`p-2 rounded-md ${isViewOptionsOpen ? 'bg-zinc-200 dark:bg-zinc-800 text-blue-500' : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                        onClick={() => setIsViewOptionsOpen(!isViewOptionsOpen)}
                        title="View Options"
                        aria-label="View options"
                        aria-expanded={isViewOptionsOpen}
                    >
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                    </button>

                    {/* Popover */}
                    {isViewOptionsOpen && (
                        <>
                            <div className="fixed inset-0 z-40 bg-transparent" onClick={() => setIsViewOptionsOpen(false)}></div>
                            <div className="absolute top-12 right-0 w-64 max-h-[calc(100dvh-5rem)] overflow-y-auto bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-xl rounded-lg p-4 z-50 flex flex-col gap-4">

                                {/* Layout Section */}
                                <div>
                                    <span className="text-xs font-bold text-zinc-500 uppercase tracking-wider block mb-2">Layout</span>
                                    <div className="flex bg-zinc-100 dark:bg-zinc-800 rounded p-1 w-full">
                                        <button type="button" className={`flex-1 py-1.5 rounded text-xs font-medium ${layout === 'masonry' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`} aria-pressed={layout === 'masonry'} onClick={() => setLayout('masonry')}>Waterfall</button>
                                        <button type="button" className={`flex-1 py-1.5 rounded text-xs font-medium ${layout === 'justified' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`} aria-pressed={layout === 'justified'} onClick={() => setLayout('justified')}>Justified</button>
                                        <button type="button" className={`flex-1 py-1.5 rounded text-xs font-medium ${layout === 'grid' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`} aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}>Grid</button>
                                    </div>
                                </div>

                                {/* Zoom Section */}
                                <div>
                                    <span className="text-xs font-bold text-zinc-500 uppercase tracking-wider block mb-2">Zoom</span>
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => setZoom(zoom - 25)}
                                            disabled={zoom <= 50}
                                            className="p-1 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                                            title="Zoom out"
                                            aria-label="Zoom out"
                                        >
                                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 12H9m12 0a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                        </button>
                                        <input
                                            type="range"
                                            min="50"
                                            max="600"
                                            value={zoom}
                                            onChange={(e) => setZoom(parseInt(e.target.value))}
                                            className="flex-1 h-1.5 bg-zinc-200 dark:bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-blue-500"
                                            aria-label="Thumbnail size"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setZoom(zoom + 25)}
                                            disabled={zoom >= 600}
                                            className="p-1 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                                            title="Zoom in"
                                            aria-label="Zoom in"
                                        >
                                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 9v3m0 0v3m0-3h3m-3 0H9m12 0a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                        </button>
                                    </div>
                                </div>

                                {/* Sort Section */}
                                <div>
                                    <span className="text-xs font-bold text-zinc-500 uppercase tracking-wider block mb-2">Sort</span>
                                    <div className="flex gap-2">
                                        <select
                                            value={filters.sortBy}
                                            onChange={(e) => setSortBy(e.target.value as SortBy)}
                                            className="flex-1 p-1.5 text-sm bg-zinc-100 dark:bg-zinc-800 border-none rounded text-zinc-700 dark:text-zinc-300"
                                            aria-label="Sort by"
                                        >
                                            <option value="btime">Date Added</option>
                                            <option value="modificationTime">Date Modified</option>
                                            <option value="name">Title</option>
                                            <option value="ext">Extension</option>
                                            <option value="size">File Size</option>
                                            <option value="dimensions">Dimensions</option>
                                            <option value="star">Rating</option>
                                            <option value="duration">Duration</option>
                                        </select>
                                        <button type="button"
                                            onClick={() => setSortOrder(filters.sortOrder === 'asc' ? 'desc' : 'asc')}
                                            className="p-1.5 bg-zinc-100 dark:bg-zinc-800 rounded text-zinc-600 dark:text-zinc-300"
                                            aria-label={filters.sortOrder === 'asc' ? 'Sort ascending' : 'Sort descending'}
                                        >
                                            {filters.sortOrder === 'asc' ? (
                                                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 20h18M5 14l7-7 7 7" /></svg>
                                            ) : (
                                                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 4h18M5 10l7 7 7-7" /></svg>
                                            )}
                                        </button>
                                    </div>
                                </div>

                                {/* Theme Section */}
                                <div>
                                    <span className="text-xs font-bold text-zinc-500 uppercase tracking-wider block mb-2">Theme</span>
                                    <div className="flex bg-zinc-100 dark:bg-zinc-800 rounded p-1 w-full">
                                        <button type="button"
                                            className={`flex-1 py-1.5 rounded text-xs font-medium ${theme === 'light' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`}
                                            aria-pressed={theme === 'light'}
                                            onClick={() => theme !== 'light' && toggleTheme()}
                                        >
                                            Light
                                        </button>
                                        <button type="button"
                                            className={`flex-1 py-1.5 rounded text-xs font-medium ${theme === 'dark' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`}
                                            aria-pressed={theme === 'dark'}
                                            onClick={() => theme !== 'dark' && toggleTheme()}
                                        >
                                            Dark
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>

        <div id="library-filters" role="group" aria-label="Library filters" hidden={!filterBarOpen}>
            <div className="flex items-center gap-1 px-2 md:px-4 py-1 overflow-x-auto lg:overflow-visible border-t border-zinc-100 dark:border-zinc-800">
                <div className="relative shrink-0" ref={colorPopoverRef}>
                    <button type="button"
                        className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-md text-zinc-600 dark:text-zinc-300 ${isColorPopoverOpen || filters.color ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`}
                        title="Colors"
                        aria-label="Filter by color"
                        aria-expanded={isColorPopoverOpen}
                        onClick={() => { setOpenFacet(null); setIsTagPopoverOpen(false); setIsColorPopoverOpen(!isColorPopoverOpen); }}
                    >
                        {filters.color ? (
                            <span className="w-5 h-5 rounded-full inline-block border border-zinc-300 dark:border-zinc-700" style={{ backgroundColor: filters.color }}></span>
                        ) : (
                            <ColorPaletteIcon />
                        )}
                        Color
                    </button>

                    {isColorPopoverOpen && (
                        <div className="fixed top-24 left-2 md:left-64 lg:absolute lg:top-10 lg:left-0 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-xl shadow-xl z-50">
                            <LibraryColorPicker
                                currentColor={filters.color}
                                accuracy={filters.colorAccuracy}
                                onSelect={(hex) => {
                                    filtersStore.setKey('color', hex);
                                    if (hex) addRecentColor(hex);
                                }}
                                onAccuracyChange={(acc) => {
                                    filtersStore.setKey('colorAccuracy', acc);
                                }}
                            />
                        </div>
                    )}
                </div>

                <div ref={popoverRef}
                    className="relative shrink-0 [&>button]:text-sm [&>button]:font-medium [&>button]:gap-1.5 [&>button]:after:content-['Tags'] [&>button>span]:order-last [&>div]:top-24 xl:[&>div]:top-10 [&>div]:max-h-[calc(100dvh-7rem)]">
                    <TagFilterPopover open={isTagPopoverOpen} onOpenChange={open => {
                        if (open) {
                            setOpenFacet(null);
                            setIsColorPopoverOpen(false);
                        }
                        setIsTagPopoverOpen(open);
                    }} />
                </div>
                {facetChips}
            </div>
        </div>
        {chips.length > 0 && (
            <div role="group" aria-label="Active filters" className="flex items-center gap-2 px-4 pb-2 text-xs">
                <button type="button" className="shrink-0 text-blue-600 dark:text-blue-400 hover:underline"
                    onClick={() => { setSearchDraft(''); clearActiveFilters(); }}>Clear filters</button>
                <div className="flex gap-1.5 overflow-x-auto p-1">
                    {chips.map(({ label, remove }) => (
                        <button type="button" key={label} aria-label={`Remove ${label}`} title={label} onClick={remove}
                            className="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-700">
                            <span className="max-w-44 truncate">{label}</span><span aria-hidden="true">&times;</span>
                        </button>
                    ))}
                </div>
            </div>
        )}
        </header>
    );
}
