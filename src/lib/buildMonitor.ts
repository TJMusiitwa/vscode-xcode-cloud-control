import * as vscode from 'vscode';
import { AppStoreConnectClient } from './appstoreconnect/client';
import { fetchActionLogs } from './buildLogFetcher';
import { BuildLogStream } from './buildLogStream';
import { POLL_INTERVAL_MS_ACTIVE, POLL_INTERVAL_MS_IDLE } from './constants';
import { logger } from './logger';

interface TrackedBuild {
    id: string;
    workflowName: string;
    runNumber?: number;
    status: string;
    state: string;
    knownActions: Map<string, { name: string; status: string; type: string }>;
}

/**
 * Monitors active Xcode Cloud builds and sends notifications on completion/failure
 */
export class BuildMonitor {
    private trackedBuilds: Map<string, TrackedBuild> = new Map();
    private viewedHistoricalBuilds: Set<string> = new Set();
    private pollingInterval: NodeJS.Timeout | null = null;
    private buildLogStream = new BuildLogStream();
    private currentPollInterval = POLL_INTERVAL_MS_IDLE;
    private pollInFlight = false;
    private monitoring = false;
    private completedBuilds = new Set<string>();

    constructor(
        private client: AppStoreConnectClient,
        private onBuildUpdate?: () => void
    ) { }

    private getConfiguredPollInterval(): number {
        const config = vscode.workspace.getConfiguration('xcodecloud');
        const seconds = config.get<number>('pollIntervalSeconds') || 30;
        return seconds * 1000;
    }

    private getAdaptiveInterval(): number {
        if (this.trackedBuilds.size > 0) {
            return POLL_INTERVAL_MS_ACTIVE;
        }
        return this.getConfiguredPollInterval();
    }

    private updatePollingInterval(): void {
        if (!this.monitoring) { return; }
        const desiredInterval = this.getAdaptiveInterval();
        if (this.currentPollInterval !== desiredInterval || !this.pollingInterval) {
            this.currentPollInterval = desiredInterval;
            if (this.pollingInterval) { clearInterval(this.pollingInterval); }
            this.pollingInterval = setInterval(() => {
                this.pollBuilds();
            }, this.currentPollInterval);
        }
    }

    /**
     * Start monitoring builds
     */
    start(): void {
        this.monitoring = true;
        this.updatePollingInterval();
        this.pollBuilds();
    }

    /**
     * Restart monitoring — re-reads configuration and resets the polling interval.
     * Call this when the user changes extension settings at runtime.
     */
    restart(): void {
        logger.log('BuildMonitor: restarting with updated configuration');
        this.stop();
        this.start();
    }

    /**
     * Stop monitoring builds
     */
    stop(): void {
        this.monitoring = false;
        if (this.pollingInterval) {
            clearInterval(this.pollingInterval);
            this.pollingInterval = null;
        }
    }

    /**
     * Track a newly triggered build for notifications
     */
    trackBuild(buildId: string, workflowName: string, runNumber?: number): void {
        this.trackedBuilds.set(buildId, {
            id: buildId,
            workflowName,
            runNumber,
            status: 'PENDING',
            state: '',
            knownActions: new Map()
        });

        if (runNumber) {
            const config = vscode.workspace.getConfiguration('xcodecloud');
            if (config.get<boolean>('autoShowBuildLogs', true)) {
                this.buildLogStream.openForBuild(buildId, runNumber, workflowName).show(true);
            } else {
                this.buildLogStream.openForBuild(buildId, runNumber, workflowName);
            }
        }

        this.updatePollingInterval();
    }

