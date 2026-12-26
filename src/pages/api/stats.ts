import type { APIRoute } from 'astro';
import { getLibraryContext } from '../../lib/libraryRegistry';
import { createStatsHandler } from '../../lib/statsHandler';

export const GET: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createStatsHandler({
        db: library.db,
        ensureLockState: library.ensureLockState,
        getLockState: library.access.getLockState
    })(context);
};
