/**
 * Shareable URL state for the viewer.
 *
 * Pure and client-safe: no browser globals are required, and neither function
 * ever throws. Query parameter names match `UrlViewState` fields. Lists use
 * repeated parameters so values may contain commas or any other character.
 * Default/empty values are omitted by serialization, so a clean root view
 * serializes to the empty string.
 */

import { asciiLower, isShapeKey, MAX_TYPE_KEY_LENGTH, MAX_TYPE_PARAMS, type ShapeKey } from './itemFacets';

export type UrlSpecialFilter = 'uncategorized' | 'untagged' | 'random' | 'trash';
export type UrlSortBy =
    | 'modificationTime'
    | 'btime'
    | 'name'
    | 'ext'
    | 'size'
    | 'dimensions'
    | 'star'
    | 'duration';
export type UrlSortOrder = 'asc' | 'desc';
export type UrlTagRule = 'all' | 'any';
/** Matches the app's rating filter values plus the exact-rating forms the API accepts. */
export type UrlStarFilter =
    | 'unrated'
    | '1' | '2' | '3' | '4' | '5'
    | '1+' | '2+' | '3+' | '4+' | '5+';

export interface UrlViewState {
    folderId?: string | null;
    specialFilter?: UrlSpecialFilter | null;
    search?: string;
    includedTags?: string[];
    excludedTags?: string[];
    tagRule?: UrlTagRule;
    color?: string | null;
    colorAccuracy?: number;
    shapes?: ShapeKey[];
    excludedShapes?: ShapeKey[];
    types?: string[];
    excludedTypes?: string[];
    star?: UrlStarFilter | null;
    sortBy?: UrlSortBy;
    sortOrder?: UrlSortOrder;
    itemId?: string | null;
}

export const DEFAULT_URL_COLOR_ACCURACY = 60;
export const DEFAULT_URL_SORT_BY: UrlSortBy = 'modificationTime';
export const DEFAULT_URL_SORT_ORDER: UrlSortOrder = 'desc';
export const DEFAULT_URL_TAG_RULE: UrlTagRule = 'all';

const SPECIAL_FILTERS: ReadonlySet<string> = new Set<UrlSpecialFilter>([
    'uncategorized', 'untagged', 'random', 'trash',
]);
const SORT_BY_VALUES: ReadonlySet<string> = new Set<UrlSortBy>([
    'modificationTime', 'btime', 'name', 'ext', 'size', 'dimensions', 'star', 'duration',
]);
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const TYPE_KEY = /^[a-z0-9._+-]+$/;
const STAR_VALUES: ReadonlySet<string> = new Set<UrlStarFilter>([
    'unrated',
    '1', '2', '3', '4', '5',
    '1+', '2+', '3+', '4+', '5+',
]);

const MAX_ID_LENGTH = 256;
const MAX_SEARCH_LENGTH = 4096;
const MAX_TAG_LENGTH = 256;
const MAX_TAGS = 128;
const MAX_SHAPES = 32;
const MIN_COLOR_ACCURACY = 0;
const MAX_COLOR_ACCURACY = 150;
const MAX_COLOR_ACCURACY_DIGITS = 3;

const hasNul = (value: string): boolean => value.includes('\0');

function cleanId(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    if (value.length === 0 || value.length > MAX_ID_LENGTH || hasNul(value)) return undefined;
    if (value.trim() === '') return undefined;
    return value;
}

function cleanSearch(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    if (value.length === 0 || value.length > MAX_SEARCH_LENGTH || hasNul(value)) return undefined;
    return value;
}

function cleanColor(value: unknown): string | undefined {
    if (typeof value !== 'string' || !HEX_COLOR.test(value)) return undefined;
    return value;
}

function cleanColorAccuracyValue(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
    if (value < MIN_COLOR_ACCURACY || value > MAX_COLOR_ACCURACY) return undefined;
    return value;
}

function parseColorAccuracyRaw(raw: string): number | undefined {
    if (raw.length === 0 || raw.length > MAX_COLOR_ACCURACY_DIGITS) return undefined;
    if (!/^[0-9]+$/.test(raw)) return undefined;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < MIN_COLOR_ACCURACY || n > MAX_COLOR_ACCURACY) return undefined;
    return n;
}

function cleanStarValue(value: unknown): UrlStarFilter | undefined {
    // Accept numeric ratings as a convenience, canonicalizing to the app's string form.
    if (typeof value === 'number') {
        if (!Number.isInteger(value) || value < 1 || value > 5) return undefined;
        return String(value) as UrlStarFilter;
    }
    if (typeof value !== 'string' || !STAR_VALUES.has(value)) return undefined;
    return value as UrlStarFilter;
}

