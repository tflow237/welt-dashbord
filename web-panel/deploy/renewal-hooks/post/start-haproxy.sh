#!/bin/bash
set -e

state_file="/run/novaxpanel-haproxy-was-active"
if [[ -f "$state_file" ]]; then
  systemctl start haproxy
  rm -f "$state_file"
fi

if systemctl is-active --quiet nginx; then
  systemctl reload nginx
fi
