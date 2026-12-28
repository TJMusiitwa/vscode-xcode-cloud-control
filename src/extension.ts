import { showBuildTrends, compareBuilds } from './lib/buildInsights';
import { showFlakyTests } from './lib/flakyTests';
import { TestFlightMonitor, showTestFlightStatus } from './lib/testFlight';
import { WebhookMonitor } from './lib/webhook';
import * as vscode from 'vscode';
import { AppStoreConnectClient } from './lib/appstoreconnect/client';
import { BuildDiagnostics } from './lib/buildDiagnostics';
import { browseBuildArtifacts } from './lib/views/artifactBrowser';
import { BuildMonitor } from './lib/buildMonitor';
import { ensureCredentials } from './lib/credentials';
import { TimelineGenerator, TimelineLoader, TimelineTreeDataProvider } from './lib/timeline';
import { BuildRunNode, UnifiedWorkflowTreeDataProvider, WorkflowNode } from './lib/views/UnifiedWorkflowTree';
import { WorkflowDetailsTreeDataProvider } from './lib/views/WorkflowDetailsTree';
import { WorkflowEditorPanel } from './lib/views/WorkflowEditorPanel';

let client: AppStoreConnectClient | null = null;
let unifiedProvider: UnifiedWorkflowTreeDataProvider | null = null;
let workflowDetailsProvider: WorkflowDetailsTreeDataProvider | null = null;
let buildMonitor: BuildMonitor | null = null;
let statusBarItem: vscode.StatusBarItem | null = null;

