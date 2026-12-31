# TFLOW — Web Panel (Admin / Reseller)

Two-tier web panel (single Admin + Resellers) for managing SSH and ZiVPN
accounts, alongside the existing terminal panel (`menu.sh`). **Both panels
share the same files** (`/etc/novaxtunnel/users.db`, `/etc/zivpn/config.json`,
`/etc/zivpn/passwords_meta.json`) — nothing is duplicated or broken.

## What it does

- **Admin (single account)**: creates/edits/deletes resellers, and sets for
  each one: max users, total data quota (or unlimited), allowed protocols
  (SSH WS/UDP/TLS/SlowDNS, ZiVPN), and an expiry date. Sees every reseller's
  live stats — online users vs. max allowed, quota consumed vs. quota
  authorized, and how many of that reseller's client accounts are locked or
  expired — and can do anything a reseller can do.
- **Reseller**: creates/edits/deletes SSH, ZiVPN, and authorized XUI/VLESS
  client accounts within the limits set by the admin. Sees their own online users vs. max allowed,
  quota consumed vs. quota authorized, and how many of their client accounts
  are currently locked or expired.
- **3x-ui tunnel management**: admins can inspect and manage XUI inbounds;
  resellers explicitly authorized for XUI can create, edit, suspend, delete,
  and share their own XUI clients. XUI usage and allocated quotas are included
  in the reseller totals; generated connection links and QR codes stay local.
- **Private client usage link**: admins and resellers can create, rotate, or
  revoke a unique read-only link to a client's name, metered usage (SSH), quota,
  and expiry. A newly generated link is shown once and included in the copied
  connection details. The link expires with the client account.
  The token is random, stored only as a SHA-256 hash in the panel database, and
  is sent in the URL fragment so normal HTTP requests and referrer headers do
  not include it. The public page can refresh while open and offers browser
  alerts for usage milestones, low quota, and imminent expiry when permitted.
- **Client list filters**: search accounts and filter all, active, online,
  expired, or blocked accounts with live counts.
- **Cascading lock**: when a reseller expires, all of their client accounts
  are automatically locked (SSH: `usermod -L` + killed sessions; ZiVPN:
  password removed from active config). Extending the expiry date
  re-activates everything automatically (checked every 2 minutes).
- **Deleting a client** keeps its allocated quota counted in the reseller's
  total consumed quota.

## 3x-ui integration

TFLOW can connect to a local 3x-ui API or an explicitly allowed remote API.
Prefer an
**admin-scoped API token** when your 3x-ui version supports it:

```dotenv
XUI_API_URL=http://127.0.0.1:2053/your-3x-ui-base-path
XUI_API_TOKEN=your-admin-scoped-token
```

For a remote 3x-ui server, require HTTPS and list the exact URL hostname in
`XUI_API_ALLOWED_HOSTS` (comma-separated, no scheme or port):

```dotenv
XUI_API_URL=https://xui.example.com:8443/your-3x-ui-base-path
XUI_API_ALLOWED_HOSTS=xui.example.com
XUI_API_USERNAME=your-3x-ui-admin-user
XUI_API_PASSWORD=your-3x-ui-admin-password
```

Remote HTTP is rejected. Keep the 3x-ui API behind HTTPS and restrict its
firewall to the TFLOW server's address where possible. Do not use wildcard
hosts. A loopback URL remains supported for deployments on the same VPS. An
admin-scoped API token can be used instead of the username and password where
the 3x-ui version supports it.
TFLOW reads online VLESS clients from 3x-ui's
`POST /panel/api/inbounds/onlines` endpoint and refreshes the displayed status
every five seconds. This count follows the online status reported by 3x-ui.

If the local 3x-ui listener uses HTTPS with a certificate for a DNS name,
keep the URL loopback-only and provide that certificate name separately:

```dotenv
XUI_API_URL=https://127.0.0.1:14764/your-3x-ui-base-path
XUI_API_TLS_SERVER_NAME=panel.example.com
```

For versions without API tokens, TFLOW can instead log in and retain a
server-side 3x-ui session:

```dotenv
XUI_API_URL=http://127.0.0.1:2053/your-3x-ui-base-path
XUI_API_USERNAME=your-admin-user
XUI_API_PASSWORD=your-admin-password
```

