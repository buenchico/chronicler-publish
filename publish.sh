#!/usr/bin/env bash
# Publish the Chronicler vault to Netlify. Run from anywhere: ./publish.sh
set -euo pipefail
cd "$(dirname "$0")"
[ -d node_modules ] || { echo "Installing dependencies, first run only..."; npm install; }
npm run deploy
