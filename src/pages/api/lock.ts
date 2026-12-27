import type { APIRoute } from 'astro';
import { getLibraryContext, type CacheFolder } from '../../lib/libraryRegistry';
import { createLockHandler } from '../../lib/unlockHandlers';
import { lockGuard } from '../../lib/requestGuards';

export const POST: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    await library.prepareFolders();
    return createLockHandler<CacheFolder>({
        guard: lockGuard,
        findFolder: library.findFolder,
        subtreeIds: library.subtreeIds
    })(context);
};
