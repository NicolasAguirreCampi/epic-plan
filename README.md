# epic-plan

A [Claude Code](https://claude.com/claude-code) skill that keeps a personal execution plan for one Jira epic:

- the order to run its tickets in (waves) and which ones can be finished in parallel (rounds and lanes),
- functional groups, what is done and what is left,
- tickets waiting on open product questions, and what those questions are,
- links to every ticket, branch and PR.

The plan is written to `~/.claude/specs/<EPIC>-<slug>/` as an `epic.json` data file, a generated
`execution-plan.md`, and a self-contained `status.html` page. Jira is read-only: the skill never
transitions, comments on or edits tickets.

## Requirements

- Claude Code with a Jira (Atlassian) connector
- Node.js
- [visual-plan](https://github.com/AlmogBaku/visual-plan) installed at `~/.claude/skills/visual-plan` (the
  status page is built on its runtime)
- `gh` CLI, optional, to link PRs

## Install

```sh
git clone https://github.com/NicolasAguirreCampi/epic-plan.git ~/.claude/skills/epic-plan
git clone https://github.com/AlmogBaku/visual-plan.git ~/.claude/skills/visual-plan
```

## Usage

In Claude Code, from the project repo:

```
/epic-plan AA-1234
```

- **First run (CREATE):** reads the epic and its children, proposes waves and groups, and asks before
  writing the plan.
- **Later runs (SYNC):** re-reads Jira and git, updates statuses, answered questions, branches and PRs,
  and reports what changed and what to pick up next.

Open the page with `open ~/.claude/specs/<EPIC>-<slug>/status.html`.

To re-render after editing `epic.json` by hand:

```sh
node ~/.claude/skills/epic-plan/scripts/render.mjs ~/.claude/specs/<EPIC>-<slug>
```
