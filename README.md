<!-- TFLOW Banner -->
<p align="center">
  <img src="https://img.shields.io/badge/version-2.0.0-blue.svg" alt="Version">
<a href="LICENSE">
  <img src="https://img.shields.io/badge/license-GPL--3.0-red.svg" alt="License: GPL-3.0">
</a>
  <img src="https://img.shields.io/badge/bash-5.0+-4EAA25.svg" alt="Bash">
  <img src="https://img.shields.io/badge/node.js-18.x+-339933.svg" alt="Node.js">
  <img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" alt="PRs Welcome">
  <img src="https://img.shields.io/badge/Powered%20by-TFLOW-ff69b4.svg" alt="Powered by TFLOW">
</p>

<h1 align="center">🚀 TFLOW</h1>

<p align="center">
  <strong>Enterprise-grade VPN tunnel management suite with dual-panel architecture</strong>
</p>

# 📋 Overview

TFLOW is a VPN management solution with a terminal panel for VPS administration and a web panel for multi-client and reseller management. Both panels share the same system files.
Supported Protocols

    SSH WebSocket/UDP/TLS

    SSH + V2ray SlowDNS

    ZiVPN

    TFLOW Edge Stack (HAProxy on 80/443 with internal Nginx)

    TFLOW Python SOCKS/WS Proxy (legacy-compatible; defaults to ports 8888/8081)
    
    3x-ui parallel installation 

🏗️ Main Architecture
```text

TFLOW/
├── terminal-panel/                 # Bash interactive SSH menu
│   ├── install.sh                  # Complete VPS installation
│   ├── menu.sh                     # Main panel interface (`menu` command)
│   └── ssh                         # SSH daemon configuration
│             
│
└── web-panel/                      # Node.js Admin/Reseller interface
    ├── deploy/
    │   └── install.sh              # Automated deployment with Certbot
    ├── server.js                   # Main application entry
    ├── routes/                     # API endpoints
    ├── views/                      # EJS templates
    ├── lib/                        # Core business logic
    ├── db/                         # Database schemas & migrations
    └── README.md                   # Web panel documentation
```
The product brand is TFLOW. Legacy system paths, service names, and maintenance
commands are intentionally retained for compatibility with existing VPS
installations; they are technical identifiers, not product branding.
**🚀 Quick Installation**
One-Command Install
```bash
curl -fsSL https://raw.githubusercontent.com/tflow237/welt-dashbord/main/bootstrap.sh | sudo bash
```

Full install (terminal panel, HAProxy Edge Stack, legacy-compatible Python
SOCKS/WS proxy, and web Admin/Reseller panel):
```bash
curl -fsSL https://raw.githubusercontent.com/tflow237/welt-dashbord/main/bootstrap.sh | sudo bash -s -- --full
```
The full installer is interactive: it confirms existing HAProxy/Nginx
configuration changes, checks firewall and proxy ports, then asks for the web
panel domain and TLS settings. The Python WS proxy defaults to port 8081 to
avoid conflicting with the Edge Stack's local 8080 backend. It never silently
replaces an active Edge Stack on subsequent full updates.

The bootstrap script intelligently detects installed components:

    First run: Clones repository to /opt/nova-x-tunnel and installs terminal panel (web panel optional)

    Subsequent runs: Performs git pull and updates installed panels only

The optional deSEC DNS feature asks for a token and a domain you control on
first use. Credentials are stored in `/etc/novaxtunnel/desec.conf` with
root-only permissions and are never embedded in the published scripts.

Component-Specific Updates
```bash
cd /opt/nova-x-tunnel
sudo bash terminal-panel/update.sh
# If the web panel is installed:
sudo novaxpanel update
```

🔧 Manual Installation
Terminal Panel
```bash

git clone https://github.com/tflow237/welt-dashbord.git welt-dashbord
cd welt-dashbord/terminal-panel
sudo bash install.sh
```
What's installed:

    menu command for SSH/ZiVPN/SlowDNS/HAProxy management

    Optimized SSH daemon configuration

    Service monitoring and auto-restart mechanisms

