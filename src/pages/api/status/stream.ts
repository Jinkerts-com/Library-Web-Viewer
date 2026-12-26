import type { APIRoute } from 'astro';
import { scanEmitter, getScanStatus } from '../../../lib/db';
import { createStatusStream, tryAcquireSseConnection } from '../../../lib/sseStream';

export const GET: APIRoute = async ({ request }) => {
    const release = tryAcquireSseConnection();
    if (!release) {
        return new Response("Service unavailable", {
            status: 503,
            headers: {
                'Retry-After': '5',
                'Cache-Control': 'no-store',
            },
        });
    }

    try {
        const stream = createStatusStream({
            emitter: scanEmitter,
            getStatus: getScanStatus,
            signal: request.signal,
            onClose: release,
        });

        return new Response(stream, {
            headers: {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
            },
        });
    } catch (error) {
        release();
        throw error;
    }
}
