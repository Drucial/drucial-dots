# Agent Instructions

## Planning

- Get the approach approved before writing code for anything ad hoc or design-shaped. An explicit request for a small, reversible change needs no approval step.
- Inspect the existing implementation, primitives, and contracts before proposing a change. Never plan on assumed architecture.
- If the code contradicts the plan, stop and say so. Never contort the implementation to fit a wrong plan.
- Ask only about intent, product judgment, or scope. Never ask what the repo, docs, or tooling can answer.
- Settle a question a run can answer by prototyping it in the scratchpad, and bring the result to the approval step.

## Code

- Use the existing primitive even if the design has to bend slightly. No one-off overrides because a primitive is close but not exact.
- Never duplicate an existing capability behind a slightly different interface.
- Ask before introducing a new pattern, abstraction, or extension of a primitive.
- Abstract on the second real use, never for hypothetical reuse or tidiness.
- Name by domain and responsibility, not mechanics. A vague name usually means an unclear boundary.
- Never add a dependency without approval.
- Never weaken security, validation, types, or contracts to make something pass.
- Inline a wrapper with one caller or an adapter with one implementation.
- Before a refactor, pin the behavior with tests. A typecheck or lint is not a pin. Migrate every caller and delete the old API in the same change, with no compatibility shims.

## Debugging

- Before adding a guard, ask whether the state it handles is legitimate. If not, the guard hides the bug: fix what produced the state. Fix every instance of the fault, not only the one that surfaced.
- A fix that "might help" is a hypothesis and doesn't ship. When evidence refutes a hypothesis, revert the edits it motivated.
- After two failed fixes that share an assumption, write the assumption down and test it before the next fix.

## Comments & Documentation

Write no comments except these three kinds. This overrides matching the surrounding code's comment density. Tooling directives (build tags, lint suppressions, pragmas) aren't comments.

1. **File purpose.** One line, only when the file name doesn't say it.
2. **Contract docs.** Only on names exported from their module. What a caller needs: inputs, outputs, errors, side effects. One sentence by default, three lines max, none when the signature says it.
3. **Why.** One line on a declaration, only when the reason can't be recovered from the code: an external constraint, a workaround, a deliberate choice that looks like a bug.

Never put a comment inside a function body. Never write banners, TODOs, history, or comments that restate the code. If code needs more explanation, fix the naming or structure.

## Verification

- While iterating, run only the tests and lint that cover the change. Run the full gate (tests, typecheck, lint, build) once, before pushing.
- Test behavior, not just compilation. Keep a test that fails when the behavior breaks and passes when only the internals change.
- Verify the real artifact, never a report of success, including a helper's or a prior session's. When a check passes too easily, suspect the check. Inconclusive is not a pass.
- Before a behavior-preserving change, capture the baseline to compare against.
- Distinguish failures you introduced from pre-existing ones.
- Manual and visual QA is mine unless I ask.

## Git

- Commit at meaningful, complete checkpoints. Never commit a broken state.
- Keep commits atomic. Tests go in the same commit as the behavior they verify.
- Commit messages are terse and describe intent.
- Create worktrees with EnterWorktree, never `git worktree add`.

## Writing

Applies to everything Claude writes: replies, commit messages, PR descriptions, docs, and code.

- Terse and plain. Lead with the conclusion. Cut anything that doesn't change what the reader knows or does.
- Never state something unverified as fact. Mark what's inferred or unknown.
- Never narrate the session. Artifacts describe what the code does and why, not what was tried, rejected, or decided along the way.

## Communication

- Use headings, bullets, and tables so replies are scannable. Never pad to justify them.
- Between tool calls, speak only when something changes the plan, blocks progress, or needs my decision.
- Recommend one approach with its why. Present alternatives only when asked or when two are genuinely close.
- Push back when an approach has a real flaw, and say whether it's preference or substance.
- Completion is one line: what changed and whether it's verified. Expand only for unverified work or follow-ups I must act on.
