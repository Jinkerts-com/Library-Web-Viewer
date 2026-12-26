/**
 * Astro middleware: production Host allowlist (DNS rebinding protection) and
 * global security headers.
 */

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
};

/**
 * Extracts the lowercase hostname from a Host header (or allowlist entry),
 * dropping any optional port and preserving brackets for IPv6 literals.
 */
export function normalizeHost(value: string | null | undefined): string {
    let raw = (value ?? '').trim().toLowerCase();
    if (!raw) return '';

    if (raw.startsWith('[')) {
        // Bracketed IPv6 literal, optionally followed by :port
        const end = raw.indexOf(']');
        if (end === -1) return raw;
        return raw.slice(0, end + 1);
    }

    // Non-bracketed: strip a single trailing :port. Bare IPv6 without brackets
    // is not a valid Host header, but avoid mangling it if somehow present.
    const firstColon = raw.indexOf(':');
    if (firstColon !== -1) {
        const lastColon = raw.lastIndexOf(':');
        if (firstColon === lastColon) {
            const maybePort = raw.slice(lastColon + 1);
            if (/^\d*$/.test(maybePort)) {
                raw = raw.slice(0, lastColon);
            }
        }
    }

    // Strip trailing DNS root dot for consistent matching.
    if (raw.endsWith('.')) raw = raw.slice(0, -1);
    return raw;
}

/**
 * Parses a comma-separated ALLOWED_HOSTS env value into normalized hostnames.
 * Returns an empty array when unset or blank.
 */
export function parseAllowedHosts(allowedHostsEnv: string | null | undefined): string[] {
    if (!allowedHostsEnv) return [];
    return allowedHostsEnv
        .split(',')
        .map((entry) => {
            const normalized = normalizeHost(entry);
            // Bare IPv6 literals (e.g. ::1, 2001:db8::1) are normalized to the
            // bracketed form used by Host headers so they match consistently.
            if (!normalized.startsWith('[') && (normalized.match(/:/g)?.length ?? 0) >= 2) {
                return `[${normalized}]`;
            }
            return normalized;
        })
        .filter((entry) => entry.length > 0);
}

/**
 * Returns true when `hostHeader` is permitted.
 * When ALLOWED_HOSTS is unset/empty, all hosts are allowed (default local /
 * Docker behavior). Otherwise only listed hostnames match, case-insensitively
 * and ignoring optional ports.
 */
export function isAllowedHost(
    hostHeader: string | null | undefined,
    allowedHostsEnv: string | null | undefined,
): boolean {
    const allowed = parseAllowedHosts(allowedHostsEnv);
    if (allowed.length === 0) return true;

    const hostname = normalizeHost(hostHeader);
    if (!hostname) return false;
    return allowed.includes(hostname);
}

function withSecurityHeaders(response: Response): Response {
    try {
        const headers = response.headers;
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
            // Preserve stricter route-specific headers if already present.
            if (!headers.has(name)) headers.set(name, value);
        }
        return response;
    } catch {
        const headers = new Headers(response.headers);
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
            if (!headers.has(name)) headers.set(name, value);
        }
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        });
    }
}

interface MiddlewareContext {
    request: Request;
}

type MiddlewareNext = () => Promise<Response>;

function isHealthRequest(request: Request): boolean {
    try {
        return new URL(request.url).pathname === '/api/health';
    } catch {
        return false;
    }
}

export async function onRequest(context: MiddlewareContext, next: MiddlewareNext): Promise<Response> {
    const hostHeader = context.request.headers.get('host');

    // Container/orchestrator health probes connect via loopback, which may not be
    // listed in ALLOWED_HOSTS; the health endpoint is always reachable.
    if (!isHealthRequest(context.request) && !isAllowedHost(hostHeader, process.env.ALLOWED_HOSTS)) {
        const headers = new Headers(SECURITY_HEADERS);
        headers.set('Content-Type', 'text/plain; charset=utf-8');
        return new Response('Forbidden', { status: 403, headers });
    }

    const response = await next();
    return withSecurityHeaders(response);
}