Web Panel
```bash
cd ../web-panel
sudo bash deploy/install.sh
```
**Installation features:**

    Interactive domain, port, and credentials setup

    Automatic Cloudflare proxy detection

    Adaptive TLS certificate issuance (Let's Encrypt)

    Non-interactive mode with CLI flags support

    ⚠️ Port Configuration: The web panel uses port 2045 by default; its Nginx site can coexist with the Edge Stack on ports 80/443.

Access URL: https://panel.yourdomain.com:port
Web Panel Management

After installation, the novaxpanel command provides comprehensive management capabilities:
```bash

novaxpanel status           # Show service status
novaxpanel logs             # View application logs
novaxpanel update           # Update to latest version
novaxpanel domain <domain>  # Change domain
novaxpanel port <port>      # Change web port
novaxpanel credentials      # Update admin credentials
novaxpanel backup           # Create system backup
novaxpanel restore <file>   # Restore from backup
novaxpanel uninstall        # Complete removal
```
🔄 Data Synchronization

The two panels maintain consistency through shared data files:
```text
Data Type	Shared File Location
SSH Accounts	/etc/novaxtunnel/users.db

SSH Bandwidth Usage	/etc/novaxtunnel/bandwidth/<user>.usage

ZiVPN Credentials & Quotas	/etc/zivpn/config.json
/etc/zivpn/passwords_meta.json
```
Key Benefit: Accounts created in either panel are immediately available in the other.
📦 Updating After Git Push
```bash

cd /opt/nova-x-tunnel
git pull

# Update terminal panel and regenerate/restart its monitor
sudo bash terminal-panel/update.sh

# Update web panel if installed
sudo novaxpanel update
```
**🛡️ Security Features**

    ✅ TLS encryption via Let's Encrypt

    ✅ Automatic certificate renewal

    ✅ Cloudflare proxy compatibility

    ✅ Secure session management

    ✅ Role-based access control (Admin/Reseller)

    ✅ Audit logging

    ✅ Rate limiting protection

**📊 Monitoring & Logging**

    Real-time service health checks

    User bandwidth tracking

    Connection monitoring

    System resource usage

    Comprehensive audit trails


# 🌍 Community & Support

<p align="center">

<a href="https://whatsapp.com/channel/0029Vb6yLAG9WtC0zbXeEo2t">
  <img src="https://img.shields.io/badge/💬%20Official%20WhatsApp%20Channel-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" />
</a>

<a href="https://whatsapp.com/channel/0029Vb8ZJnsAYlUHo1uA6W0y">
  <img src="https://img.shields.io/badge/📱%20WhatsApp%20Channel%202-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" />
</a>

<br>

<a href="https://t.me/TFLOW0">
  <img src="https://img.shields.io/badge/✈️%20Telegram%20%40TFLOW0-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" />
</a>
<br>
<a href="https://t.me/TFLOW0">https://t.me/TFLOW0 · @TFLOW0</a>

<a href="https://www.facebook.com/profile.php?id=61591828051151">
  <img src="https://img.shields.io/badge/📘%20Facebook-1877F2?style=for-the-badge&logo=facebook&logoColor=white" />
</a>

<br>

<a href="https://discord.gg/xGAGs69UHj">
  <img src="https://img.shields.io/badge/🎮%20Discord%20Server-5865F2?style=for-the-badge&logo=discord&logoColor=white" />
</a>

<a href="https://www.youtube.com/@LaboKingFreeSurf">
  <img src="https://img.shields.io/badge/🎥%20YouTube%20Channel-FF0000?style=for-the-badge&logo=youtube&logoColor=white" />
</a>

</p>


---

## 📧 Contact

**Project:** TFLOW

---

# ⭐ Support the Project

If you find this project useful, consider giving it a ⭐ on GitHub.
It helps the project grow and motivates future development.

<a href='https://ko-fi.com/X6N522CQQ2' target='_blank'><img height='36' style='border:0px;height:36px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

> 💡 **Looking for DevOps solutions? ?** Reach out to us now!

---

# 📄 License

This project is licensed under the **GPL-3.0 License** - see the [LICENSE](./LICENSE) file for details.

Copyright (c) 2026 **TFLOW**

---

<p align="center">

<i>Powered by TFLOW</i>

</p>
