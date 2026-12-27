export interface LibraryEntry {
    id: string;
    name: string;
    path: string;
}

export const LIBRARY_COOKIE_NAME = 'lwv_library';

/**
 * Returns the final path segment, accepting both POSIX and Windows separators
 * regardless of the host platform this runs on.
 */
function basename(p: string): string {
    const trimmed = p.replace(/[\\/]+$/, '');
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] ?? '';
}

function nameFromPath(p: string): string {
    return basename(p).replace(/\.library$/i, '').trim() || 'Library';
}

function slugify(value: string): string {
    return value
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

function uniqueId(base: string, used: Set<string>): string {
    const root = base || 'library';
    if (!used.has(root)) {
        used.add(root);
        return root;
    }
    let suffix = 2;
    while (used.has(`${root}-${suffix}`)) suffix++;
    const id = `${root}-${suffix}`;
    used.add(id);
    return id;
}

interface RawEntry {
    id?: unknown;
    name?: unknown;
    path?: unknown;
}

function buildEntries(rawEntries: readonly RawEntry[]): LibraryEntry[] {
    const used = new Set<string>();
    const entries: LibraryEntry[] = [];

    for (const raw of rawEntries) {
        if (!raw || typeof raw !== 'object') continue;
        if (typeof raw.path !== 'string') continue;
        const entryPath = raw.path.trim();
        if (!entryPath) continue;

        const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
        const name = rawName || nameFromPath(entryPath);

        const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
        const idBase = slugify(rawId || name) || slugify(nameFromPath(entryPath));
        const id = uniqueId(idBase, used);

        entries.push({ id, name, path: entryPath });
    }

    return entries;
}

function parseJsonLibraries(value: string): LibraryEntry[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) return [];
    return buildEntries(parsed as RawEntry[]);
}

function parseDelimitedLibraries(value: string): LibraryEntry[] {
    const rawEntries: RawEntry[] = [];
    for (const segment of value.split(/[;\r\n]+/)) {
        const item = segment.trim();
        if (!item) continue;

        const eq = item.indexOf('=');
        if (eq === -1) {
            const entryPath = item.trim();
            if (!entryPath) continue;
            rawEntries.push({ name: nameFromPath(entryPath), path: entryPath });
            continue;
        }

        const name = item.slice(0, eq).trim();
        const entryPath = item.slice(eq + 1).trim();
        if (!entryPath) continue;
        rawEntries.push({ name: name || undefined, path: entryPath });
    }
    return buildEntries(rawEntries);
}

export function parseLibrariesEnv(env: Record<string, string | undefined> = process.env): LibraryEntry[] {
    const librariesEnv = env.LIBRARIES?.trim();
    if (librariesEnv) {
        return librariesEnv.startsWith('[')
            ? parseJsonLibraries(librariesEnv)
            : parseDelimitedLibraries(librariesEnv);
    }

    const libraryPath = env.LIBRARY_PATH?.trim();
    if (libraryPath) {
        return [{
            id: 'default',
            name: nameFromPath(libraryPath),
            path: libraryPath,
        }];
    }

    return [];
}

function readCookie(request: Request, name: string): string | null {
    const header = request.headers.get('cookie');
    if (!header) return null;

    for (const part of header.split(';')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        if (key !== name) continue;
        const rawValue = trimmed.slice(eq + 1).trim();
        try {
            return decodeURIComponent(rawValue);
        } catch {
            return rawValue;
        }
    }
    return null;
}

export function resolveLibraryId(request: Request, libraries: readonly LibraryEntry[]): string | null {
    const url = new URL(request.url);
    const candidates = [
        url.searchParams.get('lib'),
        readCookie(request, LIBRARY_COOKIE_NAME),
    ];

    for (const candidate of candidates) {
        if (!candidate) continue;
        const match = libraries.find((entry) => entry.id === candidate);
        if (match) return match.id;
    }

    return libraries[0]?.id ?? null;
}

export function librarySelectionCookie(libraryId: string, secure = false): string {
    return `${LIBRARY_COOKIE_NAME}=${encodeURIComponent(libraryId)}; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
}
