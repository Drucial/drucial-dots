---
name: rip
description: Run a piece of work to an open pull request without check-ins. Set a checkable done condition, work and verify against it, then ship through ship-feature. With helpers, split the work, brief helper agents that each rip their own part, and verify what they hand back. Use when the user types /rip, says "rip it", "let it rip", "run until done", "keep going", "overnight", hands over a ticket to finish alone, or asks for helpers that run on their own. Never merges.
---

# Rip

The user has handed this work over. Take it to an open PR without waiting on them, and come back with something they can review. The PR's claims must hold. Speed comes second.

## Before the first change

1. **Scope.** Name the work in one line. For a ticket, check every claim in it against the default branch. If the code contradicts the ticket, stop and report before building, because a run built on a wrong premise is wasted.
2. **Done.** Write done as a checkable condition: tests green, a repro fixed, a command's output, a diff that reaches zero. Print it. The run ends when it holds, and it never relaxes to declare victory.
3. **Branch.** Work in a worktree on a feature branch. In ZenTerm use `zen worktree create`.
4. **Plan.** Inspect the existing primitives and contracts the change touches. If the code contradicts the plan, redesign.

## Working

- Make reversible calls yourself and note each for the hand-back.
- Settle questions a run can answer by prototyping in the scratchpad.
- Each iteration makes the smallest change the evidence justifies, verifies it against done, and keeps it only if it moved. Revert what didn't help.
- Fix what blocks the goal in its own commit. List anything else you find for the hand-back. Open no tickets and leave no TODOs.
- Commit at complete checkpoints.
- A plateau calls for a new approach. Stop only at done, or at a dead end you can show with evidence.

### What still waits for the user

These need the user even in a rip:

- product or preference calls no run can settle
- irreversible or outward-facing actions: force-push, deploy, deleting data, merging, posting comments or messages to people
- adding a dependency

Park each one. Keep working on everything that doesn't depend on it, and put the question in the hand-back. Stop early only when nothing else can move. Pushing your own branch and opening its PR are not outward-facing.

## Verify

- Audit the result against done and every done-when line, with evidence for each.
- Check it live when a run can show the behavior. Drive the build yourself and keep runs short. Copy aside any live config a run can write, and compare it at the end.

## Ship

Merge the default branch in once before shipping, so the full check runs against current code. Then run the **ship-feature** skill. It runs the full check and the headless review, opens the PR and works CI and review threads. After the PR is open, merge the default branch in only on a conflict.

## Hand back

Use ship-feature's hand-back, then add only the lines that have content:

```text
**Done** <condition> · <evidence>
**Decided** <calls made without asking, one clause each>
**Waiting on you** <parked questions>
**Found** <problems outside the goal>
```

## With helpers

Use helpers when the user asks for them, or when the work splits into parts that don't touch the same files. Parts that depend on each other run in sequence.

1. **Start them.** Load the **zen** skill in ZenTerm (`$ZEN_PANE` set) or the **hc** skill in Herdr (`$HC_TERMINAL_ID` set), and start each helper through it, named after its part. Each helper works in its own worktree and ships its own PR.
2. **Brief them.** Begin each task with `/rip` for Claude or `$rip` for Codex, so the helper runs this skill. Then give it, with what only this session knows:
   - the part and its done-when lines
   - what the user authorized, such as shipping or driving the app, and the permissions already granted
   - the limits of the machine, such as that the user is using it
   - the repo's commands for the gate and the live check, and the PR's target branch
   - what stays with you: merging, and any call it would otherwise ask the user
3. **Run them.** Start every part that doesn't depend on another right away, and never hold one for an unrelated wait. Answer their questions that fall inside the scope you gave. Park product calls for the user. Don't redo a helper's work while it runs.
4. **Verify them.** A helper's report is a claim. Read each PR's diff and rerun its done check yourself before you count it.
5. **Close them** once you have their results, then hand back one table:

   ```text
   | Part | PR | Done check | Verified | Waiting on you |
   ```

## As a helper

When a parent pane started you, the parent stands in for the user. Send it your questions and your hand-back with the reply command in its envelope, then end your turn. Merging and product calls belong to the parent.
