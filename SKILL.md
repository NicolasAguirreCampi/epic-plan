---
name: epic-plan
description: >
  Keep a personal execution plan for one Jira epic: the order to run its tickets in (waves), which tickets can be
  finished in parallel (rounds and lanes), how they group,
  which are done and which are left, which are waiting on open product questions and what those questions are,
  with links to every ticket. Writes a global markdown spec plus a visual status page built on visual-plan's
  runtime. Two modes: CREATE (first run for an epic: proposes waves and groups, asks before writing) and SYNC
  (re-reads Jira and git, updates status and questions, keeps the order). Use when the user says "/epic-plan",
  "epic plan for AA-XXXX", "plan de ejecución de la épica", "actualizá el estado de la épica", or wants to pick
  an epic back up in a fresh session. Read-only on Jira: never transitions, comments on or edits tickets.
argument-hint: <EPIC-KEY>
---

# Epic plan

The plan is personal and global: it lives in `~/.claude/specs/<EPIC>-<slug>/`, outside every repo and outside
`~/.claude/projects/`. It holds execution state only. Design rules, decisions and traps live in the project's
epic spec (the `epic-spec` skill); the plan links to it and never copies it.

```
~/.claude/specs/<EPIC>-<slug>/
  epic.json            ← the data. The only file you edit.
  execution-plan.md    ← generated: resume protocol, parallel execution, waves, status board, questions, critical path
  status.json          ← generated: the page data (visual-plan, profile status)
  status.html          ← generated: one self-contained page, open it from disk
```

Render everything with `node <this skill>/scripts/render.mjs <folder>`. It validates the data (unknown
keys, a dependency in the same or a later wave), writes the markdown and the page data, and runs
visual-plan's pack (`~/.claude/skills/visual-plan/runtime/pack.mjs`). The render must end with
`0 error(s)`. Never edit the generated files by hand.

## epic.json

```json
{
  "epic": { "key": "AA-1", "title": "…", "pageTitle": "AA-1 Short Name", "prd": "url", "prototype": "url",
            "spec": "path to the project epic spec", "pm": "…", "builder": "…" },
  "jira": "https://authorium.atlassian.net/browse/",
  "synced": "YYYY-MM-DD",
  "schedule": { "due": "YYYY-MM-DD", "holidays": ["YYYY-MM-DD"] },
  "resume": ["step", "…"], "rules": ["…"], "traps": [{ "text": "…", "ref": "spec section" }],
  "parallel": ["what to watch when two tickets of the same round run side by side"],
  "groups": [{ "id": "config", "title": "Configuration" }],
  "waves": [{ "id": "W0", "title": "Foundation", "note": "optional" }],
  "questions": [{ "id": "D1", "title": "…", "link": "comment url", "status": "open|answered",
                  "answer": "…", "blocks": ["AA-2"] }],
  "tickets": [{ "key": "AA-2", "seq": "1", "title": "…", "points": 3, "status": "todo|in_progress|in_review|done",
                "wave": "W0", "group": "config", "deps": ["AA-1"], "waiting": ["D1"],
                "branch": "AA-2/slug", "pr": "url", "note": "…", "created": true }],
  "dropped": [{ "key": "AA-3", "title": "…", "reason": "P2, cut from the epic on YYYY-MM-DD" }]
}
```

- `pageTitle` is 3 to 7 words. `points: null` means not estimated. A ticket not yet in Jira gets a placeholder
  key (`#18`) and `"created": false`; it has no link and does not count in the totals.
- `dropped` holds children that are out of the epic ("Won't Do" in Jira, or cut by product). They leave
  `tickets`, so they count in no total, wave or schedule; the render lists them under Dropped. No ticket may
  depend on one, and no question may block one.
- "Waiting on product" is computed: a `todo` ticket with an open question in `waiting`. Do not store it.
- `schedule` is optional. With it, the render adds two sections under Next up:
  - **Tackle today:** the pace needed to finish by `due` (points left ÷ workdays left from today, weekends and
    `holidays` excluded), and the tickets that make up one day of that pace. It starts from what is
    `in_progress`, then adds ready tickets in critical-path order, skipping one that overshoots the day. A
    ticket that today's picks unblock can join the same day.
  - **Tackle if feeling ANASHEH today:** one more day of pace on top, for a fast day.

  Tickets in review, waiting on product or not estimated are never picked. "Today" is the machine's date;
  `--today YYYY-MM-DD` overrides it. Ask the person for `due` and holidays in CREATE; do not take them from a
  Jira date field without asking.
