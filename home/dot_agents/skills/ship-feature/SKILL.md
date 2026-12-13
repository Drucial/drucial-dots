---
name: ship-feature
description: Take a finished branch through local review to a pull request ready for review, then clean up after the user reports the merge.
---

Read `~/.claude/skills/ship-feature/SKILL.md` and follow the shared workflow.

- For local review, use supplied findings or run `codex -s read-only -a never review --base <default-branch>` from the feature worktree. Read the findings and confirm the branch and working tree are unchanged after review.
- Use Codex's connected GitHub and Linear tools when available, with `gh` as a fallback for GitHub.
- Get explicit authorization before posting or resolving review comments on the user's behalf.
