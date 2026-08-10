#!/usr/bin/env bash
set -euo pipefail

environment_file=/etc/watch-together-signaling.env
if [[ -s "$environment_file" ]]; then
  turn_secret=$(sed -n 's/^TURN_SECRET=//p' "$environment_file" | head -n 1)
else
  turn_secret=$(openssl rand -hex 32)
fi
test -n "$turn_secret"

printf 'TURN_SECRET=%s\n' "$turn_secret" > "$environment_file"
chmod 600 "$environment_file"

sed "s/TURN_SECRET_PLACEHOLDER/$turn_secret/" /tmp/turnserver.conf > /etc/turnserver.conf
chown root:turnserver /etc/turnserver.conf
chmod 640 /etc/turnserver.conf

install -m 644 /tmp/watch-together-signaling.service /etc/systemd/system/watch-together-signaling.service
systemctl daemon-reload
systemctl enable coturn
systemctl restart coturn
systemctl restart watch-together-signaling
