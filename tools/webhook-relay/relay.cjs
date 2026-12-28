'use strict';
const http = require('node:http');
const { timingSafeEqual } = require('node:crypto');

function equalSecret(a, b) {
    const left = Buffer.from(a || '');
    const right = Buffer.from(b || '');
    return left.length === right.length && timingSafeEqual(left, right);
}

function createRelay({ hookSecret, eventToken }) {
    if (!/^[A-Za-z0-9_-]{32,}$/.test(hookSecret || '') || !/^[A-Za-z0-9_-]{32,}$/.test(eventToken || '') || equalSecret(hookSecret, eventToken)) {
        throw new Error('Provide two distinct URL-safe secrets of at least 32 characters.');
    }
    const clients = new Set();
    const heartbeat = setInterval(() => {
        for (const res of clients) { if (!res.write(': heartbeat\n\n')) { res.destroy(); } }
    }, 15000);
    heartbeat.unref();
    const server = http.createServer((req, res) => {
        const pathname = (req.url || '').split('?')[0];
        if (req.method === 'GET' && pathname === '/events') {
            if (!equalSecret(req.headers.authorization, `Bearer ${eventToken}`)) {
                res.writeHead(401, { 'Cache-Control': 'no-store' }).end(); return;
            }
            if (clients.size >= 100) { res.writeHead(503).end(); return; }
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
            res.write(': connected\n\n');
            clients.add(res);
            res.on('close', () => clients.delete(res));
            return;
        }
        if (req.method !== 'POST' || !equalSecret(pathname, `/hook/${hookSecret}`)) { res.writeHead(404).end(); return; }
        let size = 0;
        let body = '';
        req.setEncoding('utf8');
        req.on('data', chunk => {
            size += Buffer.byteLength(chunk);
            if (size > 1024 * 1024) { req.destroy(); return; }
            body += chunk;
        });
        req.on('end', () => {
            try { const value = JSON.parse(body); if (!value || typeof value !== 'object' || Array.isArray(value)) { throw new Error(); } }
            catch { res.writeHead(400).end(); return; }
            res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
            for (const client of clients) { if (!client.write('event: refresh\ndata: refresh\n\n')) { client.destroy(); } }
        });
    });
    server.on('close', () => { clearInterval(heartbeat); for (const client of clients) { client.destroy(); } clients.clear(); });
    return server;
}

module.exports = { createRelay };
if (require.main === module) {
    try {
        const server = createRelay({ hookSecret: process.env.XCODE_CLOUD_HOOK_SECRET, eventToken: process.env.XCODE_CLOUD_EVENT_TOKEN });
        const port = Number(process.env.PORT || 8787);
        server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Relay listening on port ${port}`));
    } catch (error) { console.error(error.message); process.exitCode = 1; }
}