    private async pollBuilds(): Promise<void> {
        if (this.pollInFlight) { return; }
        this.pollInFlight = true;
        try {
            await this.discoverActiveBuilds();

        for (const [buildId, tracked] of this.trackedBuilds) {
            try {
                const response = await this.client.get(`/ciBuildRuns/${buildId}`);
                const build = response?.data;

                if (!build) { continue; }

                const progress = build?.attributes?.executionProgress || '';
                const state = build?.attributes?.completionStatus || '';
                const workflowName = tracked.workflowName || `Build ${buildId}`;

                // Poll actions for log streaming
                await this.pollActionsForLogs(buildId, tracked);

                // Check if build has completed
                if (progress.toUpperCase() === 'COMPLETE' && tracked.status !== 'COMPLETE') {
                    this.notifyBuildComplete(buildId, workflowName, state);
                    this.buildLogStream.closeBuild(buildId);
                    this.trackedBuilds.delete(buildId);
                    this.completedBuilds.add(buildId);
                    this.onBuildUpdate?.();
                } else if (progress.toUpperCase() !== tracked.status) {
                    // Update status
                    tracked.status = progress.toUpperCase();
                    tracked.state = state;
                }
            } catch (err) {
                // Build may no longer exist or API error - remove from tracking
                logger.error(`Failed to poll build ${buildId}: ${err}`);
            }
        }

        // Polling loop might change active vs idle status
        this.updatePollingInterval();
        } finally {
            this.pollInFlight = false;
        }
    }

    private async pollActionsForLogs(buildId: string, tracked: TrackedBuild): Promise<void> {
        try {
            const actionsResp = await this.client.getBuildActions(buildId);
            const actions = actionsResp?.data || [];

            for (const action of actions) {
                const attrs = action?.attributes || {};
                const actionId = action.id;
                const name = attrs.name || 'Unknown Action';
                const type = attrs.actionType || 'UNKNOWN';
                const status = attrs.executionProgress?.toUpperCase() || 'UNKNOWN';
                const completionStatus = attrs.completionStatus?.toUpperCase() || '';

                const known = tracked.knownActions.get(actionId);

                if (!known) {
                    // newly discovered action
                    tracked.knownActions.set(actionId, { name, status, type });
                    if (status === 'RUNNING') {
                        this.buildLogStream.appendActionStart(buildId, name, type);
                        // Refresh tree so the spinning icon appears immediately
                        this.onBuildUpdate?.();
                    } else if (status === 'COMPLETE') {
                        this.buildLogStream.appendActionComplete(buildId, name, completionStatus);
                        await this.fetchAndAppendActionLogs(buildId, actionId);
                        // Refresh tree so the completed action status/icon updates immediately
                        this.onBuildUpdate?.();
                    }
                } else {
                    // updated action status
                    if (known.status !== status) {
                        known.status = status;
                        if (status === 'RUNNING') {
                            this.buildLogStream.appendActionStart(buildId, name, type);
                            // Refresh tree so the spinning icon appears immediately
                            this.onBuildUpdate?.();
                        } else if (status === 'COMPLETE') {
                            this.buildLogStream.appendActionComplete(buildId, name, completionStatus);
                            await this.fetchAndAppendActionLogs(buildId, actionId);
                            // Refresh tree so the completed action status/icon updates immediately
                            this.onBuildUpdate?.();
                        }
                    }
                }
            }
        } catch (err) {
            logger.warn(`Failed to poll actions for build ${buildId}: ${err}`);
        }
    }

    private async fetchAndAppendActionLogs(buildId: string, actionId: string): Promise<void> {
        const logs = await fetchActionLogs(this.client, actionId);
        for (const log of logs) {
            this.buildLogStream.appendActionLogs(buildId, log);
        }
    }