function parseStarRaw(raw: string): UrlStarFilter | undefined {
    // An unencoded '+' in a query string decodes to a space: '3 ' means '3+'.
    const normalized = /^[1-5] $/.test(raw) ? `${raw[0]}+` : raw;
    return STAR_VALUES.has(normalized) ? normalized as UrlStarFilter : undefined;
}

function cleanTags(values: unknown): string[] {
    if (!Array.isArray(values)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of values) {
        if (typeof raw !== 'string') continue;
        if (raw.length === 0 || raw.length > MAX_TAG_LENGTH || hasNul(raw)) continue;
        if (seen.has(raw)) continue;
        seen.add(raw);
        out.push(raw);
        if (out.length >= MAX_TAGS) break;
    }
    return out;
}

function cleanShapes(values: unknown): ShapeKey[] {
    if (!Array.isArray(values)) return [];
    const out: ShapeKey[] = [];
    const seen = new Set<string>();
    for (const raw of values) {
        if (!isShapeKey(raw) || seen.has(raw)) continue;
        seen.add(raw);
        out.push(raw);
        if (out.length >= MAX_SHAPES) break;
    }
    return out;
}

/** Extension keys are lowercase, no leading dot; '' is the legitimate "no extension" key. */
function cleanTypes(values: unknown): string[] {
    if (!Array.isArray(values)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of values) {
        if (typeof raw !== 'string') continue;
        if (raw.length > MAX_TYPE_KEY_LENGTH) continue;
        const lower = asciiLower(raw);
        if (lower !== '' && !TYPE_KEY.test(lower)) continue;
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(lower);
        if (out.length >= MAX_TYPE_PARAMS) break;
    }
    return out;
}

function appendList(params: URLSearchParams, key: string, values: string[]): void {
    for (const value of values) params.append(key, value);
}

/**
 * Serialize view state to a clean query string (no leading '?').
 * Defaults, empty lists and invalid values are omitted.
 */
export function serializeUrlState(state: UrlViewState): string {
    const params = new URLSearchParams();
    if (!state || typeof state !== 'object') return '';

    const folderId = cleanId(state.folderId);
    if (folderId !== undefined) params.append('folderId', folderId);

    if (typeof state.specialFilter === 'string' && SPECIAL_FILTERS.has(state.specialFilter)) {
        params.append('specialFilter', state.specialFilter);
    }

    const search = cleanSearch(state.search);
    if (search !== undefined) params.append('search', search);

    appendList(params, 'includedTags', cleanTags(state.includedTags));
    appendList(params, 'excludedTags', cleanTags(state.excludedTags));

    if (state.tagRule === 'any') params.append('tagRule', 'any');

    const color = cleanColor(state.color);
    if (color !== undefined) params.append('color', color);

    const colorAccuracy = cleanColorAccuracyValue(state.colorAccuracy);
    if (colorAccuracy !== undefined && colorAccuracy !== DEFAULT_URL_COLOR_ACCURACY) {
        params.append('colorAccuracy', String(colorAccuracy));
    }

    appendList(params, 'shapes', cleanShapes(state.shapes));
    appendList(params, 'excludedShapes', cleanShapes(state.excludedShapes));
    appendList(params, 'types', cleanTypes(state.types));
    appendList(params, 'excludedTypes', cleanTypes(state.excludedTypes));

    const star = cleanStarValue(state.star);
    if (star !== undefined) params.append('star', star);

    if (typeof state.sortBy === 'string' && SORT_BY_VALUES.has(state.sortBy) && state.sortBy !== DEFAULT_URL_SORT_BY) {
        params.append('sortBy', state.sortBy);
    }
    if (state.sortOrder === 'asc' || state.sortOrder === 'desc') {
        if (state.sortOrder !== DEFAULT_URL_SORT_ORDER) params.append('sortOrder', state.sortOrder);
    }

    const itemId = cleanId(state.itemId);
    if (itemId !== undefined) params.append('itemId', itemId);

    return params.toString();
}

function firstValid<T>(paramLists: string[][], validate: (raw: string) => T | undefined): T | undefined {
    for (const list of paramLists) {
        for (const raw of list) {
            const value = validate(raw);
            if (value !== undefined) return value;
        }
    }
    return undefined;
}

interface ListSpec {
    name: string;
    /** Legacy comma-separated names (never used for canonical tag lists). */
    splitComma?: boolean;
}

function readListValues(params: URLSearchParams, specs: ListSpec[]): string[] {
    const values: string[] = [];
    for (const spec of specs) {
        for (const raw of params.getAll(spec.name)) {
            if (spec.splitComma) values.push(...raw.split(','));
            else values.push(raw);
        }
    }
    return values;
}

