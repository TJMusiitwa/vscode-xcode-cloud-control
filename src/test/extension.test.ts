import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Xcode Cloud Control extension', () => {
	test('registers all contributed commands and issue navigation', async function () {
		this.timeout(15000);
		const extension = vscode.extensions.getExtension('xcode-cloud-control.vscode-xcode-cloud-control');
		assert.ok(extension);
		await extension.activate();
		const commands = new Set(await vscode.commands.getCommands(true));
		for (const { command } of extension.packageJSON.contributes.commands) {
			assert.ok(commands.has(command), command);
		}
		assert.ok(commands.has('xcodecloud.openIssue'));
	});
});