Use the listener and port/base path configured in 3x-ui. The URL path ends
before `/panel/api`. For HTTPS, `XUI_API_TLS_SERVER_NAME` can set the TLS SNI
and certificate verification name without disabling certificate validation.
With session authentication, use a dedicated admin account, keep credentials
in the root-only `.env`, and note that interactive two-factor authentication is
not supported. A token is preferred where available. Secrets are used only by
the TFLOW server and are never sent to the browser. Restart `novaxpanel` after
changing the settings.

For multiple 3x-ui servers, set `XUI_PANELS_JSON` instead of the single-panel
`XUI_API_*` values. Each panel entry needs a unique lowercase `id`, a display
`name`, its base `url`, and exact remote `allowedHosts`; provide either `token`
or `username` and `password`. One reseller is assigned to one panel, selected
from the admin reseller form. Keep the ID `default` for the legacy panel so
existing reseller and client records remain attached to it. The admin can
choose the panel for inbound management and client imports.

The admin **Tunnels 3x-ui** page also lets you configure multiple panels from
the browser. It validates each API connection before saving, encrypts the
credentials in the panel database, and reloads the XUI client immediately
without a service restart. Web-saved settings override only the matching
environment panel; adding a panel does not replace `default` or other saved
panels. Panel IDs are stable once configured so reseller and inbound
assignments remain attached to the correct panel.

Example (keep this JSON on one line in `.env` and replace all sample secrets):

```dotenv
XUI_PANELS_JSON=[{"id":"default","name":"Panel principal","url":"https://xui.example.com/base","allowedHosts":["xui.example.com"],"username":"admin","password":"change-me"},{"id":"panel2","name":"Panel secondaire","url":"https://xui2.example.com/base","allowedHosts":["xui2.example.com"],"token":"replace-with-token"}]
```

Admins use **Tunnels 3x-ui** to review traffic and inbounds and to create,
update, or remove inbound configurations. The JSON editor supports 3x-ui's
protocol-specific settings; client records are preserved during inbound edits,
and TFLOW blocks deleting an inbound that is still assigned to managed reseller
clients.

To authorize a reseller, enable **VLESS accounts (3x-ui)** in that reseller's protocol
permissions. VLESS accounts appear in the shared **Client accounts** list
alongside SSH and ZiVPN, including quota, usage, status filters, and account
actions. The **My VLESS accounts** page lists active VLESS inbounds and creates
accounts directly on the selected inbound. The reseller enters a client name;
TFLOW generates the VLESS UUID automatically. The admin-only
tunnel page remains for managing inbound configuration. Each client is assigned
to exactly one inbound, as required by 3x-ui v2.9.3's client API. Each account
is tied to one reseller in TFLOW; other resellers cannot access it. Quotas are
entered as whole GB in TFLOW and converted to the byte values expected by
3x-ui. For linked accounts, the quota configured in 3x-ui is the source of
truth and synchronizes to TFLOW by matching the account email (case-insensitive)
within that account's panel. Usage is the current sum of the XUI up/down
counters and is reflected in TFLOW on the existing two-minute XUI enforcement
cycle. Admins can compare and force synchronization from the reseller import
preview. Accounts must first be imported and linked to a TFLOW reseller. Since
XUI is authoritative, a reset of its traffic counters can also lower the usage
displayed and enforced in TFLOW. Admins can also enable or disable inbounds
without editing their protocol settings.
Clients created directly in 3x-ui can be assigned from **Tunnels 3x-ui** using
the admin's comment-group preview and explicit import confirmation. The comment
is used to group clients and as the default reseller name; admins can choose a
different TFLOW name to avoid collisions across panels. Imported client
identifiers, quotas, usage, expiry, and inbound assignments are preserved.

VLESS accounts also support private data-usage links from the **⋮** actions
menu. Create or renew a link, copy the same active link again later, or revoke
it. Link tokens are hashed for lookup and encrypted at rest so they can be
copied again; keep `USAGE_LINK_ENCRYPTION_KEY` stable across restarts and
backups. The same key encrypts XUI credentials saved from the admin interface;
do not change it without first re-entering those credentials.

## Mobile Xray/V2Ray profiles and Cloudflare Worker

