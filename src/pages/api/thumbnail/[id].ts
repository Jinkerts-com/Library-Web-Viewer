import type { APIRoute } from 'astro';
import { getLibraryContext } from '../../../lib/libraryRegistry';
import { createThumbnailHandler } from '../../../lib/mediaHandlers';

export const GET: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createThumbnailHandler({
        access: library.access,
        prepare: library.ensureLockState,
        generateThumbnail: library.generateThumbnail,
        lastModified: (id) => library.cachedMediaMtime('thumbnail', id)
    })(context);
};
