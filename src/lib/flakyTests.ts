import * as vscode from 'vscode';
import { AppStoreConnectClient } from './appstoreconnect/client';

export interface TestObservation {
    action: string;
    className: string;
    testName: string;
    device: string;
    osVersion: string;
    status: string;
    commit?: string;
    runNumber: string;
}

export interface FlakyCandidate {
    action: string;
    className: string;
    testName: string;
    device: string;
    osVersion: string;
    passes: number;
    failures: number;
    sameCommit: boolean;
    evidence: TestObservation[];
}

/** Identify tests with both outcomes on a specific destination. Mixed results are not counted as either outcome. */
export function findFlakyCandidates(observations: TestObservation[]): FlakyCandidate[] {
    const groups = new Map<string, TestObservation[]>();
    for (const item of observations) {
        if (!item.testName || !['SUCCESS', 'FAILURE'].includes(item.status)) { continue; }
        const key = JSON.stringify([item.action, item.className, item.testName, item.device, item.osVersion]);
        const group = groups.get(key) || [];
        group.push(item);
        groups.set(key, group);
    }
    const candidates: FlakyCandidate[] = [];
    for (const evidence of groups.values()) {
        const passes = evidence.filter(item => item.status === 'SUCCESS').length;
        const failures = evidence.length - passes;
        if (!passes || !failures) { continue; }
        const commits = new Map<string, Set<string>>();
        for (const item of evidence) {
            if (!item.commit) { continue; }
            const outcomes = commits.get(item.commit) || new Set<string>();
            outcomes.add(item.status);
            commits.set(item.commit, outcomes);
        }
        const first = evidence[0];
        candidates.push({ action: first.action, className: first.className, testName: first.testName, device: first.device,
            osVersion: first.osVersion, passes, failures, sameCommit: [...commits.values()].some(outcomes => outcomes.size === 2), evidence });
    }
    return candidates.sort((a, b) => Number(b.sameCommit) - Number(a.sameCommit) || b.failures - a.failures || a.testName.localeCompare(b.testName));
}

export interface FlakyReport { candidates: FlakyCandidate[]; scanned: number; skipped: number; truncated: boolean }

/** Inspect at most 20 recent completed runs and 500 results per test action. */
export async function collectFlakyTests(client: AppStoreConnectClient, workflowId: string): Promise<FlakyReport> {
    const runs = (await client.listBuildRuns({ workflowId, limit: 20 }))?.data || [];
    const observations: TestObservation[] = [];
    let scanned = 0;
    let skipped = 0;
    let truncated = false;
    for (const run of runs) {
        if (run.attributes?.executionProgress !== 'COMPLETE') { continue; }
        try {
            const actions = (await client.getBuildActions(run.id))?.data || [];
            const testActions = actions.filter((item: any) => item.attributes?.actionType === 'TEST');
            if (testActions.length > 20) { truncated = true; }
            for (const action of testActions.slice(0, 20)) {
                try {
                    const results = (await client.getTestResults(action.id, { limit: 501 }))?.data || [];
                    if (results.length > 500) { truncated = true; }
                    for (const result of results.slice(0, 500)) {
                        const attrs = result.attributes || {};
                        const destinations = Array.isArray(attrs.destinationTestResults) && attrs.destinationTestResults.length
                            ? attrs.destinationTestResults : [{ status: attrs.status }];
                        for (const destination of destinations) {
                            observations.push({ action: action.attributes?.name || 'Test', className: attrs.className || '', testName: attrs.name || '',
                                device: destination.deviceName || 'Unknown device', osVersion: destination.osVersion || 'Unknown OS',
                                status: String(destination.status || '').toUpperCase(), commit: run.attributes?.sourceCommit?.commitSha,
                                runNumber: String(run.attributes?.number ?? run.id) });
                        }
                    }
                } catch { skipped++; }
            }
            scanned++;
        } catch { skipped++; }
    }
    return { candidates: findFlakyCandidates(observations), scanned, skipped, truncated };
}

/** Open an editor report so it remains available after the progress notification closes. */
export async function showFlakyTests(client: AppStoreConnectClient, workflowId: string, workflowName: string): Promise<void> {
    const report = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Analyzing recent test results' },
        () => collectFlakyTests(client, workflowId));
    const lines = [`Flaky test candidates for ${workflowName}`, '', `Completed runs scanned: ${report.scanned}`,
        `Failed requests: ${report.skipped}`, `Results or actions capped: ${report.truncated ? 'yes' : 'no'}`, '',
        'Candidates have both a pass and a failure on the same device and OS. Same-commit evidence is stronger, but does not prove a test is flaky.', ''];
    if (!report.candidates.length) { lines.push('No candidates found in the inspected results.'); }
    for (const candidate of report.candidates) {
        lines.push(`${candidate.className}.${candidate.testName} — ${candidate.device} / ${candidate.osVersion}`,
            `  ${candidate.passes} passed, ${candidate.failures} failed. ${candidate.sameCommit ? 'Both outcomes observed on the same commit.' : 'Outcomes span commits or commit data is missing.'}`);
        for (const item of candidate.evidence) {
            lines.push(`  Build #${item.runNumber}  ${item.status}  ${item.commit?.slice(0, 12) || 'commit unknown'}  ${item.action}`);
        }
        lines.push('');
    }
    const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: lines.join('\n') });
    await vscode.window.showTextDocument(document, { preview: true });
}
