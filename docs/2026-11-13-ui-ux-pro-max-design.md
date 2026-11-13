# Opt-in UI/UX design skill (ui-ux-pro-max)

Date: 2026-11-13. Status: approved by the owner in conversation, being implemented on `feat/ui-ux-pro-max`.

## Goal

Projects with a user interface (dashboards, web apps, reports with pages) get design guidance from the open-source [ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) skill (MIT). Projects without one get nothing, and even where it is installed it loads only for tasks that change how something looks or is used.

## What the upstream skill is

- `SKILL.md` (about 220 lines) plus a stdlib-only Python search engine (`scripts/search.py`, no network, no dependencies) over about 3 MB of CSV data: styles, palettes, font pairings, UX guidelines, chart types, stack guidelines.
- `--design-system` returns a whole design direction; `--domain ux|chart|color|typography|...` answers one concern; `--persist --output-dir <root>` writes `design-system/<slug>/MASTER.md` and per-page overrides, never overwriting MASTER.md without `--force`.
- Its own install routes do not suit us: the plugin installs seven skills and floats with upstream; the npm CLI needs Node globally and downloads releases. The repo's own `.claude/skills/ui-ux-pro-max/SKILL.md` calls its script through `${CLAUDE_PLUGIN_ROOT}`, which exists only in plugin installs.

## Design

1. **Opt-in flag, remembered.** `--ui` vendors the skill into `.claude/skills/ui-ux-pro-max/` and records `workflow.ui: true` in `tools/quality-gate.config.json`; later runs keep it. `--no-ui` removes the vendored copy and records `false`. Default: off. `--minimal` removes it like the other workflow skills.
2. **Pinned vendoring.** Shallow-fetch the release tag's commit (v2.15.0, `a38d04c`), copy only `.claude/skills/ui-ux-pro-max/` and the `LICENSE`, and write `.claude/skills/ui-ux-pro-max/VENDORED.json` (source, commit, licence, date). `--update-skills` moves it to upstream HEAD, like the Pocock skills. A run with the pin unchanged and the folder present does nothing.
3. **Path rewrite.** In every `.md` file of the copy, replace `${CLAUDE_PLUGIN_ROOT}/.claude/skills/ui-ux-pro-max/scripts/search.py` with the repo-relative `.claude/skills/ui-ux-pro-max/scripts/search.py`. The installer warns if any `CLAUDE_PLUGIN_ROOT` remains afterwards (upstream changed its layout).
   - **Out of the project's lint.** The copy gets a `ruff.toml` with `exclude = ["*"]`. Ruff uses the nearest config per folder, so the project's `ruff check .` and `ruff format --check .` skip it with or without a root config (checked with ruff 0.16.10). Without it, SEP's lint reported 80 findings in the vendored scripts.
4. **Never destroy a user's copy.** A `ui-ux-pro-max` folder without our `VENDORED.json` (for example one installed by `uipro init`) is kept and reported, never replaced or removed.
5. **Permission.** With `--ui`, `.claude/settings.json` allows `Bash(python .claude/skills/ui-ux-pro-max/scripts/search.py:*)` and the `python3` and `py -3` spellings, so auto mode does not block the search script as outside code.
6. **A `ui` standards domain.** `docs/standards/ui.md` (written once, the user's to edit) holds the precedence rule and the workflow below. `ui` joins the known domains, so a project can map its UI folder to it under `standards.paths` and get it only when working there.
7. **Workflow routing** in the `hybrid-workflow` skill, conditional on a UI task and on the skill being installed:
   - Design: if the spec already defines the visual design, write `docs/design-system/<slug>/MASTER.md` from the spec and do not run `--design-system`. Otherwise generate a draft with `--design-system`, show it to the user, and persist it with `--output-dir docs` only after approval; put adopted tokens and choices into the spec. Use the `ux` domain searches in both cases.
   - Why: a trial on SEP (query "government energy planning executive dashboard", density 8) returned a dark glassmorphism theme, green accent, Fira Code headings and a "Start trial" landing pattern, against spec §8.6's light, navy-only, system-font design. Its accessibility and interaction checks were the useful part.
   - Execute: before building a page, read MASTER.md and that page's override file.
   - Review: a diff that touches UI is checked against MASTER.md and the skill's pre-delivery checklist.
8. **Precedence**, stated in `ui.md` and the skill routing: spec, then `docs/standards/` (`ui.md`, `visualization.md`), then `docs/design-system/<slug>/MASTER.md`, then search results. Search results are suggestions.

## Not in scope

- `--global --ui` (installing into `~/.claude/skills`): per-project pins are easier to reproduce; add later if needed.
- The upstream brand, banner, slides and design skills.

## Tests

`test/ui-skill.test.mjs`: default install has no skill; `--ui` vendors it with the lock file and licence, no `CLAUDE_PLUGIN_ROOT` left, and the permissions; the choice is remembered; `--no-ui` removes it; `--minimal` removes it; a foreign folder is kept by every path; `ui.md` exists and `ui` is a known domain; the hybrid-workflow skill carries the routing; help, manual and guide mention `--ui`.
