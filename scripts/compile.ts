/// <reference types="bun" />
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dir, '..');
const isWindows = process.platform === 'win32';

function run(args: string[]): void {
    const result = spawnSync(args[0], args.slice(1), {
        cwd: root,
        stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        process.exit(result.status ?? 1);
    }
}

function copyExiftool(): void {
    const packageName = isWindows ? 'exiftool-vendored.exe' : 'exiftool-vendored.pl';
    const source = path.join(root, 'node_modules', packageName, 'bin');
    const destination = path.join(root, 'release', 'vendor', 'exiftool');

    if (!fs.existsSync(source)) {
        console.warn(`[COMPILE] ${packageName} is not installed; skipping bundled ExifTool.`);
        return;
    }

    fs.rmSync(destination, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(source, destination, { recursive: true });
    console.log(`[COMPILE] Copied ${packageName}/bin to ${path.relative(root, destination)}`);
}

function main(): void {
    console.log('[COMPILE] Building Astro server...');
    run(['bun', 'run', 'build']);

    const releaseDir = path.join(root, 'release');
    const outfile = path.join(releaseDir, isWindows ? 'lwv.exe' : 'lwv');
    fs.mkdirSync(releaseDir, { recursive: true });

    console.log(`[COMPILE] Compiling CLI executable to ${path.relative(root, outfile)}...`);
    run([
        'bun',
        'build',
        '--compile',
        '--aot',
        'scripts/cli.ts',
        '--asset',
        'dist/client',
        `--outfile=${path.relative(root, outfile)}`,
    ]);

    copyExiftool();
    console.log('[COMPILE] Done.');
}

main();
