import type { APIRoute } from 'astro';
import { getActiveLibraryId, listPublicLibraries } from '../../lib/libraryRegistry';

export const GET: APIRoute = ({ request }) =>
    new Response(JSON.stringify({
        libraries: listPublicLibraries(),
        activeLibraryId: getActiveLibraryId(request)
    }), {
        headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'private, no-store',
            'Vary': 'Cookie'
        }
    });