The admin's **Mobile profile** page configures the app profile/template only.
It does not create VLESS client accounts or inbounds; resellers create accounts
from their own **My VLESS accounts** page and choose an active VLESS inbound.

The admin page **Mobile profile** stores independent, numbered profiles:
**SSH** and an **XRAYn/V2RAYn** pair for each configured XUI panel, in panel
order. Configure each pair separately with a complete client JSON configuration
or a `vless://__ID__@...` link. TFLOW converts supported VLESS links (including
WebSocket, TLS, and Reality settings) into Core JSON and replaces the user ID
with the linked account's UUID before sending it to the app. SSH credentials
are only added to SSH profiles. The Android app uses the bundled Xray Core
runtime for both Xray and V2Ray-compatible JSON.

Each XUI panel's pair is shared by all of its VLESS inbounds. During account
creation, the reseller chooses **XRAYn** or **V2RAYn** for that panel; the
choice is independent of the selected inbound. The app receives the configured
pair and can switch between its Xray and V2Ray profiles. The reseller must be
allowed to use each engine. In the app's **Profile** screen, users can also
switch to or configure a saved manual profile.
The account's **Links / QR** action also displays the configured profile for
its selected engine, with that account's 3x-ui UUID inserted. VLESS URI
templates remain VLESS links; JSON templates remain JSON. Resellers can copy
the configuration or scan its QR code.

The same admin page configures a separate **FREE DATA** profile, its validity
duration, and the installation IDs allowed to retrieve it. Copy an app's
installation ID from the app's profile screen. Only listed IDs can fetch the
profile through the dedicated encrypted Worker/VPS endpoint. To reauthorize an
installation after its key changes, remove its ID and save, then add it again.

The Cloudflare Worker is an HTTPS gateway, not the VPN server. It forwards the
encrypted profile envelope between the app and the VPS without reading the
configuration. Install/deploy it from `mobile-worker/README.md`; set the Worker
upstream to the HTTPS origin of this panel and use the same random shared
secret on the Worker and the VPS. Set the VPS mobile storage key, signing
private-key file, and RSA request-decryption private-key file, then restart
`novaxpanel`. Build SecondVPN with the Worker URL, signing **public** key, and
request-encryption **public** key. The app encrypts profile, FREE DATA, and
live-authentication requests to the VPS; the Cloudflare Worker forwards the ciphertext
without access to those values. Successful profile and live-quota responses
remain encrypted for the app installation and signed by the VPS. For SSH, link
the app installation ID to the SSH client. For Xray/V2Ray, link it to a
TFLOW-managed 3x-ui client when creating or
editing that client. TFLOW retrieves that account's UUID from the local 3x-ui
API, replaces the VLESS user IDs in the profile, and uses the XUI account's
status and quota. Save the matching profile in the admin page and tap
**Update profile** in the app.

The Core JSON is an admin-supplied template, not a built-in sample. It must
contain a VLESS user; the configured ID value is replaced at delivery with the
UUID of the XUI account linked to that app installation. The app installation
must be linked to an XUI account for Xray/V2Ray, or to an SSH account for SSH.

### Install alongside 3x-ui/HAProxy without taking their ports

Do not bind TFLOW to a port already used by 3x-ui, HAProxy, or another web
service. Check listeners first:

```bash
sudo ss -ltnup
sudo systemctl status x-ui haproxy nginx --no-pager
```

For a server where HAProxy already owns 80/443 and 3x-ui uses (for example)
2053, a safe layout is:

- Keep 3x-ui and HAProxy running on their existing ports.
- Run the TFLOW web panel directly with TLS on a free Cloudflare-supported
  HTTPS port such as **8443** (`TLS_MODE=node`); do not choose 2053 if 3x-ui
  already uses it.
- Obtain the certificate with Cloudflare DNS-01 so the installer does not need
  to stop HAProxy for an HTTP-01 challenge.
- Keep the panel's XUI API connection on loopback, e.g.
  `XUI_API_URL=http://127.0.0.1:2053/<configured-base-path>`.
- Configure the Worker upstream as
  `PANEL_API_ORIGIN=https://panel.example.com:8443`. In `TLS_MODE=node`, Node
  itself serves HTTPS on the chosen port; expose that TLS listener only and
  keep the XUI API connection loopback-only.

