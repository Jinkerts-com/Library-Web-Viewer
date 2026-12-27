import type { APIRoute } from 'astro';
import { librarySelectionCookie } from '../../../lib/librariesConfig';
import { listPublicLibraries } from '../../../lib/libraryRegistry';
import { checkSameOrigin, forbiddenResponse } from '../../../lib/requestSecurity';
import { shouldUseSecureCookie } from '../../../lib/unlock';

const MAX_BODY_BYTES = 4 * 1024;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', ...headers }
    });

/** Reads at most MAX_BODY_BYTES, cancelling the stream as soon as it goes over; null when too large. */
async function readLimitedBody(request: Request): Promise<string | null> {
    const reader = request.body?.getReader();
    if (!reader) return '';
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks).toString('utf8');
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
            // Not awaited: the 413 must not depend on the source acknowledging the cancel
            void reader.cancel().catch(() => { });
            return null;
        }
        chunks.push(value);
    }
}

export const POST: APIRoute = async ({ request }) => {
    if (!checkSameOrigin(request).ok) return forbiddenResponse();

    const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return json({ error: 'Invalid request' }, 400);
    if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return json({ error: 'Request too large' }, 413);

    let libraryId: unknown;
    try {
        const text = await readLimitedBody(request);
        if (text === null) return json({ error: 'Request too large' }, 413);
        libraryId = JSON.parse(text)?.libraryId;
    } catch {
        return json({ error: 'Invalid request' }, 400);
    }
    if (typeof libraryId !== 'string' || !libraryId) return json({ error: 'Invalid request' }, 400);

    if (!listPublicLibraries().some(library => library.id === libraryId)) {
        return json({ error: 'Library not found' }, 404);
    }

    return json({ activeLibraryId: libraryId }, 200, {
        'Set-Cookie': librarySelectionCookie(libraryId, shouldUseSecureCookie(request))
    });
};
