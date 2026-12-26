import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { masonryColumns } from '../src/components/ImageGrid';
import TagFilterPopover from '../src/components/TagFilterPopover';
import { filtersStore, relevantTagsStore, tagsStore } from '../src/stores/libraryStore';

test('masonry fits only complete columns with gaps between them', () => {
    expect(masonryColumns(0, 200)).toBe(1);
    expect(masonryColumns(120, 200)).toBe(1);
    expect(masonryColumns(631.9, 200)).toBe(2);
    expect(masonryColumns(632, 200)).toBe(3);
    expect(masonryColumns(632, 300)).toBe(2);
    expect(masonryColumns(600, 200, 0)).toBe(3);
});

test('tag rows expose separate include and exclude controls and count both states', () => {
    const filters = filtersStore.get();
    const tags = tagsStore.get();
    const relevant = relevantTagsStore.get();
    try {
        tagsStore.set(['Lake', 'Sky']);
        relevantTagsStore.set(null);
        filtersStore.set({ ...filters, includedTags: ['Lake'], excludedTags: ['Sky'] });
        const html = renderToStaticMarkup(createElement(TagFilterPopover, { open: true, onOpenChange() {} }));
        expect(html).toContain('Filter by tags (2 active)');
        expect(html).toContain('aria-label="Exclude Lake" aria-pressed="false"');
        expect(html).toContain('aria-label="Exclude Sky" aria-pressed="true"');
        expect(html.match(/type="checkbox"/g)).toHaveLength(3); // two rows plus Select all
    } finally {
        filtersStore.set(filters);
        tagsStore.set(tags);
        relevantTagsStore.set(relevant);
    }
});
