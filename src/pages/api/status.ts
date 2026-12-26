import { getLibraryContext } from '../../lib/libraryRegistry';

export async function GET(context?: { request: Request }) {
    // Without a request there is no selection to resolve: report the primary library
    const { getScanStatus, db } = context
        ? await getLibraryContext(context.request)
        : await import('../../lib/db');
    const status = getScanStatus();

    let count = 0;
    try {
        const result = db.query("SELECT COUNT(*) as c FROM items").get() as any;
        count = result ? result.c : 0;
    } catch (e) {
        console.error("Failed to get count", e);
    }

    return new Response(JSON.stringify({
        ...status,
        totalItems: count
    }), {
        headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "Vary": "Cookie"
        }
    });
}
