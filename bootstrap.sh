#!/bin/bash
# TFLOW - bootstrap script
#
# Installation (première fois) OU mise à jour (fois suivantes) — même commande :
#
#   curl -fsSL https://raw.githubusercontent.com/tflow237/welt-dashbord/main/bootstrap.sh | sudo bash
#   curl -fsSL https://raw.githubusercontent.com/tflow237/welt-dashbord/main/bootstrap.sh | sudo bash -s -- --full
#
set -e

REPO_URL="https://github.com/tflow237/welt-dashbord.git"
INSTALL_DIR="/opt/nova-x-tunnel"
FULL_INSTALL=false
EDGE_HTTP_PORT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --full|--full-install) FULL_INSTALL=true; shift ;;
    --edge-http-port)
      EDGE_HTTP_PORT="$2"
      shift 2
      ;;
    --edge-http-port=*)
      EDGE_HTTP_PORT="${1#*=}"
      shift
      ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ -n "$EDGE_HTTP_PORT" ]]; then
  if [[ ! "$EDGE_HTTP_PORT" =~ ^[0-9]+$ ]] || (( EDGE_HTTP_PORT < 1 || EDGE_HTTP_PORT > 65535 )) || [[ "$EDGE_HTTP_PORT" == "80" ]]; then
    echo "Error: --edge-http-port must be a port number other than 80." >&2
    exit 2
  fi
  export EDGE_PUBLIC_HTTP_PORT="$EDGE_HTTP_PORT"
fi

if [[ $EUID -ne 0 ]]; then
  echo "Error: This script must be run as root (sudo)."
  exit 1
fi
if [[ "$FULL_INSTALL" == true && ! -r /dev/tty ]]; then
  echo "Error: --full requires an interactive terminal for domain, TLS, firewall and port setup." >&2
  exit 1
fi

echo "=================================================="
echo " TFLOW - bootstrap"
echo "=================================================="

# ---------- 1. Clone (première fois) ou pull (mise à jour) ----------
if ! command -v git >/dev/null 2>&1; then
  echo "📦 Installation de git..."
  apt-get update -y
  apt-get install -y git
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "🔄 Repository already present in $INSTALL_DIR — updating (git pull)..."
  git -C "$INSTALL_DIR" pull
  MODE="update"
else
  echo "📥 Cloning repository into $INSTALL_DIR..."
  git clone "$REPO_URL" "$INSTALL_DIR"
  MODE="install"
fi

cd "$INSTALL_DIR"

# ---------- 2. Panel terminal ----------
if [ -x /usr/local/bin/menu ]; then
  echo "🔄 Terminal panel already installed → minor update (menu.sh only)."
  bash terminal-panel/update.sh
else
  echo "📥 Terminal panel missing → complete installation."
  bash terminal-panel/install.sh
fi

# ---------- 3. Optional network components ----------
if [[ "$FULL_INSTALL" == true ]]; then
  if systemctl is-active --quiet haproxy && systemctl is-active --quiet nginx; then
    echo "✅ TFLOW Edge Stack is already active; leaving its configuration unchanged."
  else
    if [[ -n "$EDGE_HTTP_PORT" ]]; then
      echo "🔒 Configuring the TFLOW Edge Stack (HAProxy ${EDGE_HTTP_PORT}/443 + internal Nginx)..."
    else
      echo "🔒 Configuring the TFLOW Edge Stack (HAProxy 80/443 + internal Nginx)..."
    fi
    bash terminal-panel/menu.sh --exec-interactive install_ssl_tunnel
    systemctl is-active --quiet haproxy
    systemctl is-active --quiet nginx
  fi

  if systemctl is-active --quiet pyproxy-socks.service &&
     systemctl is-active --quiet pyproxy-ws.service; then
    echo "✅ TFLOW Python SOCKS/WS proxy is already active; leaving it unchanged."
  else
    echo "🐍 Installing the TFLOW Python SOCKS/WS compatibility proxy..."
    bash terminal-panel/menu.sh --exec-interactive install_pyproxy
    systemctl is-active --quiet pyproxy-socks.service
    systemctl is-active --quiet pyproxy-ws.service
  fi
fi

# ---------- 4. Web panel ----------
if [[ "$FULL_INSTALL" == true ]]; then
  DO_WEB="y"
elif [ -r /dev/tty ]; then
  read -r -p "👉 Install/update the web panel too? (y/n): " DO_WEB < /dev/tty
else
  echo "⚠️  No interactive terminal detected (non-interactive execution) — web panel skipped."
  echo "    Rerun with 'bash web-panel/deploy/install.sh --domain <your-domain>' to install it."
  DO_WEB="n"
fi

if [[ "$DO_WEB" =~ ^[oOyY] ]]; then
  if systemctl list-unit-files 2>/dev/null | grep -q "^novaxpanel.service"; then
    echo "🔄 Web panel already installed → update (code + restart)."
    bash web-panel/update.sh
  else
    if [[ "$FULL_INSTALL" == true ]]; then
      bash web-panel/deploy/install.sh
    else
      if [ -r /dev/tty ]; then
        read -r -p "👉 Domain name for the web panel (e.g., panel.yourdomain.com), or leave empty for auto-detection: " DOMAIN < /dev/tty
      else
        DOMAIN=""
      fi
      bash web-panel/deploy/install.sh --domain "$DOMAIN"
    fi
  fi
fi

bash terminal-panel/nostra.sh

echo "=================================================="
echo " ✅ Completed (mode: $MODE)."
if [[ "$FULL_INSTALL" == true ]]; then
  echo "    Full install : terminal + Edge Stack + Python legacy proxy + web panel"
fi
echo "    Terminal panel : type 'menu'"
if [ -x /usr/local/bin/novaxpanel ]; then
  echo "    Web panel (maintenance) : type 'novaxpanel'"
fi
echo "    Local repository    : $INSTALL_DIR"
echo "=================================================="