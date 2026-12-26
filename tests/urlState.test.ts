import { describe, expect, test } from 'bun:test';
import { parseUrlState, serializeUrlState, type UrlViewState } from '../src/lib/urlState';

const fullState: UrlViewState = {
    folderId: 'FOLDER_123',
    specialFilter: 'untagged',
    search: 'golden hour',
    includedTags: ['sunset', 'golden hour'],
    excludedTags: ['video'],
    tagRule: 'any',
    color: '#ff8800',
    colorAccuracy: 25,
    shapes: ['horizontal', '16:9', 'custom'],
    excludedShapes: ['square'],
    types: ['jpg', 'png'],
    excludedTypes: ['gif'],
    star: '3+',
    sortBy: 'name',
    sortOrder: 'asc',
    itemId: 'ITEM_ABC',
};

const cleanState: UrlViewState = {
    folderId: null,
    specialFilter: null,
    search: '',
    includedTags: [],
    excludedTags: [],
    tagRule: 'all',
    color: null,
    colorAccuracy: 60,
    shapes: [],
    excludedShapes: [],
    types: [],
    excludedTypes: [],
    star: null,
    sortBy: 'modificationTime',
    sortOrder: 'desc',
    itemId: null,
};

describe('serializeUrlState', () => {
    test('clean root/default view serializes to the empty string', () => {
        expect(serializeUrlState({})).toBe('');
        expect(serializeUrlState(cleanState)).toBe('');
    });

    test('omits individual default values while keeping non-default ones', () => {
        expect(serializeUrlState({ colorAccuracy: 60 })).toBe('');
        expect(serializeUrlState({ sortBy: 'modificationTime' })).toBe('');
        expect(serializeUrlState({ sortOrder: 'desc' })).toBe('');
        expect(serializeUrlState({ tagRule: 'all' })).toBe('');
        expect(serializeUrlState({ search: '' })).toBe('');
        expect(serializeUrlState({ folderId: '' })).toBe('');
        expect(serializeUrlState({ includedTags: [''] })).toBe('');
        expect(serializeUrlState({ colorAccuracy: 0 })).toBe('colorAccuracy=0');
        expect(serializeUrlState({ star: null })).toBe('');
    });

    test('serializes every supported field in a stable query string', () => {
        const params = new URLSearchParams(serializeUrlState(fullState));
        expect(params.get('folderId')).toBe('FOLDER_123');
        expect(params.get('specialFilter')).toBe('untagged');
        expect(params.get('search')).toBe('golden hour');
        expect(params.getAll('includedTags')).toEqual(['sunset', 'golden hour']);
        expect(params.getAll('excludedTags')).toEqual(['video']);
        expect(params.get('tagRule')).toBe('any');
        expect(params.get('color')).toBe('#ff8800');
        expect(params.get('colorAccuracy')).toBe('25');
        expect(params.getAll('shapes')).toEqual(['horizontal', '16:9', 'custom']);
        expect(params.getAll('excludedShapes')).toEqual(['square']);
        expect(params.getAll('types')).toEqual(['jpg', 'png']);
        expect(params.getAll('excludedTypes')).toEqual(['gif']);
        expect(params.get('star')).toBe('3+');
        expect(params.get('sortBy')).toBe('name');
        expect(params.get('sortOrder')).toBe('asc');
        expect(params.get('itemId')).toBe('ITEM_ABC');
    });

    test('drops invalid values instead of emitting them', () => {
        const invalid = {
            specialFilter: 'nope',
            color: 'red',
            colorAccuracy: 151,
            shapes: ['horizontal', 'triangle'],
            types: ['JPG', 'not a type'],
            star: '9',
            sortBy: 'bogus',
            sortOrder: 'sideways',
            tagRule: 'none',
        } as unknown as UrlViewState;
        expect(serializeUrlState(invalid)).toBe('shapes=horizontal&types=jpg');
    });
});

