import * as assert from 'assert';
import { collectFailures, createComparisonReport, createTrendsReport } from '../lib/buildInsights';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';

suite('Build insights', () => {
    test('calculates averages only from complete runs with valid timestamps', () => {
        const report = createTrendsReport('App', [
            { id: '1', attributes: { number: 1, executionProgress: 'COMPLETE', completionStatus: 'FAILED', createdDate: '2026-01-01T00:00:00Z', startedDate: '2026-01-01T00:00:10Z', finishedDate: '2026-01-01T00:01:10Z' } },
            { id: '2', attributes: { executionProgress: 'RUNNING' } },
            { id: '3', attributes: { executionProgress: 'COMPLETE', completionStatus: 'SUCCEEDED', startedDate: 'invalid' } }
        ]);
        assert.match(report, /Mean execution time: 60s \(1 runs\)/);
        assert.match(report, /Mean queue time: 10s \(1 runs\)/);
        assert.match(report, /Completed: 2\. Successful: 1/);
    });
    test('contrasts equally sized recent and previous samples', () => {
        const runs = ['SUCCEEDED', 'SUCCEEDED', 'FAILED', 'SUCCEEDED', 'FAILED'].map(completionStatus => ({
            attributes: { executionProgress: 'COMPLETE', completionStatus }
        }));
        const report = createTrendsReport('App', runs);
        assert.ok(report.includes('| Latest 2 | 100%'));
        assert.ok(report.includes('| Previous 2 | 50%'));
    });
    test('compares failure identities and safely formats API text', () => {
        const report = createComparisonReport({ label: 'one', failures: [{ key: 'a', description: 'fixed' }, { key: 'c', description: 'same' }] }, { label: 'two', failures: [{ key: 'b', description: '<new>' }, { key: 'c', description: 'same' }] });
        assert.match(report, /New failures \(1\)/);
        assert.match(report, /Resolved failures \(1\)/);
        assert.ok(report.includes('\\<new\\>'));
    });
    test('distinguishes failing test destinations and propagates missing data', async () => {
        const client = {
            getBuildActions: async () => ({ data: [{ id: 'a', attributes: { actionType: 'TEST', name: 'Test' } }] }),
            getIssues: async () => ({ data: [] }),
            getTestResults: async () => ({ data: [{ attributes: { className: 'Login', name: 'test', status: 'MIXED', destinationTestResults: [{ deviceName: 'Phone', osVersion: '18', status: 'FAILURE' }, { deviceName: 'Pad', status: 'SUCCESS' }] } }] })
        } as unknown as AppStoreConnectClient;
        const failures = await collectFailures(client, 'b');
        assert.strictEqual(failures.length, 1);
        assert.match(failures[0].description, /Phone 18/);
        client.getIssues = async () => { throw new Error('offline'); };
        await assert.rejects(collectFailures(client, 'b'), /offline/);
    });
});
