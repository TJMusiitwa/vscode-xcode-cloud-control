import * as vscode from 'vscode';
import { AppStoreConnectClient } from './appstoreconnect/client';

/** Escape API-provided text before placing it in a Markdown report. */
function text(value: unknown): string {
    return String(value ?? '').replace(/[\\`*_{}\[\]()#+.!|<>]/g, '\\$&').replace(/[\r\n]+/g, ' ');
}

function duration(start?: string, end?: string): number | undefined {
    if (!start || !end) { return undefined; }
    const result = Date.parse(end) - Date.parse(start);
    return Number.isFinite(result) && result >= 0 ? result / 1000 : undefined;
}
function seconds(value?: number): string { return value === undefined ? '—' : `${Math.round(value)}s`; }

export function createTrendsReport(workflowName: string, runs: any[]): string {
    const complete = runs.filter(run => run.attributes?.executionProgress === 'COMPLETE');
    const durations = complete.map(run => duration(run.attributes?.startedDate, run.attributes?.finishedDate)).filter((v): v is number => v !== undefined);
    const queues = complete.map(run => duration(run.attributes?.createdDate, run.attributes?.startedDate)).filter((v): v is number => v !== undefined);
    const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
    const passed = complete.filter(run => run.attributes?.completionStatus === 'SUCCEEDED').length;
    const lines = [
        `# ${text(workflowName)} build trends`, '',
        `Recent runs: ${runs.length}. Completed: ${complete.length}. Successful: ${passed}.`, '',
        `Mean execution time: ${seconds(average(durations))} (${durations.length} runs). Mean queue time: ${seconds(average(queues))} (${queues.length} runs).`, ''
    ];
    const windowSize = Math.min(10, Math.floor(complete.length / 2));
    if (windowSize >= 2) {
        lines.push('| Completed builds | Success rate | Mean queue | Mean execution |', '| --- | ---: | ---: | ---: |');
        for (const [index, label] of ['Latest', 'Previous'].entries()) {
            const group = complete.slice(index * windowSize, (index + 1) * windowSize).map(run => run.attributes);
            const rate = group.filter(a => a.completionStatus === 'SUCCEEDED').length / windowSize;
            const mean = (from: string, to: string) => seconds(average(group.map(a => duration(a[from], a[to])).filter((v): v is number => v !== undefined)));
            lines.push(`| ${label} ${windowSize} | ${Math.round(rate * 100)}% | ${mean('createdDate', 'startedDate')} | ${mean('startedDate', 'finishedDate')} |`);
        }
        lines.push('', 'Rates include all completed runs. Timing averages omit missing or invalid timestamps.', '');
    }
    lines.push('| Build | Status | Created | Queue | Execution |', '| --- | --- | --- | ---: | ---: |');
    for (const run of runs) {
        const a = run.attributes || {};
        lines.push(`| ${text(a.number ?? run.id)} | ${text(a.completionStatus || a.executionProgress || 'Unknown')} | ${text(a.createdDate || '—')} | ${seconds(duration(a.createdDate, a.startedDate))} | ${seconds(duration(a.startedDate, a.finishedDate))} |`);
    }
    if (!runs.length) { lines.push('| — | No runs found | — | — | — |'); }
    return lines.join('\n');
}

export interface Failure { key: string; description: string }
export async function collectFailures(client: AppStoreConnectClient, buildId: string): Promise<Failure[]> {
    const actions = (await client.getBuildActions(buildId)).data || [];
    const failures = new Map<string, Failure>();
    for (const action of actions) {
        const actionName = String(action.attributes?.name || action.attributes?.actionType || 'Action');
        const issues = (await client.getIssues(action.id)).data || [];
        for (const issue of issues) {
            const a = issue.attributes || {};
            if (!['ERROR', 'TEST_FAILURE'].includes(a.issueType)) { continue; }
            const description = `${actionName} · ${a.issueType} · ${a.fileSource?.path || ''}:${a.fileSource?.lineNumber || ''} · ${a.message || ''}`;
            failures.set(`issue:${description}`, { key: `issue:${description}`, description });
        }
        if (action.attributes?.actionType === 'TEST') {
            const results = (await client.getTestResults(action.id)).data || [];
            for (const result of results) {
                const a = result.attributes || {};
                if (!['FAILURE', 'MIXED'].includes(a.status)) { continue; }
                const destinations = (a.destinationTestResults || []).filter((d: any) => d.status === 'FAILURE');
                const devices = destinations.length ? destinations.map((d: any) => `${d.deviceName || 'Unknown device'} ${d.osVersion || ''}`.trim()) : [''];
                for (const device of devices) {
                    const description = `${actionName} · ${a.className || ''}.${a.name || ''}${device ? ` · ${device}` : ''}`;
                    failures.set(`test:${description}`, { key: `test:${description}`, description });
                }
            }
        }
    }
    return [...failures.values()];
}

export function createComparisonReport(base: { label: string; failures: Failure[] }, current: { label: string; failures: Failure[] }): string {
    const old = new Set(base.failures.map(f => f.key));
    const now = new Set(current.failures.map(f => f.key));
    const added = current.failures.filter(f => !old.has(f.key));
    const resolved = base.failures.filter(f => !now.has(f.key));
    const unchanged = current.failures.filter(f => old.has(f.key));
    const section = (heading: string, failures: Failure[]) => [`## ${heading} (${failures.length})`, '', ...(failures.length ? failures.map(f => `- ${text(f.description)}`) : ['None reported.']), ''];
    return [`# Build comparison`, '', `Baseline: ${text(base.label)}. Current: ${text(current.label)}.`, '', 'Failures are matched by action and reported issue or test identity. Changed messages, locations or destinations may appear as new and resolved.', '', ...section('New failures', added), ...section('Resolved failures', resolved), ...section('Still failing', unchanged)].join('\n');
}

async function displayReport(content: string): Promise<void> {
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content });
    await vscode.window.showTextDocument(document, { preview: true });
    if ((await vscode.commands.getCommands()).includes('markdown.showPreviewToSide')) {
        await vscode.commands.executeCommand('markdown.showPreviewToSide', document.uri);
    }
}

export async function showBuildTrends(client: AppStoreConnectClient, workflowId: string, workflowName: string): Promise<void> {
    const response = await client.listBuildRuns({ workflowId, limit: 50 });
    await displayReport(createTrendsReport(workflowName, response.data || []));
}

export async function compareBuilds(client: AppStoreConnectClient, workflowId: string, currentId: string, currentLabel: string): Promise<void> {
    const response = await client.listBuildRuns({ workflowId, limit: 50 });
    const candidates = (response.data || []).filter((run: any) => run.id !== currentId && run.attributes?.executionProgress === 'COMPLETE');
    const items = candidates.map((run: any) => ({ label: `#${run.attributes?.number ?? run.id}`, description: `${run.attributes?.completionStatus || 'Unknown'} · ${run.attributes?.createdDate || ''}`, id: run.id }));
    if (!items.length) { await vscode.window.showInformationMessage('No other completed runs are available for comparison.'); return; }
    const selected = await vscode.window.showQuickPick(items, { placeHolder: 'Choose the baseline build' });
    if (!selected) { return; }
    const [base, current] = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Comparing build failures' }, () => Promise.all([collectFailures(client, selected.id), collectFailures(client, currentId)]));
    await displayReport(createComparisonReport({ label: selected.label, failures: base }, { label: currentLabel, failures: current }));
}
