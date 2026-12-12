# Hybrid Workflow: Setup and User Guide

Oct 8, 2026 · updated Nov 21, 2026 · @Karim Morad

## Overview

The hybrid workflow is one installer, `hybrid_workflow.mjs`, that sets up any repo (GitHub or GitLab, Windows, macOS or Linux) for disciplined AI-assisted development with Claude Code. Machines enforce the rules that matter (quality gate, git safety, CI); Claude follows a tiered design–plan–test–review loop; and lessons from each task feed shared domain standards so mistakes are not repeated.

Each job has exactly one owner:

| Job | Owner |
| --- | --- |
| Design, plans, test-first development, execution, code review, branch finish | Superpowers (plugin) |
| Readable code after execution | code-simplifier (official plugin) |
| Current library documentation | Context7 (MCP server) |
| Architecture as code, drift checks, CI diagrams | LikeC4 |
| Issue slicing, session handoff | Matt Pocock skills `to-tickets`, `handoff` (vendored at a pinned commit) |
| UI and UX design guidance (opt-in, `--ui`) | `ui-ux-pro-max` skill (vendored at a pinned commit) |
| Specialist review | `ml-correctness-reviewer` and `security-reviewer` agents |
| Implementers, per-task reviewers and the plan check | `task-implementer`, `task-reviewer` and `plan-checker` agents, with the model, effort, turn limit and compaction window pinned |
| Learning loop | `compound-learnings` skill, `docs/LESSONS.md`, `docs/standards/`, `docs/adr/` |
| What was actually built, slice by slice | `implementation-record` skill, `docs/implementation/` |
| Browsable documentation site | Zensical, built from `docs/` |
| Lint, format, types, tests, dependency audit, security scan, secrets, architecture, records, docs build | `tools/quality-gate.mjs` |
| Git safety and push gating | `.claude/hooks/git-safety.mjs` |
| Large-file read guard | `.claude/hooks/read-guard.mjs` |
| Dispatch rules: no opus without a reason, no Explore without a model | `.claude/hooks/dispatch-guard.mjs` |
| Quick gate when an implementer tries to stop | `.claude/hooks/implementer-gate.mjs` |
| Reset reminder, compaction instructions and restore | `.claude/hooks/context-guard.mjs` |

Requires Git and Node.js 18 or newer; Python projects use `uv`. Everything used is free and open source.

## Requirements

Install these once on every machine that runs the workflow:

| Tool | Version | Needed for |
| --- | --- | --- |
| Git | any recent | Everything |
| Node.js | 18+ (22.22+ for local LikeC4 checks) | Installer, gate, hooks |
| uv | any recent | Python lint, types, tests, audits |
| Claude Code | CLI or VS Code extension | Running the workflow |
| gitleaks | optional | Local secret scanning (CI always runs it) |

Install uv with `curl -LsSf https://astral.sh/uv/install.sh | sh` on macOS or Linux, or `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"` on Windows. On Windows, Claude Code runs shell commands through Git Bash, so `node` must be on your PATH.

## Installation

