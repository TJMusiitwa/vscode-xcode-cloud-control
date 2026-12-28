import * as vscode from 'vscode';
import { AppStoreConnectClient } from './appstoreconnect/client';
import { logger } from './logger';

export interface TestFlightStatus {
    id: string;
    version: string;
    processing: string;
    internal?: string;
    external?: string;
    expired: boolean;
}

/** Apple reports readiness separately for internal and external testing. */
export async function getTestFlightStatus(client: AppStoreConnectClient, runId: string): Promise<TestFlightStatus[]> {
    const base = new URL('https://api.appstoreconnect.apple.com/v1/');
    let path: string | undefined = `/ciBuildRuns/${encodeURIComponent(runId)}/builds`;
    let query: Record<string, string | number> | undefined = { include: 'buildBetaDetail', limit: 200 };
    const seen = new Set<string>();
    const result: TestFlightStatus[] = [];
    while (path && !seen.has(path)) {
        seen.add(path);
        const page: any = await client.get(path, query);
        for (const build of page.data || []) {
            const detailId = build.relationships?.buildBetaDetail?.data?.id;
            const detail = (page.included || []).find((item: any) => item.type === 'buildBetaDetails' && item.id === detailId);
            result.push({ id: build.id, version: build.attributes?.version || build.id,
                processing: build.attributes?.processingState || 'UNKNOWN',
                internal: detail?.attributes?.internalBuildState, external: detail?.attributes?.externalBuildState,
                expired: !!build.attributes?.expired });
        }
        const next: string | undefined = page.links?.next;
        if (!next) { break; }
        const url = new URL(next, base);
        if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) { throw new Error('Invalid TestFlight pagination link'); }
        path = url.pathname.slice('/v1'.length) + url.search;
        query = undefined;
    }
    return result;
}

export function formatTestFlightStatus(status: TestFlightStatus): string {
    return `Build ${status.version} · Processing ${status.processing} · Internal ${status.internal || 'unknown'} · External ${status.external || 'unknown'}${status.expired ? ' · Expired' : ''}`;
}

export async function showTestFlightStatus(client: AppStoreConnectClient, runId: string): Promise<void> {
    const statuses = await getTestFlightStatus(client, runId);
    if (!statuses.length) { await vscode.window.showInformationMessage('No App Store Connect builds are linked to this run yet.'); return; }
    await vscode.window.showQuickPick(statuses.map(status => ({ label: `Build ${status.version}`, description: status.processing,
        detail: `Internal ${status.internal || 'unknown'} · External ${status.external || 'unknown'}${status.expired ? ' · Expired' : ''}` })),
    { placeHolder: 'TestFlight states reported by App Store Connect' });
}

/** Poll tracked runs for up to six hours. Allow 30 minutes for a linked upload to appear. */
export class TestFlightMonitor implements vscode.Disposable {
    private runs = new Map<string, { label: string; started: number; states: Map<string, string> }>();
    private timer?: NodeJS.Timeout;
    private running = false;
    private disposed = false;
    constructor(private client: AppStoreConnectClient, private notify: (message: string) => void = message => { void vscode.window.showInformationMessage(message); }) {}
    track(runId: string, label: string): void {
        if (this.disposed || this.runs.has(runId)) { return; }
        const oldest = this.runs.keys().next().value;
        if (this.runs.size >= 10 && oldest) { this.runs.delete(oldest); }
        this.runs.set(runId, { label, started: Date.now(), states: new Map() });
        if (this.timer) { void this.poll(); }
    }
    start(intervalMs = 60_000): void {
        if (this.timer || this.disposed) { return; }
        this.timer = setInterval(() => void this.poll(), intervalMs);
        void this.poll();
    }
    async poll(): Promise<void> {
        if (this.running || this.disposed) { return; }
        this.running = true;
        try {
            for (const [id, run] of this.runs) {
                if (Date.now() - run.started > (run.states.size ? 360 : 30) * 60_000) {
                    this.runs.delete(id);
                    continue;
                }
                try {
                    const statuses = await getTestFlightStatus(this.client, id);
                    if (this.disposed) { return; }
                    for (const status of statuses) {
                        const state = JSON.stringify([status.processing, status.internal, status.external, status.expired]);
                        const previous = run.states.get(status.id);
                        run.states.set(status.id, state);
                        if (previous !== state && (previous || status.processing !== 'PROCESSING')) { this.notify(`${run.label}: ${formatTestFlightStatus(status)}`); }
                    }
                } catch (error) { logger.warn(`TestFlight status unavailable for ${id}: ${error}`); }
            }
        } finally { this.running = false; }
    }
    dispose(): void { this.disposed = true; if (this.timer) { clearInterval(this.timer); } this.runs.clear(); }
}
