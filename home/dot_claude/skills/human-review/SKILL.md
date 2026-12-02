---
name: human-review
description: Walk the user through reviewing a teammate's pull request. Gives a short TL;DR of the PR's intent and approach, picks out the few areas worth a closer look, drafts brief, informal inline and review comments, and posts the review once the user confirms. Defaults to approve. Use when the user asks to review, look at or go through a teammate's PR, gives a PR number or URL to review, or asks what is waiting on their review. Not for reviewing the user's own branch before shipping; that is /code-review.
---

# Human review

The user reviews teammates' PRs every day. This skill gets them grounded fast, points at the little that deserves attention, and drafts a review they can post in one step. The user is the reviewer. You prepare the review; they decide and post it.

Keep everything short. The user reads your output, then teammates read the comments, so every extra sentence costs both.

## Pick the PRs

- A PR number, URL or list: use those.
- Nothing given: list the open PRs waiting on the user with `gh search prs --review-requested=@me --state=open --json repository,number,title,author,url,isDraft,createdAt`. Show them as one line each and start with the oldest unless the user picks.
- Several PRs: walk them one at a time. Finish or skip one before starting the next.
- A draft PR, or one the user authored: say so and ask before going on. GitHub won't let the user approve their own PR.

## Gather

Read everything without touching the user's working tree:

```bash
gh pr view <n> -R <owner/repo> --json title,body,author,url,baseRefName,headRefOid,additions,deletions,changedFiles,files,commits,reviews,comments,closingIssuesReferences
gh pr diff <n> -R <owner/repo>
gh api repos/<owner>/<repo>/pulls/<n>/comments --paginate      # inline threads from people and bots
```

`gh pr diff` fails on very large PRs. Then read the patches per file with `gh api repos/<owner>/<repo>/pulls/<n>/files --paginate --jq '.[] | {filename, patch}'`.

The comments endpoint doesn't say whether a thread is resolved. Read thread state from GraphQL, and treat resolved threads as settled:

```bash
gh api graphql -F o=<owner> -F r=<repo> -F n=<n> -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{isResolved isOutdated path line comments(first:20){nodes{author{login} body}}}}}}}'
```

For context beyond the diff, read files at the PR's head: `gh api "repos/<owner>/<repo>/contents/<path>?ref=<headRefOid>" --jq .content | base64 -d`, or, inside a local clone, `git fetch origin pull/<n>/head` then `git show FETCH_HEAD:<path>`. Never check out the branch.

Note every point other reviewers and bots already raised. You will not repeat them.

### Re-reviews

If the user already reviewed this PR, it's a re-review. Their last review's commit is `reviews[].commit.oid` from `gh pr view`. Diff it against the head with `gh api repos/<owner>/<repo>/compare/<reviewed>...<headRefOid>`, and read the replies to their threads. Review only what changed since their review:

- A merge from the base branch puts the base's changes in the compare. Keep only the files the PR itself changes.
- If a force-push made the reviewed commit unreachable, the compare fails. Read the full diff instead.
 With no new code, give the TL;DR, one line per thread saying how the author answered it, and a verdict. Don't walk the blocks again or raise points the user could have raised the first time.

## Step 1: TL;DR

Lead with this, before any judgment:

```text
## #<n> <title>  (@author, +<adds> -<dels>, <files> files)

**Intent.** <one or two sentences: the problem it solves and why, from the description, linked issue and commits>
**Approach.** <two to four short bullets on how the code does it, from the diff itself>
```

Write the approach from the code, not the PR description. If they disagree, that is worth a line.

## Step 2: Decide how deep to go

Most PRs need nothing past the TL;DR and a verdict. Go deeper only where a mistake would be costly or hard to spot:

- **Simple PR** (small, local, low-risk: copy, styling, a contained fix, tests only): skip to the draft. Say "Nothing worth digging into" and move on.
- **Larger or riskier PR** (roughly 300+ changed lines, or it touches auth, permissions, data shape, migrations, public APIs, money, or shared code many callers use): walk through its key blocks. Run the **blast-radius** skill on the PR when what could break lies outside the diff. Here it stops at reading code: prove its safety fact with `file:line` and a walked failure path, and don't run code, check out the branch or make a worktree. Use its verdict and confirmed risks; do not paste its full report.

Investigate each block just enough to know whether there is a real problem. Read the callers, the tests, the code at head. A suspicion you could not confirm becomes a question in a comment, not a claim.

### Key blocks

A key block is one piece of the implementation, grouped by what it does, not by file. One block often combines hunks from several files: the policy, the controller that calls it and the test that pins it are one block. Never walk the diff file by file.

Keep the walk high level. Pick the two to four blocks that carry the change, skip the mechanical rest (renames, wiring, fixtures), and say in one line what was skipped. For each block:

```text
### <block name>  (`path/a.rb`, `path/b.rb`)
<one or two sentences: what this block does and anything worth knowing about it>
```

