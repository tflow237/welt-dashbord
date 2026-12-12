# TFLOW mobile gateway

This Worker is an opaque gateway between the Android app and the TFLOW panel.
The profile response must be encrypted by the VPS for the app installation; the
Worker only forwards that envelope. The live endpoint forwards WebSocket frames
without inspecting or logging them.

## Required panel API

The VPS must expose these HTTPS endpoints before this Worker can serve clients:

- `POST /api/mobile/profile`
- `GET /api/mobile/live` (WebSocket upgrade)

Both endpoints must authenticate the Worker with the `Authorization: Bearer`
secret. Do not expose the shared secret to the Android app or commit it to Git.

## Local test and deployment

```sh
npm install
npm test
npx wrangler login
npx wrangler secret put PANEL_API_ORIGIN
npx wrangler secret put WORKER_SHARED_SECRET
npm run deploy
```

Set `PANEL_API_ORIGIN` to the HTTPS origin of the VPS panel. Generate a long
random `WORKER_SHARED_SECRET` once and configure the same value in the VPS
service environment. The Worker refuses HTTP origins and does not provide
fallback upstreams.

The deployment creates a `workers.dev` endpoint unless a custom Worker route is
configured in Cloudflare. Configure the Android app with that public Worker
URL only after the VPS API and its signing/encryption keys have been set up.

## VPS and Android keys

Generate these values on the VPS and keep the private signing key in a root-only file:

```sh
install -d -m 700 /root/tflow-mobile-keys
openssl rand -hex 32
openssl rand -base64 32
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out /root/tflow-mobile-keys/signing-private.pem
chmod 600 /root/tflow-mobile-keys/signing-private.pem
openssl pkey -in /root/tflow-mobile-keys/signing-private.pem -pubout -outform DER | base64 -w0
```

Use the first random value as both VPS `MOBILE_WORKER_SECRET` and Worker
`WORKER_SHARED_SECRET`. Use the second as VPS `MOBILE_PROFILE_STORAGE_KEY`.
Set VPS `MOBILE_RESPONSE_SIGNING_PRIVATE_KEY_FILE` to
`/root/tflow-mobile-keys/signing-private.pem`. Do not put the multiline PEM in
`MOBILE_RESPONSE_SIGNING_PRIVATE_KEY` when using systemd's `EnvironmentFile`;
its parser can alter escaped newlines. The final command prints the public key
for the Android build; never place the private key in the app or Git.

After deploying the Worker, build the Android app from PowerShell with the
Worker's HTTPS origin and the printed public key:

```powershell
$env:TFLOW_MOBILE_WORKER_URL = 'https://<worker-name>.<account>.workers.dev'
$env:TFLOW_MOBILE_SIGNING_PUBLIC_KEY = '<base64-encoded-public-key>'
.\gradlew.bat :app:assembleDebug
```

Restart the VPS panel after setting its three mobile environment variables,
then save the default profile in the admin panel and link the app's installation
ID to the SSH client account. Do not use `127.0.0.1` as `ServerSSH` unless the
SSH service is intentionally running on the phone itself.
