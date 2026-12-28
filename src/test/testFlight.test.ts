import * as assert from 'assert';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';
import { getTestFlightStatus, TestFlightMonitor } from '../lib/testFlight';

suite('TestFlight tracking', () => {
    test('reports Apple processing and internal/external states from linked details', async () => {
        const client = { get: async () => ({ data: [{ id: 'b', attributes: { version: '9', processingState: 'VALID' }, relationships: { buildBetaDetail: { data: { id: 'd' } } } }], included: [{ id: 'd', type: 'buildBetaDetails', attributes: { internalBuildState: 'IN_BETA_TESTING', externalBuildState: 'WAITING_FOR_BETA_REVIEW' } }] }) } as unknown as AppStoreConnectClient;
        assert.deepStrictEqual(await getTestFlightStatus(client, 'r'), [{ id: 'b', version: '9', processing: 'VALID', internal: 'IN_BETA_TESTING', external: 'WAITING_FOR_BETA_REVIEW', expired: false }]);
    });
    test('notifies only when an observed build state changes', async () => {
        let processing = 'PROCESSING';
        const client = { get: async () => ({ data: [{ id: 'b', attributes: { version: '1', processingState: processing } }] }) } as unknown as AppStoreConnectClient;
        const messages: string[] = [];
        const monitor = new TestFlightMonitor(client, message => messages.push(message));
        monitor.track('run', 'Run 1');
        await monitor.poll();
        processing = 'VALID';
        await monitor.poll();
        await monitor.poll();
        assert.strictEqual(messages.length, 1);
        assert.match(messages[0], /VALID/);
        monitor.dispose();
    });
    test('rejects foreign pagination links', async () => {
        const client = { get: async () => ({ data: [], links: { next: 'https://other.example/v1/builds' } }) } as unknown as AppStoreConnectClient;
        await assert.rejects(getTestFlightStatus(client, 'r'), /pagination/);
    });
});