    /**
     * Opens (or focuses) the log output channel for a build and, the first time it's
     * requested, backfills it with every action's logs. Used for builds that aren't
     * actively being polled (already completed, or from before this VS Code session).
     */
    async viewBuildLogs(buildId: string, runNumber: number | string, workflowName: string): Promise<void> {
        const channel = this.buildLogStream.openForBuild(buildId, runNumber, workflowName);
        channel.show(true);

        if (this.trackedBuilds.has(buildId) || this.viewedHistoricalBuilds.has(buildId)) {
            return;
        }
        this.viewedHistoricalBuilds.add(buildId);

        try {
            let allLogsAvailable = true;
            const actionsResp = await this.client.getBuildActions(buildId);
            const actions = actionsResp?.data || [];

            if (actions.length === 0) {
                this.buildLogStream.appendActionLogs(buildId, '(No build actions found for this build.)');
                this.viewedHistoricalBuilds.delete(buildId);
                return;
            }

            for (const action of actions) {
                const attrs = action?.attributes || {};
                const name = attrs.name || 'Unknown Action';
                const status = (attrs.completionStatus || attrs.executionProgress || 'UNKNOWN').toUpperCase();

                this.buildLogStream.appendActionComplete(buildId, name, status);
                const logs = await fetchActionLogs(this.client, action.id);
                if (logs.length === 0) {
                    allLogsAvailable = false;
                    this.buildLogStream.appendActionLogs(buildId, '(No log artifacts available for this action.)');
                } else {
                    for (const log of logs) {
                        this.buildLogStream.appendActionLogs(buildId, log);
                    }
                }
            }
            if (!allLogsAvailable) { this.viewedHistoricalBuilds.delete(buildId); }
        } catch (err: any) {
            this.viewedHistoricalBuilds.delete(buildId);
            this.buildLogStream.appendActionLogs(buildId, `Failed to load build logs: ${err?.message || String(err)}`);
        }
    }

    private async discoverActiveBuilds(): Promise<void> {
        try {
            const response = await this.client.listAllRecentBuilds({ limit: 10 });
            const builds = response?.data || [];

            for (const build of builds) {
                const progress = build?.attributes?.executionProgress?.toUpperCase() || '';
                const id = build?.id;

                // Track builds that are in progress
                if (id && (progress === 'PENDING' || progress === 'RUNNING')) {
                    if (!this.trackedBuilds.has(id) && !this.completedBuilds.has(id)) {
                        const runNumber = build?.attributes?.number;
                        const workflowName = `Build #${runNumber || id.slice(-6)}`;
                        this.trackedBuilds.set(id, {
                            id,
                            workflowName,
                            runNumber,
                            status: progress,
                            state: '',
                            knownActions: new Map()
                        });

                        if (runNumber) {
                            const config = vscode.workspace.getConfiguration('xcodecloud');
                            if (config.get<boolean>('autoShowBuildLogs', true)) {
                                this.buildLogStream.openForBuild(id, runNumber, workflowName).show(true);
                            } else {
                                this.buildLogStream.openForBuild(id, runNumber, workflowName);
                            }
                        }
                    }
                }
            }
        } catch (err) {
            logger.error(`Failed to discover active builds: ${err}`);
        }
    }

    private notifyBuildComplete(buildId: string, workflowName: string, state: string): void {
        const normalizedState = state.toUpperCase();

        if (normalizedState === 'SUCCEEDED' || normalizedState === 'SUCCESS') {
            vscode.window.showInformationMessage(
                `✅ Build completed: ${workflowName}`,
                'View Builds'
            ).then(choice => {
                if (choice === 'View Builds') {
                    vscode.commands.executeCommand('xcodecloudWorkflowRuns.focus');
                }
            });
        } else if (normalizedState === 'FAILED' || normalizedState === 'ERROR' || normalizedState === 'ERRORED') {
            vscode.window.showErrorMessage(
                `❌ Build failed: ${workflowName}`,
                'View Builds'
            ).then(choice => {
                if (choice === 'View Builds') {
                    vscode.commands.executeCommand('xcodecloudWorkflowRuns.focus');
                }
            });
        } else if (normalizedState === 'CANCELED' || normalizedState === 'CANCELLED') {
            vscode.window.showWarningMessage(
                `⚠️ Build canceled: ${workflowName}`
            );
        } else {
            // Unknown completion state
            vscode.window.showInformationMessage(
                `Build finished (${state}): ${workflowName}`
            );
        }
    }

    dispose(): void {
        this.stop();
        this.trackedBuilds.clear();
        this.buildLogStream.dispose();
    }
}
