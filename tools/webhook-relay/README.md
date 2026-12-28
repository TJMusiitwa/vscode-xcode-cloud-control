# Optional Xcode Cloud webhook relay

The relay turns Xcode Cloud webhooks into refresh hints. The extension uses its App Store Connect API credentials to fetch authoritative state. The relay never forwards or stores the webhook body. Apple sends these notifications when a build is created, started or completed. See [Apple's setup instructions](https://developer.apple.com/documentation/xcode/configuring-webhooks-in-xcode-cloud).

Run Node.js 20 or later on a server reachable through HTTPS. Generate two independent secrets with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Set `XCODE_CLOUD_HOOK_SECRET` and `XCODE_CLOUD_EVENT_TOKEN` to those values and start `node tools/webhook-relay/relay.cjs`. The relay listens on `127.0.0.1:8787` by default. Set `HOST` and `PORT` to adjust the bind address.

Place a TLS reverse proxy in front of the relay. Disable buffering and response compression for `/events`, allow long-lived connections and set an idle timeout longer than 15 seconds. Restrict proxy access logs so the secret webhook URL and authorization headers are never recorded. Do not place the relay directly on a public HTTP listener.

Configure the Xcode Cloud webhook URL as `https://your-host/hook/<XCODE_CLOUD_HOOK_SECRET>`. The webhook path is a bearer secret, so keep it private and rotate it if exposed. Apple's Xcode Cloud webhook configuration does not provide the App Store Connect API webhook signing setup. Treat a received event as an untrusted refresh hint.

Run **Xcode Cloud: Configure Webhook Relay** in VS Code and enter `https://your-host/events` followed by `XCODE_CLOUD_EVENT_TOKEN`'s value. SSE uses `Authorization: Bearer <XCODE_CLOUD_EVENT_TOKEN>`. The token and webhook secret must be different. The relay sends `event: refresh` and `data: refresh`, plus heartbeat comments every 15 seconds. Polling continues as a fallback. Reconnects do not replay missed events.

Run the relay tests with `node --test tools/webhook-relay/relay.test.cjs`.
