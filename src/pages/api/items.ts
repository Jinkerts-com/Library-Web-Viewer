import type { APIRoute } from 'astro';
import { createItemsHandler } from '../../lib/itemsHandler';
import { getLibraryContext } from '../../lib/libraryRegistry';

export const GET: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createItemsHandler({
        db: library.db,
        ensureLockState: library.ensureLockState,
        getLockState: library.access.getLockState,
        subtreeFolderIds: (folderId) => {
            const folder = library.findFolder(folderId);
            return folder ? Array.from(library.subtreeIds(folder)) : null;
        }
    })(context);
};
