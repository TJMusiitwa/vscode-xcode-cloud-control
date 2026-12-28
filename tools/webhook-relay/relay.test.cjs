'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelay } = require('./relay.cjs');

test('authenticates streams and forwards only refresh hints', async () => {
    const hook = 'h'.repeat(40), token = 't'.repeat(40);
    const server = createRelay({ hookSecret: hook, eventToken: token });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        assert.equal((await fetch(`${base}/events`)).status, 401);
        assert.equal((await fetch(`${base}/hook/wrong`, { method: 'POST', body: '{}' })).status, 404);
        assert.equal((await fetch(`${base}/hook/${hook}`, { method: 'POST', body: 'invalid' })).status, 400);
        const controller = new AbortController();
        const stream = await fetch(`${base}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
        const reader = stream.body.getReader();
        await reader.read();
        assert.equal((await fetch(`${base}/hook/${hook}`, { method: 'POST', body: '{"secret":"never-forward"}' })).status, 204);
        const chunk = new TextDecoder().decode((await reader.read()).value);
        assert.equal(chunk, 'event: refresh\ndata: refresh\n\n');
        controller.abort();
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('requires distinct strong secrets', () => {
    assert.throws(() => createRelay({ hookSecret: 'short', eventToken: 'short' }));
    assert.throws(() => createRelay({ hookSecret: 'a'.repeat(32), eventToken: 'a'.repeat(32) }));
});
