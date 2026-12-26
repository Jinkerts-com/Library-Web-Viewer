import { safeEquals, unlockCookie, expireUnlockCookie, getUnlockedFolderIds, shouldUseSecureCookie } from './unlock';
import type { GuardContext, RequestGuard } from './requestSecurity';

/**
 * POST /api/unlock and POST /api/lock. Response shapes are unchanged:
 *   unlock: 200 { success, unlockedIds } + Set-Cookie | 400 | 401 | 404 | 413
 *   lock:   200 { success, lockedIds }   + Set-Cookie | 400 | 404 | 413
 * The guard (same-origin 403 / rate limit 429) runs before the body is read.
 */

export interface FolderLike {
    id: string;
    password?: string | null;
}

export interface UnlockHandlerDeps<F extends FolderLike> {
    guard: RequestGuard;
    findFolder: (id: string) => F | null;
    subtreeIds: (folder: F) => Iterable<string>;
}

export const MAX_BODY_BYTES = 64 * 1024;

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', Vary: 'Cookie', ...headers }
    });

const invalidRequest = () => json({ success: false, error: 'Invalid request' }, 400);
const tooLarge = () => json({ success: false, error: 'Request too large' }, 413);

/** The parsed JSON object, or the error response to send instead. */
async function readJsonBody(request: Request): Promise<Record<string, unknown> | Response> {
    // Content-Length is only a hint (absent or wrong), so the body is also counted while reading
    if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return tooLarge();
    const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return invalidRequest();

    try {
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = request.body?.getReader();
        while (reader) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_BODY_BYTES) {
                void reader.cancel().catch(() => { });
                return tooLarge();
            }
            chunks.push(value);
        }
        const body: unknown = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
        return body !== null && typeof body === 'object' ? body as Record<string, unknown> : invalidRequest();
    } catch {
        return invalidRequest();
    }
}

export function createUnlockHandler<F extends FolderLike>({ guard, findFolder, subtreeIds }: UnlockHandlerDeps<F>) {
    return async (ctx: GuardContext): Promise<Response> => {
        const blocked = guard(ctx);
        if (blocked) return blocked;
        const { request } = ctx;

        const body = await readJsonBody(request);
        if (body instanceof Response) return body;
        const { folderId, password } = body;

        if (typeof folderId !== 'string' || typeof password !== 'string' || !password) {
            return json({ success: false, error: 'Invalid request' }, 400);
        }

        const folder = findFolder(folderId);
        if (!folder || !folder.password) {
            return json({ success: false, error: 'Folder not found' }, 404);
        }

        // Accepted stored formats (pinned by tests/requestSecurity.test.ts):
        // Eagle stores folder passwords Base64-encoded in metadata.json (observed in the
        // test library); a plaintext match is also accepted in case other versions store
        // it raw. Encoding semantics are intentionally unchanged until real Eagle
        // fixtures justify removing the raw fallback.
        const decoded = Buffer.from(folder.password, 'base64').toString('utf8');
        if (!safeEquals(decoded, password) && !safeEquals(folder.password, password)) {
            return json({ success: false, error: 'Incorrect password' }, 401);
        }

        // Unlocking a folder unlocks its whole subtree
        const unlockedIds = Array.from(subtreeIds(folder));

        return json({ success: true, unlockedIds }, 200, {
            'Set-Cookie': unlockCookie(folderId, { secure: shouldUseSecureCookie(request), password: folder.password })
        });
    };
}

export function createLockHandler<F extends FolderLike>({ guard, findFolder, subtreeIds }: UnlockHandlerDeps<F>) {
    return async (ctx: GuardContext): Promise<Response> => {
        const blocked = guard(ctx);
        if (blocked) return blocked;
        const { request } = ctx;

        const body = await readJsonBody(request);
        if (body instanceof Response) return body;
        const { folderId } = body;

        if (typeof folderId !== 'string') {
            return json({ success: false, error: 'Invalid request' }, 400);
        }

        const folder = findFolder(folderId);
        if (!folder) {
            return json({ success: false, error: 'Folder not found' }, 404);
        }

        // Re-locking covers the same subtree the unlock uncovered
        const lockedIds = Array.from(subtreeIds(folder));

        // Subfolders unlocked on their own hold their own cookies: expire those too
        const held = getUnlockedFolderIds(request, (id) => findFolder(id)?.password);
        const secure = shouldUseSecureCookie(request);
        const response = json({ success: true, lockedIds }, 200);
        for (const id of new Set([folderId, ...lockedIds.filter(id => held.has(id))])) {
            response.headers.append('Set-Cookie', expireUnlockCookie(id, { secure }));
        }
        return response;
    };
}