Example installer command (the installer will still ask for certificate
options and admin credentials):

```bash
sudo bash deploy/install.sh --domain panel.example.com --tls-mode node --port 8443
```

If 8443 is occupied, pick another free HTTPS port supported by Cloudflare
Workers and verify it is also open in the VPS firewall. Do not blindly use
80/443 or replace the existing reverse proxy. If you already have Nginx
listening, you can instead use `--tls-mode nginx --port <free-public-port>
--app-port <free-app-port>`; the Node HTTP app stays on the internal app port
while Nginx serves HTTPS. Retain existing sites and inspect the generated
Nginx configuration before reloading it.

The Worker synchronizes profile **configuration**, not engine executables.
Updating Xray Core itself requires rebuilding the Android AAR/APK and installing
the new app; deploying the Worker alone cannot update the bundled runtime.

## ⚠️ Known limitation: ZiVPN data quota

The ZiVPN binary (udp-zivpn) has no per-password traffic-counting API — all
users share the same UDP port. Its quota is therefore a **reserved
allocation** used for total-quota accounting, not a byte-accurate metered
cutoff. SSH accounts, by contrast, report real usage read from
`/etc/novaxtunnel/bandwidth/<user>.usage`.

The terminal panel's SSH monitor reads each SSH session's `/proc/<pid>/io`
counters. A tunneled data payload appears in both the read and write counters,
so usage is recorded once per interval using the larger counter delta rather
than summing both and inflating the displayed quota. Usage is now tracked for
unlimited SSH accounts too, so reseller totals remain informative.
The monitor samples every 10 seconds, writes counters atomically, and the web
dashboard refreshes quota values every 5 seconds while showing the timestamp of
the latest completed sample.
Usage already accumulated by older monitor versions is preserved: those totals
do not retain separate read/write history, so they cannot be corrected exactly
after the fact. New SSH usage is counted correctly after the terminal panel is
updated and its monitor restarted.

Historical per-client traffic charts are not available yet: the current
bandwidth files hold cumulative counters, not timestamped samples. Adding 48
hour / 30 day charts requires a bounded sampling and retention policy first.
The public usage link therefore shows the current usage and quota rather than
inventing historical values.

## Requirements

- A VPS already running `menu.sh` / ZiVPN.
- Node.js 18+.
- Must run as **root** (like `menu.sh`), since it calls `useradd`, `usermod`,
  `chage`, `chpasswd`, `userdel`.

## Automated install (recommended)

⚠️ HAProxy may listen on ports **80/443** for SSH/TLS/SlowDNS/ZiVPN, so
the web panel uses a **dedicated public port** (2045 by default). In Nginx
mode it adds a site to the existing Nginx service; it does not replace the
TFLOW Edge Stack configuration.

```bash
cd /opt
git clone https://github.com/tflow237/welt-dashbord.git welt-dashbord
cd welt-dashbord/web-panel
sudo bash deploy/install.sh
```

The installer asks interactively for: domain, TLS mode (Nginx reverse proxy
vs. Node serving HTTPS directly), port(s), admin username/password (leave
blank to auto-generate), and session secret. Everything is also available as
flags for scripted installs:

```bash
sudo bash deploy/install.sh \
  --domain panel.yourdomain.com --tls-mode nginx --port 2045 --app-port 3000 \
  --admin-user admin --admin-pass 'S3cur3Pass!' --secret "$(openssl rand -hex 32)"

# or with Node handling its own certificate (no Nginx):
sudo bash deploy/install.sh --domain panel.yourdomain.com --tls-mode node --port 2045
```

The script then: installs Node.js 20 / Certbot / Nginx as needed, writes
`.env`, runs `npm install`, creates and starts the `novaxpanel` systemd
service, obtains a TLS certificate (with automatic Cloudflare-proxy
detection: DNS-01, temporary proxy bypass, or self-signed, your choice),
installs Certbot renewal hooks, and installs the `novaxpanel` maintenance
command.

**Access**: `https://panel.yourdomain.com:2045`

### Nginx vs. Node direct

| | Nginx reverse proxy | Node direct |
|---|---|---|
| Multiple sites/apps on one server | ✅ | ❌ port is dedicated to the panel |
| Simplicity | One extra, standard layer | Single process to manage |
| Switch later | `novaxpanel tls-mode` | `novaxpanel tls-mode` |

