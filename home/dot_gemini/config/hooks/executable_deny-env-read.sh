#!/usr/bin/env bash
# PreToolUse hook blocking direct read_file access to .env and .env.* files.
set -euo pipefail

input=$(cat)
path=$(printf '%s' "$input" | jq -r '.toolCall.args.Path // empty' 2>/dev/null || true)
base=$(basename -- "$path" 2>/dev/null || true)

case "$base" in
  .env | .env.*)
    printf '{"decision":"deny","reason":"Reading .env files is blocked by global policy."}\n'
    ;;
  *)
    printf '{"decision":"allow"}\n'
    ;;
esac
