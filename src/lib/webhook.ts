import * as vscode from 'vscode';
import * as https from 'node:https';
import * as http from 'node:http';
import { logger } from './logger';

const key = 'xcodecloud.webhookRelay';
interface Relay { endpoint: string; token: string }

export function validEndpoint(value: string): boolean {
    try {
        const url = new URL(value);
        const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
        return (url.protocol === 'https:' || (url.protocol === 'http:' && local))
            && !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith('/events');
    } catch { return false; }
}

// Treat events solely as hints. No build IDs, URLs or commands come from the stream.
export class RefreshStream {
    private pending = '';
    constructor(private refresh: () => void) {}
    push(chunk: string): void {
        this.pending += chunk;
        let separator;
        while ((separator = /\r?\n\r?\n/.exec(this.pending))) {
            if (separator.index > 4096) { throw new Error('Oversized relay event'); }
            const lines = this.pending.slice(0, separator.index).split(/\r?\n/);
            this.pending = this.pending.slice(separator.index + separator[0].length);
            if (lines.includes('event: refresh') && lines.some(line => line.startsWith('data:'))) {
                this.refresh();
            }
        }
        if (this.pending.length > 4096) { throw new Error('Oversized relay event'); }
    }
}

export class WebhookMonitor implements vscode.Disposable {
    private connection?: http.ClientRequest;
    private retry?: NodeJS.Timeout;
    private delay = 2000;
    private generation = 0;
    private active = false;
    private state = 'Disabled';

    constructor(private secrets: vscode.SecretStorage, private refresh: () => void) {}

    async configure(): Promise<void> {
        const endpoint = await vscode.window.showInputBox({
            prompt: 'Enter the HTTPS event stream URL from your Xcode Cloud relay',
            placeHolder: 'https://relay.example.com/events',
            validateInput: value => validEndpoint(value.trim()) ? undefined : 'Use HTTPS ending in /events. HTTP is allowed only on loopback.'
        });
        if (!endpoint) { return; }
        const token = await vscode.window.showInputBox({
            password: true, ignoreFocusOut: true, prompt: 'Enter the relay subscriber token',
            validateInput: value => /^[!-~]+$/.test(value) ? undefined : 'Enter the token without spaces.'
        });
        if (!token) { return; }
        await this.secrets.store(key, JSON.stringify({ endpoint: endpoint.trim(), token }));
        if (this.active) { await this.start(); }
        void vscode.window.showInformationMessage(this.active ? 'Webhook relay saved. Check Webhook Status for connectivity.' : 'Relay saved. Configure App Store Connect credentials to start monitoring.');
    }

    async disable(): Promise<void> {
        this.disconnect();
        await this.secrets.delete(key);
        void vscode.window.showInformationMessage('Webhook relay disabled. Regular build polling continues.');
    }

    status(): void {
        void vscode.window.showInformationMessage(`Xcode Cloud webhook relay — ${this.state}`);
    }

    async start(): Promise<void> {
        this.active = true;
        this.disconnect();
        const generation = this.generation;
        try {
            const saved = await this.secrets.get(key);
            if (!saved || generation !== this.generation) { return; }
            const relay: Relay = JSON.parse(saved);
            if (!validEndpoint(relay.endpoint) || !/^[!-~]+$/.test(relay.token)) { throw new Error(); }
            this.connect(relay, generation);
        } catch {
            this.state = 'Configuration unavailable';
            logger.warn('Could not load webhook configuration. Polling continues.');
        }
    }

    private connect(relay: Relay, generation: number): void {
        if (generation !== this.generation) { return; }
        this.state = 'Connecting';
        const stream = new RefreshStream(this.refresh);
        const transport = new URL(relay.endpoint).protocol === 'http:' ? http : https;
        const connection = transport.get(relay.endpoint, {
            headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + relay.token },
        }, response => {
            if (generation !== this.generation) { response.destroy(); return; }
            if (response.statusCode !== 200 || response.headers['content-type']?.split(';')[0] !== 'text/event-stream') {
                response.destroy();
                return;
            }
            this.state = 'Connected';
            response.setEncoding('utf8');
            response.on('error', () => connection.destroy());
            response.on('data', chunk => {
                if (generation !== this.generation) { return; }
                this.delay = 2000;
                try { stream.push(chunk); } catch { connection.destroy(); }
            });
        });
        this.connection = connection;
        connection.setTimeout(65000, () => connection.destroy());
        connection.on('error', () => connection.destroy());
        connection.once('close', () => {
            if (generation !== this.generation) { return; }
            this.state = 'Disconnected, retrying automatically';
            this.retry = setTimeout(() => this.connect(relay, generation), this.delay);
            this.delay = Math.min(60000, this.delay * 2);
        });
    }

    private disconnect(): void {
        this.generation++;
        clearTimeout(this.retry);
        this.connection?.destroy();
        this.state = 'Disabled';
    }

    dispose(): void {
        this.active = false;
        this.disconnect();
    }
}
