import crypto from 'crypto';

// Per-process secret: unlock cookies stop verifying (folders re-lock) when
// the server restarts. Cached on globalThis so dev-mode HMR reloads of this
// module don't invalidate existing unlocks mid-session.
declare global {
    var __unlockSecret: Buffer | undefined;
}
const secret: Buffer = globalThis.__unlockSecret ?? (globalThis.__unlockSecret = crypto.randomBytes(32));

export function hashFolderPassword(password: string | null | undefined): string {
    return typeof password === 'string'
        ? crypto.createHash('sha256').update(password).digest('hex')
        : '';
}

function legacyFolderSignature(folderId: string): string {
    return crypto.createHmac('sha256', secret).update(folderId).digest('hex');
}

function boundFolderSignature(folderId: string, password: string | null | undefined): string {
    return crypto.createHmac('sha256', secret)
        .update(folderId + '\0' + hashFolderPassword(password))
        .digest('hex');
}

/**
 * Signs a folder id. The legacy HMAC over just the id remains as the first
 * component for existing callers and cookie compatibility; when the folder's
 * current stored password is supplied, a second password-bound HMAC is
 * appended so changing/removing the password invalidates the cookie.
 */
export function signFolderId(folderId: string, password?: string | null): string {
    const legacy = legacyFolderSignature(folderId);
    return password === undefined
        ? legacy
        : `${legacy}.${boundFolderSignature(folderId, password)}`;
}

function timedSafeEqualHex(expectedHex: string, actualHex: string): boolean {
    const expected = Buffer.from(expectedHex);
    const actual = Buffer.from(actualHex);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function verifyLegacyFolderId(folderId: string, signature: string): boolean {
    return timedSafeEqualHex(legacyFolderSignature(folderId), signature);
}

function verifyBoundFolderId(folderId: string, password: string | null | undefined, signature: string): boolean {
    return timedSafeEqualHex(boundFolderSignature(folderId, password), signature);
}

// Constant-time comparison that doesn't leak password length
export function safeEquals(a: string, b: string): boolean {
    const ha = crypto.createHash('sha256').update(a).digest();
    const hb = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(ha, hb);
}

const COOKIE_PREFIX = 'unlocked_';

export interface CookieOptions {
    /** Adds the `Secure` attribute. Only for HTTPS: browsers drop Secure cookies set over plain HTTP. */
    secure?: boolean;
    /** The folder's current stored password; binds the cookie so password changes invalidate it. */
    password?: string | null;
}

/**
 * Whether unlock cookies should carry `Secure`. `COOKIE_SECURE=true|1` forces it
 * (use behind a TLS-terminating reverse proxy, where this app only sees HTTP);
 * `COOKIE_SECURE=false|0` forbids it; otherwise it follows the request scheme,
 * so plain-HTTP LAN use keeps working. Forwarded-proto headers are not
 * consulted here (they are spoofable); the request URL is whatever the server
 * adapter derived from the actual connection.
 */
export function shouldUseSecureCookie(request: Request, env: Record<string, string | undefined> = process.env): boolean {
    const flag = env.COOKIE_SECURE?.trim().toLowerCase();
    if (flag === 'true' || flag === '1') return true;
    if (flag === 'false' || flag === '0') return false;
    try {
        return new URL(request.url).protocol === 'https:';
    } catch {
        return false;
    }
}

// No Max-Age/Expires: these are session cookies, as before
export function unlockCookie(folderId: string, { secure = false, password }: CookieOptions = {}): string {
    return `${COOKIE_PREFIX}${encodeURIComponent(folderId)}=${signFolderId(folderId, password)}; HttpOnly; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function expireUnlockCookie(folderId: string, { secure = false }: CookieOptions = {}): string {
    return `${COOKIE_PREFIX}${encodeURIComponent(folderId)}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

// Folder ids whose unlock cookies carry a valid signature. When `passwordFor`
// is supplied, the folder must still have a password and the cookie must be
// bound to that CURRENT one (so changing/removing it invalidates cookies issued
// earlier, even with the bound suffix stripped).
export function getUnlockedFolderIds(
    request: Request,
    passwordFor?: (folderId: string) => string | null | undefined
): Set<string> {
    const ids = new Set<string>();
    const cookieHeader = request.headers.get('cookie');
    if (!cookieHeader) return ids;

    for (const part of cookieHeader.split(';')) {
        const eq = part.indexOf('=');
        if (eq === -1) continue;
        const name = part.slice(0, eq).trim();
        const value = part.slice(eq + 1).trim();
        if (name.startsWith(COOKIE_PREFIX) && value) {
            // A malformed cookie name (bad percent-encoding) is just an invalid cookie
            let folderId: string;
            try {
                folderId = decodeURIComponent(name.slice(COOKIE_PREFIX.length));
            } catch {
                continue;
            }
            const dot = value.indexOf('.');
            const legacy = dot === -1 ? value : value.slice(0, dot);
            if (!verifyLegacyFolderId(folderId, legacy)) continue;
            if (passwordFor) {
                const password = passwordFor(folderId);
                if (typeof password !== 'string' || !password) continue;
                if (dot === -1 || !verifyBoundFolderId(folderId, password, value.slice(dot + 1))) continue;
            }
            ids.add(folderId);
        }
    }
    return ids;
}
