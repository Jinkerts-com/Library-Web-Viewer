import path from 'path';
import type { APIRoute } from 'astro';
import { authorizeItem, lockedFolderIdsForRequest, type AccessDeps } from './itemAccess';
import { isSafeItemId, resolveOriginal } from './mediaPaths';
import { checkSameOrigin, forbiddenResponse } from './requestSecurity';
import { nonThrowingLogger } from './scan';
import { createZipStream, type ZipEntrySource } from './zipStream';

/**
 * POST /api/download-zip `{ ids: string[] }`: the originals of the requested
 * items as one streamed ZIP. Every item is authorized individually; unknown,
 * locked and fileless items are left out (indistinguishably), and 404 is
 * returned when nothing is left. 400 | 403 | 404 | 413 | 500 | 503.
 */

export const MAX_ZIP_ITEMS = 200;
export const MAX_ZIP_BODY_BYTES = 64 * 1024;

export interface DownloadZipHandlerDeps {
    access: AccessDeps;
    ensureLockState: () => Promise<void>;
    getLibraryPath: () => string;
    log?: { error: (...args: any[]) => void };
}

const PRIVATE_HEADERS = {
    'Cache-Control': 'private, no-store',
    'Vary': 'Cookie',
    'X-Content-Type-Options': 'nosniff'
};

const failure = (error: string, status: number) =>
    new Response(JSON.stringify({ success: false, error }), {
        status,
        headers: { 'Content-Type': 'application/json', ...PRIVATE_HEADERS }
    });

const invalidRequest = () => failure('Invalid request', 400);
const tooLarge = () => failure('Request too large', 413);
const notReady = () => failure('Library is not ready', 503);

/** The requested ids, or the error response to send instead. */
async function readIds(request: Request): Promise<string[] | Response> {
    // Content-Length is only a hint (absent or wrong), so the body is also counted while reading
    if (Number(request.headers.get('content-length')) > MAX_ZIP_BODY_BYTES) return tooLarge();
    const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return invalidRequest();

    let body: unknown;
    try {
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = request.body?.getReader();
        while (reader) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_ZIP_BODY_BYTES) {
                void reader.cancel().catch(() => { });
                return tooLarge();
            }
            chunks.push(value);
        }
        body = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
    } catch {
        return invalidRequest();
    }

    const ids = (body as { ids?: unknown } | null)?.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_ZIP_ITEMS) return invalidRequest();
    if (!ids.every(isSafeItemId) || new Set(ids).size !== ids.length) return invalidRequest();
    return ids;
}

export function createDownloadZipHandler(deps: DownloadZipHandlerDeps): APIRoute {
    const log = nonThrowingLogger(deps.log ?? console);

    return async ({ request }) => {
        if (!checkSameOrigin(request).ok) return forbiddenResponse();
        const ids = await readIds(request);
        if (ids instanceof Response) return ids;

        try {
            try {
                await deps.ensureLockState();
                if (!lockedFolderIdsForRequest(deps.access.getLockState(), request)) return notReady();
            } catch (error) {
                log.error("[API] /download-zip lock state error:", error);
                return notReady();
            }

            const libraryPath = deps.getLibraryPath();
            const sources: ZipEntrySource[] = [];
            for (const id of ids) {
                const decision = authorizeItem(deps.access, request, id);
                if (!decision.ok) {
                    if (decision.status === 503) return notReady();
                    continue;
                }
                const { item } = decision;
                const fileName = `${item.name}.${item.ext}`;
                // A name with separators can't be a directory entry (see originalUrl in mediaUrls)
                const resolved = resolveOriginal(libraryPath, item.id, item.ext, fileName, { recoveryOnly: /[\/\\]/.test(fileName) });
                if (resolved.kind !== 'ok') continue;
                sources.push({ name: path.basename(resolved.path), path: resolved.path });
            }
            if (sources.length === 0) return failure('Not found', 404);

            const body = createZipStream(sources, {
                onSkip: (source, error) => log.error("[API] /download-zip skipped a file:", source.path, error)
            });
            return new Response(body, {
                status: 200,
                headers: {
                    'Content-Type': 'application/zip',
                    'Content-Disposition': 'attachment; filename="library-selection.zip"',
                    ...PRIVATE_HEADERS
                }
            });
        } catch (error) {
            log.error("[API] /download-zip Error:", error);
            return failure('Internal Server Error', 500);
        }
    };
}