Keep one master copy of the installer under version control, so every repo runs the same version and every change to it is recorded. The master is the `hybrid-workflow` folder (a git repository holding `hybrid_workflow.mjs`, this guide and the installer's tests); the commands below write its path as `~/tools/hybrid_workflow.mjs`. For company repos that teammates also run, share that repository rather than a loose copy of the file.

Change the installer on a branch, test first: `npm test` in its folder runs it inside throwaway repositories and a throwaway home folder.

### Once per machine

```bash
node ~/tools/hybrid_workflow.mjs --global
claude plugin install superpowers@claude-plugins-official
claude plugin install code-simplifier@claude-plugins-official
```

`--global` installs the workflow skills into `~/.claude/skills` and your shared working rules into `~/.claude/rules` (`buildable_at_every_commit`, `fewer_coupled_transforms`, `surface_semantic_conflicts`, `context7`, `verify_before_reporting`). A rule you edited locally is kept; `--global --force` replaces it.

The two scopes are separate. `--global` is the one place for rules that every project on the machine shares. The per-repo run (`--local`, which is also what a run with no scope flag does) writes that project's own files, and a project's own rules stay in its `.claude/rules/`. The two flags cannot be combined in one run.

### Once per repo, from a terminal

Run from anywhere inside the repo; the installer finds the root:

```bash
node ~/tools/hybrid_workflow.mjs --domains forecasting,energy
```

Pick the domains for the repo (see Standards and domains), or add `--minimal` for the light setup. A folder without git gets `git init`; a new Python project gets a starter `pyproject.toml`.

### Once per repo, from the Claude chat in VS Code

The installer is non-interactive, so the chat panel can run it. Open the repo folder and paste:

```text
Run `node ~/tools/hybrid_workflow.mjs --global` and then
`node ~/tools/hybrid_workflow.mjs --domains forecasting,energy` from the repo root.
Show me the output, then install the plugins with
`claude plugin install superpowers@claude-plugins-official` and
`claude plugin install code-simplifier@claude-plugins-official`.
Don't commit anything yet.
```

Approve each command when asked.

### After installing

1. Start a new chat, or run Developer: Reload Window. The session that ran the installer started before the setup existed; only a new session loads the `CLAUDE.md` imports, skills, plugins and hooks.
2. Approve the Context7 MCP server when Claude Code asks (full mode).
3. Run `/setup-matt-pocock-skills` once to choose GitHub, GitLab or local issues (full mode).
4. Commit the setup through the workflow itself, which is also a good first test:

```text
Create a branch chore/hybrid-workflow, commit the setup, run the full quality gate,
push the branch and open a PR. I'll merge it.
```

5. Turn on branch protection on your Git host (see Git rules).
6. Check what loaded: `/memory` lists `CLAUDE.md`, imported standards and rules; `/hooks` should show `git-safety`, `read-guard`, `py-format` and `context-guard`. If a slash command is missing from the panel, run `claude` in VS Code's integrated terminal.

## Choosing a mode

Use full mode for long-lived product code and minimal mode for small, throwaway or exploratory repos. Most of the verified benefit comes from the automated layer, which both modes share.

| Component | Minimal | Full |
| --- | --- | --- |
| Quality gate, CI, git-safety, read-guard, context-guard and format hooks | yes | yes |
| `core.md` and declared domain standards | yes | yes |
| Covariate contract test template | yes | yes |
| Workflow skills, Superpowers, code-simplifier | no | yes |
| Reviewer agents (ML correctness, security) and task agents (implementer, task reviewer, plan checker) | no | yes |
| Implementation records and the documentation site | no | yes |
| Architecture model and drift checks | no | yes |
| `LESSONS.md`, ADRs, Context7 | no | yes |
| Context loaded per session (before domains) | \~1,700 tokens | \~2,300 tokens plus Superpowers descriptions |

Switch with `--minimal` or `--full`. The mode is remembered in `tools/quality-gate.config.json` (`workflow.mode`), so plain re-runs keep it. Switching to minimal removes only what the installer manages (its skills, agents and plugin enablement); your own files, `LESSONS.md` and pilot logs stay. Switching back restores the vendored skills at the same pinned commit. Start a new chat after switching.

## Standards and domains

Standards live in `docs/standards/`, split by domain so Claude reads only what a task needs. `core.md` loads every session; each repo declares its other domains.

| File | Covers | Rules |
| --- | --- | --- |
| `README.md` | Index: which files to read for which task | — |
| `core.md` | Leakage, units, time, data sources, domain interfaces, engineering, production | 46 |
| `forecasting.md` | Evaluation, probabilistic forecasts, multi-step, hierarchies, intermittent demand, retraining | 30 |
| `energy.md` | Load, rooftop solar, renewable generation, curtailment, energy units | 17 |
| `optimization.md` | Formulation, numerics, energy-system models, near-optimal and deep-uncertainty analysis | 15 |
| `economics.md` | Money, data vintages, input-output and CGE models, distributional and policy impact | 15 |
| `documents-ai.md` | OCR (including Arabic), document extraction, LLM features | 12 |
| `data-engineering.md` | Pure, idempotent pipelines, backfills, late data; grain, additivity, dimensions and model layers | 20 |
| `data-quality.md` | Cleaning, typed reads, join cardinality, deduplication, data validation, parsing and regular expressions | 21 |
| `visualization.md` | Chart encoding, colour and accessibility, uncertainty display, dashboards | 13 |

### How files get into Claude's context

1. **Always:** `core.md`, imported by the `CLAUDE.md` block.
2. **Declared domains:** imported every session. Set them with `--domains forecasting,energy`, or `--domains none` to clear. Stored under `standards.domains` in `tools/quality-gate.config.json`.
3. **Per folder:** for repos with domain-specific folders, map them under `standards.paths` and re-run the installer. Each mapping becomes a path-scoped rule in `.claude/rules/hybrid-standards-*.md` that points Claude to the domain files when it works there.
4. **Anything else:** Claude checks `docs/standards/README.md` and reads the files the task touches.

Example folder mapping in `tools/quality-gate.config.json`:

```json
"standards": {
  "domains": ["energy", "economics"],
  "paths": {
    "packages/sep-models/src/sep_models/optim/**": ["optimization"],
    "packages/sep-models/src/sep_models/coupling/**": ["forecasting", "optimization"]
  }
}
```

Declared domains are fully deterministic. Path-scoped rules point to the files rather than importing them, so per-folder loading still relies on Claude following the pointer; open a mapped file and run `/memory` once to confirm the rule loaded. Generated rules are regenerated on every run; your own rule files are never touched. Each domain file costs about 550–1,400 tokens when loaded.

## Daily workflow

Start any non-trivial task by asking Claude to use the `hybrid-workflow` skill (full mode). It picks a tier: **S** for a typo, config or one-file fix with no behavior change; **M** for a normal feature or bug fix; **L** for a new service, data flow, model family or multi-day work, which also gets an ADR and subagent execution.

| Tier | Path |
| --- | --- |
| S | Feature branch → edit → `node tools/quality-gate.mjs --quick` → commit |
| M | The 10 steps below, executed with `executing-plans` |
| L | The 10 steps, executed with `subagent-driven-development`; simplify pass and ADR required |

1. **Recall** lessons, ADRs and the standards the task touches, and write them into the spec as constraints.
2. **Design** with Superpowers `brainstorming`; you approve the spec and its acceptance tests.
3. **Plan** with `writing-plans`; optionally publish the tasks with `/to-tickets`.
4. **Reset** after the spec, after the plan and every 3 to 4 tasks (see below).
5. **Execute** test-first, running the quick gate before each commit. After each task's review passes, the `implementation-record` skill appends that task's section to `docs/implementation/<slice>.md`.
6. **Simplify** with `code-simplifier` (required for L, optional for M).
7. **Sync architecture** with the `architecture-sync` skill.
8. **Review** with `requesting-code-review` plus the specialist reviewers the diff needs. The final review also checks the implementation record against the branch diff.
9. **Verify** by writing the slice summary, committing, running the full gate, then finishing the branch.
10. **Compound** lessons with `compound-learnings` (required for L, recommended for M).

**Resets.** At each reset point Claude writes a short resume note to `.superpowers/sdd/<slice>/resume.md` (branch, last commit, next task, open findings, pointing to the spec and plan rather than repeating them) and asks you to run `/clear`. Start the next session with "resume from `<path>`". Short sessions cost fewer tokens per turn and avoid compaction; the plan on disk stays the source of truth. During execution the reset comes when the `context-guard` hook reports the main conversation over `contextGuard.resetAtTokens` (250,000 tokens by default), or after 4 tasks, whichever comes first. In measured sessions the main conversation averaged 214,000 to 340,000 tokens per turn and peaked above 400,000 in nine sessions, so a count of tasks alone did not keep it small. The Superpowers ledger (`progress.md`) stays at one line per finished task; older detail moves to `progress-archive.md`.

**Execution.** In `subagent-driven-development`, one reviewer per task applies the spec-compliance checklist and then the code-quality checklist, instead of two separate reviewers. Implementers run as the `task-implementer` agent and per-task reviewers as the `task-reviewer` agent, never as a general-purpose agent. Their files pin the model (`sonnet`), the effort, a turn limit (`maxTurns`) and a compaction window (`autoCompactWindow`). A task the plan marks as hard (numerics, units, periods, solver logic) gets `opus` on its dispatch, and so does the final branch review; searches get `haiku` or `sonnet` and never inherit the session model. The plan marks each hard task.

**Why the limits.** In 26 measured sessions, subagents used 69% of all input tokens. Implementers took a median of 77 turns, and the half of them that passed 200,000 tokens of context used 89% of the implementers' input; one ran 290 turns and reached 904,000 tokens. A third of the dispatches went to `opus`, against the written rule. The `dispatch-guard` hook now enforces it: a dispatch on `opus` is denied unless its description carries `[hard]` or `[final-review]`, and an `Explore` dispatch is denied unless it passes a model; the message says how to fix the call. A `[hard]` dispatch for `Task N` is also checked against the slice's plan: when the plan is on disk and Task N's heading carries neither `[hard]` nor `[opus]`, it is denied. Plans mark a task hard only for numerics, units, periods or solver logic, with a `Why hard:` line, and `plan-checker` reports marks with no reason and the share of tasks marked. In one repository's measured plans, 10 of 24 tasks in one plan were marked for `opus` with no reason given. An agent that reaches its turn limit returns partial work: Claude reads its report and hands the rest to a fresh implementer as a new brief. A reviewer that stops early has not reviewed, and is run again.

**Implementer gate.** When a `task-implementer` tries to stop, the `implementer-gate` hook runs the quick gate. If it fails, the implementer is sent back once with the gate's output, so the reviewer does not spend a round on a lint or format failure; a second stop always goes through. Turn it off with `implementerGate.enabled: false` in the gate config.

**Cache and context per agent.** A subagent's prompt cache lives five minutes, even on a subscription. Every agent keeps that default (`cacheTtl: 5m` in the gate config). An hour costs more to write on every token and pays only when an agent pauses for over five minutes; in one repository's implementers the premium (about $49) was larger than the re-writes it avoided after 50 long pauses (about $24), so use `1h` only for a role whose agents really pause that long. `plan-checker`, `security-reviewer` and `ml-correctness-reviewer` start without the `CLAUDE.md` hierarchy (`omitClaudeMd`), because they read their inputs from named files. Both settings need a recent Claude Code (2.1.248 and 2.1.271); older versions ignore them without a warning.

**Plan check.** Before execution starts, the `plan-checker` agent reads the plan with fresh eyes and confirms that every file, function, table, config key and command the plan cites as existing does exist as stated. It reports only mismatches. It also runs `tools/plan-waves.mjs` on the plan and reports what that finds. Reviewers are given the recorded decisions that apply (a decision register, ADRs) and do not re-open them.

**Parallel waves.** `node tools/plan-waves.mjs <plan>` (full mode) reads each task's `**Files:**` list and its `Depends on:` and `Consumes:` lines, and groups the tasks into waves: every task in a wave can start once the earlier waves are merged. A later task waits for an earlier one when it says so, when both edit the same file, when it uses a file or a name the earlier task creates, when it names the earlier task and has no `Depends on:` line, when the earlier task sets up the project, or when the earlier task is a user stop. A task with no file list and no `Depends on:` line keeps its place in plan order. When the plan has its own `| Wave | Tasks |` table, the tool checks it: a task left out of the table, or one placed beside a task it must wait for, is an ERROR (exit code 1); two tasks that edit one file in the same wave, and waits it can only guess at from names, are warnings. `--json` prints the same as JSON. When the check shows no ERROR, Claude may run the tasks of one wave at once, each as a `task-implementer` in its own git worktree, at most three at a time unless you say otherwise. Each task is reviewed on its own branch, the branches are merged in task order with the quick gate after each merge, and a task that reads real data or is a user stop runs on its own. On 13 plans from one repository, 203 tasks fitted in 126 waves; one plan's hand-written wave table had left out four tasks added after it was written.

**Plans and runs.** The plan's header states how it will be executed (inline or with subagents), and Claude asks before changing that. The plan also names, for each task, the exact command that runs the tests covering it; the implementer runs those while iterating, and the reviewer is handed every test file that existed before the task and was changed by it, because a weakened or deleted assertion is how an agent makes a test pass. The plan also marks the tasks that read or map real data; those are run against the real data, with the spec's own reconciliation checks, before review. Runs longer than a few minutes start in the background with a log file, and time estimates quote a measured duration or say that none exists.

**Reading, in every tier.** Claude sends searches across more than a few files to an `Explore` subagent, so only its conclusion enters the context, and reads large files by section (Grep, then Read with offset and limit). The read-guard hook enforces this (see Quality gate).

Your two decisions that matter most are approving the spec with its acceptance tests, and merging the PR. Everything between them is checked by machines or by reviewer agents. Use `/handoff` when a session ends mid-plan outside a reset point.

## Quality gate

One script, `tools/quality-gate.mjs`, runs the same checks locally, in Claude Code hooks, and in GitHub Actions or GitLab CI, so local and CI results always match.

```bash
node tools/quality-gate.mjs                 # full gate (10–50 s); records a push stamp on success
node tools/quality-gate.mjs --quick         # lint, format, drift, ignored sources, context budget, tests the edit affects (seconds)
node tools/quality-gate.mjs --only tests,types
node tools/quality-gate.mjs --drift         # architecture drift report only
node tools/quality-gate.mjs --docs-build    # build the documentation site into site/
```

| Check | Tool | Catches |
| --- | --- | --- |
| `lint` | ruff | Errors, import order, bug patterns |
| `format` | ruff | Formatting drift |
| `types` | mypy | Type errors |
| `tests` | pytest | Failing tests; warns when none are collected |
| `tests-changed` | pytest-testmon | In the quick gate only: failing tests among those the edit affects |
| `changed-coverage` | pytest-cov, diff-cover | Lines changed since the base branch that no test runs |
| `deps` | pip-audit | Packages with known vulnerabilities |
| `dep-usage` | deptry | Imports missing from `pyproject.toml`, and declared packages nothing imports |
| `sast` | bandit | Insecure code patterns |
| `secrets` | gitleaks | Keys, tokens and passwords in commits |
| `architecture` | LikeC4 | Invalid architecture model |
| `drift` | built in | Infrastructure or dependency changes without a model update |
| `except-hygiene` | ruff | Exceptions swallowed without logging or re-raising |
| `ignored-sources` | built in | Code hidden by `.gitignore` |
| `context-budget` | built in | Warns when `CLAUDE.md`, its `@` imports and unscoped `.claude/rules` files exceed `contextBudget.maxKB` (30 KB) |
| `impl-record` | built in | Source files changed on the branch with no change under `docs/implementation/` |
| `docs-build` | Zensical | A documentation site that fails to build, or has a broken link |
| `workflow-audit` | zizmor | Risky GitHub Actions workflows: actions not pinned to a commit, credentials kept after checkout, injection through untrusted input |

`impl-record`, `docs-build`, `changed-coverage` and `workflow-audit` run in the full gate and CI only, and start as warnings. `tests-changed` runs in the quick gate only, because the full gate runs every test.

Each check has a level in `tools/quality-gate.config.json`: `error` blocks, `warn` reports, `off` skips. New repos start strict; repos with existing code start lenient (lint, format, types and security scan as warnings) so they do not fail on day one. Tighten levels as the code improves. Tool versions are pinned in the same file, and re-running the installer adds new checks to an existing config without changing your levels.

`tests-changed` runs only the tests that depend on the code changed since its last run, and skips the rest. It keeps that record in `.testmondata` (ignored by git), so the first run in a new checkout or worktree runs every test. In one synthetic suite of 100 tests, the full run took 5.7 s and the run after a one-line edit 0.5 s (5 tests); an edit to a comment ran none. It starts at the same level as `lint` (an error in new repos, a warning in existing ones). Re-running the installer adds it to an existing config, but runs it in the quick gate only once you add `"tests-changed"` to `quick`, because it changes how long the implementer gate takes.

`changed-coverage` runs the tests with coverage, then diff-cover against the base branch, and warns when less than `changedCoverage.failUnder` (80%) of the changed lines run under a test. It skips the test run when there is no Python change. When the `tests` check writes `.coverage.xml` in the same run, it reuses that file; otherwise it runs the tests once more. To run them once, set the `tests` command to `changedCoverage.testCmd`.

`workflow-audit` runs zizmor offline on `.github/workflows`, and is skipped where there is none. The CI workflow the installer writes pins every action to a commit, with its version in a comment, and checks out without keeping credentials, so it passes this check.

`dep-usage` starts as a warning. deptry runs in the project's environment, so it knows which module each installed package provides. When a package's import name differs from its name and the package is not installed, map it under `[tool.deptry] package_module_name_map` in `pyproject.toml`, and list packages that are only loaded indirectly (such as Kaleido for Plotly) under `per_rule_ignores`.

In full and minimal mode, a hook also formats every Python file Claude edits and shows it any remaining lint error immediately.

The read-guard hook stops Claude from reading a whole text file larger than `readGuard.maxKB` (80 KB by default). Claude is told to Grep for the section it needs and Read that part with offset and limit. Images, PDFs and notebooks are exempt. `.claude/settings.json` blocks reads of `*.parquet` and `*.sqlite` entirely; inspect those with code. Both thresholds live in the gate config, and re-running the installer adds them to an existing config.

The context-guard hook does three things. When the main conversation passes the reset budget, it tells Claude to finish the step in hand, write the resume note and ask you to run `/clear`. Before a compaction it tells the summary what to keep: the branch and last commit, the plan and spec paths, the task in hand, open findings and your decisions. After a compaction it gives Claude the git state, the resume note that states the current branch as its own (or the list of notes when none does), the newest ledger, and the list of path-scoped rules, because a compaction does not restore those rules until a matching file is read again. Keep a rule that must always hold in `CLAUDE.md` or in a rule file without `paths`.

The format, read-guard and context-guard hooks work on the checkout Claude is in. Inside a git worktree they use the worktree's gate, config, branch and resume notes, not those of the folder the session started in.

## Git rules: pushing and merging

Everything reaches `main` through a pull request (GitHub) or merge request (GitLab). Claude prepares it; you merge it.

1. Claude works on a feature branch, commits, runs the full gate, then runs `git push -u origin <branch>` as its own command.
2. In Superpowers' branch-finishing step, choose **push and create PR**. Never pick the local-merge option.
3. Claude opens the PR with `gh pr create` or `glab mr create`.
4. CI runs the same gate. Errors block the merge; warnings, such as architecture drift, are shown.
5. You review and merge in the GitHub or GitLab interface. Squash merge keeps one clean commit per feature.
6. Sync locally: `git switch main && git pull --ff-only && git branch -d <branch>`.

### What the git-safety hook blocks for Claude

- Commits, merges, cherry-picks and reverts on protected branches: `main`, `master`, `develop`, `production`, `release/*`. This also catches chained commands such as `git checkout main && git merge feature/x`.
- Pushes to protected branches, and any push before the committed code passed the full gate.
- `git push` chained after `git commit` in one command; the gate must run in between.
- Force pushes, `--no-verify`, `reset --hard`, `clean -f`, `branch -D`, discarding all changes, history rewriting.
- `gh pr merge` and `glab mr merge`, also denied in `.claude/settings.json`.

Still allowed: all work on feature branches, merging `main` into a feature branch, opening PRs, aborting a merge, `git pull --ff-only` on `main`. The hook applies to Claude only; your own terminal is unaffected.

### Branch protection (the same rules for everyone)

**GitHub:** Settings → Rules → Rulesets (or Branches), rule for `main`: require a pull request (0 approvals solo, 1+ for teams), require the `gate` status check, block force pushes, restrict deletions, optionally require linear history.

**GitLab:** Settings → Repository → Protected branches: `main` → Allowed to push: **No one**, Allowed to merge: **Maintainers**. Settings → Merge requests: enable **Pipelines must succeed**; set squash to **Encourage** or **Require**.

## Architecture

The system architecture lives as code in `docs/architecture/*.c4` (LikeC4) and is kept in sync by the `architecture-sync` skill after each feature (full mode).

- **Preview locally:** `npx likec4 start docs/architecture`.
- **Validation:** the `architecture` gate check fails on an invalid model.
- **Drift warning:** CI warns when Dockerfiles, compose files, Kubernetes, Helm or Terraform files, dependency manifests, or new folders under `services/`, `apps/` or `packages/` change without a `.c4` change. Edit the patterns under `drift` in the gate config.
- **Acknowledging non-architectural changes:** add `[arch-ok]` to a commit message, for example for a version bump.
- **Diagrams:** built by CI as the `architecture-diagrams` artifact. Never commit exported images.
- **Decisions:** a change with real alternatives (datastore, protocol, model family, solver) gets a one-page ADR in `docs/adr/`, copied from `0000-template.md`.

Replace the starter model with your real system on day one. In minimal mode there is no model and both architecture checks skip themselves.

## Implementation records

Specs say what was intended and ADRs say why a structure was chosen. The implementation record says what was built, so that you in six months, a teammate taking over, or an outside reviewer can understand the work without reading the commit history.

- **One file per slice:** `docs/implementation/<slice>.md`, indexed in `docs/implementation/README.md`.
- **One section per task,** appended by the `implementation-record` skill after the task's review passes: what was built, the method, decisions and deviations from the plan, data and sources, verification, open items. A heading with nothing to report says "None".
- **Written from evidence:** the diff, the session ledger and the review result. The implementer's own report is not a source.
- **A summary on top,** written when the slice ends: 150 to 300 words in plain language, then the questions the record answers, each with a one-line answer and a link to what backs it.
- **A diagram per slice,** drawn at the same time by a subagent with [Archify](https://github.com/tt-a1i/archify) from the record and `docs/architecture/model.c4`, into `docs/implementation/diagrams/`. An end-to-end overview is refreshed when a slice changes that flow. Each diagram is one HTML file that opens offline, can be emailed to management or consultants, and appears on the documentation site; only the person drawing needs Archify installed. Without it the record says "not drawn" and the slice closes anyway. The main session never loads Archify's instructions, so the diagram costs almost no context.
- **Older slices can be reconstructed** from their spec, plan, ADRs and git history. A reconstructed record says so, ties each claim to a commit or a document section, and writes "Not recorded" where no source shows that a check was run.

The record links to the spec, the plan and the ADRs and never restates them. Tier S tasks write no record.

The `impl-record` check warns when source files changed on a branch and nothing under `docs/implementation/` did. For a small fix that needs no record, put `[docs-ok]` in a commit message. The check only sees that the record changed; whether every task has a section, and whether a section is accurate, is checked by the final branch review. Change which files count as source under `implRecord.sourcePatterns` in the gate config.

## Documentation site

The `docs/` folder builds into a searchable site with [Zensical](https://zensical.org), so specs, records, ADRs, research notes and standards can be browsed and searched in one place.

```bash
uvx zensical@<version> serve                 # live preview; <version> is versions.zensical in the gate config
node tools/quality-gate.mjs --docs-build     # build into site/
```

- **Files you own:** `zensical.toml` (site settings) and `docs/index.md` (landing page), each created once. A repo that already has `mkdocs.yml`, or a `site/` folder, gets neither.
- **The build empties its output folder.** Zensical deletes everything in `site_dir` on each build. The installer therefore never scaffolds next to an existing `site/` folder. If you set `site_dir` yourself, point it at a folder that holds nothing else.
- **Plans** are built, so links from specs to plans work, but they are hidden from the navigation because they go stale once their slice ends.
- **Not committed, not published:** `site/` is git-ignored. CI builds the site and attaches it as the `docs-site` artifact for 14 days. Hosting it anywhere is your decision; check who may see the content first.
- **Broken links:** the `docs-build` check builds in strict mode and reports a broken link as a warning. `--docs-build` is not strict, so the site is still produced.
- **Links inside `docs/`** should be relative to the file they are in. A path from the repo root works in neither the site nor on GitHub.

Zensical is a young tool with frequent releases. The version is pinned in the gate config; raise it deliberately and rebuild.

## Learning loop

Every lesson has exactly one home, so nothing is learned twice and nothing bloats `CLAUDE.md`. After each M or L task, the `compound-learnings` skill routes new lessons and promotes any lesson seen twice.

| Kind of lesson | Home | Example |
| --- | --- | --- |
| Recent, project-specific mistake | `docs/LESSONS.md` (under about 60 lines) | "This dataset's timestamps are local time, not UTC" |
| Durable domain rule | The matching file in `docs/standards/` | "Split time-ordered data by time" (`core.md`) |
| Library or platform trap | Project `CLAUDE.md`, `## Library traps` | "macOS: XGBoost needs `n_jobs=1`" |
| Structural decision | `docs/adr/` | "Use PostgreSQL for experiment metadata" |
| Mechanical mistake | An automated check | A ruff rule, a test, a gate check |
| Cross-project working rule | `~/.claude/rules/`, via the installer | "Every commit must build" |

When a lesson links to its details, it links the spec section, ADR, research note, standard or code that holds the rule, never an implementation plan: plans are long and go stale once their slice ends.

The principle: lessons that recur become rules; rules that are mechanical become checks.

### Files you own and edit

- `docs/LESSONS.md`, `docs/standards/*.md`, `docs/adr/*.md`, `docs/architecture/*.c4`, `docs/implementation/*.md`: maintained by Claude, reviewed by you.
- `zensical.toml` and `docs/index.md`: the documentation site's settings and landing page.
- `tools/quality-gate.config.json`: check levels, tool versions, drift patterns, domains and folder mappings, read-guard and context-budget thresholds, the reset budget (`contextGuard.resetAtTokens`) and the task agents' settings (`agents`: `model`, `effort`, `maxTurns`, `autoCompactWindow`, `cacheTtl`).
- `CLAUDE.md` outside the marked block, `pyproject.toml`, CI files, `.claude/settings.json`, `.mcp.json`, `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`.

Keep `docs/standards/` as a master copy you sync across repos; it becomes more valuable as each repo promotes lessons into it.

## Running a pilot

A pilot measures whether full mode's extra process pays off over minimal mode in your own repos. Plan for about 6 real tasks: 2 small (S), 3 features (M), 1 major (L).

```bash
node ~/tools/hybrid_workflow.mjs --pilot --domains forecasting,economics
node ~/tools/hybrid_workflow.mjs --minimal   # before a minimal task
node ~/tools/hybrid_workflow.mjs --full      # before a full task
node tools/pilot-report.mjs                  # after ~6 tasks, then again two weeks later
```

- Alternate setups between tasks, commit each mode switch on its own, and start a new chat after switching.
- Pair similar tasks (same tier, similar scope) with the same `pair` id, and alternate which setup goes first.
- Log one row per task in `docs/pilot/pilot-log.csv`. Column definitions are in `docs/pilot/README.md`; the key ones are post-merge defects, interventions (times you corrected or re-prompted Claude) and wall-clock minutes.
- Keep each row open for two weeks so post-merge defects can surface.

The report applies this rule: **keep full** if it lowers post-merge defects plus interventions per task without more than doubling wall time; **mixed** (full for M/L tasks only) if it lowers problems but more than doubles time; **drop to minimal** if it does not lower problems. It needs at least 3 tasks per setup, prefers paired tasks, and warns when the setups ran different task sizes. Six tasks give a direction, not proof.

## Updating and maintenance

Re-run the installer any time; it is idempotent. It refreshes the files it manages and never overwrites files you own without `--force`.

| Managed (refreshed every run) | Owned (created once) |
| --- | --- |
| `tools/quality-gate.mjs`, `tools/plan-waves.mjs`, `tools/pilot-report.mjs` | `tools/quality-gate.config.json` (new keys merged in) |
| `.claude/hooks/*.mjs` | `docs/standards/*.md`, `docs/LESSONS.md`, `docs/adr/*` |
| `.claude/skills/{hybrid-workflow, architecture-sync, compound-learnings, implementation-record}` | `docs/architecture/model.c4` |
| | `docs/implementation/*`, `zensical.toml`, `docs/index.md` |
| `.claude/agents/{*-reviewer, task-implementer, plan-checker}.md` | CI files, `pyproject.toml`, `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md` |
| `docs/workflow/HOW_TO_RUN.md` | `CLAUDE.md` outside the marked block |
| The index block inside `CLAUDE.md`, `.claude/rules/hybrid-standards-*.md` | `.claude/settings.json`, `.mcp.json` (keys merged in) |

To change how a managed file behaves, change the installer and re-run it in each repo; most per-repo needs fit in the gate config or the standards files instead.

- **Third-party skills:** Pocock's skills are vendored at a pinned commit, recorded in `.claude/skills/VENDORED.json`. Update with `--update-skills`, review `git diff .claude/skills`, then commit. The opt-in `ui-ux-pro-max` skill has its own lock file, `.claude/skills/ui-ux-pro-max/VENDORED.json`, and `--update-skills` updates it too.
- **Plugins:** Superpowers and code-simplifier cannot be pinned through project settings, so their updates can change behaviour; update them deliberately.
- **Tool versions:** pinned under `versions` in the gate config; edit there.
- **Legacy files:** the installer reports leftovers from earlier versions (for example `docs/standards/python-ml.md`) but never deletes them. Move any additions you made, then delete them yourself.

## UI and design (opt-in)

Projects with a user interface (a dashboard, a web app, report pages) can add `--ui`. The installer then vendors the open-source [ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) skill (MIT) at a pinned release into `.claude/skills/ui-ux-pro-max/`. It holds a local, offline search engine (Python standard library only) over style, palette, typography, UX and chart guidance, and a design-system generator.

- **Loads only when needed.** Claude Code loads the skill only for tasks that change how something looks or is used; other tasks pay for one line of description.
- **Workflow.** The design system lives in `docs/design-system/<project>/MASTER.md` (page overrides in `pages/`). If the spec already defines the visual design, Claude writes MASTER.md from the spec and does not generate one: a trial on SEP's dashboard suggested a dark glassmorphism theme with a green accent and code fonts, against a spec that sets a light, navy-only, system-font design. Only a project with no visual design yet gets a generated draft, which the user approves before it is saved. In both cases Claude uses the skill's UX searches for accessibility and interaction, reads MASTER.md before building a page, and the review checks UI diffs against MASTER.md and the skill's pre-delivery checklist.
- **Which source wins:** spec, then `docs/standards/` (`ui.md`, `visualization.md`), then MASTER.md, then search results, which are suggestions. `docs/standards/ui.md` holds these rules; map your UI folder to the `ui` domain to load it there.
- **Permission.** `--ui` allows the skill's search script in `.claude/settings.json`; without that, auto mode blocks it as code from outside the project.
- **Remembered** as `workflow.ui` in the gate config. `--no-ui` removes the vendored copy and the permission. A `ui-ux-pro-max` folder installed some other way (for example by `uipro init`) is never replaced or removed.
- **Lint and format.** The skill's Python keeps its upstream style. The installer writes a `ruff.toml` with `exclude = ["*"]` into the vendored folder, so `ruff check .` and `ruff format --check .` (the gate's and the project's own) skip it without any change to your ruff settings.
- **Not covered:** the skill has no Dash, Plotly or Streamlit stack, so for those only its design, UX, colour and typography searches apply.

## Recommended setup per repo

These settings are based on each repo's current folder layout.

| Repo | Install command | Folder mappings (`standards.paths`) |
| --- | --- | --- |
| `aic-energy-forecast` | `--domains forecasting,energy` | `data/socioeconomic/**` → economics |
| `strategic-energy-planning` | `--domains energy,economics --ui` | `sep_models/demand/**`, `drivers/**` → forecasting; `optim/**`, `times/**`, `supply/**` → optimization; `coupling/**` → forecasting, optimization; `packages/sep-ingest/**` → documents-ai, data-engineering, data-quality; `packages/sep-app/**` → visualization, ui |
| `fnb-forecast` | `--domains forecasting,economics` | None needed |
| `DigitalTwin` (TwinSphere) | `--domains energy` | `src/digitaltwin/forecasting/**`, `physics/**` → forecasting; `prescriptive/**` → optimization |

SEP folder paths sit under `packages/sep-models/src/`; write them in full in the config.

Two follow-ups for AIC:

- [ ] Lag World Bank, IMF and FRED features by their publication delay; forward-filled annual values are not known during the year they describe.
- [ ] Move the incident narratives in `CLAUDE.md` (98 KB, about 24,600 tokens loaded every session) into ADRs and the standards files, leaving one-line pointers. The `context-budget` check flags this until it drops under 30 KB.

## Troubleshooting and FAQ

**Claude can't push.** The committed code has not passed the full gate, or the push was chained after a commit. Run `node tools/quality-gate.mjs` on the committed state, then `git push` as its own command.

**Claude can't commit.** It is on a protected branch. Create a feature branch first: `git switch -c feature/<name>`.

**The new setup isn't active.** Start a new chat or reload the VS Code window; settings, skills and imports load at session start.

**A gate check fails with "tool not installed".** Install uv (and optionally gitleaks). Locally a missing tool is skipped; in CI it fails.

**The first full gate is slow.** The first run downloads pinned tools; later runs use the cache (full gate about 10–50 s).

**Too many drift warnings.** Add `[arch-ok]` to a commit message when nothing architectural changed, or narrow the `drift.patterns` in the gate config.

**An existing repo fails many checks on day one.** Existing code starts at lenient levels; if something still blocks, set that check to `warn` in the gate config and tighten it later.

**`ignored-sources` warns about my files.** A `.gitignore` entry hides code. Ignore data by extension (`data/**/*.csv`) instead of a whole folder, or add the path to `ignoredSources.allow` if it is meant to stay local.

**Claude Code warns that the workspace is not trusted, or asks to approve gate commands.** In a workspace Claude Code does not yet trust (a first run, or `claude -p` in CI), the project's `permissions.allow` entries are ignored, so `node tools/quality-gate.mjs` and the allowed git commands ask for approval. The hooks still run: a live test of an untrusted repo still denied an `opus` dispatch. Accept the trust dialog once in an interactive session, or set `hasTrustDialogAccepted` for the project, and the allow entries apply.

**The skill says the project did not load.** The `hybrid-workflow` skill checks that `.claude/hooks/dispatch-guard.mjs` exists relative to the working directory. If it does not, Claude Code was started outside the repo folder, so its hooks are not loaded, and neither are its agents. Starting it from a subfolder of the repo counts too: in a live test, a session launched from `tools/` did not load the project's hooks, and an `opus` dispatch with no marker went through; its agents still loaded there. Restart it in the repo folder.

**The Superpowers plugin didn't install from project settings.** A known Claude Code issue; install it manually with `claude plugin install superpowers@claude-plugins-official`.

**I need to force-push or reset.** Run it yourself in your own terminal; the hook only restricts Claude.

**The installer printed KEEP for a skill.** A folder in `.claude/skills` (or `~/.claude/skills` with `--global`) has the name of one of the workflow's skills but was not installed by this script, so it was left alone. Rename your folder if you want the workflow's version.

**The installer printed ACTION for my CI file.** CI files are yours once created, so the installer does not edit them. The note says what a newer version would have added, such as the docs job or the exact `setup-uv` version.

**Will re-running overwrite my edits?** No. Owned files are only regenerated with `--force`; your own skills, rules and `CLAUDE.md` content are never touched.

**How do I check which standards are loaded?** Run `/memory` in Claude Code.

**Claude's Read was denied as too large.** The read-guard hook works as intended: Claude should Grep for the section and Read it with offset and limit. Raise `readGuard.maxKB` in the gate config if the limit is too tight for the repo.

**`impl-record` warns on a small fix.** Source files changed on the branch without a record change. For a typo or one-line fix, add `[docs-ok]` to a commit message. For real work, run the `implementation-record` skill and commit the section.

**`docs-build` warns.** The site failed to build in strict mode, usually because of a broken link; the gate output names the file and line. Fix the link, or run `node tools/quality-gate.mjs --docs-build` to see the full build output.

**`context-budget` warns.** The files loaded every session are over budget. Move detail from `CLAUDE.md` into `docs/`, or scope a standard or rule to the folders it applies to (`standards.paths` in the gate config, or `paths:` frontmatter in a `.claude/rules` file).

## Command reference

| Command | What it does |
| --- | --- |
| `node hybrid_workflow.mjs` | Set up or refresh the current repo (keeps its remembered mode) |
| `--local` | The same per-repo run, named explicitly; cannot be combined with `--global` |
| `--global` | Install skills to `~/.claude/skills` and the rules shared by all projects to `~/.claude/rules`; once per machine |
| `--full` / `--minimal` | Switch mode; remembered per repo |
| `--domains a,b` | Standards loaded every session; `--domains none` clears |
| `--vcs github\|gitlab\|both\|none` | Which CI to generate (default: detected from `origin`) |
| `--pilot` | Add the pilot log, protocol and report script |
| `--ui` / `--no-ui` | Add or remove the `ui-ux-pro-max` design skill; remembered per repo |
| `--update-skills` | Re-vendor the third-party skills (Pocock's, and `ui-ux-pro-max` if installed) at the latest upstream commit |
| `--force` | Regenerate owned files that already exist |
| `--help` | Show all options |
| `node tools/quality-gate.mjs` | Full gate; records the push stamp on success |
| `node tools/quality-gate.mjs --quick` | Fast checks before each commit, including the context budget and the tests the edit affects |
| `node tools/plan-waves.mjs <plan>` | Group a plan's tasks into waves that can run at the same time, and check its wave table |
| `node tools/quality-gate.mjs --only a,b` | Run selected checks |
| `node tools/quality-gate.mjs --drift` | Architecture drift report |
| `node tools/quality-gate.mjs --docs-build` | Build the documentation site into `site/` |
| `uvx zensical@<version> serve` | Live preview of the documentation site |
| `npm test` (in the installer's folder) | Run the installer's own tests |
| `node tools/pilot-report.mjs` | Pilot summary and verdict |
| `npx likec4 start docs/architecture` | Live architecture preview |
| `/memory`, `/hooks` | In Claude Code: show loaded memory and rules, and registered hooks |
