#!/bin/sh
set -eu
mkdir -p "${DATA_DIR:-/data}"
chown node:node "${DATA_DIR:-/data}"
exec su -s /bin/sh node -c 'exec node /app/server/index.js'
