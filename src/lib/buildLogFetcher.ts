import { request } from 'undici';
import { inflateRawSync } from 'zlib';
import { AppStoreConnectClient } from './appstoreconnect/client';
import { logger } from './logger';

const MAX_BYTES = 32 * 1024 * 1024;

/** Extract bounded text files from a ZIP archive without writing paths to disk. */
export function extractLogBundle(data: Buffer): string[] {
    const output: string[] = [];
    let total = 0;
    // Central directory supplies sizes even when the local header uses a data descriptor.
    let end = -1;
    for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
        if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) { throw new Error('Invalid ZIP archive'); }
    const count = data.readUInt16LE(end + 10);
    let pos = data.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
        if (pos + 46 > data.length || data.readUInt32LE(pos) !== 0x02014b50) { throw new Error('Invalid ZIP directory'); }
        const method = data.readUInt16LE(pos + 10);
        const compressed = data.readUInt32LE(pos + 20);
        const size = data.readUInt32LE(pos + 24);
        const nameLength = data.readUInt16LE(pos + 28);
        const extraLength = data.readUInt16LE(pos + 30);
        const commentLength = data.readUInt16LE(pos + 32);
        const offset = data.readUInt32LE(pos + 42);
        const name = data.subarray(pos + 46, pos + 46 + nameLength).toString('utf8');
        pos += 46 + nameLength + extraLength + commentLength;
        if (name.endsWith('/') || !/\.(log|txt)$/i.test(name)) { continue; }
        total += size;
        if (total > MAX_BYTES || offset + 30 > data.length || data.readUInt32LE(offset) !== 0x04034b50) { throw new Error('Log bundle is too large or invalid'); }
        const start = offset + 30 + data.readUInt16LE(offset + 26) + data.readUInt16LE(offset + 28);
        if (start + compressed > data.length) { throw new Error('Truncated ZIP entry'); }
        const contents = data.subarray(start, start + compressed);
        const decoded = method === 0 ? contents : method === 8 ? inflateRawSync(contents, { maxOutputLength: MAX_BYTES }) : undefined;
        if (!decoded || decoded.length !== size) { throw new Error('Unsupported or invalid ZIP entry'); }
        output.push(`--- ${name} ---\n${decoded.toString('utf8')}`);
    }
    return output;
}

export async function requestArtifact(url: string) {
    for (let redirects = 0; redirects <= 3; redirects++) {
        const response = await request(url, { method: 'GET' });
        if (response.statusCode < 300 || response.statusCode >= 400 || !response.headers.location) { return response; }
        response.body.destroy();
        const location = response.headers.location;
        url = new URL(Array.isArray(location) ? location[0] : location, url).toString();
    }
    throw new Error('Too many artifact redirects');
}

export async function downloadArtifactBytes(url: string): Promise<Buffer> {
    const response = await requestArtifact(url);
    if (response.statusCode >= 400) { response.body.destroy(); throw new Error(`Artifact download failed (${response.statusCode})`); }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_BYTES) { response.body.destroy(); throw new Error('Artifact exceeds 32 MB'); }
        chunks.push(bytes);
    }
    return Buffer.concat(chunks);
}

export async function fetchActionLogs(client: AppStoreConnectClient, actionId: string): Promise<string[]> {
    const logs: string[] = [];
    const artifacts = (await client.getBuildActionArtifacts(actionId))?.data || [];
    for (const artifact of artifacts) {
        const type = (artifact.attributes?.fileType || '').toUpperCase();
        const name = (artifact.attributes?.fileName || '').toLowerCase();
        if (type !== 'LOG_BUNDLE' && type !== 'LOG' && !name.includes('log')) { continue; }
        try {
            const details = await client.getArtifact(artifact.id);
            const url = details?.data?.attributes?.downloadUrl || details?.data?.attributes?.fileUrl;
            if (!url) { continue; }
            if (type === 'LOG_BUNDLE' || name.endsWith('.zip')) {
                logs.push(...extractLogBundle(await downloadArtifactBytes(url)));
            } else {
                const content = await client.downloadArtifactContent(url);
                if (content) { logs.push(content); }
            }
        } catch (error) {
            logger.warn(`Failed to download log artifact ${artifact.id} for action ${actionId}: ${error}`);
            throw error;
        }
    }
    return logs;
}
