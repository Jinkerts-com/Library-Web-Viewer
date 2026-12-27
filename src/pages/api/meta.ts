import type { APIRoute } from 'astro';
import { getLibraryContext, type CacheFolder } from '../../lib/libraryRegistry';
import { createMetaHandler } from '../../lib/metaHandler';

export const GET: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createMetaHandler<CacheFolder>({
        ensureLockState: library.ensureLockState,
        getCache: library.getFolderCache,
        findFolder: library.findFolder,
        subtreeIds: library.subtreeIds
    })(context);
};
