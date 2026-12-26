import { libraryPath } from '../../lib/db';
import { createDownloadZipHandler } from '../../lib/downloadZipHandler';
import { ensureLockState, productionAccessDeps } from '../../lib/mediaAccess';

export const POST = createDownloadZipHandler({
    access: productionAccessDeps,
    ensureLockState,
    getLibraryPath: () => libraryPath
});
