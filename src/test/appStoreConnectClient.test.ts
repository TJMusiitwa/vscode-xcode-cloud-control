import * as assert from 'assert';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';

class MockSecrets {
    async get(_key: string): Promise<string | undefined> { return undefined; }
    async store(_key: string, _value: string): Promise<void> { /* no-op */ }
}

function newClient(): AppStoreConnectClient {
    return new AppStoreConnectClient(new MockSecrets() as any);
}

suite('AppStoreConnectClient - createBuildRun', () => {
    test('sets sourceBranchOrTag relationship when only a git ref is given', async () => {
        const client = newClient();
        let capturedBody: any = null;
        (client as any).post = async (path: string, body: any) => {
            capturedBody = body;
            assert.strictEqual(path, '/ciBuildRuns');
            return { data: { id: 'build-1' } };
        };

        await client.createBuildRun('workflow-1', 'gitref-1');

        assert.deepStrictEqual(capturedBody.data.relationships.sourceBranchOrTag, {
            data: { type: 'scmGitReferences', id: 'gitref-1' }
        });
        assert.strictEqual(capturedBody.data.relationships.pullRequest, undefined);
    });

    test('sets pullRequest relationship when a pull request is given', async () => {
        const client = newClient();
        let capturedBody: any = null;
        (client as any).post = async (_path: string, body: any) => {
            capturedBody = body;
            return { data: { id: 'build-2' } };
        };

        await client.createBuildRun('workflow-1', undefined, { pullRequestId: 'pr-1' });

        assert.deepStrictEqual(capturedBody.data.relationships.pullRequest, {
            data: { type: 'scmPullRequests', id: 'pr-1' }
        });
        assert.strictEqual(capturedBody.data.relationships.sourceBranchOrTag, undefined);
    });

    test('pull request takes precedence when both a git ref and a pull request are given', async () => {
        const client = newClient();
        let capturedBody: any = null;
        (client as any).post = async (_path: string, body: any) => {
            capturedBody = body;
            return { data: { id: 'build-3' } };
        };

        await client.createBuildRun('workflow-1', 'gitref-1', { pullRequestId: 'pr-1' });

        assert.strictEqual(capturedBody.data.relationships.pullRequest.data.id, 'pr-1');
        assert.strictEqual(capturedBody.data.relationships.sourceBranchOrTag, undefined);
    });

    test('omits both relationships when no target is given', async () => {
        const client = newClient();
        let capturedBody: any = null;
        (client as any).post = async (_path: string, body: any) => {
            capturedBody = body;
            return { data: { id: 'build-4' } };
        };

        await client.createBuildRun('workflow-1');

        assert.strictEqual(capturedBody.data.relationships.sourceBranchOrTag, undefined);
        assert.strictEqual(capturedBody.data.relationships.pullRequest, undefined);
    });
});

suite('AppStoreConnectClient - SCM providers and pull requests', () => {
    test('listScmProviders calls GET /scmProviders', async () => {
        const client = newClient();
        let capturedPath: string | null = null;
        (client as any).get = async (path: string) => {
            capturedPath = path;
            return { data: [{ id: 'provider-1', type: 'scmProviders' }] };
        };

        const result = await client.listScmProviders();

        assert.strictEqual(capturedPath, '/scmProviders');
        assert.strictEqual(result.data[0].id, 'provider-1');
    });

    test('listRepositoriesForProvider paginates GET /scmProviders/{id}/repositories', async () => {
        const client = newClient();
        let capturedPath: string | null = null;
        (client as any).get = async (path: string) => {
            capturedPath = path;
            return { data: [{ id: 'repo-1' }], meta: { paging: {} } };
        };

        const result = await client.listRepositoriesForProvider('provider-1');

        assert.strictEqual(capturedPath, '/scmProviders/provider-1/repositories');
        assert.strictEqual(result.data.length, 1);
        assert.strictEqual(result.data[0].id, 'repo-1');
    });

    test('listPullRequests paginates GET /scmRepositories/{id}/pullRequests', async () => {
        const client = newClient();
        let capturedPath: string | null = null;
        (client as any).get = async (path: string) => {
            capturedPath = path;
            return { data: [{ id: 'pr-1', attributes: { isClosed: false } }], meta: { paging: {} } };
        };

        const result = await client.listPullRequests('repo-1');

        assert.strictEqual(capturedPath, '/scmRepositories/repo-1/pullRequests');
        assert.strictEqual(result.data.length, 1);
        assert.strictEqual(result.data[0].id, 'pr-1');
    });

    test('getPullRequest calls GET /scmPullRequests/{id}', async () => {
        const client = newClient();
        let capturedPath: string | null = null;
        (client as any).get = async (path: string) => {
            capturedPath = path;
            return { data: { id: 'pr-1' } };
        };

        await client.getPullRequest('pr-1');

        assert.strictEqual(capturedPath, '/scmPullRequests/pr-1');
    });
});

suite('App Store Connect pagination and rebuild', () => {
    test('follows Apple links.next until all results are loaded', async () => {
        const client = new AppStoreConnectClient({} as any);
        const paths: string[] = [];
        client.get = async (path: string) => {
            paths.push(path);
            return paths.length === 1
                ? { data: [{ id: 'one' }], links: { next: 'https://api.appstoreconnect.apple.com/v1/ciBuildActions/a/testResults?cursor=next' } }
                : { data: [{ id: 'two' }] };
        };
        const result = await client.getTestResults('a');
        assert.deepStrictEqual(result.data.map((item: any) => item.id), ['one', 'two']);
        assert.strictEqual(paths[1], '/ciBuildActions/a/testResults?cursor=next');
    });

    test('rebuild posts the original run and clean setting', async () => {
        const client = new AppStoreConnectClient({} as any);
        let payload: any;
        client.post = async (_path: string, body: any) => { payload = body; return { data: { id: 'new' } }; };
        const result = await client.rebuildBuildRun('workflow', 'run', true);
        assert.strictEqual(result.id, 'new');
        assert.strictEqual(payload.data.relationships.buildRun.data.id, 'run');
        assert.strictEqual(payload.data.attributes.clean, true);
    });
});

suite('Build discovery and request safety', () => {
    test('one failed product does not hide other products', async () => {
        const client = new AppStoreConnectClient({} as any);
        client.listProducts = async () => ({ data: [{ id: 'bad' }, { id: 'ok' }] });
        client.get = async path => {
            if (path.includes('/bad/')) { throw new Error('unavailable'); }
            return { data: [{ id: 'run' }] };
        };
        assert.strictEqual((await client.listAllRecentBuilds()).data[0].id, 'run');
    });

    test('never replays a mutation after an ambiguous network failure', async () => {
        const client = new AppStoreConnectClient({} as any);
        let calls = 0;
        (client as any).getHeaders = async () => { calls++; throw new Error('offline'); };
        await assert.rejects(client.createBuildRun('workflow'), /offline/);
        assert.strictEqual(calls, 1);
    });

    test('declines pagination outside the API origin', async () => {
        const client = new AppStoreConnectClient({} as any);
        client.get = async () => ({ data: [{ id: 'a' }], links: { next: 'https://example.com/v1/actions' } });
        await assert.rejects(client.getBuildActions('b'), /pagination link/);
    });
});
