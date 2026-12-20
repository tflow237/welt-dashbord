# TFLOW mobile gateway

This Worker is an opaque gateway between the Android app and the TFLOW panel.
The app encrypts profile, FREE DATA, and live-authentication requests to an RSA public key
embedded in the app; only the VPS holds the matching private key. The profile
response is separately encrypted by the VPS for the app installation and
signed by the VPS. The Worker only validates the outer envelope shape and
forwards ciphertext; it cannot read or modify the request or profile contents.
Live quota frames are also encrypted and signed by the VPS.

The encrypted profile may contain `Engine: "xray"` or `Engine: "v2ray"` and a
`CoreConfig` JSON string. The Worker does not parse or change engine settings;
the VPS encrypts the complete profile for the linked app installation, then the
app validates it and starts its bundled Xray Core runtime. SSH profiles remain
supported. A Worker deployment updates configuration delivery only; updating the
Xray runtime itself requires building and installing a new Android APK.

## Required panel API

The VPS must expose these HTTPS endpoints before this Worker can serve clients:

- `POST /api/mobile/profile`
- `POST /api/mobile/free-data`
- `GET /api/mobile/live` (WebSocket upgrade)

All endpoints must authenticate the Worker with the `Authorization: Bearer`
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

Set `PANEL_API_ORIGIN` to the HTTPS origin of the VPS panel. For the TFLOW
installation on port 2045, use `https://welt.tflow237.site:2045` (no trailing
path). Generate a long
random `WORKER_SHARED_SECRET` once and configure the same value in the VPS
service environment. The Worker refuses HTTP origins and does not provide
fallback upstreams.

From the Worker project directory, set the panel origin with:

```sh
npx wrangler secret put PANEL_API_ORIGIN
```

When Wrangler prompts for the value, enter `https://welt.tflow237.site:2045`.
Do not set this as `TFLOW_MOBILE_WORKER_URL`; that Android setting must be the
public HTTPS URL of the deployed Worker.

The deployment creates a `workers.dev` endpoint unless a custom Worker route is
configured in Cloudflare. Configure the Android app with that public Worker
URL only after the VPS API and its signing/encryption keys have been set up.
The panel origin is not the Android Worker URL: the app connects to the Worker,
and the Worker forwards requests to `PANEL_API_ORIGIN`.

## VPS and Android keys

Generate these values on the VPS and keep both private keys in root-only files:

```sh
install -d -m 700 /root/tflow-mobile-keys
openssl rand -hex 32
openssl rand -base64 32
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out /root/tflow-mobile-keys/signing-private.pem
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out /root/tflow-mobile-keys/request-decryption-private.pem
chmod 600 /root/tflow-mobile-keys/signing-private.pem
chmod 600 /root/tflow-mobile-keys/request-decryption-private.pem
openssl pkey -in /root/tflow-mobile-keys/signing-private.pem -pubout -outform DER | base64 -w0
openssl pkey -in /root/tflow-mobile-keys/request-decryption-private.pem -pubout -outform DER | base64 -w0
```

Use the first random value as both VPS `MOBILE_WORKER_SECRET` and Worker
`WORKER_SHARED_SECRET`. Use the second as VPS `MOBILE_PROFILE_STORAGE_KEY`.
Set VPS `MOBILE_RESPONSE_SIGNING_PRIVATE_KEY_FILE` to
`/root/tflow-mobile-keys/signing-private.pem`. Do not put the multiline PEM in
`MOBILE_RESPONSE_SIGNING_PRIVATE_KEY` when using systemd's `EnvironmentFile`;
its parser can alter escaped newlines. The signing-key command prints the
public key for the Android build; never place the private key in the app or Git.
Set VPS `MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY_FILE` to
`/root/tflow-mobile-keys/request-decryption-private.pem`. The final command
prints its public key for the Android build; the private key must never be
uploaded to Cloudflare, added to the app, or committed to Git.

After deploying the Worker, build the Android app from PowerShell with the
Worker's HTTPS origin and the printed public key:

```powershell
$env:TFLOW_MOBILE_WORKER_URL = 'https://<worker-name>.<account>.workers.dev'
$env:TFLOW_MOBILE_SIGNING_PUBLIC_KEY = '<base64-encoded-public-key>'
$env:TFLOW_MOBILE_REQUEST_ENCRYPTION_PUBLIC_KEY = '<base64-encoded-request-public-key>'
.\gradlew.bat :app:assembleDebug
```

Requests to `/v1/profile`, `/v1/free-data`, and `/v1/live` must use the
encrypted request envelope. Plaintext profile requests are rejected by the
Worker. Rebuild and
distribute the app with the request public key before enforcing this Worker/VPS
update for existing users. Rotating the request key also requires rebuilding
the app with its replacement public key.

For a VPS where 3x-ui already owns port 2053 and HAProxy owns 80/443, a common
layout is to run the panel directly with TLS on a free port such as 8443, use a
Cloudflare DNS-01 certificate challenge, and set
`PANEL_API_ORIGIN=https://panel.example.com:8443`. Keep the 3x-ui API upstream on
`http://127.0.0.1:2053/<base-path>` and expose only the selected HTTPS listener.
See the web-panel README for the full port coexistence procedure.

Restart the VPS panel after setting its mobile environment variables, including
the request-decryption key file.
In **Admin → Mobile profile**, configure SSH, XRAY, and V2RAY1–3 independently.
The app can select the slot that matches its linked account's engine. For
Xray/V2Ray, paste a complete client JSON configuration or a
`vless://` template containing at least one VLESS user; the configured VLESS
IDs are replaced on the VPS with the UUID of the TFLOW-managed 3x-ui client
linked to that app installation. The Android app also accepts `vless://` links
directly in its manual Xray/V2Ray configuration editor. Reality `pbk` values are
part of each VLESS link/configuration; the Worker does not need them.
The app receives that XUI client's status and quota. For SSH profiles, link the
installation ID to an SSH client instead. No SSH server or credentials are
needed for Xray/V2Ray profiles. FREE DATA uses its own profile, validity
duration, and allowlist of app installation IDs on that admin page; its
encrypted `/v1/free-data` request is relayed to `/api/mobile/free-data`. Removing
an ID from the allowlist clears its device-key binding so it can be re-added to
authorize a rotated app key. Legacy profiles default to SSH. Do not use
`127.0.0.1` as `ServerSSH` unless the SSH service is intentionally running on
the phone itself.