- **Parallel execution is always rendered**, computed from `deps`; never write it by hand. Each ticket goes
  in the round after the last of its dependencies, so the tickets of a round are each finished to 100% side by
  side, and nothing is started before what it builds on is done ("adelantar" part of a ticket is not a plan).
  Done tickets keep their round and lane, struck through, so the plan does not shift as work finishes; a round
  whose tickets are all done is marked Done. Lanes split the rounds into chains one person or session can carry;
  a ticket continues the lane that just finished its dependency with the longest chain, and names any other
  dependency it also waits for.
- `parallel` is optional: one line per risk of running two tickets of the same round at once (the same files, a
  shared service another open PR is changing, a merge order). It comes from reading the tickets and the code, not
  from the dependencies, so the render can't compute it.
- Text in `epic.json` is English. Talk to the user in their language.

## CREATE (no folder for the epic yet)

1. **Read the epic.** Jira (`getJiraIssue` on the epic; `searchJiraIssuesUsingJql` with `parent = <EPIC>` and
   fields `summary, status, customfield_10033, issuelinks, description`). Dependencies come from "Blocks" links
   and from a "Depends on:" footer in descriptions. Open questions come from the epic's comments
   (`listJiraIssueComments`): a "PRD Decisions" list, or tickets that say they can't be estimated until a
   question is answered. Also read the project epic spec when there is one (find it under
   `~/.claude/projects/*/specs/` or `docs/specs/`) and the project memory for the epic.
2. **Propose waves and groups.** Waves are a topological order of the dependencies: a ticket goes in the first
   wave after all of its dependencies. Inside a wave, everything can run in parallel. Groups are functional
   (configuration, submitting, reviewing, gates…). Show the waves as a short table and ask with
   `AskUserQuestion` before writing; the person owns the order.
3. **Write `epic.json`**, then render. Fix every render error. Read the Parallel execution section: for each round
   with two or more tickets, check whether they touch the same code and add a `parallel` line for each risk.
4. **Hand over**: the folder path, `next up`, the parallel rounds (which tickets can be finished side by side), the
   open questions count, and how to open the page
   (`open <folder>/status.html`). Add a pointer to the plan in the project memory for the epic, if one exists.

## SYNC (the folder exists)

1. Read `epic.json`.
2. Re-read Jira: status and points of every child; new children (ask where to place each one); tickets
   that left the epic (ask before removing them). Map Jira status to `status`: "Won't Do" → move the ticket to
   `dropped` (ask first unless the person already said it was cut), other Done-category → `done`,
   "In Review" or similar → `in_review`, other In-Progress-category → `in_progress`, To-Do-category → `todo`.
   A child listed in `dropped` is not a new child. When a ticket is dropped, take it out of every `deps` and
   question `blocks`, remove a group left empty, and say which questions now block nothing.
3. Re-read the epic's question comment: mark answered questions, with the answer in one line and who gave it.
4. Read git in the project repo: `git log --all --oneline --grep <KEY>` and branches named `<KEY>/*`; fill
   `branch`, and `pr` from `gh pr list --search <KEY> --state all` when there is one.
5. Keep waves and groups as they are unless the person asks, or a dependency now breaks the order (the render
   says so): then propose the move and ask.
6. Set `synced` to today, render, and report what changed since the last sync: tickets done, questions
   answered, what is next up, the Tackle today list with its pace, and the first round of the parallel plan with open tickets
   (what can be finished side by side now and what that unblocks). Re-check every `parallel` line: drop the ones
   whose tickets are done or whose cause is gone (the other PR merged), and add one for a new overlap. If the pace went up since the last
   sync, say by how much.

## Guardrails

- Read-only on Jira and git: no transitions, comments, edits, commits or pushes.
- Never hand-edit `execution-plan.md`, `status.json` or `status.html`.
- Do not restate the project spec: a trap gets one line and the name of the spec section.
- The page is visual-plan's `status` profile: sections only, no map, no terms, no decisions to lock. Its order
  follows use, and it has no comment buttons or Respond bar: Parallel execution, Tackle today, Progress, Product questions (open first, answered struck
  through), Groups, How to resume, Dropped. Do not add design decisions to it; those belong to the project spec
  or to a real visual plan.
