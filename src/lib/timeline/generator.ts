import { AppStoreConnectClient } from '../appstoreconnect/client';
import { isXCResultToolAvailable, readResultBundle } from './xcresult-parser';

export class TimelineGenerator {
    constructor(private client: AppStoreConnectClient) { }

    async canFetchDetailedTasks(enableDetailedTimeline: boolean): Promise<boolean> {
        if (!enableDetailedTimeline) {
            return false;
        }
        return await isXCResultToolAvailable();
    }

    async generateTimeline(
        params: { buildRunId: string; workflowName: string },
        options: { fetchDetailedTasks: boolean; onProgress: (msg: string) => void }
    ): Promise<any[]> {
        options.onProgress(`Fetching actions for build ${params.buildRunId}...`);

        try {
            const resp = await this.client.getBuildActions(params.buildRunId);
            const actions = resp?.data || [];

            const timeline = [];
            for (const action of actions) {
                const attrs = action?.attributes || {};
                const name = attrs.name || 'Unknown Action';
                const status = attrs.completionStatus?.toUpperCase() || attrs.executionProgress?.toUpperCase() || 'UNKNOWN';
                const actionType = attrs.actionType || 'UNKNOWN';

                // Try to compute duration
                let durationMs: number | undefined = undefined;
                if (attrs.startedDate && attrs.finishedDate) {
                    durationMs = new Date(attrs.finishedDate).getTime() - new Date(attrs.startedDate).getTime();
                }

                const actionNode: any = {
                    id: action.id,
                    type: 'action',
                    name,
                    actionType,
                    status,
                    durationMs,
                    children: []
                };

                // If detailed tasks are enabled and available, we fetch them via artifacts
                if (options.fetchDetailedTasks) {
                    options.onProgress(`Fetching detailed tasks for action ${name}...`);
                    try {
                        const tasks = await this.fetchDetailedTasksForAction(action.id);
                        if (tasks && tasks.length > 0) {
                            actionNode.children = tasks;
                        }
                    } catch (e) {
                        // fallback to basic
                    }
                }

                timeline.push(actionNode);
            }

            return timeline;
        } catch (err) {
            throw new Error(`Failed to fetch build actions: ${err}`);
        }
    }

    private async fetchDetailedTasksForAction(actionId: string): Promise<any[]> {
        const artifacts = await this.client.getBuildActionArtifacts(actionId);
        const result = (artifacts?.data || []).find((artifact: any) => artifact.attributes?.fileType === 'RESULT_BUNDLE');
        if (!result) { return []; }
        const url = result.attributes?.downloadUrl || (await this.client.getArtifact(result.id))?.data?.attributes?.downloadUrl;
        return url ? readResultBundle(url, actionId) : [];
    }
}
