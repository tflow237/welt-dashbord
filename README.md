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
To use 8080 instead of port 80 for the public HAProxy HTTP edge (for example
when another service owns port 80), run:
```bash
curl -fsSL https://raw.githubusercontent.com/tflow237/welt-dashbord/main/bootstrap.sh | sudo bash -s -- --full --edge-http-port 8080
```
Port 8080 must be free and reachable for Certbot HTTP-01 validation if an
existing certificate is not used. Port 443 and the TFLOW internal ports must
also be available.
The full installer is interactive: it confirms existing HAProxy/Nginx
configuration changes, checks firewall and proxy ports, then asks for the web
panel domain and TLS settings. The Python WS proxy defaults to port 8081 to
avoid conflicting with the Edge Stack's local 8080 backend. It never silently
replaces an active Edge Stack on subsequent full updates.
