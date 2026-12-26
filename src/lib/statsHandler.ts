import type { APIRoute } from 'astro';
import { lockedFolderIdsForRequest, type LockState } from './itemAccess';
import { TYPE_KEY_EXPR } from './itemFacetSql';
import { GENERIC_ERROR_MESSAGE, json, lockExclusion } from './itemsHandler';
import { nonThrowingLogger } from './scan';

/**
 * GET /api/stats: library totals over the non-deleted items this request may
 * see. Uses the same fail-closed lock exclusion as /api/items, so locked items
 * contribute to no total, extension, tag or rating count.
 */

export interface StatsHandlerDeps {
    db: { query(sql: string): { get(...p: any[]): unknown; all(...p: any[]): unknown[] } };
    ensureLockState: () => Promise<void>;
    getLockState: () => LockState;
    log?: { error: (...args: any[]) => void };
}

export interface LibraryStats {
    totalItems: number;
    totalBytes: number;
    topExtensions: { ext: string; count: number }[];
    topTags: { tag: string; count: number }[];
    /** Items per rating, keys "0" (unrated) to "5". */
    ratedCounts: Record<string, number>;
}

const TOP_EXTENSIONS = 10;
const TOP_TAGS = 15;

export function createStatsHandler(deps: StatsHandlerDeps): APIRoute {
    const log = nonThrowingLogger(deps.log ?? console);

    return async ({ request }) => {
        try {
            await deps.ensureLockState();
            const lockedIds = lockedFolderIdsForRequest(deps.getLockState(), request);
            if (!lockedIds) return json({ error: "Library is not ready" }, 503);

            const lock = lockExclusion(Array.from(lockedIds));
            const where = ` WHERE COALESCE(items.isDeleted, 0) = 0${lock.sql}`;
            const all = <T>(sql: string) => deps.db.query(sql).all(...lock.params) as T[];

            const totals = deps.db
                .query(`SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM items ${where}`)
                .get(...lock.params) as { count: number; bytes: number };

            const topExtensions = all<{ ext: string; count: number }>(
                `SELECT ${TYPE_KEY_EXPR} AS ext, COUNT(*) AS count FROM items ${where} GROUP BY ${TYPE_KEY_EXPR} ORDER BY count DESC, ext ASC LIMIT ${TOP_EXTENSIONS}`
            );

            const topTags = all<{ tag: string; count: number }>(
                `SELECT item_tags.tag AS tag, COUNT(*) AS count FROM item_tags JOIN items ON items.id = item_tags.item_id ${where} GROUP BY item_tags.tag ORDER BY count DESC, tag ASC LIMIT ${TOP_TAGS}`
            );

            const ratedCounts: Record<string, number> = { '0': 0, '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
            for (const row of all<{ star: number; count: number }>(
                `SELECT COALESCE(star, 0) AS star, COUNT(*) AS count FROM items ${where} GROUP BY COALESCE(star, 0)`
            )) {
                const key = String(row.star);
                if (Object.hasOwn(ratedCounts, key)) ratedCounts[key] = row.count;
            }

            const stats: LibraryStats = {
                totalItems: totals.count,
                totalBytes: totals.bytes,
                topExtensions,
                topTags,
                ratedCounts,
            };
            return json(stats);
        } catch (err) {
            log.error("[API] /stats Error:", err);
            return json({ error: GENERIC_ERROR_MESSAGE }, 500);
        }
    };
}
