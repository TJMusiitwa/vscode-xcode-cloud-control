import * as path from 'path';
import * as vscode from 'vscode';
import { AppStoreConnectClient } from './appstoreconnect/client';

export interface CloudIssue {
    filePath?: string;
    lineNumber?: number;
    message?: string;
    issueType?: string;
}

// Share one lazy workspace scan across all issues in a build.
function workspaceFiles() {
    let files: Thenable<vscode.Uri[]> | undefined;
    return () => files ??= vscode.workspace.findFiles('**/*', '**/{node_modules,.git}/**');
}

/** Resolve cloud paths only when they identify one unambiguous workspace file. */
export async function resolveIssueFile(filePath: string, files = workspaceFiles()): Promise<vscode.Uri | undefined> {
    const normalized = filePath.replace(/\\/g, '/');
    const parts = normalized.split('/').filter(part => part && part !== '.');
    if (parts.includes('..') || parts.length === 0) { return undefined; }
    const folders = vscode.workspace.workspaceFolders || [];
    for (const folder of folders.length === 1 ? folders : []) {
        if (!path.isAbsolute(filePath)) {
            const candidate = vscode.Uri.joinPath(folder.uri, ...parts);
            try {
                const stat = await vscode.workspace.fs.stat(candidate);
                if (stat.type === vscode.FileType.File) { return candidate; }
            } catch { /* Try matching the cloud checkout path below. */ }
        }
    }
    const basename = parts[parts.length - 1];
    const candidates = await files();
    let matches = candidates.filter(uri => path.basename(uri.fsPath) === basename);
    for (let count = Math.min(parts.length, 8); count > 1; count--) {
        const suffix = '/' + parts.slice(-count).join('/');
        const exact = matches.filter(uri => uri.fsPath.replace(/\\/g, '/').endsWith(suffix));
        if (exact.length === 1) { return exact[0]; }
        if (exact.length > 1) { matches = exact; }
    }
    return matches.length === 1 ? matches[0] : undefined;
}

export class BuildDiagnostics implements vscode.Disposable {
    private collection = vscode.languages.createDiagnosticCollection('Xcode Cloud');
    private generation = 0;

    async showBuild(client: AppStoreConnectClient, buildRunId: string): Promise<void> {
        const generation = ++this.generation;
        const actions = (await client.getBuildActions(buildRunId))?.data || [];
        const responses = await Promise.all(actions.map((action: any) => client.getIssues(action.id)));
        const files = workspaceFiles();
        const grouped = new Map<string, { uri: vscode.Uri; diagnostics: vscode.Diagnostic[] }>();
        for (const response of responses) {
            for (const issue of response?.data || []) {
                const attrs = issue.attributes || {};
                if (!attrs.fileSource?.path) { continue; }
                const uri = await resolveIssueFile(attrs.fileSource.path, files);
                if (!uri) { continue; }
                const line = Math.max(0, (attrs.fileSource.lineNumber || 1) - 1);
                const diagnostic = new vscode.Diagnostic(
                    new vscode.Range(line, 0, line, 0), attrs.message || 'Xcode Cloud issue',
                    ['WARNING', 'ANALYZER_WARNING'].includes(attrs.issueType) ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error
                );
                diagnostic.source = 'Xcode Cloud';
                diagnostic.code = attrs.issueType;
                const key = uri.toString();
                const group = grouped.get(key) || { uri, diagnostics: [] };
                group.diagnostics.push(diagnostic);
                grouped.set(key, group);
            }
        }
        if (generation !== this.generation) { return; }
        this.collection.clear();
        for (const group of grouped.values()) { this.collection.set(group.uri, group.diagnostics); }
    }

    async openIssue(issue: CloudIssue): Promise<void> {
        const uri = issue.filePath && await resolveIssueFile(issue.filePath);
        if (!uri) {
            void vscode.window.showWarningMessage('Could not uniquely match the Xcode Cloud issue to a workspace file.');
            return;
        }
        const line = Math.max(0, (issue.lineNumber || 1) - 1);
        const document = await vscode.workspace.openTextDocument(uri);
        const position = new vscode.Position(Math.min(line, document.lineCount - 1), 0);
        await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position), preview: true });
    }

    clear(): void { this.generation++; this.collection.clear(); }
    dispose(): void { this.generation++; this.collection.dispose(); }
}
