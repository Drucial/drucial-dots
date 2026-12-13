#!/usr/bin/env bash
# Sets the Antigravity CLI terminal title to the conversation title, falling back to the workspace name.
set -euo pipefail

input=$(cat)
title=$(printf '%s' "$input" | jq -r '.conversation_title // empty' 2>/dev/null || true)
if [ -n "$title" ]; then
  printf '%s\n' "$title"
  exit 0
fi

dir=$(printf '%s' "$input" | jq -r '.workspace.current_dir // .cwd // empty' 2>/dev/null || true)
if [ -n "$dir" ]; then
  basename -- "$dir"
else
  printf 'Antigravity\n'
fi
