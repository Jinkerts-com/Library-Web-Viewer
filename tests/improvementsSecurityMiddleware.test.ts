import { afterEach, describe, expect, test } from 'bun:test';
import {
    isAllowedHost,
    normalizeHost,
    onRequest,
    parseAllowedHosts,
    SECURITY_HEADERS,
} from '../src/middleware';

describe('ALLOWED_HOSTS parsing and matching', () => {
    test('unset or empty allowlist allows every host', () => {
        expect(isAllowedHost('library.example', undefined)).toBe(true);
        expect(isAllowedHost('library.example', null)).toBe(true);
        expect(isAllowedHost('library.example', '')).toBe(true);
        expect(isAllowedHost('library.example', '   ')).toBe(true);
        expect(isAllowedHost('library.example', ' , , ')).toBe(true);
        expect(isAllowedHost(undefined, '')).toBe(true);
    });

    test('allows listed hosts and rejects unlisted hosts', () => {
        const env = 'library.example.com,media.example.com';
        expect(isAllowedHost('library.example.com', env)).toBe(true);
        expect(isAllowedHost('media.example.com', env)).toBe(true);
        expect(isAllowedHost('evil.example.com', env)).toBe(false);
        expect(isAllowedHost('library.example.com.evil.com', env)).toBe(false);
        expect(isAllowedHost('example.com', env)).toBe(false);
    });

    test('ignores ports and whitespace in both Host header and allowlist', () => {
        const env = '  Library.Example.COM:8080 , media.example.com:443 ';
        expect(parseAllowedHosts(env)).toEqual(['library.example.com', 'media.example.com']);
        expect(isAllowedHost('library.example.com', env)).toBe(true);
        expect(isAllowedHost('library.example.com:4321', env)).toBe(true);
        expect(isAllowedHost('LIBRARY.EXAMPLE.COM:9999', env)).toBe(true);
        expect(isAllowedHost('media.example.com:4321', env)).toBe(true);
        expect(isAllowedHost('other.example.com:4321', env)).toBe(false);
    });

    test('matching is case-insensitive', () => {
        const env = 'MyHost.LOCAL';
        expect(isAllowedHost('myhost.local', env)).toBe(true);
        expect(isAllowedHost('MYHOST.LOCAL:4321', env)).toBe(true);
    });

    test('handles missing Host header and bracketed IPv6 literals', () => {
        expect(isAllowedHost(null, 'library.example.com')).toBe(false);
        expect(isAllowedHost('', 'library.example.com')).toBe(false);
        expect(isAllowedHost('[::1]:4321', '[::1]')).toBe(true);
        expect(isAllowedHost('[::1]:4321', '::1')).toBe(false);
        expect(normalizeHost(' Example.COM:4321 ')).toBe('example.com');
        expect(normalizeHost('example.com.')).toBe('example.com');
    });
});

describe('onRequest middleware', () => {
    const original = process.env.ALLOWED_HOSTS;
    afterEach(() => {
        if (original === undefined) delete process.env.ALLOWED_HOSTS;
        else process.env.ALLOWED_HOSTS = original;
    });

    function context(host?: string): { request: Request } {
        const headers = new Headers();
        if (host !== undefined) headers.set('host', host);
        return { request: new Request('http://localhost/', { headers }) };
    }

    test('rejects disallowed hosts with 403 and does not call next', async () => {
        process.env.ALLOWED_HOSTS = 'library.example.com';
        let called = false;
        const res = await onRequest(context('evil.example.com'), async () => {
            called = true;
            return new Response('ok');
        });
        expect(res.status).toBe(403);
        expect(called).toBe(false);
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(res.headers.get('X-Frame-Options')).toBe('DENY');
        expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    });

    test('allows listed host (case-insensitive, with port) and calls next', async () => {
        process.env.ALLOWED_HOSTS = 'Library.Example.com';
        let called = false;
        const res = await onRequest(context('LIBRARY.EXAMPLE.COM:4321'), async () => {
            called = true;
            return new Response('ok');
        });
        expect(called).toBe(true);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('ok');
    });

    test('allows any host when ALLOWED_HOSTS is unset', async () => {
        delete process.env.ALLOWED_HOSTS;
        const res = await onRequest(context('anything.local:4321'), async () => new Response('ok'));
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('ok');
    });

    test('adds global security headers to responses', async () => {
        delete process.env.ALLOWED_HOSTS;
        const res = await onRequest(context('localhost:4321'), async () => new Response('ok'));
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(res.headers.get('X-Frame-Options')).toBe('DENY');
        expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    });

    test('does not overwrite stricter route-specific headers', async () => {
        delete process.env.ALLOWED_HOSTS;
        const res = await onRequest(context('localhost:4321'), async () =>
            new Response('ok', {
                headers: {
                    'X-Frame-Options': 'SAMEORIGIN',
                    'Referrer-Policy': 'same-origin',
                    'X-Content-Type-Options': 'nosniff',
                },
            }),
        );
        expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
        expect(res.headers.get('Referrer-Policy')).toBe('same-origin');
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    });

    test('exposes the expected default security headers', () => {
        expect(SECURITY_HEADERS).toEqual({
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer',
        });
    });
});
