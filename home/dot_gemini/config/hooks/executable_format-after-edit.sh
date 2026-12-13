#!/usr/bin/env bash
# PostToolUse adapter forwarding Antigravity file edits to the shared Claude formatter.
set -euo pipefail

input=$(cat)
file=$(printf '%s' "$input" | jq -r '
  select((.error // "") == "")
  | (.toolCall.args.Path // empty) as $p
  | if $p == "" then empty
    elif ($p | startswith("/")) then $p
    elif (.cwd // "") != "" then "\(.cwd)/\($p)"
    else $p
    end
' 2>/dev/null || true)

if [ -n "$file" ] && [ -f "$HOME/.claude/hooks/format-after-edit.sh" ]; then
  jq -n --arg file "$file" '{tool_input: {file_path: $file}}' |
    /bin/bash "$HOME/.claude/hooks/format-after-edit.sh" >/dev/null 2>&1 || true
fi

printf '{}\n'
