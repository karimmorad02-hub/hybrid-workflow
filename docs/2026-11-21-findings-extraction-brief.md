# Brief: extract review findings from one slice's SDD folder

Used by Phase B of `docs/2026-11-21-component-ablation-protocol.md`. Give it to one read-only agent per slice, then check the output with `node scripts/findings-summary.mjs`. Replace the absolute paths below with the target repository and an output location. Verify a sample of rows against the sources yourself before trusting the totals.

You are doing read-only extraction. Do not modify, create or delete anything under /Users/karimmorad/Projects/aic-forecast-product. Write your one output file to the path you are given.

## Input
A folder `/Users/karimmorad/Projects/aic-forecast-product/.superpowers/sdd/<slice>/`. It holds a ledger (`progress.md`, a free-text log the controller wrote), per-task `*-brief.md` and `*-report.md` files, sometimes `final-review-findings.md`, `fix-wave-*.md`, `resume.md`. Ignore `*.diff`, `*.log`, `*.png` unless a finding's status can only be settled there. Read the ledger fully (in parts with offset and limit if large), then whatever other file a finding points to. The ledger formats differ between slices; adapt.

## What counts as a finding
A problem that a REVIEW OR CHECK STAGE raised: a per-task review, a scoped re-review after a fix round, the pre-flight / plan check, a whole-branch (final) review, a specialist reviewer, a gate or test failure the controller recorded as a finding. Do NOT count: the implementer's own notes ("DONE_WITH_CONCERNS" concerns), controller rulings that were not triggered by a finding, status lines, or tasks the ledger says had no review. Include minor and "deferred" findings.

## Output: CSV, header exactly
`slice,task,component,severity,finding,fixed,also_raised_by,source,quote`

- `slice`: the folder name.
- `task`: task id as the ledger writes it (e.g. `6`, `8c`), or `branch` for a whole-branch finding, or `plan` for a pre-flight finding.
- `component`, exactly one of: `preflight` (plan check before execution), `task-reviewer` (per-task review), `re-review` (scoped re-review after a fix round), `final-review` (whole-branch review), `ml-reviewer`, `security-reviewer`, `gate-or-tests`, `other-stage`. If the ledger does not say which stage raised it, use `unknown`.
- `severity`: use the source's own severity word. `blocker` = Critical or blocker. `major` = Important or major. `minor` = minor, nit, or a deferred note. A "spec ❌" marks spec non-compliance, which is a different axis from severity: it is not a blocker by itself; with no severity word on the line, use `major`. If the source gives no severity and no ❌, use `unknown`.
- `finding`: at most 25 words, plain words, what was wrong. Do not add detail the source lacks.
- `fixed`: `yes` (the ledger or a report says a fix was committed or the plan was corrected), `no` (explicitly dismissed or "not fixed"), `deferred` (explicitly deferred to later or to the final review), `unknown` (the sources do not say).
- `also_raised_by`: stages that independently raised the SAME issue elsewhere in the sources, comma-separated from the component list above. Write `none` only if you searched the other stages' sources for the same issue (the final-review file, fix-wave reports, later ledger lines, specialist reports) and found no other stage raising it. If you did not read those sources, write `unknown`. A fix that merely resolves the finding is not an independent raise. Do not write `none` for every row by default.
- `source`: `file:line` of the line where the finding is stated.
- `quote`: a verbatim excerpt of at most 25 words from that line. It must be copy-pasted text, not paraphrase. Quote with double quotes and double any inner double quote. Never put a newline in a field.

One row per distinct finding. A finding repeated across rounds is one row. Quote a finding only once even if the ledger restates it.

## Rules
- Extract only what the text states. If a field cannot be settled, write `unknown`. Do not infer intent or outcome.
- Do not count findings from slices other than yours.
- Verify before you finish: every `quote` must appear verbatim at `source`. Spot-check at least 10 of your rows with grep and fix any that fail.
- Your final reply, under 25 lines: the output path, the row count, counts by component and by severity, how many rows have `fixed` or `also_raised_by` set to `unknown`, and anything in the source that you could not interpret. No other prose.
