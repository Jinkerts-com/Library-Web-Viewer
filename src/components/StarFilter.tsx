import React from 'react';
import { useStore } from '@nanostores/react';
import { filtersStore, type FilterState } from '../stores/libraryStore';
import { FacetFilterChip } from './FacetFilterPopover';

type Rating = NonNullable<FilterState['star']>;
export const ratingLabels: Record<Rating, string> = {
    unrated: 'Unrated', '1+': '1 star or more', '2+': '2 stars or more',
    '3+': '3 stars or more', '4+': '4 stars or more', '5': '5 stars',
};

interface Props {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export default function StarFilter({ open, onOpenChange }: Props) {
    const { star } = useStore(filtersStore);
    return (
        // The shared facet footer describes exclusion, which single-select ratings do not support.
        <div className="shrink-0 [&_#facet-panel-rating>div:last-child]:hidden">
            <FacetFilterChip label="Rating" icon={<span aria-hidden="true">★</span>}
                activeCount={star ? 1 : 0} open={open} onOpenChange={onOpenChange}
                onClear={() => filtersStore.setKey('star', null)}>
                {(['unrated', '1+', '2+', '3+', '4+', '5'] as const).map(value => (
                    <button key={value} type="button" aria-pressed={star === value}
                        className="flex w-full items-center gap-3 rounded px-3 py-2 text-sm text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 aria-pressed:bg-blue-100 dark:aria-pressed:bg-blue-950"
                        onClick={() => {
                            filtersStore.setKey('star', star === value ? null : value);
                            onOpenChange(false);
                        }}>
                        <span aria-hidden="true" className="w-20 text-left text-amber-500">{value === 'unrated' ? '☆' : '★'.repeat(Number(value[0]))}</span>
                        {ratingLabels[value]}
                        {star === value && <span aria-hidden="true" className="ml-auto text-blue-500">✓</span>}
                    </button>
                ))}
            </FacetFilterChip>
        </div>
    );
}
