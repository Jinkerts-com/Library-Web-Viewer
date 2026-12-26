import React, { useEffect, useState, useRef } from 'react';
import { useStore } from '@nanostores/react';
import { filtersStore, tagsGroupsStore } from '../stores/libraryStore';
import { eagleColor } from '../lib/eagleColors';
import { dateAdded, formatDuration, formatTimestamp, ratingStars, MAX_RATING, type LibraryItem } from '../lib/itemTypes';
import type { Palette } from '../lib/itemSerialization';

interface ModalInfoPanelProps {
    item: LibraryItem;
    infoOpen: boolean;
    onDismiss: () => void;
    onClose: () => void;
    onSelectColor: (hex: string) => void;
}

const rgbToHex = ([r, g, b]: [number, number, number]): string =>
    '#' + [r, g, b]
        .map(value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0'))
        .join('');

export default function ModalInfoPanel({ item, infoOpen, onDismiss, onClose, onSelectColor }: ModalInfoPanelProps) {
    const [copyFeedback, setCopyFeedback] = useState('');
    useEffect(() => {
        if (!copyFeedback) return;
        const timer = setTimeout(() => setCopyFeedback(''), 2000);
        return () => clearTimeout(timer);
    }, [copyFeedback]);
    const tagsGroups = useStore(tagsGroupsStore);
    const rawPalettes = (item as LibraryItem & { palettes?: unknown }).palettes;
    const palettes: Palette[] = Array.isArray(rawPalettes)
        ? rawPalettes.filter((entry): entry is Palette =>
            !!entry && typeof entry === 'object'
            && Array.isArray((entry as Palette).color)
            && (entry as Palette).color.length === 3
            && (entry as Palette).color.every(channel => typeof channel === 'number' && Number.isFinite(channel))
        )
        : [];
    // --- Bottom Sheet Swipe Handlers (Mobile) ---
    const setPanelRef = React.useCallback((panel: HTMLDivElement | null) => {
        if (panel) panel.inert = !infoOpen;
    }, [infoOpen]);
    const [sheetOffset, setSheetOffset] = useState(0);
    const sheetTouchStartY = useRef(0);
    const sheetCurrentY = useRef(0);

    // Reset offset when info panel closes
    useEffect(() => {
        if (!infoOpen) {
            setSheetOffset(0);
        }
    }, [infoOpen]);

    // Read-only metadata; each helper returns null for absent/zero/invalid values
    const duration = formatDuration(item.duration);
    const rating = ratingStars(item.star);
    const added = dateAdded(item);
    const modified = formatTimestamp(item.modificationTime);

    const formatBytes = (bytes: number, decimals = 2) => {
        if (!+bytes) return '0 Bytes';
        const k = 1024;
        const dm = decimals < 0 ? 0 : decimals;
        const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
    };

    const handleSheetTouchStart = (e: React.TouchEvent) => {
        // Only trigger on mobile (where we don't have md: styles taking over)
        if (window.innerWidth >= 768) return;

        // Ensure we're dragging from the handle area to prevent conflict with internal scrolling
        if ((e.target as HTMLElement).closest('.drag-handle-area')) {
            sheetTouchStartY.current = e.touches[0].screenY;
            sheetCurrentY.current = e.touches[0].screenY;
        } else {
            sheetTouchStartY.current = 0;
        }
    };

    const handleSheetTouchMove = (e: React.TouchEvent) => {
        if (sheetTouchStartY.current === 0) return;
        sheetCurrentY.current = e.touches[0].screenY;
        const deltaY = sheetCurrentY.current - sheetTouchStartY.current;

        // Only allow dragging downwards
        if (deltaY > 0) {
            setSheetOffset(deltaY);
        }
    };

    const handleSheetTouchEnd = () => {
        if (sheetTouchStartY.current === 0) return;

        const deltaY = sheetCurrentY.current - sheetTouchStartY.current;
        // If dragged down more than 100px, close the panel
        if (deltaY > 100) {
            onDismiss();
        }

        // Reset state
        setSheetOffset(0);
        sheetTouchStartY.current = 0;
    };

    const handleTagClick = (tag: string) => {
        filtersStore.setKey('includedTags', [tag]);
        onClose();
    };

    // Tags take their color from the group they belong to
    const tagColor = (tag: string): string | null => {
        for (const group of tagsGroups) {
            if (group.tags.includes(tag)) {
                const c = eagleColor(group.color);
                if (c) return c;
            }
        }
        return null;
    };

    return (
        <div
            ref={setPanelRef}
            className={`
                absolute bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 p-6 pt-2 shadow-[-5px_0_20px_rgba(0,0,0,0.5)] flex flex-col text-left z-20 overflow-y-auto transition-transform duration-300 pointer-events-auto
                md:top-0 md:right-0 md:h-full md:w-[300px] md:bottom-auto md:left-auto md:rounded-l-2xl md:translate-y-0
                top-auto right-0 bottom-0 left-0 w-full h-[60vh] rounded-t-3xl md:rounded-t-none
                ${infoOpen ? 'md:translate-x-0' : 'md:translate-x-full translate-y-full'}
            `}
            style={{
                // Apply translation for both the open/close state and the current drag offset
                transform: window.innerWidth < 768
                    ? (infoOpen ? `translateY(${sheetOffset}px)` : 'translateY(100%)')
                    : undefined
            }}
            onTouchStart={handleSheetTouchStart}
            onTouchMove={handleSheetTouchMove}
            onTouchEnd={handleSheetTouchEnd}
        >
            {/* Mobile Drag Handle */}
            <div className="drag-handle-area w-full flex justify-center py-3 md:hidden cursor-grab active:cursor-grabbing pb-4 -mt-2">
                <div className="w-12 h-1.5 bg-zinc-300 dark:bg-zinc-700 rounded-full"></div>
            </div>

            <div className="flex justify-between items-start gap-2 mb-6 mt-0">
                <h3 className="m-0 break-all font-bold text-xl leading-snug">{item.name}</h3>
                <button
                    className="p-1.5 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 transition-colors shrink-0"
                    onClick={async () => {
                        try {
                            await navigator.clipboard.writeText(item.name);
                            setCopyFeedback('Name copied');
                        } catch {
                            setCopyFeedback('Could not copy name');
                        }
                    }}
                    title="Copy Name"
                    aria-label="Copy name"
                >
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>
                </button>
            </div>

            <p role="status" className="text-xs empty:sr-only">{copyFeedback}</p>
            <div className="space-y-4">
                <div className="text-sm flex flex-col">
                    <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-0.5">Size</span>
                    <span className="font-medium text-[15px]">{formatBytes(item.size)}</span>
                </div>
                <div className="text-sm flex flex-col">
                    <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-0.5">Type</span>
                    <span className="font-medium text-[15px]">{item.ext.toUpperCase()}</span>
                </div>
                {duration && (
                    <div className="text-sm flex flex-col">
                        <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-0.5">Duration</span>
                        <span className="font-medium text-[15px]">{duration}</span>
                    </div>
                )}
                {rating !== null && (
                    <div className="text-sm flex flex-col">
                        <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-0.5">Rating</span>
                        <span className="font-medium text-[15px] text-amber-500" role="img" aria-label={`Rating: ${rating} of ${MAX_RATING}`}>
                            {'★'.repeat(rating)}<span className="text-zinc-300 dark:text-zinc-600">{'★'.repeat(MAX_RATING - rating)}</span>
                        </span>
                    </div>
                )}
                {added && (
                    <div className="text-sm flex flex-col">
                        <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-0.5">Date Added</span>
                        <span className="font-medium text-[15px]">{added}</span>
                    </div>
                )}
                <div className="text-sm flex flex-col">
                    <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-0.5">Modified</span>
                    <span className="font-medium text-[15px]">{modified ?? '—'}</span>
                </div>
                <div className="text-sm flex flex-col pt-4 border-t border-zinc-200 dark:border-zinc-800">
                    <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-2">Description</span>
                    <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-zinc-600 dark:text-zinc-300 bg-zinc-50 dark:bg-zinc-800/50 p-3 rounded-lg border border-zinc-100 dark:border-zinc-800">
                        {item.description || <em className="text-zinc-400 not-italic">No description provided.</em>}
                    </div>
                </div>

                {palettes.length > 0 && (
                    <div className="text-sm flex flex-col pt-4">
                        <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-2">Colors</span>
                        <div className="flex flex-wrap gap-2">
                            {palettes.map((palette, index) => {
                                const hex = rgbToHex(palette.color);
                                return (
                                    <button
                                        key={`${hex}-${index}`}
                                        type="button"
                                        title="Filter by this color"
                                        aria-label={`Filter by color ${hex}`}
                                        onClick={() => onSelectColor(hex)}
                                        className="w-8 h-8 rounded-lg border border-black/10 dark:border-white/20 shadow-sm cursor-pointer transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                                        style={{ backgroundColor: hex }}
                                    />
                                );
                            })}
                        </div>
                    </div>
                )}

                {item.tags && item.tags.length > 0 && (
                    <div className="text-sm flex flex-col pt-4">
                        <span className="text-zinc-400 text-xs font-semibold uppercase tracking-wider mb-2">Tags</span>
                        <div className="flex flex-wrap gap-1.5">
                            {item.tags.map(tag => {
                                const color = tagColor(tag);
                                return (
                                    <span
                                        key={tag}
                                        className="bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-500/20 px-2 py-1 rounded-md text-xs font-medium cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-500/20 transition-colors"
                                        style={color ? { color, backgroundColor: `${color}1A`, borderColor: `${color}40` } : undefined}
                                        onClick={() => handleTagClick(tag)}
                                    >
                                        #{tag}
                                    </span>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
