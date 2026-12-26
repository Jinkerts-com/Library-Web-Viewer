import type { APIRoute } from 'astro';
import { getLibraryContext } from '../../lib/libraryRegistry';
import { createOriginalHandler } from '../../lib/mediaHandlers';

export const GET: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createOriginalHandler({
        access: library.access,
        prepare: library.ensureLockState,
        getLibraryPath: library.getLibraryPath
    })(context);
};
