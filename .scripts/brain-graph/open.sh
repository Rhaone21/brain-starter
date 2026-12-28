#!/bin/sh
# Rebuild the graph page if any note changed, then open it in the browser.
# Usage: ./.scripts/brain-graph/open.sh
set -e
cd "$(dirname "$0")/../.."
node .scripts/brain-graph/build.mjs --if-stale --open
