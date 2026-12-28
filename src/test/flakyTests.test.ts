import * as assert from 'assert';
import { collectFlakyTests, findFlakyCandidates, TestObservation } from '../lib/flakyTests';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';

suite('Flaky test detection', () => {
    const item: TestObservation = { action: 'Tests', className: 'Login', testName: 'testLogin', device: 'iPhone', osVersion: '18', status: 'SUCCESS', commit: 'abc', runNumber: '1' };
    test('requires both outcomes on the same destination and reports same-commit evidence', () => {
        const results = findFlakyCandidates([item, { ...item, status: 'FAILURE', runNumber: '2' }, { ...item, device: 'iPad', status: 'FAILURE' }]);
        assert.strictEqual(results.length, 1);
        assert.strictEqual(results[0].sameCommit, true);
        assert.strictEqual(results[0].failures, 1);
        assert.strictEqual(findFlakyCandidates([item, { ...item, status: 'MIXED' }]).length, 0);
        assert.strictEqual(findFlakyCandidates([item, { ...item, status: 'FAILURE', commit: 'def' }])[0].sameCommit, false);
    });
    test('reports failed requests and preserves successful evidence', async () => {
        const client = {
            listBuildRuns: async () => ({ data: [
                { id: 'one', attributes: { executionProgress: 'COMPLETE', sourceCommit: { commitSha: 'abc' } } },
                { id: 'two', attributes: { executionProgress: 'COMPLETE', sourceCommit: { commitSha: 'abc' } } },
                { id: 'broken', attributes: { executionProgress: 'COMPLETE' } }
            ] }),
            getBuildActions: async (id: string) => { if (id === 'broken') { throw new Error('offline'); } return { data: [{ id, attributes: { name: 'Tests', actionType: 'TEST' } }] }; },
            getTestResults: async (id: string) => ({ data: [{ attributes: { className: 'Login', name: 'testLogin', destinationTestResults: [{ deviceName: 'iPhone', osVersion: '18', status: id === 'one' ? 'SUCCESS' : 'FAILURE' }] } }] })
        } as unknown as AppStoreConnectClient;
        const report = await collectFlakyTests(client, 'workflow');
        assert.strictEqual(report.scanned, 2);
        assert.strictEqual(report.skipped, 1);
        assert.strictEqual(report.candidates[0].sameCommit, true);
    });
});
