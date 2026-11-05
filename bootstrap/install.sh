#!/usr/bin/env sh
# Bootstrap the pinned stack on Linux/macOS.
#   ./bootstrap/install.sh [--dry-run] [--setup-gentle-ai] [--components opencode,engram,...]
# Only checks prerequisites here; all logic lives in tools/agd (one implementation for every OS).
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

fail() { printf 'agd bootstrap: %s\n' "$1" >&2; exit 1; }

command -v git >/dev/null 2>&1 || fail "git is required (https://git-scm.com/downloads)"
command -v node >/dev/null 2>&1 || fail "Node.js >= 22 is required. Install it with your version manager, e.g.:
  curl -fsSL https://fnm.vercel.app/install | sh && fnm install 22
  or: brew install node@22"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 22 ] || fail "Node.js >= 22 is required (found $(node --version))"
command -v npm >/dev/null 2>&1 || fail "npm is required (ships with Node.js)"

exec node "$DIR/tools/agd/agd.mjs" install "$@"
