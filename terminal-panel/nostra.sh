#!/bin/bash
set -e

if [[ $EUID -ne 0 ]]; then
  echo "Error: This script must be run as root." >&2
  exit 1
fi

motd_script=$(mktemp)
trap 'rm -f "$motd_script"' EXIT

cat > "$motd_script" <<'EOF'
#!/bin/sh
CYAN='\033[1;36m'
BLUE='\033[38;5;39m'
RESET='\033[0m'

printf "${CYAN}╔══════════════════════════════════════════════════════╗${RESET}\n"
printf "${CYAN}║                        TFLOW                         ║${RESET}\n"
printf "${CYAN}╚══════════════════════════════════════════════════════╝${RESET}\n"
printf "${BLUE}Telegram: @TFLOW0  |  https://t.me/TFLOW0${RESET}\n"
printf "Type 'menu' to manage SSH and tunnel accounts.\n"
EOF

install -m 755 "$motd_script" /etc/update-motd.d/99-tflow-banner
rm -f /etc/update-motd.d/99-nostra-banner

echo "TFLOW login banner installed. Existing MOTD scripts and /etc/issue were left unchanged."
