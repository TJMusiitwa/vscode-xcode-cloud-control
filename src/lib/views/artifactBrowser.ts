import * as vscode from 'vscode';
import { requestArtifact } from '../buildLogFetcher';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { AppStoreConnectClient } from '../appstoreconnect/client';

/** Browse artifacts from all actions in a build and download the selected artifact. */
export async function browseBuildArtifacts(client: AppStoreConnectClient, buildRunId: string): Promise<void> {
    const actions = (await client.getBuildActions(buildRunId))?.data || [];
    const groups = await Promise.all(actions.map(async (action: any) => ({
        action,
        artifacts: (await client.getBuildActionArtifacts(action.id))?.data || []
    })));
    const items = groups.flatMap(({ action, artifacts }: any) => artifacts.map((artifact: any) => ({
        label: artifact.attributes?.fileName || artifact.id,
        description: artifact.attributes?.fileType || 'Artifact',
        detail: action.attributes?.name || 'Build action',
        id: artifact.id
    })));
    if (!items.length) { await vscode.window.showInformationMessage('No artifacts are available for this build.'); return; }
    const selected = await vscode.window.showQuickPick(items, { placeHolder: 'Select an artifact to download' });
    if (!selected) { return; }
    const destination = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(selected.label.replace(/[/\\]/g, '_')) });
    if (!destination) { return; }
    const details = await client.getArtifact(selected.id);
    const url = details?.data?.attributes?.downloadUrl;
    if (!url) { throw new Error('Artifact has no download URL'); }
    const response = await requestArtifact(url);
    if (response.statusCode >= 400) { response.body.destroy(); throw new Error(`Artifact download failed (${response.statusCode})`); }
    if (destination.scheme !== 'file') { await vscode.workspace.fs.writeFile(destination, Buffer.from(await response.body.arrayBuffer())); }
    else { await pipeline(response.body, createWriteStream(destination.fsPath)); }
    await vscode.window.showInformationMessage(`Downloaded ${selected.label}.`);
}
