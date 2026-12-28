# Xcode Cloud Control

[![VS Code](https://img.shields.io/badge/VS%20Code-Extension-blue?logo=visualstudiocode)](https://code.visualstudio.com/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A Visual Studio Code extension to **manage, monitor, and trigger Xcode Cloud builds** directly from your editor. Experience a workflow similar to GitHub Actions, tailored for Apple's Xcode Cloud CI/CD service.

<img src="resources/icon.png" alt="Xcode Cloud Control Logo" width="200">

## ✨ Features

### 📋 Workflow Management
- **Full CRUD Support**: Create, Edit, and Delete Xcode Cloud workflows directly within VS Code using a rich editor UI.
- **Multi-Product Support**: Automatically discovers all apps (products) in your App Store Connect account.
- **Enabled/Disabled Toggling**: Quickly enable or disable workflows without leaving your editor.
- **Workflow Details**: Dedicated view showing comprehensive metadata, repository links, build triggers, and configuration.

### 🔨 Build Monitoring & Analysis
- **Unified Tree View**: Hierarchical view (Workflows → Build Runs → Build Actions → Test Results/Issues).
- **Real-time Build Status**: Automatic polling with desktop notifications for build completions, failures, or cancellations.
- **Live Action Tracking**: See build actions transition from PENDING → RUNNING → COMPLETE with animated status icons.
- **Issue Reporting**: Drill down into any build action to see identified issues, including `ANALYZER_WARNING`, `ERROR`, `TEST_FAILURE`, and `WARNING`.
- **Test Results Integration**: Drill down into specific test actions to see individual test class results (Passed, Failed, Skipped) with failure messages and durations.
- **Detailed Diagnostics**: View file locations and line numbers for build issues directly in the tree view tooltips.
- **Status Bar Integration**: At-a-glance status of active builds in your VS Code status bar.
- **Custom Sorting**: Toggle between newest-first and oldest-first build run views.

### 📊 Build Timeline & Logs (GitHub Actions-like Experience)
- **Progressive Log Streaming**: Each build run gets a dedicated Output Channel that appends logs as actions complete, mimicking the GitHub Actions log stream.
- **Build Timeline**: Visualize the hierarchical breakdown of build phases, tasks, and test results on completed runs.
- **Detailed Phase/Task Breakdown** (macOS + Xcode only): Automatically parses `.xcresult` bundles for detailed phase-level timing and task execution details using `xcresulttool`.
- **Cross-Platform Fallback**: On Windows/Linux, timeline shows API-level actions with graceful fallback to ensure consistent UX across platforms.
- **Log Download & Caching**: Read action logs in a per-run Output channel. Reopen the channel during the same session or retry unavailable logs.

### 🎛️ Quick Actions & Keyboard Shortcuts
- **Trigger Build**: Start new builds, picking a branch/tag or any open pull request as the target.
  - **Keyboard**: `Shift+Enter` (when a workflow is selected)
  - **Context Menu**: Right-click a workflow → "Trigger Build"
- **Open App Store Connect to Cancel Build** opens Apple’s site with `Shift+Backspace`. Complete the cancellation there.
- **Rebuild** and **Clean Rebuild** request another run of the selected completed build. **Build Latest Revision of This Ref** uses its Git reference instead. Confirm the intended action before starting a run.
- **Load Timeline**: View detailed breakdown of a completed build.
  - **Keyboard**: `Ctrl+Shift+L` / `Cmd+Shift+L` (when a completed build is selected)
  - **Auto-triggers**: Automatically loads when you click a completed build run
- **Refresh Workflows**: Reload the tree.
  - **Keyboard**: `F5` (when in the Workflows view)
- **Auto-expand on Trigger**: When you trigger a build, the workflow automatically expands to reveal the new build run immediately.
- **Open in App Store Connect**: Jump directly to the Xcode Cloud dashboard in your browser.

## 🚀 Getting Started

### Prerequisites

1. **Apple Developer Account** with Xcode Cloud access.
2. **App Store Connect API Key** with **Developer** or higher access level.

### Configuration

1. Open VS Code Command Palette (`Cmd+Shift+P`).
2. Run **"Xcode Cloud: Configure App Store Connect Credentials"**.
3. Enter your **Issuer ID**, **Key ID**, and paste your **Private Key** (`.p8` file contents).

Your credentials are stored securely using VS Code's **Secret Storage** (OS keychain).

## 📖 Usage

### Managing Workflows

1. Click the **Xcode Cloud** icon in the Activity Bar.
2. Use the **+** (Plus) icon in the Workflows header to create a new workflow.
3. Right-click any workflow to **Edit** its conditions (Branch/Tag/PR triggers), actions (Build/Test/Archive), or settings.
4. View deep-dive information in the **Workflow Details** panel.

### Monitoring Builds & Tests

1. Expand a workflow to see its **Build Runs** (sorted newest-first by default).
2. Expand a build run to see its **Build Actions** (Build, Test, Archive steps).
3. Watch as actions progress: PENDING → RUNNING → COMPLETE with live status updates.
4. Each completed action automatically appends its logs to the **Output Channel** (e.g., `Xcode Cloud: Build #42`).
5. Expand a completed action to see **Issues** (Errors, Warnings, Analyzer results) and **Test Results** (for TEST actions).

### Investigating a failed build

1. Use the filter icon in **Workflows** to enter an exact branch or tag name. Clear the input to show all recent runs. Each workflow shows up to 25 recent runs before filtering.
2. Check the commit SHA and issue counts. Expand a test with mixed results to compare devices, OS versions, durations and outcomes.
3. Click an issue to navigate to its source line. Right-click a run and choose **Show Build Issues in Problems** to load matching diagnostics. The local checkout may differ from the build commit. Unresolved paths stay in the tree. Run **Xcode Cloud: Clear Build Problems** to remove the diagnostics.
4. Select a completed run to inspect the timeline. On macOS with Xcode, the extension downloads available result bundles and reads build sections with `xcresulttool`. Where details are unavailable, the timeline shows the actions Apple reported.
5. Right-click a run and choose **View Build Logs**. Logs arrive after actions finish. The viewer extracts text and log files from ZIP bundles with a 32 MiB limit on both the download and extracted content. Use **Browse Build Artifacts** to select and save an original artifact, including larger archives and result bundles.

### Comparing builds and tracking reliability

Right-click a **workflow** in the Workflows view.

- **Show Build Trends** opens a Markdown report for the latest 50 runs. It shows queue and execution times, and compares equally sized groups of up to ten completed runs when at least four are available. Success rates include canceled and skipped completions in the denominator.
- **Find Flaky Tests** checks completed runs among the latest 20. It groups pass and failure evidence by action, test, device and OS. Look for both outcomes on the same commit. Results with missing device details share an unknown group and need closer inspection. The report flags failed requests and caps of 20 test actions per run and 500 results per action.

Right-click a **completed build** and choose **Compare Build Failures**. Pick another completed run from the same workflow as the baseline. The report groups errors and test failures into new, resolved and recurring entries. Changes to issue messages, line numbers or destinations can change the match. An absent failure may also mean the test did not run.

### TestFlight monitoring

Choose **Show TestFlight Status** on a completed build to inspect linked uploads. Processing, internal testing and external testing each have a separate state. These states do not establish access for any individual tester.

By default, successful runs observed during the session start TestFlight monitoring. The extension checks immediately and every minute for up to ten runs. It waits up to 30 minutes for a linked upload and tracks linked builds for up to six hours from the start of monitoring. It reports state changes and uploads first seen past processing. Closing the extension host or changing credentials clears the watch list. Disable automatic checks with `xcodecloud.monitorTestFlight`. Manual inspection remains available.

### Optional webhook updates

Polling works on its own. To receive earlier updates, host the [webhook relay](tools/webhook-relay/README.md) and configure Xcode Cloud to send it build events. In the Command Palette, run **Xcode Cloud: Configure Webhook Relay** and enter the HTTPS event stream URL and subscriber token. VS Code stores both in SecretStorage. Keep the inbound webhook secret on the relay and in Xcode Cloud.

Use **Xcode Cloud: Check Webhook Status** to check connectivity. **Xcode Cloud: Disable Webhook Relay** disconnects the stream and deletes the saved relay configuration. Events only trigger an API refresh. Regular polling continues during outages.

### Monitoring and performance

- The monitor checks up to 50 recent runs per product across up to 50 products, including while other builds are active. The monitor also checks for completed runs with a finish time after the session started. Runs outside this window of recent results can be missed.
- Active polling runs every 15 seconds. The idle interval defaults to 30 seconds. A new poll waits for the previous one to finish.
- The API client follows pagination links for actions, artifacts, issues and test results. It retries rate-limited and transient reads with backoff. If a build request fails, check recent runs before retrying manually.

## ⚙️ Commands

| Command | Shortcut | Description |
|---------|----------|-------------|
| `Xcode Cloud: Configure App Store Connect Credentials` | — | Set up your API credentials (Issuer ID, Key ID, Private Key) |
| `Xcode Cloud: Create Workflow` | — | Launch the workflow creator UI |
| `Xcode Cloud: Edit Workflow` | — | Modify an existing workflow configuration |
| `Xcode Cloud: Delete Workflow` | — | Permanently remove a workflow |
| `Xcode Cloud: Trigger Build` | `Shift+Enter` | Start a new build with branch/tag/PR selection |
| `Xcode Cloud: Open App Store Connect to Cancel Build` | `Shift+Backspace` | Open Apple’s site for manual cancellation |
| `Xcode Cloud: Load Build Timeline` | `Ctrl+Shift+L` / `Cmd+Shift+L` | View detailed phase/task breakdown for a completed build |
| `Xcode Cloud: View Build Logs` | — | Download and display full build action logs |
| `Xcode Cloud: View Workflow Details` | — | Show metadata in the details panel |
| `Xcode Cloud: Refresh Workflows` | `F5` | Reload the tree from the API |
| `Xcode Cloud: Toggle Sort Order` | — | Switch between newest-first and oldest-first build history |
| `Xcode Cloud: Open in App Store Connect` | — | Open the Xcode Cloud dashboard in your browser |

## ⚙️ Configuration

Configure extension behavior via VS Code Settings (`Cmd/Ctrl+,` → search "Xcode Cloud"):

| Setting | Default | Description |
|---------|---------|-------------|
| `xcodecloud.pollIntervalSeconds` | `30` | How often (in seconds) to poll for build status updates. Active builds use 15s for faster feedback. |
| `xcodecloud.enableDetailedTimeline` | `true` | Parse XCResult bundles for detailed phase/task timelines (requires macOS + Xcode installed). |
| `xcodecloud.autoShowBuildLogs` | `true` | Automatically open the build log Output Channel when a build is triggered. |

## 🔒 Security

- **Encryption**: Credentials are stored using VS Code's **Secret Storage** (OS-level keychain on macOS/Linux/Windows).
- **Local Generation**: API Tokens (JWT) are signed locally using the `jose` library — **your private key never leaves your machine**.
- **No Telemetry**: This extension does not collect or send any telemetry or usage data.

Artifact downloads use URLs provided by Apple. Detailed timeline extraction uses local macOS tools and temporary storage.

## 📝 API Reference

This extension utilizes the [App Store Connect API v1](https://developer.apple.com/documentation/appstoreconnectapi) endpoints:

- `GET /v1/ciProducts` - Product discovery.
- `GET/POST/PATCH/DELETE /v1/ciWorkflows` - Full workflow CRUD.
- `POST /v1/ciBuildRuns` - Trigger or rebuild.
- `GET /v1/ciBuildRuns/{id}` - Track an individual run.
- `GET /v1/ciWorkflows/{id}/buildRuns` and `GET /v1/ciProducts/{id}/buildRuns` - Recent build history.
- `GET /v1/ciBuildRuns/{id}/builds?include=buildBetaDetail` - Linked uploads and TestFlight states.
- `GET /v1/ciBuildRuns/{id}/actions` - Action/step monitoring.
- `GET /v1/ciBuildActions/{id}/artifacts` & `/v1/ciArtifacts/{id}` - Log/artifact download.
- `GET /v1/ciBuildActions/{id}/testResults` - Individual test result analysis.
- `GET /v1/ciBuildActions/{id}/issues` - Xcode Cloud build issues reporting.
- `GET /v1/ciXcodeVersions` & `/v1/ciXcodeVersions/{id}/macOsVersions` - Available toolchain versions for the workflow editor.
- `GET /v1/ciProducts/{id}/primaryRepositories` - Repositories linked to a product.
- `GET /v1/scmRepositories/{id}/gitReferences` - Branch/tag discovery for triggering builds.
- `GET /v1/scmRepositories/{id}/pullRequests` & `/v1/scmPullRequests/{id}` - Open pull requests as build targets.
- `GET /v1/scmProviders` & `/v1/scmProviders/{id}/repositories` - Connected SCM providers (GitHub, Bitbucket, etc.) and their repositories.

Not implemented: linking/creating SCM providers or repositories (Xcode Cloud's connected-repository setup must be done in App Store Connect itself), and per-build-action retry/skip.

## 🤝 Contributing

Contributions are welcome! Please open an issue or submit a Pull Request on [GitHub](https://github.com/TJMusiitwa/vscode-xcode-cloud-control).

Before submitting, ensure:
- Code passes `npm run lint` and `npm run check-types`
- Tests pass: `npm test`
- Changes follow existing patterns in the codebase

## 📄 License

MIT License. See [LICENSE](LICENSE) for details.

## ⚖️ Trademark & Legal Notice

**"Xcode Cloud"**, **"Xcode"**, **"App Store Connect"**, **"Apple Developer"**, and all related Apple trademarks and service marks are the property of Apple Inc. This extension is **not affiliated with, endorsed by, or sponsored by Apple Inc.**

This extension is an independent third-party tool that integrates with Apple's publicly available App Store Connect API. All product names, trademarks, and service marks belong to their respective owners.

The use of these names in this extension is for descriptive and referential purposes only and does not imply any endorsement or affiliation with Apple Inc.

## 🙏 Acknowledgments

- Inspired by the [GitHub Actions](https://marketplace.visualstudio.com/items?itemName=GitHub.vscode-github-actions) extension.
- Built with [jose](https://github.com/panva/jose) for JWT signing, [undici](https://github.com/nodejs/undici) for HTTP requests, and [yauzl](https://github.com/thejoshwolfe/yauzl) for ZIP handling.
- Special thanks to the VS Code extension community for documentation and best practices.