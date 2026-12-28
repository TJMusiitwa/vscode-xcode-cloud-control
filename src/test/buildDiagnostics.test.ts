import * as assert from 'assert';
import { BuildDiagnostics, resolveIssueFile } from '../lib/buildDiagnostics';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';

suite('Build diagnostics', () => {
    test('rejects paths that traverse outside the workspace', async () => {
        assert.strictEqual(await resolveIssueFile('../secret.swift'), undefined);
        assert.strictEqual(await resolveIssueFile('/tmp/../secret.swift'), undefined);
    });

    test('loads an empty build and disposes the collection', async () => {
        const diagnostics = new BuildDiagnostics();
        const client = { getBuildActions: async () => ({ data: [] }) } as unknown as AppStoreConnectClient;
        await diagnostics.showBuild(client, 'build');
        diagnostics.clear();
        diagnostics.dispose();
    });
});
