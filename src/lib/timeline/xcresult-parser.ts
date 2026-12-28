import * as cp from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import { requestArtifact } from '../buildLogFetcher';

const execFile = promisify(cp.execFile);

export async function isXCResultToolAvailable(): Promise<boolean> {
    if (os.platform() !== 'darwin') { return false; }
    try {
        await execFile('xcrun', ['xcresulttool', 'version']);
        return true;
    } catch { return false; }
}

export function parseBuildLogSections(log: any, prefix: string): any[] {
    const sections = Array.isArray(log) ? log : Array.isArray(log?.subsections) ? log.subsections : [];
    return sections.filter((section: any) => typeof section?.title === 'string').map((section: any, index: number) => {
        const id = `${prefix}-${index}`;
        return {
            id, type: 'task', name: section.title,
            status: typeof section.result === 'string' ? section.result.toUpperCase().replace('CANCELLED', 'CANCELED') : 'UNKNOWN',
            durationMs: typeof section.duration === 'number' ? section.duration * 1000 : undefined,
            children: parseBuildLogSections(section, id)
        };
    });
}

/** Download a result bundle and read its structured build log with Xcode. */
export async function readResultBundle(downloadUrl: string, actionId: string): Promise<any[]> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xcode-cloud-result-'));
    try {
        const response = await requestArtifact(downloadUrl);
        if (response.statusCode >= 300) { response.body.destroy(); throw new Error(`Artifact download failed (${response.statusCode})`); }
        const zip = path.join(dir, 'result.zip');
        await pipeline(response.body, createWriteStream(zip));
        const listing = await execFile('/usr/bin/unzip', ['-Z', '-1', zip], { maxBuffer: 16 * 1024 * 1024 });
        const names = listing.stdout.split('\n').filter(Boolean);
        if (names.some(name => name.startsWith('/') || name.split('/').includes('..') || name.includes('\\'))) {
            throw new Error('Invalid result bundle archive paths');
        }
        const details = await execFile('/usr/bin/unzip', ['-Z', '-l', zip], { maxBuffer: 16 * 1024 * 1024 });
        if (details.stdout.split('\n').some(line => /^l[rwx-]{9}/.test(line))) { throw new Error('Result bundle contains symbolic links'); }
        await execFile('/usr/bin/unzip', ['-n', '-qq', zip, '-d', dir], { maxBuffer: 1024 * 1024 });
        const bundle = names.map(name => name.split('/').findIndex(part => part.endsWith('.xcresult')) >= 0 ? name.split('/').slice(0, name.split('/').findIndex(part => part.endsWith('.xcresult')) + 1).join('/') : '').find(Boolean);
        if (!bundle) { throw new Error('Archive contains no xcresult bundle'); }
        const output = await execFile('xcrun', ['xcresulttool', 'get', 'log', '--type', 'build', '--path', path.join(dir, bundle)], { maxBuffer: 64 * 1024 * 1024 });
        return parseBuildLogSections(JSON.parse(output.stdout), actionId);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}
