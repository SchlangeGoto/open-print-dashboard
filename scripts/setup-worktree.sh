#!/usr/bin/env bash
# T3 Code runs this from t3.json when a thread creates a fresh worktree.
# It copies local-only env files from the main checkout and installs dependencies
# so the agent can run checks without first chasing missing node_modules or .env.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
main_root="$(git -C "$root" worktree list --porcelain | sed -n '1s/^worktree //p')"

if [ -n "$main_root" ] && [ "$main_root" != "$root" ]; then
  for rel in .env .env.local frontend/.env.local frontend/.env; do
    if [ -f "$main_root/$rel" ] && [ ! -e "$root/$rel" ]; then
      mkdir -p "$root/$(dirname "$rel")"
      cp "$main_root/$rel" "$root/$rel"
      echo "setup-worktree: copied $rel from main checkout"
    fi
  done
fi

if [ -f "$root/frontend/package-lock.json" ] && [ ! -d "$root/frontend/node_modules" ]; then
  echo "setup-worktree: installing frontend dependencies (npm ci)"
  (cd "$root/frontend" && npm ci --no-audit --no-fund)
fi

if [ -f "$root/backend/pyproject.toml" ]; then
  echo "setup-worktree: syncing backend dependencies (uv sync)"
  (cd "$root/backend" && uv sync --frozen 2>/dev/null || uv sync)
fi

echo "setup-worktree: done"
