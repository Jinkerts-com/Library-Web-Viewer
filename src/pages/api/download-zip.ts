import type { APIRoute } from 'astro';
import { createDownloadZipHandler } from '../../lib/downloadZipHandler';
import { getLibraryContext } from '../../lib/libraryRegistry';

export const POST: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createDownloadZipHandler({
        access: library.access,
        ensureLockState: library.ensureLockState,
        getLibraryPath: library.getLibraryPath
    })(context);
};
