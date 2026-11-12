# Hybrid workflow installer

One installer, `hybrid_workflow.mjs`, that sets up a repository for disciplined AI-assisted development with Claude Code. The full description is in [Hybrid Workflow Setup and User Guide.md](Hybrid%20Workflow%20Setup%20and%20User%20Guide.md).

This folder is the master copy. Run the installer from here so every repository gets the same version:

```bash
node /path/to/hybrid-workflow/hybrid_workflow.mjs --global   # once per machine: shared rules and skills
node /path/to/hybrid-workflow/hybrid_workflow.mjs --local    # once per repository (the default)
```

## Changing the installer

The installer is one self-contained file with embedded templates, so it can be copied anywhere and run with Node alone. Keep it that way.

Every change starts with a test. The tests run the installer and the quality gate it generates inside throwaway repositories and a throwaway home folder; they never touch a real repository.

```bash
npm test
```

The first run downloads the pinned third-party skills once and caches them under `test/.cache/` (ignored by git). Tests that build the documentation site need `uv`.

Work on a branch and merge into `main` yourself. Tag or note the date in the guide when you share a new version with others.