export async function activate(context: vscode.ExtensionContext) {
	client = new AppStoreConnectClient(context.secrets);

	unifiedProvider = new UnifiedWorkflowTreeDataProvider(client);
	workflowDetailsProvider = new WorkflowDetailsTreeDataProvider(client);

	// Initialize build monitor for notifications
	const refreshBuilds = () => {
		unifiedProvider?.refresh();
		updateStatusBar();
	};
	const relay = new WebhookMonitor(context.secrets, () => buildMonitor?.refreshFromWebhook());
	let flight = new TestFlightMonitor(client);
	const completed = (id: string, label: string) => {
		if (vscode.workspace.getConfiguration('xcodecloud').get('monitorTestFlight', true)) {
			flight.track(id, label);
			flight.start();
		}
	};
	buildMonitor = new BuildMonitor(client, refreshBuilds, completed);
	const diagnostics = new BuildDiagnostics();
	let timelineGeneration = 0;
	let configured = false;

	// Create status bar item
	statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
	statusBarItem.command = 'xcodecloudWorkflowRuns.focus';
	statusBarItem.tooltip = 'Xcode Cloud Build Status';

	// Create and register tree providers
	const workflowsTreeView = vscode.window.createTreeView('xcodecloudWorkflowRuns', {
		treeDataProvider: unifiedProvider,
		showCollapseAll: true
	});

	const timelineProvider = new TimelineTreeDataProvider();
	const timelineTreeView = vscode.window.createTreeView('xcodecloudBuildTimeline', {
		treeDataProvider: timelineProvider,
		showCollapseAll: true
	});

	async function configure() {
		if (!client || !await ensureCredentials(context.secrets)) { return; }
		buildMonitor?.dispose();
		relay.dispose();
		flight.dispose();
		flight = new TestFlightMonitor(client);
		buildMonitor = new BuildMonitor(client, refreshBuilds, completed);
		client.resetCredentials();
		diagnostics.clear();
		timelineGeneration++;
		timelineProvider.setTimeline([]);
		workflowDetailsProvider?.clear();
		configured = await client.hasCredentials();
		if (!configured) {
			statusGeneration++;
			statusBarItem?.hide();
			void vscode.window.showErrorMessage('Could not create an App Store Connect token. Check the key and issuer.');
			return;
		}
		buildMonitor.start();
		void relay.start();
		refreshBuilds();
		void vscode.window.showInformationMessage('App Store Connect credentials saved.');
	}

	const api = client;
	function inspect<T extends WorkflowNode | BuildRunNode>(command: string, handler: (node: T) => Promise<void>) {
		return vscode.commands.registerCommand('xcodecloud.' + command, async (node?: T) => {
			if (!node) { return; }
			try { await handler(node); }
			catch (error) { void vscode.window.showErrorMessage(`Xcode Cloud report failed. ${error}`); }
		});
	}

	context.subscriptions.push(
		relay,
		{ dispose: () => flight.dispose() },
		vscode.commands.registerCommand('xcodecloud.configureWebhook', () => relay.configure()),
		vscode.commands.registerCommand('xcodecloud.disableWebhook', () => relay.disable()),
		vscode.commands.registerCommand('xcodecloud.webhookStatus', () => relay.status()),
		inspect<WorkflowNode>('buildTrends', node => showBuildTrends(api, node.workflowId, node.workflowName)),
		inspect<WorkflowNode>('flakyTests', node => showFlakyTests(api, node.workflowId, node.workflowName)),
		inspect<BuildRunNode>('compareBuilds', node => compareBuilds(api, node.workflowId, node.buildRunId, `#${node.runNumber}`)),
		inspect<BuildRunNode>('testFlight', node => showTestFlightStatus(api, node.buildRunId)),
		diagnostics,
		statusBarItem,
		workflowsTreeView,
		timelineTreeView,
		vscode.window.registerTreeDataProvider('xcodecloudWorkflowDetails', workflowDetailsProvider),

		// Listen for selection changes to update details
		workflowsTreeView.onDidChangeSelection(e => {
			const selected = e.selection[0];
			if (selected && selected.nodeType === 'workflow') {
				workflowDetailsProvider?.setWorkflow(selected.workflowId, selected.workflowName);
			} else if (selected && selected.nodeType === 'buildRun') {
				// Also update details when a build run is selected (shows its parent workflow)
				workflowDetailsProvider?.setWorkflow(selected.workflowId);

				// Auto-load timeline if it's complete
				if (selected.contextValue === 'buildRunComplete') {
					vscode.commands.executeCommand('xcodecloud.loadTimeline', selected);
				}
			}
		}),

		// Configure credentials
		vscode.commands.registerCommand('xcodecloud.configureCredentials', configure),
		vscode.commands.registerCommand('xcodecloud.refreshBuildRuns', refreshBuilds),
		vscode.commands.registerCommand('xcodecloud.refreshBuildActions', refreshBuilds),

		// Refresh commands
		vscode.commands.registerCommand('xcodecloud.refreshWorkflows', () => unifiedProvider?.refresh()),
		vscode.commands.registerCommand('xcodecloud.refreshWorkflowDetails', () => workflowDetailsProvider?.refresh()),

		// Trigger build
		vscode.commands.registerCommand('xcodecloud.triggerBuild', async (workflowNode?: WorkflowNode) => {
			if (!client) { return; }
			try {
				const workflowId = workflowNode?.workflowId || (await unifiedProvider?.pickWorkflowId());
				if (!workflowId) { return; }

				const workflowName = workflowNode?.workflowName || `Workflow ${workflowId.slice(-6)}`;

				// Pick branch/tag (scmGitReferences) or an open pull request (scmPullRequests) as the build target
				const target = await unifiedProvider?.pickBuildTarget(workflowId);
				if (!target) { return; }
				const buildRun = await client.createBuildRun(workflowId, target?.gitRefId, { pullRequestId: target?.pullRequestId });

				const buildId = buildRun?.id;
				if (buildId) {
					vscode.window.showInformationMessage(`🚀 Triggered build: ${workflowName}`);
					buildMonitor?.trackBuild(buildId, workflowName, buildRun?.attributes?.number);
				}

				// Expand the workflow in the tree so the new build run is immediately visible.
				// We expand before refresh so that when the tree data reloads, the node is
				// already open and the new build run appears at the top without a manual click.
				if (workflowNode) {
					await workflowsTreeView.reveal(workflowNode, { expand: 1, select: true, focus: false });
				}

				unifiedProvider?.refresh();
				updateStatusBar();
			} catch (err: any) {
				vscode.window.showErrorMessage(`Failed to trigger build: ${err?.message || String(err)}`);
			}
		}),

		// Apple exposes cancellation only through its UI.
		vscode.commands.registerCommand('xcodecloud.cancelBuild', (node?: BuildRunNode) => {
			const path = node?.appId ? `apps/${encodeURIComponent(node.appId)}/ci/builds/${encodeURIComponent(node.buildRunId)}` : 'apps';
			return vscode.env.openExternal(vscode.Uri.parse(`https://appstoreconnect.apple.com/${path}`));
		}),

		...['rebuild', 'cleanRebuild', 'buildLatest'].map(action =>
			vscode.commands.registerCommand('xcodecloud.' + action, async (node?: BuildRunNode) => {
				if (!client || !node?.buildRunId) { return; }
				const latest = action === 'buildLatest';
				if (latest && !node.details?.refId) {
					void vscode.window.showWarningMessage('No Git reference is available for this build.');
					return;
				}
				const label = latest ? 'Build Latest Revision' : action === 'cleanRebuild' ? 'Clean Rebuild' : 'Rebuild';
				if (await vscode.window.showWarningMessage(`${label} for build #${node.runNumber}?`, { modal: true }, label) !== label) { return; }
				try {
					const run = latest
						? await client.createBuildRun(node.workflowId, node.details?.refId)
						: await client.rebuildBuildRun(node.workflowId, node.buildRunId, action === 'cleanRebuild');
					if (!run?.id) { throw new Error('Apple returned no build identifier. Check recent builds before retrying.'); }
					buildMonitor?.trackBuild(run.id, `Rebuild of #${node.runNumber}`, run.attributes?.number);
					refreshBuilds();
					void vscode.window.showInformationMessage(`Queued build #${run.attributes?.number ?? run.id}.`);
				} catch (error) {
					void vscode.window.showErrorMessage(`${label} failed. ${error}`);
				}
			})
		),
		vscode.commands.registerCommand('xcodecloud.filterBranch', async () => {
			const branch = await vscode.window.showInputBox({
				prompt: 'Filter recent runs by exact branch or tag name. Leave blank to show all.',
				value: workflowsTreeView.description?.toString()
			});
			if (branch === undefined) { return; }
			workflowsTreeView.description = branch.trim() || undefined;
			unifiedProvider?.setBranchFilter(branch);
		}),
		vscode.commands.registerCommand('xcodecloud.openIssue', issue => diagnostics.openIssue(issue)),
		vscode.commands.registerCommand('xcodecloud.clearProblems', () => diagnostics.clear()),
		vscode.commands.registerCommand('xcodecloud.showProblems', async (node?: BuildRunNode) => {
			if (!client || !node?.buildRunId) { return; }
			await diagnostics.showBuild(client, node.buildRunId);
			await vscode.commands.executeCommand('workbench.actions.view.problems');
		}),
		vscode.commands.registerCommand('xcodecloud.artifacts', async (node?: BuildRunNode) => {
			if (client && node?.buildRunId) { await browseBuildArtifacts(client, node.buildRunId); }
		}),

		// View build logs
		vscode.commands.registerCommand('xcodecloud.viewBuildLogs', async (buildRunNode?: BuildRunNode) => {
			if (!buildMonitor || !buildRunNode?.buildRunId) { return; }

			const workflowName = `Build #${buildRunNode.runNumber}`;
			try {
				await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: `Loading logs for ${workflowName}...` },
					() => buildMonitor!.viewBuildLogs(buildRunNode.buildRunId, buildRunNode.runNumber, workflowName)
				);
			} catch (err: any) {
				vscode.window.showErrorMessage(`Failed to load build logs: ${err?.message || String(err)}`);
			}
		}),

		// Load Build Timeline
		vscode.commands.registerCommand('xcodecloud.loadTimeline', async (buildRunNode?: BuildRunNode) => {
			if (!client || !buildRunNode?.buildRunId) { return; }

			const generation = ++timelineGeneration;
			const config = vscode.workspace.getConfiguration('xcodecloud');
			const enableDetailed = config.get<boolean>('enableDetailedTimeline', true);

			timelineProvider.setLoading(true);
			await vscode.commands.executeCommand('setContext', 'xcodecloud.timelineLoaded', true);
			await vscode.commands.executeCommand('xcodecloudBuildTimeline.focus');

			const generator = new TimelineGenerator(client);
			try {
				const isDetailed = await generator.canFetchDetailedTasks(enableDetailed);
				const raw = await generator.generateTimeline(
					{ buildRunId: buildRunNode.buildRunId, workflowName: `Build #${buildRunNode.runNumber}` },
					{ fetchDetailedTasks: isDetailed, onProgress: msg => { if (generation === timelineGeneration) { timelineProvider.setLoading(true, msg); } } }
				);
				if (generation !== timelineGeneration) { return; }
				const loader = new TimelineLoader();
				const result = loader.load(raw);

				if (result.success && result.data) {
					timelineProvider.setTimeline(result.data, !raw.some(action => action.children?.length));
				} else {
					timelineProvider.setError(result.errors[0]?.message ?? 'Failed to load timeline');
				}
			} catch (err: any) {
				if (generation !== timelineGeneration) { return; }
				timelineProvider.setError(`Error: ${err?.message || String(err)}`);
			}
		}),

		// View workflow details
		vscode.commands.registerCommand('xcodecloud.viewWorkflowDetails', async (workflowNode?: WorkflowNode) => {
			if (!workflowNode?.workflowId) {
				vscode.window.showWarningMessage('Select a workflow to view its details.');
				return;
			}

			workflowDetailsProvider?.setWorkflow(workflowNode.workflowId, workflowNode.workflowName);
			// Focus the workflow details view
			await vscode.commands.executeCommand('xcodecloudWorkflowDetails.focus');
		}),

		// Open in browser (App Store Connect)
		vscode.commands.registerCommand('xcodecloud.openInBrowser', async () => {
			// App Store Connect URL for Xcode Cloud
			const url = 'https://appstoreconnect.apple.com/access/integrations/ci';
			vscode.env.openExternal(vscode.Uri.parse(url));
		}),

		// Toggle sort order
		vscode.commands.registerCommand('xcodecloud.toggleSortOrder', () => {
			if (unifiedProvider) {
				unifiedProvider.toggleSortOrder();
				const order = unifiedProvider.sortOrder === 'desc' ? 'Newest first' : 'Oldest first';
				vscode.window.showInformationMessage(`Build runs sorted: ${order}`);
			}
		}),

		// Create workflow
		vscode.commands.registerCommand('xcodecloud.createWorkflow', async () => {
			if (!client) { return; }

			try {
				// First, pick a product to create the workflow for
				const products = await client.listProducts();
				const productItems = (products?.data || []).map((p: any) => ({
					label: p?.attributes?.name || p.id,
					productId: p.id
				}));

				if (productItems.length === 0) {
					vscode.window.showWarningMessage('No Xcode Cloud products found. Create a product in App Store Connect first.');
					return;
				}

				const selectedProduct = await vscode.window.showQuickPick(productItems, {
					placeHolder: 'Select a product to create the workflow for'
				}) as any;

				if (!selectedProduct) { return; }

				WorkflowEditorPanel.createOrShow(
					context.extensionUri,
					client,
					'create',
					undefined,
					undefined,
					selectedProduct.productId
				);
			} catch (err: any) {
				vscode.window.showErrorMessage(`Failed to create workflow: ${err?.message || String(err)}`);
			}
		}),

		// Edit workflow
		vscode.commands.registerCommand('xcodecloud.editWorkflow', async (workflowNode?: WorkflowNode) => {
			if (!client) { return; }

			const workflowId = workflowNode?.workflowId || (await unifiedProvider?.pickWorkflowId());
			if (!workflowId) { return; }

			const workflowName = workflowNode?.workflowName || `Workflow ${workflowId.slice(-6)}`;

			WorkflowEditorPanel.createOrShow(
				context.extensionUri,
				client,
				'edit',
				workflowId,
				workflowName
			);
		}),

		// Delete workflow (with modal confirmation)
		vscode.commands.registerCommand('xcodecloud.deleteWorkflow', async (workflowNode?: WorkflowNode) => {
			if (!client) { return; }

			const workflowId = workflowNode?.workflowId || (await unifiedProvider?.pickWorkflowId());
			if (!workflowId) { return; }

			const workflowName = workflowNode?.workflowName || `Workflow ${workflowId.slice(-6)}`;

			// Show modal confirmation dialog
			const confirm = await vscode.window.showWarningMessage(
				`Are you sure you want to delete "${workflowName}"?\n\nThis will permanently delete the workflow and all its associated build runs. This action cannot be undone.`,
				{ modal: true, detail: 'This will delete all build history for this workflow.' },
				'Delete Workflow'
			);

			if (confirm !== 'Delete Workflow') { return; }

			try {
				await client.deleteWorkflow(workflowId);
				vscode.window.showInformationMessage(`Workflow "${workflowName}" deleted successfully.`);
				unifiedProvider?.refresh();
				workflowDetailsProvider?.clear();
			} catch (err: any) {
				vscode.window.showErrorMessage(`Failed to delete workflow: ${err?.message || String(err)}`);
			}
		}),

		// React to settings changes at runtime
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('xcodecloud.monitorTestFlight')) {
				flight.dispose();
				flight = new TestFlightMonitor(api);
			}
			if (configured && e.affectsConfiguration('xcodecloud.pollIntervalSeconds')) {
				buildMonitor?.restart();
			}
			if (e.affectsConfiguration('xcodecloud.enableDetailedTimeline')) {
				timelineGeneration++;
				timelineProvider.setTimeline([]);
			}
		}),

		// Disposable for build monitor cleanup
		{ dispose: () => buildMonitor?.dispose() }
	);

	// Prompt for credentials on first run
	configured = context.extensionMode !== vscode.ExtensionMode.Test && await client.hasCredentials();
	if (configured) {
		buildMonitor.start();
		void relay.start();
		updateStatusBar();
	} else if (context.extensionMode !== vscode.ExtensionMode.Test) {
		const choice = await vscode.window.showInformationMessage(
			'Configure App Store Connect credentials to use Xcode Cloud Control.',
			'Configure'
		);
		if (choice === 'Configure') {
			await configure();
		}
	}

	unifiedProvider?.refresh();
}

