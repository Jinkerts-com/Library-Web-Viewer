import type { APIRoute } from 'astro';
import { lockedFolderIdsForRequest, type LockState } from './itemAccess';
import { parseFacetQuery, type ShapeKey } from './itemFacets';
import {
    appendFilters, readShapeCounts, shapeCountQuery, shapeFilter, typeCountQuery, typeFilter, zeroShapeCounts,
    type SqlFragment,
} from './itemFacetSql';
import { serializeItem } from './itemSerialization';
import { computeOffset, parseColorAccuracy, parseLimit, parsePage } from './requestParams';
import { nonThrowingLogger } from './scan';

/**
 * GET /api/items as a factory over injected dependencies (database, lock
 * state, folder tree), so the listing is testable against a temp database.
 *
 * Malformed JSON columns (SQL side): every json_each() input goes through
 * `safeArray()`, which yields NULL (no rows) unless the column is a valid JSON
 * array, so corrupt rows can never raise "malformed JSON" in filters, counts
 * or the contextual tag query.
 *
 * Fail-closed membership: when this request has any effective locked folder,
 * rows whose `folders` is not NULL/'' or a valid array of strings are excluded
 * from the list, the count and the contextual tags (never treated as
 * folderless). Only when no lock applies does malformed membership degrade to
 * "no folders" (folder-less in All / uncategorized, bad elements dropped).
 */

export interface ItemsHandlerDeps {
    db: { query(sql: string): { get(...p: any[]): unknown; all(...p: any[]): unknown[] } };
    ensureLockState: () => Promise<void>;
    getLockState: () => LockState;
    /** Folder ids in the subtree rooted at `folderId` (inclusive), or null if the folder does not exist. */
    subtreeFolderIds: (folderId: string) => string[] | null;
    log?: { error: (...args: any[]) => void };
}

export const GENERIC_ERROR_MESSAGE = "Internal server error";

const JSON_HEADERS = {
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
    "Vary": "Cookie"
};

export const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

function safeArray(column: string): string {
    return `CASE WHEN json_valid(${column}) THEN (CASE WHEN json_type(${column}) = 'array' THEN ${column} END) END`;
}

// Positive filters use the trigger-maintained item_tags/item_folders/items_fts
// tables (see schema.ts). Lock exclusion deliberately reads the raw column.
const SAFE_FOLDERS = safeArray('items.folders');
const SAFE_TAGS = safeArray('items.tags');
const SAFE_PALETTES = safeArray('items.palettes');

/** Membership is well-formed: NULL/'' (folderless) or a JSON array containing only strings. */
const MEMBERSHIP_OK = `(items.folders IS NULL OR items.folders = '' OR (${SAFE_FOLDERS} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM json_each(${SAFE_FOLDERS}) WHERE type <> 'text')))`;

/** WHERE fragment (leading AND) hiding locked-folder items; empty when no lock applies. */
export function lockExclusion(lockedIds: string[]): SqlFragment {
    if (!lockedIds.length) return { sql: '', params: [] };
    const placeholders = lockedIds.map(() => '?').join(', ');
    return {
        sql: ` AND ${MEMBERSHIP_OK} AND NOT EXISTS (SELECT 1 FROM json_each(${SAFE_FOLDERS}) WHERE value IN (${placeholders}))`,
        params: [...lockedIds],
    };
}

/**
 * `star` parameter: 'unrated', an exact rating '1'..'5' or a minimum '1+'..'5+'.
 * An unencoded "+" in a query string decodes to a space, so "4 " means "4+".
 * Returns null for anything else.
 */
function starFilter(raw: string): SqlFragment | null {
    if (raw === 'unrated') return { sql: 'COALESCE(star, 0) = 0', params: [] };
    const match = /^([1-5])([+ ])?$/.exec(raw);
    if (!match) return null;
    return match[2]
        ? { sql: 'COALESCE(star, 0) >= ?', params: [Number(match[1])] }
        : { sql: 'star = ?', params: [Number(match[1])] };
}