/**
 * Safely parse a query string (with or without a leading '?') into view state.
 * Unknown parameters and invalid values are ignored; this never throws.
 */
export function parseUrlState(search: string): Partial<UrlViewState> {
    if (typeof search !== 'string' || search.length === 0) return {};

    let params: URLSearchParams;
    try {
        params = new URLSearchParams(search);
    } catch {
        return {};
    }

    const out: Partial<UrlViewState> = {};
    try {
        const folderId = firstValid(
            [readListValues(params, [{ name: 'folderId' }, { name: 'folder' }])],
            raw => cleanId(raw),
        );
        if (folderId !== undefined) out.folderId = folderId;

        const specialFilter = firstValid(
            [readListValues(params, [{ name: 'specialFilter' }, { name: 'special' }])],
            raw => (SPECIAL_FILTERS.has(raw) ? raw as UrlSpecialFilter : undefined),
        );
        if (specialFilter !== undefined) out.specialFilter = specialFilter;

        const searchValue = firstValid(
            [readListValues(params, [{ name: 'search' }, { name: 'q' }])],
            raw => cleanSearch(raw),
        );
        if (searchValue !== undefined) out.search = searchValue;

        const includedTags = cleanTags(readListValues(params, [
            { name: 'includedTags' }, { name: 'tags', splitComma: true }, { name: 'tag', splitComma: true },
        ]));
        if (includedTags.length) out.includedTags = includedTags;

        const excludedTags = cleanTags(readListValues(params, [
            { name: 'excludedTags' }, { name: 'excludedTag', splitComma: true }, { name: 'excludeTag', splitComma: true },
        ]));
        if (excludedTags.length) out.excludedTags = excludedTags;

        const tagRule = firstValid(
            [readListValues(params, [{ name: 'tagRule' }])],
            raw => (raw === 'all' || raw === 'any' ? raw : undefined),
        );
        if (tagRule !== undefined) out.tagRule = tagRule;

        const color = firstValid(
            [readListValues(params, [{ name: 'color' }])],
            raw => cleanColor(raw),
        );
        if (color !== undefined) out.color = color;

        const colorAccuracy = firstValid(
            [readListValues(params, [{ name: 'colorAccuracy' }])],
            raw => parseColorAccuracyRaw(raw),
        );
        if (colorAccuracy !== undefined) out.colorAccuracy = colorAccuracy;

        const shapes = cleanShapes(readListValues(params, [
            { name: 'shapes', splitComma: true }, { name: 'shape', splitComma: true },
            { name: 'includedShapes', splitComma: true }, { name: 'includedShape', splitComma: true },
        ]));
        if (shapes.length) out.shapes = shapes;

        const excludedShapes = cleanShapes(readListValues(params, [
            { name: 'excludedShapes', splitComma: true }, { name: 'excludedShape', splitComma: true },
        ]));
        if (excludedShapes.length) out.excludedShapes = excludedShapes;

        const types = cleanTypes(readListValues(params, [
            { name: 'types', splitComma: true }, { name: 'type', splitComma: true },
            { name: 'includedTypes', splitComma: true }, { name: 'includedType', splitComma: true },
        ]));
        if (types.length) out.types = types;

        const excludedTypes = cleanTypes(readListValues(params, [
            { name: 'excludedTypes', splitComma: true }, { name: 'excludedType', splitComma: true },
        ]));
        if (excludedTypes.length) out.excludedTypes = excludedTypes;

        const star = firstValid(
            [readListValues(params, [{ name: 'star' }])],
            raw => parseStarRaw(raw),
        );
        if (star !== undefined) out.star = star;

        const sortBy = firstValid(
            [readListValues(params, [{ name: 'sortBy' }])],
            raw => (SORT_BY_VALUES.has(raw) ? raw as UrlSortBy : undefined),
        );
        if (sortBy !== undefined) out.sortBy = sortBy;

        const sortOrder = firstValid(
            [readListValues(params, [{ name: 'sortOrder' }])],
            raw => (raw === 'asc' || raw === 'desc' ? raw : undefined),
        );
        if (sortOrder !== undefined) out.sortOrder = sortOrder;

        const itemId = firstValid(
            [readListValues(params, [{ name: 'itemId' }, { name: 'item' }])],
            raw => cleanId(raw),
        );
        if (itemId !== undefined) out.itemId = itemId;
    } catch {
        // URLSearchParams decoding should not throw, but never let a malformed
        // query escape as an exception. Return whatever was safely collected.
    }

    return out;
}
