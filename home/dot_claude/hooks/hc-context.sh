#!/bin/bash
# SessionStart hook: when Claude runs in a live herdr-core terminal, give it its hc address,
# say whether the Herdr app shows it, and set how to run long processes there.

[ -n "$HC_TERMINAL_ID" ] || exit 0
command -v hc >/dev/null 2>&1 || exit 0
info=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null) || exit 0

# Terminals the Herdr app shows carry its space and tab labels.
shown=""
if command -v jq >/dev/null 2>&1 && [ -n "$(jq -r '.labels["herdr.space"] // empty' <<<"$info" 2>/dev/null)" ]; then
  shown=" The Herdr app shows it as a pane, and terminals you start with \`hc run\` appear under you in its sidebar, where the user can peek at them."
fi

cat <<EOF
This session runs in a herdr-core terminal. Your hc address is \`$HC_TERMINAL_ID\` (\`\$HC_TERMINAL_ID\`); helpers report back with \`hc send $HC_TERMINAL_ID ...\`.$shown

Before your first \`hc\` command this session, load the /hc skill; it has you read \`hc --skill\`, the manual for this version. Delegate work to helper agents in hc terminals, not built-in subagents, so the user can watch and steer them. For the Herdr window itself, read \`herdr-app --skill\`.
EOF
