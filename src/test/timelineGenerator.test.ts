import * as assert from 'assert';
import { TimelineGenerator } from '../lib/timeline/generator';
import { parseBuildLogSections } from '../lib/timeline/xcresult-parser';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';

suite('Build timeline', () => {
    test('preserves a failed action without inventing tasks', async () => {
        const client = { getBuildActions: async () => ({ data: [{ id: 'a', attributes: { name: 'Build', completionStatus: 'FAILED' } }] }) } as unknown as AppStoreConnectClient;
        const timeline = await new TimelineGenerator(client).generateTimeline({ buildRunId: 'b', workflowName: 'Workflow' }, { fetchDetailedTasks: false, onProgress: () => {} });
        assert.strictEqual(timeline[0].status, 'FAILED');
        assert.deepStrictEqual(timeline[0].children, []);
    });

    test('maps structured Xcode log sections and nested durations', () => {
        const nodes = parseBuildLogSections({ subsections: [{ title: 'Compile', result: 'failed', duration: 1.2, subsections: [{ title: 'Source', result: 'succeeded', duration: 0.5 }] }] }, 'action');
        assert.strictEqual(nodes[0].status, 'FAILED');
        assert.strictEqual(nodes[0].durationMs, 1200);
        assert.strictEqual(nodes[0].children[0].durationMs, 500);
    });
});