let statusGeneration = 0;
async function updateStatusBar() {
	const generation = ++statusGeneration;
	if (!statusBarItem || !client) { return; }

	try {
		const runs = buildMonitor?.activeCount ? undefined : await client.listAllRecentBuilds({ limit: 5 });
		if (generation !== statusGeneration) { return; }
		const data = runs?.data || [];

		const running = buildMonitor?.activeCount || data.filter((r: any) => {
			const progress = r?.attributes?.executionProgress?.toUpperCase();
			return progress === 'RUNNING' || progress === 'PENDING';
		}).length;

		if (running > 0) {
			statusBarItem.text = `$(sync~spin) ${running} build${running > 1 ? 's' : ''} running`;
			statusBarItem.backgroundColor = undefined;
		} else {
			// Check last build status
			const lastBuild = data[0];
			const status = lastBuild?.attributes?.completionStatus?.toUpperCase();

			if (status === 'SUCCEEDED') {
				statusBarItem.text = '$(pass) Xcode Cloud';
				statusBarItem.backgroundColor = undefined;
			} else if (status === 'FAILED' || status === 'ERRORED') {
				statusBarItem.text = '$(error) Xcode Cloud';
				statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
			} else {
				statusBarItem.text = '$(cloud) Xcode Cloud';
				statusBarItem.backgroundColor = undefined;
			}
		}

		statusBarItem.show();
	} catch {
		if (generation !== statusGeneration) { return; }
		statusBarItem.backgroundColor = undefined;
		statusBarItem.text = '$(cloud) Xcode Cloud';
		statusBarItem.show();
	}
}

export function deactivate() {
	buildMonitor?.dispose();
	statusBarItem?.dispose();
}