## Maintenance — `novaxpanel` command

Run `novaxpanel` (as root) for an interactive menu, or use each action directly:

```bash
novaxpanel status        # domain, ports, TLS mode, service state
novaxpanel logs           # live logs (journalctl -u novaxpanel -f)
novaxpanel restart
novaxpanel update          # git pull + npm install + restart
novaxpanel domain          # change domain (handles Cloudflare automatically)
novaxpanel port            # change public and/or internal port
novaxpanel tls-mode        # switch between Nginx reverse proxy and Node direct
novaxpanel admin-user       # rename an admin account
novaxpanel admin-pass       # change an admin account's password
novaxpanel secret           # regenerate SESSION_SECRET (logs everyone out)
novaxpanel backup           # verified, consistent .env + panel DB snapshot
novaxpanel restore          # validate and restore; makes a safety backup first
novaxpanel uninstall        # clean uninstall (service, Nginx, cert, data)
```

`novaxpanel uninstall` never touches the terminal panel (`menu`) or your
SSH/ZiVPN accounts — only the web panel itself is removed, with confirmation
at each destructive step.

To install this XUI quota synchronization on an existing VPS, run
`novaxpanel update` as root. It updates the checkout, installs dependencies,
and restarts the service. No new environment variable or database migration is
required. After the update, open **Tunnels 3x-ui**, select the panel, and click
**Synchroniser maintenant**; linked XUI client quotas will also be reconciled
automatically every two minutes.

Backups contain TFLOW's `.env` and panel database (including reseller and XUI
ownership records). They do **not** contain the separate 3x-ui database or
system-level SSH/ZiVPN configuration; use the relevant service's own backup
procedure for those. SQLite is snapshotted online and integrity-checked, and
restore rejects unexpected archive paths before changing live files.

### Troubleshooting

```bash
systemctl status novaxpanel        # Node service state
journalctl -u novaxpanel -f        # live logs
systemctl status haproxy           # confirm HAProxy is still fine
nginx -t                           # validate Nginx config
```

## Manual install

```bash
cd /opt/nova-x-tunnel/web-panel
cp .env.example .env
nano .env   # set SESSION_SECRET and the initial admin password
npm install
node server.js
```
Then follow steps 4-7 of `deploy/install.sh` manually, or adapt the
`deploy/*.template` files to your setup.

## Project structure

```
TFLOW/web-panel/
  server.js              entry point
  config.js              paths shared with menu.sh
  db/database.js         SQLite schema (admins, resellers, clients)
  lib/system.js           real SSH provisioning (useradd/chpasswd/chage/usermod)
  lib/zivpn.js            ZiVPN provisioning (reads/writes the same files as menu.sh)
  lib/quota.js            business rules (quotas, limits, protocols, online/locked counts)
  lib/clients.js          shared admin/reseller client-management logic
  cron/enforcement.js     cascading lock logic (runs every 2 min)
  routes/                 auth.js, admin.js, reseller.js
  views/                  EJS pages (login, dashboards)
  public/css/style.css    panel styling
  deploy/install.sh          interactive installer (see above)
  deploy/lib-tls.sh          Cloudflare detection + certificate issuance
  deploy/novaxpanel-cli.sh   source of the maintenance command
  deploy/admin-tool.js       helper for changing admin credentials
  deploy/*.template          Nginx/systemd templates used by install.sh
  deploy/renewal-hooks/      Certbot hooks (stop/start HAProxy around renewal)
```

## Security

Already in place:
- Strong admin password auto-generated if none is provided.
- Random 32-byte `SESSION_SECRET`, regenerable via `novaxpanel secret`.
- Session cookies: `httpOnly`, `sameSite=lax`, `secure` (served behind Nginx/TLS).
- Security headers via `helmet`.
- Brute-force limiting on `/login` (10 attempts / 15 min / IP).
- Session regeneration on login (anti session-fixation).

Worth checking on your end:
- Serve over HTTPS only (default with the installer).
- Keep the panel behind your firewall — never expose the internal `PORT`
  (e.g. 3000) directly, only the public Nginx port.
- Run `novaxpanel backup` regularly (backs up `.env` + TFLOW SQLite db).
