/// <reference types="bun" />
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type CliCommand = 'serve' | 'setup' | 'update' | 'rebuild' | 'generate-thumbnails';

export interface CliArgs {
    command: CliCommand;
    host: string;
    port: number;
    dataDir?: string;
    libraryPath?: string;
    help: boolean;
}

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 4321;

const COMMANDS: readonly CliCommand[] = [
    'serve',
    'setup',
    'update',
    'rebuild',
    'generate-thumbnails',
];

export const HELP_TEXT = `Library Web Viewer CLI

Usage:
  lwv [command] [options]
  lwv <path-to-library> [options]

Commands:
  serve                Start the web viewer (default)
  setup                Run first-time setup and initial library scan
  update               Scan the library for changes
  rebuild              Delete the database/caches and rebuild from scratch
  generate-thumbnails  Generate missing thumbnails

Options:
  -l, --library <path> Path to an Eagle .library folder (auto-isolates its db/)
  --data-dir <path>    Directory holding .env and db/ (also LWV_HOME)
  --host <host>        Address to bind to (default 127.0.0.1, or HOST)
  --port <port>        Port to listen on (default 4321, or PORT)
  -h, --help           Show this help message
`;

export function parsePortValue(value: string): number {
    if (!/^\d+$/.test(value)) {
        throw new Error(`Invalid port "${value}": expected an integer between 1 and 65535.`);
    }
    const port = Number(value);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid port "${value}": expected an integer between 1 and 65535.`);
    }
    return port;
}

/**
 * Parse CLI arguments without touching process state (pure function).
 * Throws an Error with a user-facing message on invalid arguments.
 */
export function parseCliArgs(argv: string[]): CliArgs {
    let command: CliCommand | undefined;
    let host = DEFAULT_HOST;
    let port = DEFAULT_PORT;
    let dataDir: string | undefined;
    let libraryPath: string | undefined;
    let help = false;

    const readValue = (flag: string, inline: string | undefined, index: number): [string, number] => {
        if (inline !== undefined) {
            if (!inline) throw new Error(`${flag} requires a value.`);
            return [inline, index];
        }
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('-')) {
            throw new Error(`${flag} requires a value.`);
        }
        return [next, index + 1];
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];

        if (arg === '--help' || arg === '-h') {
            help = true;
            continue;
        }

        if (arg === '--host' || arg.startsWith('--host=')) {
            const inline = arg.startsWith('--host=') ? arg.slice('--host='.length) : undefined;
            const [value, nextIndex] = readValue('--host', inline, i);
            if (!value.trim()) throw new Error('--host requires a value.');
            host = value;
            i = nextIndex;
            continue;
        }

        if (arg === '--port' || arg.startsWith('--port=')) {
            const inline = arg.startsWith('--port=') ? arg.slice('--port='.length) : undefined;
            const [value, nextIndex] = readValue('--port', inline, i);
            port = parsePortValue(value);
            i = nextIndex;
            continue;
        }

        if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
            const inline = arg.startsWith('--data-dir=') ? arg.slice('--data-dir='.length) : undefined;
            const [value, nextIndex] = readValue('--data-dir', inline, i);
            if (!value.trim()) throw new Error('--data-dir requires a value.');
            dataDir = value;
            i = nextIndex;
            continue;
        }

        if (arg === '--library' || arg === '-l' || arg.startsWith('--library=')) {
            const inline = arg.startsWith('--library=') ? arg.slice('--library='.length) : undefined;
            const [value, nextIndex] = readValue('--library', inline, i);
            if (!value.trim()) throw new Error('--library requires a value.');
            libraryPath = value;
            i = nextIndex;
            continue;
        }

        if (arg.startsWith('-')) {
            throw new Error(`Unknown option: ${arg}`);
        }

        if ((COMMANDS as readonly string[]).includes(arg)) {
            if (command !== undefined) {
                throw new Error(`Unexpected argument: ${arg}`);
            }
            command = arg as CliCommand;
            continue;
        }

        // Allow passing a .library folder path positionally (e.g. drag-and-drop onto lwv.exe)
        if (!libraryPath && (arg.includes('/') || arg.includes('\\') || arg.toLowerCase().endsWith('.library'))) {
            libraryPath = arg;
            continue;
        }

        if (command !== undefined) {
            throw new Error(`Unexpected argument: ${arg}`);
        }

        throw new Error(`Unknown command "${arg}". Expected one of: ${COMMANDS.join(', ')}.`);
    }

    return {
        command: command ?? 'serve',
        host,
        port,
        dataDir,
        libraryPath,
        help,
    };
}

export function libraryDataDir(baseDataDir: string, resolvedLibraryPath: string): string {
    const normalized = process.platform === 'win32'
        ? resolvedLibraryPath.toLowerCase()
        : resolvedLibraryPath;
    const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 8);
    const rawName = path.basename(resolvedLibraryPath).replace(/\.library$/i, '');
    const slug = rawName.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'library';
    return path.join(baseDataDir, 'libraries', `${slug}-${hash}`);
}

function isCompiledExecutable(): boolean {
    const candidates = [import.meta.url, import.meta.dir, process.argv[1] ?? ''];
    return candidates.some((value) =>
        /(?:^|[\\/])(?:~BUN|\$bunfs)(?:[\\/]|$)/i.test(value) ||
        value.includes('/$bunfs/')
    );
}

function hasFlag(argv: string[], flag: string): boolean {
    return argv.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

async function main(argv: string[]): Promise<void> {
    let args: CliArgs;
    try {
        args = parseCliArgs(argv);
    } catch (error: any) {
        console.error(`[LWV] ${error?.message ?? error}`);
        console.error('[LWV] Run with --help for usage.');
        process.exit(1);
    }

    if (args.help) {
        console.log(HELP_TEXT);
        return;
    }

    const originalCwd = process.cwd();
    const compiled = isCompiledExecutable();
    const exeDir = path.dirname(process.execPath);

    const rawDataDir = args.dataDir
        ?? (process.env.LWV_HOME && process.env.LWV_HOME.trim() ? process.env.LWV_HOME.trim() : undefined)
        ?? (compiled ? exeDir : originalCwd);
    const baseDataDir = path.resolve(originalCwd, rawDataDir);

    // Explicitly load .env from the base data directory; ignore a missing file.
    const envFile = path.join(baseDataDir, '.env');
    try {
        process.loadEnvFile(envFile);
    } catch (error: any) {
        if (error?.code !== 'ENOENT') {
            console.error(`[LWV] Failed to load ${envFile}: ${error?.message ?? error}`);
            process.exit(1);
        }
    }

    // When --library (or drag-and-drop path) is given without an explicit --data-dir,
    // automatically isolate its SQLite DB and thumbnail cache under libraries/<name>-<hash>/.
    let dataDir = baseDataDir;
    if (args.libraryPath) {
        const resolvedLib = path.resolve(originalCwd, args.libraryPath);
        process.env.LIBRARY_PATH = resolvedLib;
        if (!args.dataDir) {
            dataDir = libraryDataDir(baseDataDir, resolvedLib);
            fs.mkdirSync(dataDir, { recursive: true });
        }
    }

    try {
        process.chdir(dataDir);
    } catch (error: any) {
        console.error(`[LWV] Cannot use data directory "${dataDir}": ${error?.message ?? error}`);
        process.exit(1);
    }

    // Bundled exiftool lives next to the executable (or in the working directory).
    if (!process.env.EXIFTOOL_PATH) {
        const exiftoolName = process.platform === 'win32' ? 'exiftool.exe' : 'exiftool';
        const bases = Array.from(new Set([
            ...(compiled ? [exeDir] : []),
            originalCwd,
            dataDir,
            ...(compiled ? [originalCwd, dataDir] : []),
        ]));
        for (const base of bases) {
            const candidate = path.join(base, 'vendor', 'exiftool', exiftoolName);
            try {
                if (fs.statSync(candidate).isFile()) {
                    process.env.EXIFTOOL_PATH = candidate;
                    break;
                }
            } catch {
                // Not present in this base directory; try the next one.
            }
        }
    }

    if (args.command === 'serve') {
        const host = hasFlag(argv, '--host')
            ? args.host
            : (process.env.HOST && process.env.HOST.trim() ? process.env.HOST.trim() : args.host);

        let port = args.port;
        if (!hasFlag(argv, '--port') && process.env.PORT && process.env.PORT.trim()) {
            try {
                port = parsePortValue(process.env.PORT.trim());
            } catch (error: any) {
                console.error(`[LWV] ${error?.message ?? error}`);
                process.exit(1);
            }
        }

        if (!process.env.LIBRARY_PATH || !process.env.LIBRARY_PATH.trim()) {
            console.error('[LWV] LIBRARY_PATH is not set.');
            console.error(`[LWV] Set LIBRARY_PATH in ${path.join(dataDir, '.env')} or the environment before starting the server.`);
            process.exit(1);
        }

        process.env.HOST = host;
        process.env.PORT = String(port);

        await import('../dist/server/entry.mjs');
        return;
    }

    switch (args.command) {
        case 'setup':
            await import('./setup');
            break;
        case 'update':
            await import('./update');
            break;
        case 'rebuild':
            await import('./rebuild');
            break;
        case 'generate-thumbnails':
            await import('./generate_thumbnails');
            break;
    }
}

if (import.meta.main) {
    main(process.argv.slice(2)).catch((error) => {
        console.error('[LWV] Fatal error:', error);
        process.exit(1);
    });
}
