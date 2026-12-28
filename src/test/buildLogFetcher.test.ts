import * as assert from 'assert';
import { extractLogBundle, fetchActionLogs } from '../lib/buildLogFetcher';
import { AppStoreConnectClient } from '../lib/appstoreconnect/client';

class MockClient extends AppStoreConnectClient {
    constructor() {
        super({} as any);
    }
}

suite('buildLogFetcher - fetchActionLogs', () => {
    test('downloads content for artifacts identified by fileType "log"', async () => {
        const client = new MockClient();
        client.getBuildActionArtifacts = async () => ({
            data: [{ id: 'artifact-1', attributes: { fileType: 'LOG', fileName: 'build.txt' } }]
        });
        client.getArtifact = async () => ({
            data: { attributes: { downloadUrl: 'https://example.com/artifact-1' } }
        });
        client.downloadArtifactContent = async (url: string) => `content of ${url}`;

        const logs = await fetchActionLogs(client, 'action-1');
        assert.deepStrictEqual(logs, ['content of https://example.com/artifact-1']);
    });

    test('downloads content for artifacts identified by fileName containing "log"', async () => {
        const client = new MockClient();
        client.getBuildActionArtifacts = async () => ({
            data: [{ id: 'artifact-1', attributes: { fileType: 'TXT', fileName: 'build_LOG.txt' } }]
        });
        client.getArtifact = async () => ({
            data: { attributes: { fileUrl: 'https://example.com/fileUrl' } }
        });
        client.downloadArtifactContent = async () => 'downloaded log content';

        const logs = await fetchActionLogs(client, 'action-1');
        assert.deepStrictEqual(logs, ['downloaded log content']);
    });

    test('ignores non-log artifacts', async () => {
        const client = new MockClient();
        client.getBuildActionArtifacts = async () => ({
            data: [{ id: 'artifact-1', attributes: { fileType: 'XCRESULT', fileName: 'results.xcresult' } }]
        });
        client.getArtifact = async () => { throw new Error('should not be called'); };

        const logs = await fetchActionLogs(client, 'action-1');
        assert.deepStrictEqual(logs, []);
    });

    test('skips an artifact with no downloadUrl or fileUrl', async () => {
        const client = new MockClient();
        client.getBuildActionArtifacts = async () => ({
            data: [{ id: 'artifact-1', attributes: { fileType: 'log', fileName: 'build.log' } }]
        });
        client.getArtifact = async () => ({ data: { attributes: {} } });

        const logs = await fetchActionLogs(client, 'action-1');
        assert.deepStrictEqual(logs, []);
    });

    test('reports artifact errors so the caller can retry', async () => {
        const client = new MockClient();
        client.getBuildActionArtifacts = async () => ({ data: [{ id: 'broken', attributes: { fileType: 'LOG_BUNDLE' } }] });
        client.getArtifact = async () => { throw new Error('unavailable'); };
        await assert.rejects(fetchActionLogs(client, 'action-1'), /unavailable/);
    });

    test('returns an empty array when there are no artifacts', async () => {
        const client = new MockClient();
        client.getBuildActionArtifacts = async () => ({ data: [] });
        assert.deepStrictEqual(await fetchActionLogs(client, 'action-1'), []);
    });
});

suite('Xcode Cloud log bundles', () => {
    test('reads deflated and stored text while ignoring binary files', () => {
        const zip = Buffer.from('UEsDBBQAAAAIANt7nF13o4ueCAAAAAYAAAAOAAAATG9ncy9idWlsZC5sb2dLS8zMSU0BAFBLAwQUAAAAAADbe5xdR93ceQIAAAACAAAACgAAAHN0ZG91dC50eHRva1BLAwQUAAAAAADbe5xdTkHU1gcAAAAHAAAACgAAAGJpbmFyeS5iaW5pZ25vcmVkUEsBAhQDFAAAAAgA23ucXXeji54IAAAABgAAAA4AAAAAAAAAAAAAAIABAAAAAExvZ3MvYnVpbGQubG9nUEsBAhQDFAAAAAAA23ucXUfd3HkCAAAAAgAAAAoAAAAAAAAAAAAAAIABNAAAAHN0ZG91dC50eHRQSwECFAMUAAAAAADbe5xdTkHU1gcAAAAHAAAACgAAAAAAAAAAAAAAgAFeAAAAYmluYXJ5LmJpblBLBQYAAAAAAwADAKwAAACNAAAAAAA=', 'base64');
        assert.deepStrictEqual(extractLogBundle(zip), ['--- Logs/build.log ---\nfailed', '--- stdout.txt ---\nok']);
        assert.throws(() => extractLogBundle(zip.subarray(0, 40)), /Invalid ZIP/);
    });
});
