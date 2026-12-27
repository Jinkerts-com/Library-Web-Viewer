import type { APIRoute } from 'astro';
import { getLibraryContext } from '../../../lib/libraryRegistry';
import { createPreviewHandler } from '../../../lib/mediaHandlers';

export const GET: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createPreviewHandler({
        access: library.access,
        prepare: library.ensureLockState,
        generatePreview: library.generatePreview,
        lastModified: (id) => library.cachedMediaMtime('preview', id)
    })(context);
};
