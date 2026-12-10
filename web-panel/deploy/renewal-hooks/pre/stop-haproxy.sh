#!/bin/bash
set -e

state_file="/run/novaxpanel-haproxy-was-active"
if systemctl is-active --quiet haproxy; then
  systemctl stop haproxy
  printf '%s\n' "$$" > "$state_file"
fi