describe('parseUrlState', () => {
    test('parses an empty and a missing query without error', () => {
        expect(parseUrlState('')).toEqual({});
        expect(parseUrlState('?')).toEqual({});
        expect(parseUrlState('   ')).toEqual({});
    });

    test('accepts a leading question mark or bare query', () => {
        expect(parseUrlState('?search=cat')).toEqual({ search: 'cat' });
        expect(parseUrlState('search=cat')).toEqual({ search: 'cat' });
    });

    test('round-trips every supported field', () => {
        expect(parseUrlState(serializeUrlState(fullState))).toEqual(fullState);
    });

    test('round-trips clean root state to an empty object', () => {
        expect(parseUrlState(serializeUrlState(cleanState))).toEqual({});
    });

    test('does not throw for malformed encodings and garbage input', () => {
        expect(() => parseUrlState('?search=%E0%A4%A')).not.toThrow();
        expect(() => parseUrlState('?%')).not.toThrow();
        expect(() => parseUrlState('??&&==')).not.toThrow();
        expect(() => parseUrlState('search=%FF%FE')).not.toThrow();
        expect(() => parseUrlState(null as unknown as string)).not.toThrow();
        expect(() => parseUrlState(undefined as unknown as string)).not.toThrow();
        expect(parseUrlState(null as unknown as string)).toEqual({});
        expect(parseUrlState(undefined as unknown as string)).toEqual({});
    });

    test('ignores unknown parameters', () => {
        expect(parseUrlState('?utm_source=share&foo=bar&sortBy=bogus')).toEqual({});
    });

    test('handles special characters in search, tags, folder and item IDs', () => {
        const state: UrlViewState = {
            search: 'a b&c=d#e?f/g+h%i 日本語 🚀',
            includedTags: ['a,b', 'c&d=e', '#tag', '标签', 'with space'],
            excludedTags: ['x/y?z', 'quote"tag', 'semi;colon'],
            folderId: 'folder/with?chars&more=1',
            itemId: 'item#1?x=y&z',
        };
        const query = serializeUrlState(state);
        expect(query.startsWith('?')).toBe(false);
        expect(query).not.toContain(' ');
        expect(query).not.toContain('#');
        expect(parseUrlState(query)).toEqual(state);
        expect(parseUrlState(`?${query}`)).toEqual(state);
    });

    test('tags containing commas survive round-trip as individual repeated params', () => {
        const state: UrlViewState = { includedTags: ['a,b', 'c,d,e'] };
        const query = serializeUrlState(state);
        expect(new URLSearchParams(query).getAll('includedTags')).toEqual(['a,b', 'c,d,e']);
        expect(parseUrlState(query)).toEqual(state);
    });

    test('invalid scalar values are ignored', () => {
        expect(parseUrlState('?colorAccuracy=abc&star=x&sortBy=nope&sortOrder=up&tagRule=maybe&specialFilter=all'))
            .toEqual({});
        expect(parseUrlState('?colorAccuracy=-1&colorAccuracy=151&colorAccuracy=1.5')).toEqual({});
        expect(parseUrlState('?color=red&color=#12345&color=#12345g')).toEqual({});
        expect(parseUrlState('?star=0&star=6&star=3.5&star=9')).toEqual({});
        expect(parseUrlState('?sortBy=random&sortOrder=ascending')).toEqual({});
    });

    test('valid scalars are parsed, including boundary values', () => {
        expect(parseUrlState('?colorAccuracy=0')).toEqual({ colorAccuracy: 0 });
        expect(parseUrlState('?colorAccuracy=150')).toEqual({ colorAccuracy: 150 });
        expect(parseUrlState('?colorAccuracy=60')).toEqual({ colorAccuracy: 60 });
        expect(parseUrlState('?star=unrated')).toEqual({ star: 'unrated' });
        expect(parseUrlState('?star=1')).toEqual({ star: '1' });
        expect(parseUrlState('?star=5')).toEqual({ star: '5' });
        expect(parseUrlState('?star=4%2B')).toEqual({ star: '4+' });
        expect(parseUrlState('?star=4+')).toEqual({ star: '4+' });
        expect(parseUrlState('?color=%23AbCdEf')).toEqual({ color: '#AbCdEf' });
        expect(parseUrlState('?tagRule=any')).toEqual({ tagRule: 'any' });
        expect(parseUrlState('?tagRule=all')).toEqual({ tagRule: 'all' });
        expect(parseUrlState('?specialFilter=trash')).toEqual({ specialFilter: 'trash' });
    });

    test('valid list values are kept and unknown entries are dropped', () => {
        expect(parseUrlState('?shapes=horizontal&shapes=bogus&shapes=16%3A9')).toEqual({
            shapes: ['horizontal', '16:9'],
        });
        expect(parseUrlState('?shapes=horizontal,vertical')).toEqual({
            shapes: ['horizontal', 'vertical'],
        });
        expect(parseUrlState('?types=JPG&types=png&types=not%20a%20type')).toEqual({
            types: ['jpg', 'png'],
        });
        expect(parseUrlState('?types=JPEG,JPG&types=jpeg&types=')).toEqual({
            types: ['jpeg', 'jpg', ''],
        });
        expect(parseUrlState('?includedTags=&includedTags=a&includedTags=a&includedTags=b')).toEqual({
            includedTags: ['a', 'b'],
        });
    });

    test('accepts aliases matching the items API query names', () => {
        expect(parseUrlState('?tag=a,b&excludedTag=c&shape=square&excludedShape=vertical&type=PNG&excludedType=gif'))
            .toEqual({
                includedTags: ['a', 'b'],
                excludedTags: ['c'],
                shapes: ['square'],
                excludedShapes: ['vertical'],
                types: ['png'],
                excludedTypes: ['gif'],
            });
    });

    test('first valid value wins when a scalar is repeated', () => {
        expect(parseUrlState('?sortBy=bogus&sortBy=name&sortBy=size')).toEqual({ sortBy: 'name' });
        expect(parseUrlState('?colorAccuracy=999&colorAccuracy=30')).toEqual({ colorAccuracy: 30 });
    });

    test('overlong and blank identifiers are ignored', () => {
        expect(parseUrlState(`?folderId=${'x'.repeat(300)}&itemId=%20%20`)).toEqual({});
        expect(parseUrlState('?folderId=folder%201&itemId=item%201')).toEqual({
            folderId: 'folder 1',
            itemId: 'item 1',
        });
    });
});
