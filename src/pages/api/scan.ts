import { getLibraryContext } from '../../lib/libraryRegistry';
import { createGuardedScanRoute } from '../../lib/requestSecurity';
import { scanGuard } from '../../lib/requestGuards';
import type { APIRoute } from 'astro';

// 200 accepted ({ message: "Scan started" }) | 409 busy | 503 library not configured | 500 generic,
// plus 403 (cross-origin) and 429 + Retry-After (rate limit / cooldown) from the guards.
// Response shapes and sanitization of the scan outcomes live in lib/scanLifecycle.ts.
// The rate limit is shared; busy state and cooldown belong to the selected library.
export const POST: APIRoute = async (context) => {
    const library = await getLibraryContext(context.request);
    return createGuardedScanRoute({
        guard: scanGuard,
        cooldown: library.scanCooldown,
        isScanning: () => library.getScanStatus().isScanning,
        start: library.startLibraryScan
    })(context);
};
