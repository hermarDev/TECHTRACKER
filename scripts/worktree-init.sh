#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 || $# > 3 )); then
  echo "Usage: $0 <branch> <worktree-path> [base-ref]" >&2
  exit 2
fi

branch=$1
worktree=$2
main_worktree=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
if (( $# == 3 )); then
  git worktree add -b "$branch" -- "$worktree" "$3"
else
  git worktree add -- "$worktree" "$branch"
fi

ln -s -- "$main_worktree/node_modules" "$worktree/node_modules"
printf 'export CARGO_TARGET_DIR=%q\n' "${HOME}/.cache/techtracker-audit-target"
