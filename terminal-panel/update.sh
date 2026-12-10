#!/bin/bash
set -e

if [[ $EUID -ne 0 ]]; then
   echo "Error: This script must be run as root."
   exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Mise à jour du panneau terminal TFLOW..."
cp "$SCRIPT_DIR/menu.sh" /usr/local/bin/menu
chmod +x /usr/local/bin/menu
/usr/local/bin/menu --refresh-limiter


echo "Menu TFLOW and SSH bandwidth monitor updated. Run 'menu' to open the panel."

