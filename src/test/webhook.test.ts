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
