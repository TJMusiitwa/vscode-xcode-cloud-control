import * as assert from 'assert';
import { RefreshStream, validEndpoint } from '../lib/webhook';

suite('Webhook stream', () => {
    test('requires secure endpoints or loopback without URL secrets', () => {
        assert.ok(validEndpoint('https://relay.example.com/events'));
        assert.ok(validEndpoint('http://127.0.0.1:8787/events'));
        for (const url of ['http://relay.example.com/events', 'https://user:key@site/events', 'https://site/events?secret=123', 'file:///events']) {
            assert.strictEqual(validEndpoint(url), false);
        }
    });
    test('handles fragmented, batched and unrelated events', () => {
        let calls = 0;
        const stream = new RefreshStream(() => calls++);
        stream.push(': heartbeat\n\nevent: other\ndata: refresh\n\nevent: ref');
        assert.strictEqual(calls, 0);
        stream.push('resh\r\ndata: refresh\r\n\r\nevent: refresh\ndata: refresh\n\n');
        assert.strictEqual(calls, 2);
        assert.throws(() => stream.push('x'.repeat(5000)));
    });
});

suite('Local webhook integration', () => {
    test('an authenticated relay event reaches the monitor', async function () {
        this.timeout(6000);
        const { createRelay } = require('../../tools/webhook-relay/relay.cjs');
        const { WebhookMonitor } = await import('../lib/webhook.js');
        const hookSecret = 'h'.repeat(40);
        const token = 't'.repeat(40);
        const server = createRelay({ hookSecret, eventToken: token });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const base = 'http://127.0.0.1:' + server.address().port;
        const endpoint = base + '/events';
        const secrets = { get: async () => JSON.stringify({ endpoint, token }) };
        let calls = 0;
        const monitor = new WebhookMonitor(secrets as any, () => calls++);
        try {
            const ready = new Promise<void>(resolve => server.once('request', () => resolve()));
            await monitor.start();
            await ready;
            const response = await fetch(base + '/hook/' + hookSecret, { method: 'POST', body: '{}' });
            assert.strictEqual(response.status, 204);
            for (let attempt = 0; !calls && attempt < 100; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert.strictEqual(calls, 1);
        } finally {
            monitor.dispose();
            server.closeAllConnections();
            server.close();
        }
    });
});
