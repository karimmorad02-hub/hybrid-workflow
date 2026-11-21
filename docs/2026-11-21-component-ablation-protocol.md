# Component ablation protocol

Date: 2026-11-21. Status: draft for the owner's decision. Nothing here is built yet.

## Question

The existing pilot (`docs/pilot/README.md` in an installed repo) compares the whole full workflow with the minimal one. It cannot say which part of the full workflow earns its cost. This protocol measures one component at a time: what it costs, and what it catches that nothing later would have caught.

The method follows Anthropic's own harness work, which removed components one at a time and kept only those that still mattered ([Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps)): every component encodes an assumption about what the model cannot do, and that assumption can go stale as models change.

## What the sample size allows

Six real tasks give a direction, not proof (the pilot's own caveat). Two further facts make a naive "run each component off and on" study weak:

- The same agentic task can vary up to 30 times in tokens between runs ([How Do AI Agents Spend Your Money?](https://arxiv.org/abs/2604.22750)). One run per arm tells little. Use at least 3 repeats per arm and report the range.
- Reviewers overlap only partly: in one study two reviewers caught 41.2% of the same planted errors ([2610.01471](https://arxiv.org/abs/2610.01471)). So a component's value is its marginal catch, what it finds that the later stages do not, not its raw finding count.

The protocol therefore starts with measurements that need no new tasks, and runs arms only for the components that justify it.

## Components

Cost sources are measured in Phase A; none is assumed here. "Off switch" says how a component is disabled for an arm. Today no switch exists for most of them (see Build list).

| Component | What it is supposed to prevent | Off switch | Ablate by |
|---|---|---|---|
| plan-checker | A plan that cites code which does not exist | skip the dispatch | Phase B, then C |
| Per-task reviewer | Spec drift and quality defects reaching the branch | skip the dispatch | Phase B, then C |
| Specialist reviewers (ML, security) | Leakage, unit and security errors tests miss | skip the dispatch | Phase B |
| code-simplifier pass | Unreadable code after execution | skip the step | Phase B, then C |
| Implementation record and slice diagram | A slice nobody else can understand | skip the step | Phase A cost only; value is not measurable by defects |
| architecture-sync | A model that drifts from the code | skip the step | Phase A cost only |
| compound-learnings and `LESSONS.md` | Repeating a past mistake | empty `LESSONS.md` for the arm | Live pilot only (it changes later tasks) |
| implementer-gate hook | A lint or format failure costing a review round | `implementerGate.enabled: false` (exists) | Phase C |
| dispatch-guard, `cacheTtl`, `omitClaudeMd` | Cost only | config (exists) | Phase C, cost only |
| Brainstorm, spec approval | Building the wrong thing | cannot be run headless | Not ablated: audit past slices instead (Phase B) |

## Phase A: cost attribution from existing sessions (no new work)

Each subagent already writes its own transcript with per-request token usage, model and agent id, under `~/.claude/projects/<project>/<session>/subagents/`. A headless run also reports `total_cost_usd`, `duration_ms`, `num_turns` and `subagent_stats`.

1. Run the read-only script `scripts/transcript-cost.mjs` (built; `--by-model` splits each group by the model that answered) that, for the sessions of a slice, totals input, cache and output tokens by subagent type (`task-implementer`, `task-reviewer`, `plan-checker`, the specialist reviewers, the diagram agent) and by main thread. Report tokens and share of the slice's total.
2. Run it over the last 5 to 10 completed slices in the repos that use the workflow.
3. Output: one table, component by cost share. The guide's earlier measurement (26 sessions, subagents 69% of input tokens) is the baseline to compare against.

Rule: a component is only a candidate for Phase C if it takes at least 5% of a slice's tokens or wall time. Smaller ones are kept without further study. This threshold is a proposal.

### First Phase A result (2026-11-21)

`aic-forecast-product`, 17 sessions, Nov 17 to 21, priced with `--cost --by-model` at list prices (`scripts/model-prices.json`, read from the pricing page on 2026-11-21). In that data Opus 5.5 costs exactly twice Sonnet 5.5 in every price category. A subscription is not billed this way, so the dollars are a relative measure.

| Group | Est. cost | Share |
|---|---|---|
| Whole set | about $397 | 100% |
| Opus (all roles) | about $326 | 82% |
| `task-implementer` on opus (20 of 48 agents) | about $156 | 39% |
| Main thread on opus | about $116 | 29% |
| `task-implementer` on sonnet (28 agents) | about $46 | 12% |
| `task-reviewer` on opus (17 of 63 agents) | about $32 | 8% |
| `plan-checker`, ML and security reviewers | about $8 | 2% |

- **Model choice is the largest cost lever, larger than any review stage.** If the 20 opus implementers had run on sonnet at the same token counts, the estimate drops by about $78 (20%). The same-token-count assumption is unproven: sonnet may take more turns, and the tasks differ.
- **The plan, not the controller, chose which tasks ran on opus, and the plans gave no reasons.** In the third slice the 9 opus dispatches matched the plan's `[opus]` headings exactly, and the plan marked 10 of its 24 tasks with no reason for any of them. In the second slice the plan had no marks and the controller put 3 implementers on opus ad hoc ("multi-file integration", which is not the rule's definition of hard). In the first, several dispatches give reasons that match the rule (leak-critical work), while the fix waves give none.
- **The 1-hour cache for implementers was a net loss and is reverted.** Estimated on the same 49 implementers: writing at 1 hour costs about $49 more across every written token, while the re-writes it avoids after 50 pauses of 5 to 60 minutes are worth about $24, a net of about −$25. The estimate is rough (re-written tokens are inferred from the cache-creation spike after a gap), but the direction is clear. The default is 5 minutes for every agent; `1h` stays available per role.
- **A description marker alone checks nothing.** The `[hard]` marker in a dispatch is typed by the controller that chose opus. The `dispatch-guard` now also checks the slice's plan for it, and the skill and `plan-checker` require a `Why hard:` line per mark. Whether this lowers the opus share is not measured yet: compare the opus share of cost in the next slices with the 82% above.
- **One session ran with the wrong working directory,** so project hooks and agents were not loaded and reviewers were dispatched as general-purpose (the ledger says so). A hook cannot warn about being absent.

## Phase B: marginal catch from existing and ongoing work

For every finding any review stage raises, log one row in `docs/pilot/findings.csv`:

`slice, task, component, severity, finding, first_caught_by, would_later_stage_catch, fixed`

- `component`: which stage raised it (plan-checker, task-reviewer, ml-reviewer, security-reviewer, final-review, gate, user, post-merge).
- `would_later_stage_catch`: `yes` if a later stage independently raised the same issue (cite where), `no`, or `unknown`. Never guess: use `unknown`.
- Fill it retroactively from `.superpowers/sdd/*/` review reports and `docs/implementation/` records, then keep filling it going forward.
- Tools: `docs/2026-11-21-findings-extraction-brief.md` is the brief for a read-only agent per slice, and `scripts/findings-summary.mjs` validates the CSVs and totals them per stage (`--tasks <n>` gives serious sole catches per 10 tasks). Extracted findings are checked by sampling: every quote must appear at its stated source line, and the serious rows are read by a person.
- Severity is the reviewer's own word (Critical, Important, Minor). "spec ❌" marks spec non-compliance, not severity; treating it as a blocker inflated the first extraction.

Output per component: findings, blocker and major count, share that no later stage caught, share fixed. Rows marked `unknown` are reported separately, not folded into either side.

### First Phase B result (2026-11-21)

One repository (`aic-forecast-product`), three slices, 47 reviewed tasks (19, 13 and 15), 460 findings extracted from the ledgers by read-only agents. All 460 quotes appear verbatim at their stated source lines. Severity is the reviewer's own word, after correcting the first extraction, which had treated "spec ❌" as a blocker (6 rows moved to major).

| Stage | Findings | Serious (blocker or major) that no other stage raised | Per 10 tasks |
|---|---|---|---|
| task-reviewer | 313 | 34 | 7.2 (slices: 11.6, 5.4, 3.3) |
| final-review | 17 | 5 | 1.1 |
| re-review | 30 | 2 | 0.4 |
| ml-reviewer, security-reviewer | 30 | 6 | 0.6 each |
| preflight | 13 | none rated | not rated |
| gate-or-tests | 18 | 0 | 0 |

Reading the result against the decision rules:

- **task-reviewer meets the keep rule** (at least 1 per 10 tasks) in every slice, so it needs no Phase C study. A human read of 14 of its 34 serious rows found 11 real code or behaviour defects, 2 documentation errors and 1 plan-mandated test warning.
- **The others are not settled.** Their counts are small (a handful of rows), and they cost under 5% of tokens, so the protocol keeps them without study.
- **The pre-flight scan in these ledgers was the controller's own, before the plan-checker agent existed,** and carries no severity words. It says nothing about the plan-checker.

What this does not show:

- "Sole catch" means no other stage raised the same finding. It is not a counterfactual: a defect another stage would have found later still counts as a sole catch if that stage did not write it down.
- Severity is the reviewer's judgment, and 38 rows have none.
- The model-study extraction marked `also_raised_by` as `none` on all 104 rows after saying it had not read the other sources, so that column is unverified for that slice. Its ledger also ends before any final review, so there was little to cross-check against. The other two extractions searched and recorded the repeats they found.
- One repository and one author's reviewers. Results from other projects may differ.

## Phase C: arm-based runs on frozen tasks

Only for components that pass the Phase A threshold and whose Phase B catch rate is low or unclear.

1. **Task set.** Pick 4 completed tasks of tier S or M with a known start commit, a passing end state, and a test that fails at the start commit. Where a task had a post-merge defect, prefer it. Record the repo, commit and test command for each.
2. **Arms.** One baseline arm (current full workflow) and one arm per component with only that component off. Everything else identical: Claude Code version, model, effort, installer version (freeze at a tag), starting commit.
3. **Runs.** Headless (`claude -p --output-format json --max-turns <n> --max-budget-usd <n>`), at least 3 repeats per task per arm. Alternate arm order between repeats. Start each run from a clean checkout of the start commit with an empty `LESSONS.md`. Headless cannot exercise human approval, so the spec is given as part of the prompt; this tests execution and review only.
4. **Record per run:** `total_cost_usd`, `duration_ms`, `num_turns`, test pass or fail, quick and full gate result, review findings raised and fixed, and whether a defect seeded or known from the task's history survived to the end.
5. **Scoring is mechanical.** Pass or fail comes from the task's test and the gate, not from a person's impression. People over-estimate their own speedup ([METR, 2025](https://arxiv.org/abs/2507.09089)), so wall time is always the measured value.

Run count per component: 4 tasks × 3 repeats × 2 arms = 24 runs. Cost of a run is unknown until Phase A and a pilot run measure it; set the budget from those, not before.

## Live pilot extension (human-gated parts only)

For compound-learnings, brainstorm and spec approval, use real tasks and the existing pilot kit. Add `ablate` as a pilot-log column (`none` or a component name), pair similar tasks, alternate order, and keep rows open two weeks for post-merge defects. Only about 6 tasks are realistic, so treat the result as a direction.

## Decision rules

Fixed before any data is collected. All thresholds are proposals for the owner to change.

| Evidence | Decision |
|---|---|
| Component under 5% of tokens and time | Keep, no study |
| Raised a blocker or major finding that no later stage would have caught, at least once per 10 tasks | Keep |
| Over 15 tasks with zero such findings and cost share of 5% or more | Make it optional (tier L only), then re-test |
| Phase C: arm without it matches baseline on tests, gate and surviving defects across all repeats, and is cheaper | Remove or make optional |
| Phase C: arm without it is worse on any mechanical check in at least 2 of 3 repeats of a task | Keep |
| Results disagree between repeats | Needs more data; do not decide |

Report ranges and every run, not only means. No p-values: the samples are too small.

## Confounds and controls

- **Harness changes mid-study.** Freeze the installer at a tag; record `claude --version` and the model for every run.
- **Learning loop contamination.** `compound-learnings` writes `LESSONS.md`, which changes later tasks. Reset it per run in Phase C.
- **Prompt cache.** A warm cache lowers cost for later runs. Alternate arms and note cache state; compare cost with cache reads separated.
- **Task difficulty.** Same tasks across arms, so difficulty cancels in the comparison.
- **Model change.** A new model can change every result. Re-run the baseline arm after a model switch before trusting old numbers.
- **Seeded and known defects are few.** A component that catches nothing in 4 tasks may simply have had nothing to catch. That is why Phase B (over many tasks) comes first.

## Build list (not started)

1. `scripts/transcript-cost.mjs`: read-only cost attribution (Phase A). Done.
2. `workflow.ablate` in the gate config: a list of step names the `hybrid-workflow` skill must skip, so an arm needs no edits to the skill.
3. `findings.csv` template and a `pilot-report.mjs` section for it (Phase B).
4. An `ablate` column in `pilot-log.csv` and a per-component section in the report.
5. A runner script for Phase C that sets up the clean checkout, runs the arms headless and writes one CSV.

Each is a separate change, tests first, with the installer's existing test style.

## Open decisions for the owner

1. Which repos and which 4 tasks for Phase C (needs completed tasks with a failing-then-passing test).
2. Whether the proposed thresholds (5% cost share, one catch per 10 tasks, 15 tasks of zero catch) are the ones you would act on.
3. A budget ceiling per run and in total, after Phase A gives real numbers.
4. Whether headless-only ablation is acceptable for the execution and review components, with the human-gated steps handled by the live pilot.
