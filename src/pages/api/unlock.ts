import type { APIRoute } from 'astro';
import { getLibraryContext, type CacheFolder } from '../../lib/libraryRegistry';
import { createUnlockHandler } from '../../lib/unlockHandlers';
import { unlockGuard } from '../../lib/requestGuards';

// Same-origin (403) and per-client rate limit (429 + Retry-After) are enforced by
// unlockGuard before the password is looked at; see lib/requestSecurity.ts.
export const POST: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    await library.prepareFolders();
    return createUnlockHandler<CacheFolder>({
        guard: unlockGuard,
        findFolder: library.findFolder,
        subtreeIds: library.subtreeIds
    })(context);
};
