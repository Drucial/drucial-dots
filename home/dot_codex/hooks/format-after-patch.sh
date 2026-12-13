#!/bin/bash

while IFS= read -r -d '' file; do
  case "$file" in
    /*) ;;
    *) file="$PWD/$file" ;;
  esac
  jq -n --arg file "$file" '{tool_input: {file_path: $file}}' |
    /bin/bash "$HOME/.claude/hooks/format-after-edit.sh"
done < <(jq -j '
  select(.tool_name == "apply_patch")
  | select((.tool_response | strings) | test("^Exit code: 0(\\r?\\n|$)") and contains("Success. Updated the following files:"))
  | .tool_input.command
  | match("(?:\\A|\\n)\\*\\*\\* (?:Add|Update) File: ([^\\r\\n]+)(?:\\r?\\n\\*\\*\\* Move to: ([^\\r\\n]+))?"; "g")
  | (.captures[1].string // .captures[0].string) + "\u0000"
')
