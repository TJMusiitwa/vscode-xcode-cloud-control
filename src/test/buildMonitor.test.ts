import * as assert from 'assert';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';
import { BuildMonitor } from '../lib/buildMonitor';

class MockClient extends AppStoreConnectClient {
    constructor() {
        super({} as any);
    }
}

suite('BuildMonitor Tests', () => {
    test('trackBuild adds build to internal map', () => {
        const client = new MockClient();
        const monitor = new BuildMonitor(client);
        monitor.trackBuild('build-1', 'Workflow 1');

        // Use an any cast to bypass private property modifier for testing
        const tracked = (monitor as any).trackedBuilds;
        assert.strictEqual(tracked.size, 1);
        assert.strictEqual(tracked.get('build-1').id, 'build-1');
        assert.strictEqual(tracked.get('build-1').workflowName, 'Workflow 1');
        assert.strictEqual(tracked.get('build-1').status, 'PENDING');
    });

    test('adaptive polling changes interval based on active tracks', () => {
        const client = new MockClient();
        const monitor = new BuildMonitor(client);

        // Initial state should be idle
        assert.strictEqual((monitor as any).getAdaptiveInterval(), 30000); // Default configured interval

        // After adding a build, it should be active
        monitor.trackBuild('build-1', 'Workflow 1');
        assert.strictEqual((monitor as any).getAdaptiveInterval(), 15000); // Active interval

        // After stopping/disposing it should clean up
        monitor.dispose();
        assert.strictEqual((monitor as any).trackedBuilds.size, 0);
    });


    test('discovers another active build while tracking one', async () => {
        const client = new MockClient();
        client.listAllRecentBuilds = async () => ({ data: [{ id: 'second', attributes: { executionProgress: 'RUNNING' } }] });
        client.get = async () => ({ data: { attributes: { executionProgress: 'RUNNING' } } });
        client.getBuildActions = async () => ({ data: [] });
        const monitor = new BuildMonitor(client);
        monitor.trackBuild('first', 'First');
        await (monitor as any).pollBuilds();
        assert.ok((monitor as any).trackedBuilds.has('second'));
        monitor.dispose();
    });


    test('retries failed action logs while continuing to later actions', async () => {
        const client = new MockClient();
        let firstCalls = 0;
        let secondCalls = 0;
        client.listAllRecentBuilds = async () => ({ data: [] });
        client.get = async () => ({ data: { attributes: { executionProgress: 'RUNNING' } } });
        client.getBuildActions = async () => ({ data: [
            { id: 'first', attributes: { executionProgress: 'COMPLETE' } },
            { id: 'second', attributes: { executionProgress: 'COMPLETE' } }
        ] });
        client.getBuildActionArtifacts = async (id: string) => {
            if (id === 'first' && ++firstCalls === 1) { throw new Error('temporary'); }
            if (id === 'second') { secondCalls++; }
            return { data: [{ id, attributes: { fileType: 'LOG', fileName: 'build.log' } }] };
        };
        client.getArtifact = async () => ({ data: { attributes: { downloadUrl: 'https://example.com/log' } } });
        client.downloadArtifactContent = async () => 'log';
        const monitor = new BuildMonitor(client);
        monitor.trackBuild('build', 'Build');
        await (monitor as any).pollBuilds();
        await (monitor as any).pollBuilds();
        assert.strictEqual(firstCalls, 2);
        assert.strictEqual(secondCalls, 1);
        assert.strictEqual(monitor.activeCount, 1);
        monitor.dispose();
    });

    test('discoverActiveBuilds adds running builds to tracked map', async () => {
        const client = new MockClient();
        // Mock listAllRecentBuilds
        client.listAllRecentBuilds = async () => {
            return {
                data: [
                    { id: 'running-1', attributes: { executionProgress: 'RUNNING' } },
                    { id: 'pending-1', attributes: { executionProgress: 'PENDING' } },
                    { id: 'complete-1', attributes: { executionProgress: 'COMPLETE' } },
                ]
            };
        };

        const monitor = new BuildMonitor(client);
        await (monitor as any).discoverActiveBuilds();

        const tracked = (monitor as any).trackedBuilds;
        assert.strictEqual(tracked.size, 2);
        assert.ok(tracked.has('running-1'));
        assert.ok(tracked.has('pending-1'));
        assert.ok(!tracked.has('complete-1'));
    });
});

suite('BuildMonitor - viewBuildLogs', () => {
    test('backfills logs for every action of a build not currently tracked', async () => {
        const client = new MockClient();
        let getBuildActionsCalls = 0;
        client.getBuildActions = async () => {
            getBuildActionsCalls++;
            return {
                data: [
                    { id: 'action-1', attributes: { name: 'Build', completionStatus: 'SUCCEEDED' } },
                    { id: 'action-2', attributes: { name: 'Test', completionStatus: 'FAILED' } }
                ]
            };
        };
        client.getBuildActionArtifacts = async (actionId: string) => ({
            data: [{ id: `artifact-${actionId}`, attributes: { fileType: 'log', fileName: 'build.log' } }]
        });
        client.getArtifact = async () => ({ data: { attributes: { downloadUrl: 'https://example.com/log' } } });
        client.downloadArtifactContent = async () => 'log body';

        const monitor = new BuildMonitor(client);
        await monitor.viewBuildLogs('build-1', 42, 'Build #42');

        assert.strictEqual(getBuildActionsCalls, 1);
        assert.ok((monitor as any).viewedHistoricalBuilds.has('build-1'));
    });

    test('retries when actions are not available', async () => {
        const client = new MockClient();
        let getBuildActionsCalls = 0;
        client.getBuildActions = async () => {
            getBuildActionsCalls++;
            return { data: [] };
        };

        const monitor = new BuildMonitor(client);
        await monitor.viewBuildLogs('build-1', 1, 'Build #1');
        await monitor.viewBuildLogs('build-1', 1, 'Build #1');

        assert.strictEqual(getBuildActionsCalls, 2);
    });

    test('does not fetch actions for a build that is already being live-tracked', async () => {
        const client = new MockClient();
        let getBuildActionsCalls = 0;
        client.getBuildActions = async () => {
            getBuildActionsCalls++;
            return { data: [] };
        };

        const monitor = new BuildMonitor(client);
        monitor.trackBuild('build-1', 'Build #1');
        await monitor.viewBuildLogs('build-1', 1, 'Build #1');

        assert.strictEqual(getBuildActionsCalls, 0);
    });

    test('handles a getBuildActions failure without throwing', async () => {
        const client = new MockClient();
        client.getBuildActions = async () => { throw new Error('network error'); };

        const monitor = new BuildMonitor(client);
        await assert.doesNotReject(() => monitor.viewBuildLogs('build-1', 1, 'Build #1'));
        assert.ok(!(monitor as any).viewedHistoricalBuilds.has('build-1'));
    });
});
