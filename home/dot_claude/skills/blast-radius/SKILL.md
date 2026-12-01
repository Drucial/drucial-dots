---
name: blast-radius
description: Find what a change could break beyond its diff, prove the one fact its safety rests on by running real code, and say whether it is safe to merge at will. Use for a PR, branch, diff or planned fix when the user asks for the blast radius, what a change could break, or whether it is safe to merge or apply without a close look. Read-only. It never replaces a code review.
---

# Blast radius

Find what a change breaks somewhere else, and decide whether it is safe to merge at will. This is a merge check, not a review: it never replaces or skips a code review.

Listing callers is not the job; grep does that in a second. The job is the breakage grep won't show. A writeup that sounds right is worthless, because it reads the same whether or not it is true. Find the one or two facts the change's safety depends on and prove them by running code.

## Target

A PR number or URL, a branch, the working tree's diff, or a fix described but not yet written. For a PR, read it with `gh pr view <n> --json title,body,files,commits` and `gh pr diff <n>`. For a described fix, work from the code it would change.

## Constraints

- Change nothing in the repo. Scripts and scratch files go in the session scratchpad.
- Run no state-changing git commands and nothing against a deployed service or a non-local database.
- Cite a real `file:line` for every claim. A search that finds nothing is an answer. Never invent a caller or an API.

## Proof levels

For each fact the change's safety depends on, get it as far down this list as is cheap, and say where it stopped.

1. Said so. Worthless on its own.
2. Pointed at the line: a real `file:line`, or the library's own source.
3. Walked the failure step by step and showed it can't reach.
4. Ran it: a script or test that calls the real code and fails loud if the fact is wrong.
5. Reproduced it in the running app.

Level 4 is usually one small script that imports the library version the app ships and calls the exact function in question.

## Steps

1. **Read the change.** The symbols it adds, changes and deletes, and what it now does differently, including what the diff doesn't spell out.
2. **Find the one fact it's safe because of.** Most risky-looking changes are safe because of a single fact, such as "this call only drops cache entries that are already dead". If it holds, most risks clear at once. Spend the time here, not on a long list of maybes.
3. **Look where grep stops.** Read the source of the library called, at its pinned version and any local patch. Work out when things run: microtasks, teardown, render order. Follow what a symbol search misses: JSON an API returns, a DB column, a wire format, another language reading the same bytes, a feature flag, a config key, code three hops downstream.
4. **Rate each risk.** Give it a real likelihood and a real cost. Keep confirmed risks. List the ones checked and cleared separately.
5. **Prove the one fact.** Write the script or test, run it, and keep its output.

## Verdict

- **Merge at will.** The safety fact reached level 4 or 5, no confirmed risk is worse than low likelihood and low cost, and nothing past grep is left unchecked.
- **Look first.** Anything else. Name what the user must check before merging.

## Report

- **Verdict.** Merge at will or look first, with the reason in one line.
- **What it does.** What changed, including the part that isn't obvious.
- **Safety fact.** The fact, its proof level, and the proof: the script path and its output. If unproven, say so.
- **Risks.** How each breaks, `file:line`, likelihood and cost, and how to check it.
- **Cleared.** What was checked and why it's fine.
- **Catching test.** The cheapest test or repro that would catch the real bug, with the script written.