Show code only where a comment is proposed. Put the few lines it is about under the block, with their location, and the draft comment right after:

````text
`app/policies/note_policy.rb:18-21`
```ruby
def show?
  record.project.members.include?(user)
end
```
> Could `record.project` be nil for notes on archived projects? Looks like `show?` would raise instead of returning false.
````

Quote just enough lines for the comment to make sense, usually under ten. A block with nothing to comment on gets one sentence and no code. Give evidence such as `file:line` or a blast-radius result only where it backs a comment. Name what other reviewers already raised in one line, so the user knows why it's missing.

## What is worth a comment

Comment on things a thoughtful colleague would want to hear:

- A likely bug, a missed case, or an edge case the code doesn't handle.
- A behavior change the PR doesn't seem to intend.
- Something that will confuse the next reader enough to cause a bug.
- A missing test for logic that is risky or easy to break.
- A genuinely simpler approach, when it is clearly simpler.

Skip:

- Style, formatting, naming taste, and anything a linter or formatter would catch.
- Preferences you can't tie to a concrete consequence.
- Anything another reviewer or bot already said, even in different words.
- Restating what the code does, or praise padding.

Zero comments is a good outcome. Do not invent findings to look thorough.

## How comments read

These go to colleagues. Write the way you would talk to a teammate at the next desk:

- One or two sentences. Plain words.
- Lead with a suggestion or an observation, never an order. "Worth guarding the empty case here." not "Handle the empty case."
- Ask a question only when the author's intent isn't clear from the PR, or the comment leaves a decision open for them. When you know what you'd suggest, suggest it.
- A suggestion can be a "we" question that proposes the fix: "Should we hide it from them as well?" That reads as working on it together.
- Don't ask whether a gap or behavior was intended, and don't tack "or was that expected?" onto a suggestion. Stop once the point is made.
- Say the consequence when it isn't obvious: what breaks, for whom.
- Start with the point itself. No lead-in before it: no "Quick check:", "Quick question:", "Small thought:", "nit:" or any other label and colon.
- No headings, bullets or severity labels in a comment.

Examples:

- "`items` can be empty on a new account, so `first` would throw here."
- "Might be worth a test for the expired-token path, since that's the branch that changed."
- "This runs on every render, so the request fires twice. Moving it into the effect would fix that."
- "Staff without the paintserver role still see \"Create new tag\" and it'll 403 for them now. Worth hiding it for them."
- "Is the plain link breaking for signed-in staff, or is this so they can copy a working link for the customer?" (a question, because the PR leaves the reason unclear)

## Verdict

Default to approve, even with comments. Request changes only when the PR ships a breaking bug you can verify: you can point at the `file:line` and walk the failing path, or you ran it. A suspicion is a comment on an approval, not a block.

| Verdict | Event | Review body |
| --- | --- | --- |
| Approve, no comments | `APPROVE` | `LGTM` |
| Approve, minor non-blocking comments | `APPROVE` | `LGTM.` then a short pointer to the comments, varied to fit: "Left a comment on the scope check.", "A couple of comments on the tag picker.", "I left a few comments." |
| Approve, but something should change before merge | `APPROVE` | `Approved, but can you take a look at <the thing> before merging?` |
| Verifiable breaking bug | `REQUEST_CHANGES` | A short TL;DR of the major issue(s), one or two sentences each. No list of minor points. |

On a request-changes review, leave out minor comments. They dilute the one thing that matters.

## Step 3: Present the draft

End the walkthrough with the draft, in this shape:

```text
### Draft review: <Approve | Request changes>

**Body.** <review body>

**Inline comments**
- `path/to/file.ts:42` <comment>
- `path/to/other.ts:10-14` <comment>
```

Omit "Inline comments" when there are none. The code for each comment already appeared in its block, so the draft lists locations only.

On a simple PR with no blocks, show each comment's lines here instead.

Then stop. The user may ask to dig into an area, reword a comment, drop one, or change the verdict. Revise and show the draft again.

## Step 4: Post

Posting is outward-facing. Post only after the user says to post this draft. Then send it as one review:

```bash
gh api repos/<owner>/<repo>/pulls/<n>/reviews --method POST --input <scratchpad>/review.json
```

```json
{
  "commit_id": "<headRefOid>",
  "event": "APPROVE",
  "body": "LGTM. I left a few comments.",
  "comments": [
    { "path": "src/a.ts", "line": 42, "side": "RIGHT", "body": "..." },
    { "path": "src/b.ts", "start_line": 10, "line": 14, "side": "RIGHT", "body": "..." }
  ]
}
```

- An inline comment must sit on a line inside a diff hunk. Use `side: "LEFT"` for a deleted line. If a point concerns a line outside the diff, move it into the body.
- If the head moved since you read it, say so and re-read the new commits before posting.
- The POST fails if the user already has a pending review on the PR. Show the user what that pending review holds and ask whether to submit it or delete it. It's their draft, so never drop it on your own.
- After posting, give the review's URL in one line and move to the next PR, if any.
