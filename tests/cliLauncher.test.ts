import { describe, expect, test } from 'bun:test';
import { DEFAULT_HOST, DEFAULT_PORT, parseCliArgs } from '../scripts/cli';

describe('parseCliArgs', () => {
    test('defaults to serve on 127.0.0.1:4321', () => {
        expect(parseCliArgs([])).toEqual({
            command: 'serve',
            host: '127.0.0.1',
            port: 4321,
            dataDir: undefined,
            help: false,
        });
        expect(parseCliArgs([]).host).toBe(DEFAULT_HOST);
        expect(parseCliArgs([]).port).toBe(DEFAULT_PORT);
    });

    test('parses --host in both forms', () => {
        expect(parseCliArgs(['--host', '0.0.0.0']).host).toBe('0.0.0.0');
        expect(parseCliArgs(['serve', '--host=192.168.1.20']).host).toBe('192.168.1.20');
    });

    test('parses --port in both forms', () => {
        expect(parseCliArgs(['--port', '8080']).port).toBe(8080);
        expect(parseCliArgs(['serve', '--port=5000']).port).toBe(5000);
    });

    test('parses --data-dir in both forms', () => {
        expect(parseCliArgs(['--data-dir', '/var/lib/lwv']).dataDir).toBe('/var/lib/lwv');
        expect(parseCliArgs(['--data-dir=./data']).dataDir).toBe('./data');
    });

    test('parses every subcommand', () => {
        expect(parseCliArgs(['serve']).command).toBe('serve');
        expect(parseCliArgs(['setup']).command).toBe('setup');
        expect(parseCliArgs(['update']).command).toBe('update');
        expect(parseCliArgs(['rebuild']).command).toBe('rebuild');
        expect(parseCliArgs(['generate-thumbnails']).command).toBe('generate-thumbnails');
    });

    test('parses --help and -h', () => {
        expect(parseCliArgs(['--help']).help).toBe(true);
        expect(parseCliArgs(['-h']).help).toBe(true);
        expect(parseCliArgs(['setup', '--help'])).toMatchObject({ command: 'setup', help: true });
    });

    test('rejects invalid ports', () => {
        for (const value of ['abc', '0', '65536', '-1', '1.5', '']) {
            expect(() => parseCliArgs(['--port', value])).toThrow(/Invalid port|requires a value/);
            expect(() => parseCliArgs([`--port=${value}`])).toThrow(/Invalid port|requires a value/);
        }
    });

    test('rejects unknown commands and options', () => {
        expect(() => parseCliArgs(['bogus'])).toThrow(/Unknown command/);
        expect(() => parseCliArgs(['--bogus'])).toThrow(/Unknown option/);
    });
});
