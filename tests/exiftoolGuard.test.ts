/**
 * ExifTool guard: explicit path, missing-binary fast fallback. thumbnailUtils.ts
 * reads LIBRARY_PATH and writes <cwd>/db at import time, so each scenario runs in
 * a subprocess inside a disposable directory.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";

const modulePath = path.join(import.meta.dir, "..", "src", "lib", "thumbnailUtils.ts");

const scenario = `
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

const images = path.join(process.env.LIBRARY_PATH, 'images');
for (const id of ['BARE', 'THUMB']) {
    fs.mkdirSync(path.join(images, id + '.info'), { recursive: true });
    fs.writeFileSync(path.join(images, id + '.info', 'shot.cr2'), 'not an image');
}
await sharp({ create: { width: 32, height: 32, channels: 3, background: '#f00' } })
    .png().toFile(path.join(images, 'THUMB.info', 'shot_thumbnail.png'));

const warnings = [];
console.warn = (...args) => warnings.push(args.join(' '));
console.error = () => {};

const { generatePreview, PREVIEW_CACHE_DIR } = await import(process.env.MODULE_PATH);
// thumbnailUtils pulls in db.ts (watcher, database), which must be closed for the process to exit
const { closeResources } = await import(path.join(path.dirname(process.env.MODULE_PATH), 'db.ts'));

const started = performance.now();
const bare = await generatePreview('BARE', 'cr2');
const thumb = await generatePreview('THUMB', 'cr2');
const elapsed = performance.now() - started;

await closeResources();
console.log('RESULT:' + JSON.stringify({
    elapsed,
    bareIsNull: bare === null,
    thumbIsImage: thumb !== null && (await sharp(thumb).metadata()).format === 'webp',
    warnings,
    temps: fs.readdirSync(PREVIEW_CACHE_DIR).filter(f => f.startsWith('_temp_'))
}));
`;

let root: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "exiftool-guard-"));
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function runScenario(exiftoolEnv: string | undefined) {
    const script = path.join(root, "scenario.mjs");
    const sharpPath = Bun.resolveSync("sharp", import.meta.dir);
    fs.writeFileSync(script, scenario.replace("from 'sharp'", () => `from ${JSON.stringify(sharpPath)}`));

    const env: Record<string, string | undefined> = {
        ...process.env,
        LIBRARY_PATH: path.join(root, "Library.library"),
        MODULE_PATH: modulePath,
        DISABLE_WATCHER: "true",
        VERBOSE: "false",
        EXIFTOOL_PATH: exiftoolEnv
    };
    if (exiftoolEnv === undefined) delete env.EXIFTOOL_PATH;

    const proc = Bun.spawn([process.execPath, script], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited
    ]);
    const line = stdout.split("\n").find(l => l.startsWith("RESULT:"));
    if (code !== 0 || !line) throw new Error(`scenario failed (${code}): ${stderr}\n${stdout}`);
    return JSON.parse(line.slice("RESULT:".length));
}

describe("ExifTool guard", () => {
    test("a missing EXIFTOOL_PATH binary fails fast, warns once and falls back", async () => {
        const missing = path.join(root, "nope", "exiftool.exe");
        const result = await runScenario(missing);
        const exifWarnings = result.warnings.filter((w: string) => /exiftool/i.test(w));

        expect(result.elapsed).toBeLessThan(2000);
        expect(result.bareIsNull).toBe(true);
        expect(result.thumbIsImage).toBe(true);
        expect(exifWarnings).toHaveLength(1);
        expect(exifWarnings[0]).toContain(missing);
        expect(result.temps).toEqual([]);
    }, 30_000);

    test("without EXIFTOOL_PATH the vendored binary is discovered and shutdown completes", async () => {
        const result = await runScenario(undefined);
        const exifWarnings = result.warnings.filter((w: string) => /exiftool/i.test(w));

        expect(exifWarnings).toEqual([]);
        expect(result.bareIsNull).toBe(true);
        expect(result.thumbIsImage).toBe(true);
        expect(result.temps).toEqual([]);
    }, 60_000);
});
