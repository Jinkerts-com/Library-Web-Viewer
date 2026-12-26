import React, { useRef, useState } from 'react';
import { useStore } from '@nanostores/react';
import {
    filtersStore,
    toggleTag,
    tagsStore,
    tagCountsStore,
    relevantTagsStore,
    relevantTagCountsStore,
    tagsGroupsStore,
    toggleTagExclude,
} from '../stores/libraryStore';
import { eagleColor } from '../lib/eagleColors';
import { FacetRow } from './FacetFilterPopover';

const TagIcon = () => <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 5.5h-4.5L9 11l7.5 7.5L22 13l-3-7.5zm-3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM6.5 6h-3A1.5 1.5 0 0 0 2 7.5v8A1.5 1.5 0 0 0 3.5 17h3A1.5 1.5 0 0 0 8 15.5v-8A1.5 1.5 0 0 0 6.5 6z" /></svg>; // Standard Tag

interface TagFilterPopoverProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export default function TagFilterPopover({ open, onOpenChange }: TagFilterPopoverProps) {
    const trigger = useRef<HTMLButtonElement>(null);
    const filters = useStore(filtersStore);
    const allTags = useStore(tagsStore);
    const tagsGroups = useStore(tagsGroupsStore);
    const [tagSearch, setTagSearch] = useState('');
    const [requestedCategory, setActiveTagCategory] = useState('all');
    const tagCounts = useStore(tagCountsStore);
    const relevantTags = useStore(relevantTagsStore);
    const relevantTagCounts = useStore(relevantTagCountsStore);
    const includedSet = React.useMemo(() => new Set(filters.includedTags), [filters.includedTags]);
    const excludedSet = React.useMemo(() => new Set(filters.excludedTags), [filters.excludedTags]);
    const activeTagCount = filters.includedTags.length + filters.excludedTags.length;
    const hasTagFilter = activeTagCount > 0;

    function renderPanel() {
        const search = tagSearch.toLowerCase();
        // Scope the list to tags present in the current view
        // (folder, trash, etc.); selected tags stay visible
        // so they can always be unselected
        const scopedTags = relevantTags ? allTags.filter(t => relevantTags.includes(t)) : allTags;
        const scopedSet = new Set(scopedTags);
        const countOf = (tag: string) => relevantTagCounts ? (relevantTagCounts[tag] || 0) : (tagCounts[tag] || 0);
        const groupedTagSet = new Set(tagsGroups.flatMap(g => g.tags));
        const otherTags = scopedTags.filter(t => !groupedTagSet.has(t));
        const selectedTags = [...filters.includedTags, ...filters.excludedTags.filter(t => !includedSet.has(t))];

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

        const activeTagCategory = categories.some(cat => cat.id === requestedCategory) ? requestedCategory : 'all';
        let baseTags: string[];
        if (activeTagCategory === 'selected') baseTags = selectedTags;
        else if (activeTagCategory === 'other') baseTags = otherTags;
        else if (activeTagCategory.startsWith('group:')) {
            const group = tagsGroups.find(g => `group:${g.name}` === activeTagCategory);
            baseTags = group ? group.tags.filter(t => scopedSet.has(t)) : scopedTags;
        } else baseTags = scopedTags;

        const visibleTags = baseTags.filter(t => t.toLowerCase().includes(search));
        const allSelected = visibleTags.length > 0 && visibleTags.every(t => includedSet.has(t));

        const toggleSelectAll = () => {
            const included = new Set(filters.includedTags);
            const excluded = new Set(filters.excludedTags);
            if (allSelected) {
                visibleTags.forEach(t => included.delete(t));
            } else {
                visibleTags.forEach(t => { included.add(t); excluded.delete(t); });
            }
            filtersStore.set({ ...filtersStore.get(), includedTags: [...included], excludedTags: [...excluded] });
        };

        return (
            <div
                className="fixed top-16 inset-x-0 md:left-64 mx-auto xl:absolute xl:top-12 xl:left-0 xl:right-auto w-[520px] max-w-[calc(100vw-2rem)] md:max-w-[calc(100vw-18rem)] h-[420px] max-h-[calc(100dvh-5rem)] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-xl rounded-lg flex flex-col z-50 overflow-hidden"
                onKeyDown={e => {
                    if (e.key === 'Escape') {
                        onOpenChange(false);
                        trigger.current?.focus();
                    }
                }}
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
                        <ul className="flex-1 overflow-y-auto p-1.5">
                            {visibleTags.length === 0 ? (
                                <li className="h-full flex items-center justify-center text-sm text-zinc-400">No tags</li>
                            ) : visibleTags.map(tag => (
                                <FacetRow
                                    key={tag}
                                    label={tag}
                                    count={countOf(tag)}
                                    state={excludedSet.has(tag) ? 'excluded' : includedSet.has(tag) ? 'included' : 'neutral'}
                                    onToggle={() => toggleTag(tag)}
                                    onExclude={() => toggleTagExclude(tag)}
                                    icon={
                                        <svg className="w-4 h-4 text-blue-500 shrink-0" style={tagColorMap.has(tag) ? { color: tagColorMap.get(tag) } : undefined} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" /></svg>
                                    }
                                />
                            ))}
                        </ul>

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
                    <span>Select a tag to include. Use − to exclude.</span>
                    <span>Close <kbd className="px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 font-semibold">ESC</kbd></span>
                </div>
            </div>
        );
    }

    return (
        <>
            <button type="button" ref={trigger}
                className={`relative p-2 rounded-md transition-colors flex items-center gap-1 ${
                    open
                        ? 'bg-zinc-200 dark:bg-zinc-800 text-blue-500'
                        : hasTagFilter
                            ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/50'
                            : 'hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                }`}
                title={hasTagFilter ? `Tags (${activeTagCount} active)` : 'Tags'}
                aria-label={hasTagFilter ? `Filter by tags (${activeTagCount} active)` : 'Filter by tags'}
                aria-expanded={open}
                onClick={() => { onOpenChange(!open); }}
            >
                <TagIcon />
                {hasTagFilter && (
                    <span className="text-[11px] font-semibold leading-none bg-blue-500 text-white rounded-full px-1.5 py-0.5 min-w-[1.1rem] text-center">
                        {activeTagCount}
                    </span>
                )}
            </button>
            {open && renderPanel()}
        </>
    );
}