function hashSeedToInt32(seed: string): number {
    // FNV-1a over the seed, folded into a 31-bit positive SQLite integer.
    let hash = 0x811c9dc5;
    for (let i = 0; i < seed.length; i++) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash & 0x7fffffff;
}

function hexToRgb(hex: string): [number, number, number] | null {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? [parseInt(result[1], 16), parseInt(result[2], 16), parseInt(result[3], 16)] : null;
}

const sortExpressions: Record<string, string> = {
    modificationTime: "modificationTime",
    btime: "COALESCE(btime, modificationTime)",
    name: "name COLLATE NOCASE",
    ext: "ext COLLATE NOCASE",
    size: "size",
    dimensions: "(width * height)",
    star: "COALESCE(star, 0)",
    duration: "COALESCE(duration, 0)"
};

export function createItemsHandler(deps: ItemsHandlerDeps): APIRoute {
    const log = nonThrowingLogger(deps.log ?? console);

    return async ({ request }) => {
        try {
            const url = new URL(request.url);
            const search = url.searchParams.get('search');
            const tag = url.searchParams.get('tag');
            const folderId = url.searchParams.get('folderId');
            const page = parsePage(url.searchParams.get('page'));
            const limit = parseLimit(url.searchParams.get('limit'));
            const sortBy = url.searchParams.get('sortBy') || 'modificationTime';
            const sortOrder = url.searchParams.get('sortOrder') || 'desc';
            const seedParam = url.searchParams.get('seed');
            const excludedTagsStr = url.searchParams.get('excludedTags');
            const specialFilter = url.searchParams.get('specialFilter');
            const colorHex = url.searchParams.get('color');
            const colorAccuracy = parseColorAccuracy(url.searchParams.get('colorAccuracy'));
            const targetRgb = colorHex ? hexToRgb(colorHex) : null;

            const offset = computeOffset(page, limit);
            if (offset === null) return json({ error: "Invalid pagination" }, 400);

            const facetQuery = parseFacetQuery(url.searchParams);
            if (!facetQuery.ok) return json({ error: "Invalid filter parameters" }, 400);
            const facets = facetQuery.value;

            const starParam = url.searchParams.get('star');
            const starSel = starParam === null ? null : starFilter(starParam);
            if (starParam !== null && !starSel) return json({ error: "Invalid filter parameters" }, 400);

            let whereClause = " WHERE 1=1";
            const params: (string | number)[] = [];

            // Trash: deleted items are only visible in the dedicated trash view
            whereClause += specialFilter === 'trash'
                ? ` AND COALESCE(isDeleted, 0) = 1`
                : ` AND COALESCE(isDeleted, 0) = 0`;

            // Locked folders: hide their contents everywhere (search, All, tags,
            // trash...) unless this client unlocked them (verified session cookie);
            // unlocking a folder uncovers its whole subtree
            // Fail closed: until lock metadata has loaded, nothing can be listed
            await deps.ensureLockState();
            const effectiveLockedIds = lockedFolderIdsForRequest(deps.getLockState(), request);
            if (!effectiveLockedIds) {
                return json({ error: "Library is not ready" }, 503);
            }
            const lockSel = lockExclusion(Array.from(effectiveLockedIds));
            whereClause += lockSel.sql;
            params.push(...lockSel.params);

            // Special Filters Logic
            if (specialFilter === 'uncategorized') {
                whereClause += ` AND NOT EXISTS (SELECT 1 FROM item_folders WHERE item_id = items.id)`;
            } else if (specialFilter === 'untagged') {
                whereClause += ` AND NOT EXISTS (SELECT 1 FROM item_tags WHERE item_id = items.id)`;
            }

            // Filter by Folder
            if (folderId) {
                if (effectiveLockedIds.has(folderId)) {
                    return json({
                        items: [], totalItems: 0, relevantTags: [],
                        ...(page === 1 ? { shapeCounts: zeroShapeCounts(), typeCounts: {} } : {}),
                    });
                }

                if (url.searchParams.get('recursive') === 'true') {
                    const ids = deps.subtreeFolderIds(folderId);
                    if (ids) {
                        if (ids.length) {
                            const placeholders = ids.map(() => '?').join(', ');
                            whereClause += ` AND items.id IN (SELECT item_id FROM item_folders WHERE folder_id IN (${placeholders}))`;
                            params.push(...ids);
                        }
                    } else {
                        // Folder not found
                        whereClause += ` AND 1=0`;
                    }
                } else {
                    // Flat - Only this folder
                    whereClause += ` AND items.id IN (SELECT item_id FROM item_folders WHERE folder_id = ?)`;
                    params.push(folderId);
                }
            }

            // Snapshot of the view context (trash/locked/special/folder) before the
            // narrowing filters below — the contextual tag list is built from this so
            // it reflects the folder being viewed, not the current tag/search/color
            // selections
            const contextClause = whereClause;
            const contextParams = [...params];

            // Filter by Tag: "all" requires every selected tag, "any" matches items
            // with at least one of them
            if (tag) {
                const tags = tag.split(',');
                const exists = `items.id IN (SELECT item_id FROM item_tags WHERE tag = ?)`;
                if (url.searchParams.get('tagRule') === 'any') {
                    whereClause += ` AND (${tags.map(() => exists).join(' OR ')})`;
                    params.push(...tags);
                } else {
                    tags.forEach(t => {
                        whereClause += ` AND ${exists}`;
                        params.push(t);
                    });
                }
            }

            // Filter by Excluded Tags
            if (excludedTagsStr) {
                excludedTagsStr.split(',').forEach(t => {
                    whereClause += ` AND NOT EXISTS (SELECT 1 FROM item_tags WHERE item_id = items.id AND tag = ?)`;
                    params.push(t);
                });
            }

            // Filter by Search: escape LIKE metacharacters so literal % and _
            // are matched as characters, not wildcards.
            if (search) {
                // The trigram index only narrows candidates (it needs 3+ characters);
                // LIKE below stays the authority on what matches.
                if ([...search].length >= 3 && !search.includes('\0')) {
                    whereClause += ` AND items.id IN (SELECT item_id FROM items_fts WHERE items_fts MATCH ?)`;
                    params.push(`"${search.replaceAll('"', '""')}"`);
                }
                const escaped = search.replace(/[\\%_]/g, c => `\\${c}`);
                const term = `%${escaped}%`;
                whereClause += ` AND (name LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')`;
                params.push(term, term, term);
            }

            // Filter by Color (squared distance to any palette color, computed in SQL
            // so pagination stays in the database). Inclusive (<=) so tolerance 0 is an
            // exact match; only well-formed numeric [r,g,b] entries can match.
            if (targetRgb) {
                const [r, g, b] = targetRgb;
                const num = (i: number) => `json_type(p.value, '$.color[${i}]') IN ('integer', 'real')`;
                const diff = (i: number) => `(json_extract(p.value, '$.color[${i}]') - ?) * (json_extract(p.value, '$.color[${i}]') - ?)`;
                whereClause += ` AND EXISTS (
                    SELECT 1 FROM json_each(${SAFE_PALETTES}) AS p
                    WHERE CASE WHEN p.type = 'object'
                        THEN CASE WHEN json_type(p.value, '$.color') = 'array' AND json_array_length(p.value, '$.color') = 3
                            AND ${num(0)} AND ${num(1)} AND ${num(2)}
                            THEN ${diff(0)} + ${diff(1)} + ${diff(2)} <= ?
                            ELSE 0 END
                        ELSE 0 END
                )`;
                params.push(r, r, g, g, b, b, colorAccuracy * colorAccuracy);
            }

            // Filter by Star rating
            if (starSel) {
                whereClause += ` AND ${starSel.sql}`;
                params.push(...starSel.params);
            }

            // Shape/type facets compose from this protected base (folder/lock/special +
            // tags + search + color + star). Items add both dimensions; each facet count
            // omits its OWN dimension's includes and excludes but keeps the other.
            const base: SqlFragment = { sql: whereClause, params: [...params] };
            const shapeSel = shapeFilter(facets.includedShapes, facets.excludedShapes, facets.customRatio);
            const typeSel = typeFilter(facets.includedTypes, facets.excludedTypes);
            const itemsWhere = appendFilters(base, shapeSel, typeSel);

            // Sort (keys map to fixed SQL expressions; never interpolate user input).
            // Own-property check keeps prototype keys (constructor, toString, __proto__)
            // from resolving to non-SQL values.
            const sortExpr = Object.hasOwn(sortExpressions, sortBy)
                ? sortExpressions[sortBy]
                : sortExpressions.modificationTime;
            const safeOrder = sortOrder === "asc" ? "ASC" : "DESC";

            // Secondary key keeps ties in a stable order; the unique id last makes
            // pages deterministic (no duplicate/skipped rows). Seeded random is a
            // deterministic pseudo-random permutation of rowid keyed by the seed;
            // without a seed random stays RANDOM() (backwards compatible).
            const randomSort = specialFilter === 'random' || sortBy === 'random';
            let orderClause: string;
            if (randomSort) {
                if (seedParam !== null && seedParam !== '') {
                    const seed = hashSeedToInt32(seedParam);
                    const multiplier = ((seed ^ 0x9e3779b9) | 1) & 0x7fffffff;
                    orderClause = ` ORDER BY ((items.rowid * ${multiplier} + ${seed}) & 2147483647) ASC, items.id ASC`;
                } else {
                    orderClause = ` ORDER BY RANDOM()`;
                }
            } else {
                orderClause = ` ORDER BY ${sortExpr} ${safeOrder}, modificationTime DESC, items.id ASC`;
            }

            const countRow = deps.db.query(`SELECT COUNT(*) as count FROM items ${itemsWhere.sql}`).get(...itemsWhere.params) as { count: number } | undefined;
            const totalItems = countRow?.count || 0;

            const rows = deps.db
                .query(`SELECT * FROM items ${itemsWhere.sql} ${orderClause} LIMIT ? OFFSET ?`)
                .all(...itemsWhere.params, limit, offset) as Record<string, unknown>[];
            const items = rows.map(serializeItem);

            // Contextual Tags (with per-context usage counts)
            let relevantTags: string[] | undefined;
            let relevantTagCounts: Record<string, number> | undefined;
            if (page === 1) {
                try {
                    const tagRows = deps.db
                        .query(`SELECT je.value as tag, COUNT(*) as count FROM items, json_each(${SAFE_TAGS}) AS je ${contextClause} AND je.type = 'text' GROUP BY je.value`)
                        .all(...contextParams) as { tag: string; count: number }[];
                    relevantTags = tagRows.map(r => r.tag).sort();
                    relevantTagCounts = Object.fromEntries(tagRows.map(r => [r.tag, r.count]));
                } catch (e) {
                    // Never fall back to the global tag cache: it is not bound to the
                    // protected context (locks, folder, trash). Keep the item response.
                    log.error("[API] /items contextual tags error:", e);
                    relevantTags = [];
                    relevantTagCounts = {};
                }
            }

            // Facet counts (page 1 only). A failed facet query is logged and the
            // facet is omitted (= unavailable to the client); items are kept.
            let shapeCounts: Record<ShapeKey, number> | undefined;
            let typeCounts: Record<string, number> | undefined;
            if (page === 1) {
                try {
                    const q = shapeCountQuery(appendFilters(base, typeSel), facets.customRatio);
                    shapeCounts = readShapeCounts(deps.db.query(q.sql).get(...q.params) as Record<string, unknown> | undefined);
                } catch (e) {
                    log.error("[API] /items shape counts error:", e);
                }
                try {
                    const q = typeCountQuery(appendFilters(base, shapeSel));
                    const typeRows = deps.db.query(q.sql).all(...q.params) as { ext: string; count: number }[];
                    typeCounts = Object.fromEntries(typeRows.map(r => [String(r.ext), Number(r.count) || 0]));
                } catch (e) {
                    log.error("[API] /items type counts error:", e);
                }
            }

            return json({ items, totalItems, relevantTags, relevantTagCounts, shapeCounts, typeCounts });
        } catch (err) {
            log.error("[API] /items Error:", err);
            return json({ error: GENERIC_ERROR_MESSAGE }, 500);
        }
    };
}
