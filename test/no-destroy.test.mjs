// The installer must never delete, empty or overwrite something it did not create.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { commitAll, fakeHome, fullInstall, has, makeRepo, read, runGate, runInstaller, seedVendored, write } from './helpers.mjs';

const MINE = '---\nname: implementation-record\ndescription: My own skill with the same name.\n---\n\nMine.\n';

test('an existing site/ folder gets no docs scaffold, and a build cannot empty it', () => {
  // Zensical empties its output folder on every build. A repo may already keep
  // something of its own in site/ (a website, a Python package named site).
  const repo = makeRepo();
  write(repo, 'site/keep.txt', 'precious\n');
  write(repo, 'site/pkg/module.py', 'X = 1\n');
  commitAll(repo, 'my site folder');
  seedVendored(repo);
  const r = runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /(\d+)\/\1 checks passed/);
  assert.ok(!has(repo, 'zensical.toml'), 'no scaffold may be written next to an existing site/');
  assert.match(r.out, /site\/ folder exists/);
  assert.doesNotMatch(read(repo, '.gitignore'), /^\/?site\/$/m, 'the existing site/ must not become ignored');

  const build = runGate(repo, ['--docs-build']);
  assert.equal(build.code, 0, build.out);
  assert.match(build.out, /nothing to build/);
  assert.equal(read(repo, 'site/keep.txt'), 'precious\n');
  assert.equal(read(repo, 'site/pkg/module.py'), 'X = 1\n');
});

test('the site output folder is ignored only at the repo root, and only with the scaffold', () => {
  const full = fullInstall();
  const lines = read(full, '.gitignore').split('\n');
  assert.ok(lines.includes('/site/'), 'full mode should ignore /site/');
  assert.ok(!lines.includes('site/'), 'an unanchored site/ would hide src/any/site/ too');

  const minimal = makeRepo();
  runInstaller(minimal, ['--minimal', '--vcs', 'none']);
  assert.doesNotMatch(read(minimal, '.gitignore'), /^\/?site\/$/m, 'minimal mode builds no site');
});

test('mkdocs.yaml counts as an existing docs site, like mkdocs.yml', () => {
  const repo = makeRepo();
  write(repo, 'mkdocs.yaml', 'site_name: Mine\n');
  runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.ok(!has(repo, 'zensical.toml'));
});

test('a project skill named like the new managed skill is kept, in full and in minimal mode', () => {
  const repo = makeRepo();
  write(repo, '.claude/skills/implementation-record/SKILL.md', MINE);
  write(repo, '.claude/skills/implementation-record/notes.md', 'my notes\n');
  seedVendored(repo);
  const full = runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.equal(full.code, 0, full.out);
  assert.equal(read(repo, '.claude/skills/implementation-record/SKILL.md'), MINE);
  assert.match(full.out, /KEEP.*implementation-record/);

  const minimal = runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.equal(minimal.code, 0, minimal.out);
  assert.equal(read(repo, '.claude/skills/implementation-record/SKILL.md'), MINE);
  assert.equal(read(repo, '.claude/skills/implementation-record/notes.md'), 'my notes\n');
});

test('--global keeps a home-folder skill named like the new managed skill', () => {
  const home = fakeHome();
  seedVendored(home.dir);
  write(home.dir, '.claude/skills/implementation-record/SKILL.md', MINE);
  const r = runInstaller(makeRepo(), ['--global'], home.env);
  assert.equal(r.code, 0, r.out);
  assert.equal(read(home.dir, '.claude/skills/implementation-record/SKILL.md'), MINE);
  assert.match(r.out, /KEEP.*implementation-record/);
});

test('the installer still refreshes its own copy of the skill', () => {
  const repo = fullInstall();
  const file = '.claude/skills/implementation-record/SKILL.md';
  const original = read(repo, file);
  assert.match(original, /Managed by hybrid_workflow\.mjs/);
  write(repo, file, original.replace('## Rules', '## Rules (stale)'));
  runInstaller(repo, ['--vcs', 'github']);
  assert.equal(read(repo, file), original, 'a managed copy should be refreshed');
});

test('--global keeps home-folder skills named like the vendored ones', () => {
  // No VENDORED.json: these four folders were not installed by this script.
  const home = fakeHome();
  seedVendored(home.dir);
  const skills = path.join(home.dir, '.claude', 'skills');
  fs.rmSync(path.join(skills, 'VENDORED.json'));
  fs.writeFileSync(path.join(skills, 'handoff', 'SKILL.md'), 'my own handoff\n', 'utf8');
  const first = runInstaller(makeRepo(), ['--global'], home.env);
  assert.equal(first.code, 0, first.out);
  assert.equal(fs.readFileSync(path.join(skills, 'handoff', 'SKILL.md'), 'utf8'), 'my own handoff\n');
  assert.match(first.out, /KEEP.*handoff/);
  const second = runInstaller(makeRepo(), ['--global'], home.env); // and it stays kept
  assert.equal(second.code, 0, second.out);
  assert.equal(fs.readFileSync(path.join(skills, 'handoff', 'SKILL.md'), 'utf8'), 'my own handoff\n');
});

test('an existing CI workflow without the docs job gets a notice, and is left as it is', () => {
  const repo = makeRepo();
  const old = 'name: Quality Gate\njobs:\n  gate:\n    steps:\n      - uses: astral-sh/setup-uv@v10\n      - run: node tools/quality-gate.mjs --ci\n';
  write(repo, '.github/workflows/quality-gate.yml', old);
  seedVendored(repo);
  const r = runInstaller(repo, ['--full', '--vcs', 'github']);
  assert.equal(r.code, 0, r.out);
  assert.equal(read(repo, '.github/workflows/quality-gate.yml'), old);
  assert.match(r.out, /ACTION.*docs job/);
  assert.match(r.out, /ACTION.*setup-uv@c18668ad3cf93ea998bef934396af7bb5c839dc7 \(v10\.2\.0\)/);
});
