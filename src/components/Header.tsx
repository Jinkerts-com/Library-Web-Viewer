import React, { useState, useRef, useEffect } from 'react';
import { useStore } from '@nanostores/react';
import {
    filtersStore,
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
    tagsStore,
    tagCountsStore,
    relevantTagsStore,
    relevantTagCountsStore,
    zoomLevelStore,
    setZoom,
    type SortBy,
    tagsGroupsStore,
    toggleTagExclude,
    addRecentColor,
    foldersStore,
    setFolderId
} from '../stores/libraryStore';

import LibraryColorPicker from './LibraryColorPicker';
import ShapeFilter from './ShapeFilter';
import TypeFilter from './TypeFilter';
import { useIsMobile } from './FacetFilterPopover';
import { eagleColor } from '../lib/eagleColors';
import { buildBreadcrumbs } from '../lib/folderPaths';

// Icons
const TagIcon = () => <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 5.5h-4.5L9 11l7.5 7.5L22 13l-3-7.5zm-3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM6.5 6h-3A1.5 1.5 0 0 0 2 7.5v8A1.5 1.5 0 0 0 3.5 17h3A1.5 1.5 0 0 0 8 15.5v-8A1.5 1.5 0 0 0 6.5 6z" /></svg>; // Standard Tag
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
    const filters = useStore(filtersStore);
    const layout = useStore(layoutStore);
    const allTags = useStore(tagsStore);
    const tagsGroups = useStore(tagsGroupsStore);
    const zoom = useStore(zoomLevelStore);
    const theme = useStore(themeStore);
    const folders = useStore(foldersStore);
    const crumbs = buildBreadcrumbs(folders, filters);

    const [isTagPopoverOpen, setIsTagPopoverOpen] = useState(false);
    const [isColorPopoverOpen, setIsColorPopoverOpen] = useState(false);
    const [isViewOptionsOpen, setIsViewOptionsOpen] = useState(false);
    const [tagSearch, setTagSearch] = useState('');
    const [activeTagCategory, setActiveTagCategory] = useState('all');
    const tagCounts = useStore(tagCountsStore);
    const relevantTags = useStore(relevantTagsStore);
    const relevantTagCounts = useStore(relevantTagCountsStore);
    const popoverRef = useRef<HTMLDivElement>(null);
    const colorPopoverRef = useRef<HTMLDivElement>(null);

    // Only one filter popover is open at a time (tags, colors, shape, types)
    const isMobile = useIsMobile();
    const [isCompactHeader, setIsCompactHeader] = useState(false);
    useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return;
        const mq = window.matchMedia('(max-width: 1279px)');
        const update = () => setIsCompactHeader(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);
    const showFacetsInSecondRow = isMobile || isCompactHeader;
    const [openFacet, setOpenFacet] = useState<'shape' | 'types' | null>(null);
    const setFacetOpen = (which: 'shape' | 'types') => (open: boolean) => {
        setOpenFacet(open ? which : null);
        if (open) {
            setIsTagPopoverOpen(false);
            setIsColorPopoverOpen(false);
        }
    };
    const facetChips = (
        <>
            <ShapeFilter open={openFacet === 'shape'} onOpenChange={setFacetOpen('shape')} />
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
        <div className="w-full h-16 flex items-center px-4 gap-4 box-border justify-between">
            {/* Left: Breadcrumbs */}
            <div className="flex items-center gap-2">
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
                <nav aria-label="Breadcrumb" className="hidden md:block min-w-0">
                    <ol className="flex items-center gap-1 text-xl font-bold text-zinc-800 dark:text-zinc-100 min-w-0">
                        {crumbs.map((crumb, i) => (
                            <li key={crumb.key} className="flex items-center gap-1 min-w-0">
                                {i > 0 && <span className="text-zinc-400 font-normal" aria-hidden="true">/</span>}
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
            </div>

            {/* Center: Search & Filters */}
            <div className="flex items-center gap-1.5 lg:gap-2.5 flex-1 min-w-0 justify-center mx-2 lg:mx-4">
                {/* Icons Bar */}
                <div className="flex items-center gap-1.5 lg:gap-2.5 shrink-0">
                    <div className="relative" ref={colorPopoverRef}>
                        <button type="button"
                            className={`p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-md text-zinc-600 dark:text-zinc-300 ${isColorPopoverOpen || filters.color ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`}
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
                        </button>

                        {isColorPopoverOpen && (
                            <div className="fixed top-16 left-2 md:absolute md:top-12 md:left-0 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-xl shadow-xl z-50">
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

                    <div className="relative" ref={popoverRef}>
                        {(() => {
                            const activeTagCount = filters.includedTags.length + filters.excludedTags.length;
                            const hasTagFilter = activeTagCount > 0;
                            return (
                                <button type="button"
                                    className={`relative p-2 rounded-md transition-colors flex items-center gap-1 ${
                                        isTagPopoverOpen
                                            ? 'bg-zinc-200 dark:bg-zinc-800 text-blue-500'
                                            : hasTagFilter
                                                ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/50'
                                                : 'hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                                    }`}
                                    title={hasTagFilter ? `Tags (${activeTagCount} active)` : 'Tags'}
                                    aria-label={hasTagFilter ? `Filter by tags (${activeTagCount} active)` : 'Filter by tags'}
                                    aria-expanded={isTagPopoverOpen}
                                    onClick={() => { setOpenFacet(null); setIsColorPopoverOpen(false); setIsTagPopoverOpen(!isTagPopoverOpen); }}
                                >
                                    <TagIcon />
                                    {hasTagFilter && (
                                        <span className="text-[11px] font-semibold leading-none bg-blue-500 text-white rounded-full px-1.5 py-0.5 min-w-[1.1rem] text-center">
                                            {activeTagCount}
                                        </span>
                                    )}
                                </button>
                            );
                        })()}

                        {/* Tag Popover (Eagle-style: category pane + tag list) */}
                        {isTagPopoverOpen && (() => {
                            const search = tagSearch.toLowerCase();
                            // Scope the list to tags present in the current view
                            // (folder, trash, etc.); selected tags stay visible
                            // so they can always be unselected
                            const scopedTags = relevantTags ? allTags.filter(t => relevantTags.includes(t)) : allTags;
                            const scopedSet = new Set(scopedTags);
                            const countOf = (tag: string) => relevantTagCounts ? (relevantTagCounts[tag] || 0) : (tagCounts[tag] || 0);
                            const groupedTagSet = new Set(tagsGroups.flatMap(g => g.tags));
                            const otherTags = scopedTags.filter(t => !groupedTagSet.has(t));
                            const selectedTags = [...filters.includedTags, ...filters.excludedTags.filter(t => !filters.includedTags.includes(t))];

                            // Tags take their color from the group they belong to
                            const tagColorMap = new Map<string, string>();
                            tagsGroups.forEach(g => {
                                const c = eagleColor(g.color);
                                if (c) g.tags.forEach(t => { if (!tagColorMap.has(t)) tagColorMap.set(t, c); });
                            });

                            const categories: { id: string; name: string; count: number; color?: string | null }[] = [
                                { id: 'selected', name: 'Selected', count: selectedTags.length },
                                { id: 'all', name: 'All Tags', count: scopedTags.length },
                                ...tagsGroups
                                    .map(g => ({ id: `group:${g.name}`, name: g.name, count: g.tags.filter(t => scopedSet.has(t)).length, color: eagleColor(g.color) }))
                                    .filter(c => c.count > 0),
                                ...(otherTags.length ? [{ id: 'other', name: 'Other', count: otherTags.length }] : [])
                            ];

                            let baseTags: string[];
                            if (activeTagCategory === 'selected') baseTags = selectedTags;
                            else if (activeTagCategory === 'other') baseTags = otherTags;
                            else if (activeTagCategory.startsWith('group:')) {
                                const group = tagsGroups.find(g => `group:${g.name}` === activeTagCategory);
                                baseTags = group ? group.tags.filter(t => scopedSet.has(t)) : scopedTags;
                            } else baseTags = scopedTags;

                            const visibleTags = baseTags.filter(t => t.toLowerCase().includes(search));
                            const allSelected = visibleTags.length > 0 && visibleTags.every(t => filters.includedTags.includes(t));

                            const toggleSelectAll = () => {
                                const included = new Set(filters.includedTags);
                                const excluded = new Set(filters.excludedTags);
                                if (allSelected) {
                                    visibleTags.forEach(t => included.delete(t));
                                } else {
                                    visibleTags.forEach(t => { included.add(t); excluded.delete(t); });
                                }
                                filtersStore.setKey('includedTags', Array.from(included));
                                filtersStore.setKey('excludedTags', Array.from(excluded));
                            };

                            return (
                                <div
                                    className="fixed top-16 inset-x-0 md:left-64 mx-auto xl:absolute xl:top-12 xl:left-0 xl:right-auto w-[520px] max-w-[calc(100vw-2rem)] md:max-w-[calc(100vw-18rem)] h-[420px] max-h-[calc(100dvh-5rem)] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-xl rounded-lg flex flex-col z-50 overflow-hidden"
                                    onKeyDown={(e) => { if (e.key === 'Escape') setIsTagPopoverOpen(false); }}
                                >
                                    {/* Search + rule toggle */}
                                    <div className="flex items-center gap-2 p-2 border-b border-zinc-200 dark:border-zinc-700">
                                        <div className="flex-1 min-w-0 relative">
                                            <svg className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path></svg>
                                            <input
                                                type="text"
                                                placeholder="Search tags"
                                                className="w-full py-1.5 pl-8 pr-3 text-sm bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-zinc-800 dark:text-zinc-100"
                                                value={tagSearch}
                                                onChange={(e) => setTagSearch(e.target.value)}
                                                aria-label="Search tags"
                                                autoFocus
                                            />
                                        </div>
                                        <span className="text-xs text-zinc-500 shrink-0">Rule:</span>
                                        <button type="button"
                                            className={`p-1.5 rounded ${filters.tagRule === 'all' ? 'bg-zinc-200 dark:bg-zinc-700 text-blue-500' : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                                            onClick={() => filtersStore.setKey('tagRule', 'all')}
                                            title="Match all selected tags"
                                            aria-label="Match all selected tags"
                                            aria-pressed={filters.tagRule === 'all'}
                                        >
                                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="3" width="13" height="13" rx="2" /><rect x="8" y="8" width="13" height="13" rx="2" /><rect x="8" y="8" width="8" height="8" rx="1" fill="currentColor" stroke="none" /></svg>
                                        </button>
                                        <button type="button"
                                            className={`p-1.5 rounded ${filters.tagRule === 'any' ? 'bg-zinc-200 dark:bg-zinc-700 text-blue-500' : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                                            onClick={() => filtersStore.setKey('tagRule', 'any')}
                                            title="Match any selected tag"
                                            aria-label="Match any selected tag"
                                            aria-pressed={filters.tagRule === 'any'}
                                        >
                                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="3" width="13" height="13" rx="2" /><rect x="8" y="8" width="13" height="13" rx="2" /></svg>
                                        </button>
                                    </div>

                                    {/* Category pane + tag list */}
                                    <div className="flex flex-1 min-h-0">
                                        <div className="w-2/5 sm:w-40 shrink-0 border-r border-zinc-200 dark:border-zinc-700 overflow-y-auto p-1.5 space-y-0.5">
                                            {categories.map(cat => (
                                                <button type="button" aria-pressed={activeTagCategory === cat.id}
                                                    key={cat.id}
                                                    className={`w-full text-left flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer text-sm ${activeTagCategory === cat.id ? 'bg-blue-600 text-white' : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                                                    onClick={() => setActiveTagCategory(cat.id)}
                                                >
                                                    <span className="flex items-center gap-1.5 truncate font-medium">
                                                        {cat.color && <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: cat.color }} aria-hidden="true"></span>}
                                                        <span className="truncate">{cat.name}</span>
                                                    </span>
                                                    <span className={`text-xs ml-2 shrink-0 ${activeTagCategory === cat.id ? 'text-white/70' : 'text-zinc-400'}`}>{cat.count}</span>
                                                </button>
                                            ))}
                                        </div>

                                        <div className="flex-1 min-w-0 flex flex-col min-h-0">
                                            <div className="flex-1 overflow-y-auto p-1.5">
                                                {visibleTags.length === 0 ? (
                                                    <div className="h-full flex items-center justify-center text-sm text-zinc-400">No tags</div>
                                                ) : visibleTags.map(tag => {
                                                    const isIncluded = filters.includedTags.includes(tag);
                                                    const isExcluded = filters.excludedTags.includes(tag);

                                                    return (
                                                        <button type="button" aria-pressed={isIncluded || isExcluded}
                                                            aria-label={isExcluded ? `Excluded tag ${tag}` : tag}
                                                            key={tag}
                                                            className="w-full text-left flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded cursor-pointer"
                                                            onClick={() => toggleTag(tag)}
                                                            onContextMenu={(e) => { e.preventDefault(); toggleTagExclude(tag); }}
                                                        >
                                                            <span className={`w-4 h-4 shrink-0 border rounded flex items-center justify-center ${isIncluded ? 'bg-blue-500 border-blue-500' : isExcluded ? 'bg-red-500 border-red-500' : 'border-zinc-400'}`}>
                                                                {isIncluded && <svg className="w-3 h-3 text-white fill-current" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>}
                                                                {isExcluded && <svg className="w-3 h-3 text-white fill-current" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" /></svg>}
                                                            </span>
                                                            <svg className="w-4 h-4 text-blue-500 shrink-0" style={tagColorMap.has(tag) ? { color: tagColorMap.get(tag) } : undefined} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" /></svg>
                                                            <span className={`text-sm flex-1 truncate ${isExcluded ? 'text-zinc-400 line-through' : 'text-zinc-700 dark:text-zinc-300'}`}>{tag}</span>
                                                            <span className="text-xs text-zinc-400 shrink-0">{countOf(tag)}</span>
                                                        </button>
                                                    );
                                                })}
                                            </div>

                                            <div className="border-t border-zinc-200 dark:border-zinc-700 px-3 py-2">
                                                <label className={`flex items-center gap-2.5 text-sm text-zinc-700 dark:text-zinc-300 select-none ${visibleTags.length === 0 ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                                                    <input
                                                        type="checkbox"
                                                        checked={allSelected}
                                                        onChange={toggleSelectAll}
                                                        disabled={visibleTags.length === 0}
                                                        className="sr-only peer"
                                                    />
                                                    <span className={`w-4 h-4 shrink-0 border rounded flex items-center justify-center peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 ${allSelected ? 'bg-blue-500 border-blue-500' : 'border-zinc-400 dark:border-zinc-500 bg-transparent'}`}>
                                                        {allSelected && <svg className="w-3 h-3 text-white fill-current" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>}
                                                    </span>
                                                    Select all
                                                </label>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Footer hints */}
                                    <div className="flex items-center justify-between px-3 py-1.5 border-t border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-xs text-zinc-500">
                                        <div className="flex items-center gap-3">
                                            <span>Select <kbd className="px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 font-semibold">L-Click</kbd></span>
                                            <span>Exclude <kbd className="px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 font-semibold">R-Click</kbd></span>
                                        </div>
                                        <span>Close <kbd className="px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 font-semibold">ESC</kbd></span>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>

                {/* Shape / Types chips (desktop xl+; below xl they live in the second row) */}
                {!showFacetsInSecondRow && <div className="flex items-center gap-1.5 lg:gap-2.5 shrink-0">{facetChips}</div>}

                {/* Search Bar */}
                <div className="flex-1 min-w-[7rem] max-w-lg relative">
                    <input
                        type="text"
                        placeholder="Search..."
                        className="w-full py-1.5 pl-9 pr-4 bg-zinc-100 dark:bg-zinc-800 border-none rounded-md text-zinc-800 dark:text-zinc-100 focus:ring-2 focus:ring-blue-500 focus:bg-white dark:focus:bg-zinc-950 transition-colors"
                        value={searchDraft}
                        onChange={(e) => setSearchDraft(e.target.value)}
                        aria-label="Search library"
                    />
                    <svg className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path></svg>
                </div>
            </div>

            {/* Right: Controls */}
            <div className="flex items-center gap-2 md:gap-3">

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

                    {/* Zoom Slider */}
                    <div className="flex items-center gap-1.5 group mx-2">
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
                            <div className="absolute top-12 right-0 w-64 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-xl rounded-lg p-4 z-50 flex flex-col gap-4">

                                {/* Layout Section */}
                                <div>
                                    <span className="text-xs font-bold text-zinc-500 uppercase tracking-wider block mb-2">Layout</span>
                                    <div className="flex bg-zinc-100 dark:bg-zinc-800 rounded p-1 w-full">
                                        <button type="button" className={`flex-1 py-1.5 rounded text-xs font-medium ${layout === 'masonry' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`} onClick={() => setLayout('masonry')}>Waterfall</button>
                                        <button type="button" className={`flex-1 py-1.5 rounded text-xs font-medium ${layout === 'justified' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`} onClick={() => setLayout('justified')}>Justified</button>
                                        <button type="button" className={`flex-1 py-1.5 rounded text-xs font-medium ${layout === 'grid' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`} onClick={() => setLayout('grid')}>Grid</button>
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
                                            onClick={() => theme !== 'light' && toggleTheme()}
                                        >
                                            Light
                                        </button>
                                        <button type="button"
                                            className={`flex-1 py-1.5 rounded text-xs font-medium ${theme === 'dark' ? 'bg-white dark:bg-zinc-800 shadow text-blue-500' : 'text-zinc-600 dark:text-zinc-400'}`}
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

        {/* Second filter row below xl: chips scroll horizontally; their popovers are
            fixed-position so this scroller cannot clip them */}
        {showFacetsInSecondRow && (
            <div className="flex items-center gap-2 px-4 pb-2 overflow-x-auto" role="group" aria-label="Shape and type filters">
                {facetChips}
            </div>
        )}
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
