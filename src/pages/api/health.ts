import fs from 'fs';
import type { APIRoute } from 'astro';
import { createHealthHandler } from '../../lib/health';
import { parseLibrariesEnv, type LibraryEntry } from '../../lib/librariesConfig';
import { getLibraryContext } from '../../lib/libraryRegistry';

// Set immediately before each synchronous check() call
let rootToCheck = '';
let databases: { query: (sql: string) => { get: () => unknown } }[] = [];
let openError: unknown;

// One handler instance, so repeated failures are logged only once
const check = createHealthHandler({
    getLibraryPath: () => rootToCheck,
    probeDatabase: () => {
        if (openError) throw openError;
        for (const db of databases) db.query('SELECT 1').get();
    }
});

function isReadableDirectory(dir: string): boolean {
    try {
        if (!fs.statSync(dir).isDirectory()) return false;
        fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/** Opens (without scanning) the database of every configured library. */
async function openDatabases(libraries: LibraryEntry[]) {
    // With nothing configured this still resolves to the default database
    const ids = libraries.length ? libraries.map(l => l.id) : [''];
    const contexts = await Promise.all(ids.map(id =>
        getLibraryContext(new Request(`http://localhost/?lib=${encodeURIComponent(id)}`))));
    return contexts.map(context => context.db);
}

export const GET: APIRoute = async () => {
    const libraries = parseLibrariesEnv();
    let opened: typeof databases = [];
    let failure: unknown;
    try {
        opened = await openDatabases(libraries);
    } catch (error) {
        failure = error;
    }

    // Healthy only if every root is readable: report the first one that is not
    const broken = libraries.find(l => !isReadableDirectory(l.path));
    rootToCheck = (broken ?? libraries[0])?.path ?? '';
    databases = opened;
    openError = failure;
    return check();
};
