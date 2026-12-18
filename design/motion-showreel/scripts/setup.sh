#!/bin/sh
# Keep third-party packages outside the published Skill and the user's project.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)" || { echo 'Node.js 20+ required'; exit 1; }
DEPS=$(cd "$HERE" && node --input-type=module -e "import { DEPS_DIR } from './lib/browser.mjs'; console.log(DEPS_DIR.split('\\\\').join('/'))")
mkdir -p "$DEPS"
if [ ! -f "$DEPS/node_modules/playwright/cli.js" ] || [ ! -f "$DEPS/node_modules/tone/build/Tone.js" ]; then
  cp "$HERE/package.json" "$HERE/package-lock.json" "$DEPS/"
  (cd "$DEPS" && npm ci --ignore-scripts --prefer-offline --no-audit --no-fund)
fi
if [ -z "${CHROME_PATH:-}" ]; then
  node "$DEPS/node_modules/playwright/cli.js" install chromium || echo 'Chromium download failed. Trying installed Chrome or Edge.'
fi
node "$HERE/check-env.mjs" "$@"
