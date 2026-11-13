// The opt-in UI/UX design skill (ui-ux-pro-max), vendored at a pinned commit with --ui.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { HW, fullInstall, has, makeRepo, read, runInstaller, saveUiSkill, seedUiSkill, seedVendored, write } from './helpers.mjs';

const SKILL = '.claude/skills/ui-ux-pro-max';
const SCRIPT = '.claude/skills/ui-ux-pro-max/scripts/search.py';
const PERMS = [`Bash(python ${SCRIPT}:*)`, `Bash(python3 ${SCRIPT}:*)`, `Bash(py -3 ${SCRIPT}:*)`];

const settings = (repo) => JSON.parse(read(repo, '.claude/settings.json'));
const gateCfg = (repo) => JSON.parse(read(repo, 'tools/quality-gate.config.json'));

function mdFiles(dir) {
  return fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => f.endsWith('.md'));
}

// A repo installed with --ui. Uses the cached copy after the first fetch.
function uiInstall(extra = []) {
  const repo = makeRepo();
  seedVendored(repo);
  seedUiSkill(repo);
  const r = runInstaller(repo, ['--full', '--vcs', 'none', '--ui', ...extra]);
  assert.equal(r.code, 0, r.out);
  saveUiSkill(repo);
  return { repo, out: r.out };
}

test('without --ui no design skill or permission is installed, but the ui standard is', () => {
  const repo = fullInstall();
  assert.ok(!has(repo, SKILL));
  for (const p of PERMS) assert.ok(!settings(repo).permissions.allow.includes(p), p);
  assert.ok(has(repo, 'docs/standards/ui.md'));
  assert.match(read(repo, 'docs/standards/README.md'), /`ui\.md`/);
});

test('--ui vendors the skill at the pin, with licence, lock, local script paths and permissions', () => {
  const { repo } = uiInstall();
  for (const f of ['SKILL.md', 'scripts/search.py', 'scripts/core.py', 'data/products.csv', 'LICENSE', 'VENDORED.json']) {
    assert.ok(has(repo, `${SKILL}/${f}`), `${f} missing`);
  }
  const lock = JSON.parse(read(repo, `${SKILL}/VENDORED.json`));
  assert.equal(lock.source, 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill');
  assert.match(lock.commit, /^[0-9a-f]{40}$/);
  assert.equal(lock.license, 'MIT');
  for (const f of mdFiles(path.join(repo, SKILL))) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /CLAUDE_PLUGIN_ROOT/, f);
  }
  // Commands must start with the unquoted path, or the permission rules do not match them.
  assert.ok(read(repo, `${SKILL}/SKILL.md`).includes(`python ${SCRIPT} `));
  assert.ok(!read(repo, `${SKILL}/SKILL.md`).includes(`"${SCRIPT}"`));
  for (const p of PERMS) assert.ok(settings(repo).permissions.allow.includes(p), p);
  assert.equal(gateCfg(repo).workflow.ui, true);
});

test('the --ui choice is remembered, and an unchanged pin is not fetched again', () => {
  const { repo } = uiInstall();
  const again = runInstaller(repo, ['--vcs', 'none']);
  assert.equal(again.code, 0, again.out);
  assert.ok(has(repo, `${SKILL}/SKILL.md`));
  assert.match(again.out, /PINNED.*ui-ux-pro-max.*unchanged/);
});

test('--no-ui removes the vendored skill and its permissions, and remembers that', () => {
  const { repo } = uiInstall();
  const off = runInstaller(repo, ['--vcs', 'none', '--no-ui']);
  assert.equal(off.code, 0, off.out);
  assert.ok(!has(repo, SKILL));
  for (const p of PERMS) assert.ok(!settings(repo).permissions.allow.includes(p), p);
  assert.equal(gateCfg(repo).workflow.ui, false);
});

test('--minimal removes the vendored skill; --full brings it back from the remembered choice', () => {
  const { repo } = uiInstall();
  const min = runInstaller(repo, ['--vcs', 'none', '--minimal']);
  assert.equal(min.code, 0, min.out);
  assert.ok(!has(repo, SKILL));
  seedUiSkill(repo); // stands in for the fetch, so the test stays offline
  const full = runInstaller(repo, ['--vcs', 'none', '--full']);
  assert.equal(full.code, 0, full.out);
  assert.ok(has(repo, `${SKILL}/SKILL.md`));
});

test('a ui-ux-pro-max folder the installer did not vendor is kept by --ui, --no-ui and --minimal', () => {
  const repo = makeRepo();
  seedVendored(repo);
  const mine = '---\nname: ui-ux-pro-max\ndescription: installed by uipro init\n---\n';
  write(repo, `${SKILL}/SKILL.md`, mine);
  for (const args of [['--ui'], ['--no-ui'], ['--ui', '--minimal']]) {
    const r = runInstaller(repo, ['--vcs', 'none', ...args]);
    assert.equal(r.code, 0, r.out);
    assert.equal(read(repo, `${SKILL}/SKILL.md`), mine, args.join(' '));
    assert.match(r.out, /KEEP.*ui-ux-pro-max/, args.join(' '));
    assert.ok(!has(repo, `${SKILL}/VENDORED.json`));
  }
});

test('ui is a known standards domain', () => {
  const repo = makeRepo();
  seedVendored(repo);
  const r = runInstaller(repo, ['--full', '--vcs', 'none', '--domains', 'ui']);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Unknown domain "ui"/);
  assert.match(read(repo, 'CLAUDE.md'), /@docs\/standards\/ui\.md/);
});

test('the ui standard states the precedence and the design-system location', () => {
  const ui = read(fullInstall(), 'docs/standards/ui.md');
  for (const phrase of [
    'ui-ux-pro-max', 'docs/design-system/', 'MASTER.md', '--output-dir docs', 'suggestions', 'visualization.md',
    // A spec that already defines the visual design is the design system; generate only without one.
    'already defines the visual design', 'from the spec', 'Do not run `--design-system`', 'draft', 'approves',
  ]) {
    assert.ok(ui.includes(phrase), `ui.md lacks: ${phrase}`);
  }
});

test('the hybrid-workflow skill routes UI tasks to the design skill', () => {
  const skill = read(fullInstall(), '.claude/skills/hybrid-workflow/SKILL.md');
  for (const phrase of ['ui-ux-pro-max', 'MASTER.md', 'docs/standards/ui.md', 'pre-delivery checklist', 'already defines the visual design', 'draft']) {
    assert.ok(skill.includes(phrase), `hybrid-workflow skill lacks: ${phrase}`);
  }
});

test('help, manual and guide document --ui and --no-ui', () => {
  const help = runInstaller(makeRepo(), ['--help']).out;
  const manual = read(fullInstall(), 'docs/workflow/HOW_TO_RUN.md');
  const guide = fs.readFileSync(path.join(HW, 'Hybrid Workflow Setup and User Guide.md'), 'utf8');
  for (const [name, text] of [['help', help], ['manual', manual], ['guide', guide]]) {
    for (const phrase of ['--ui', '--no-ui', 'ui-ux-pro-max']) assert.ok(text.includes(phrase), `${name} lacks: ${phrase}`);
  }
  assert.ok(guide.includes('already defines the visual design'), 'guide lacks the spec-first rule');
});

test('--ui is refused with --global', () => {
  const r = runInstaller(makeRepo(), ['--global', '--ui']);
  assert.equal(r.code, 1);
  assert.match(r.out, /--ui and --no-ui are per-repo options/);
});

test('the vendored copy carries a ruff.toml that keeps it out of the project lint and format', () => {
  const { repo } = uiInstall(); // from the cache: an unchanged pin must still get the file
  assert.equal(read(repo, `${SKILL}/ruff.toml`).replace(/\r\n/g, '\n').match(/^exclude = \["\*"\]$/m)?.[0], 'exclude = ["*"]');
  write(repo, 'pyproject.toml', '[tool.ruff]\nline-length = 100\n');
  const ruff = `ruff@${JSON.parse(read(repo, 'tools/quality-gate.config.json')).versions.ruff}`;
  for (const args of [['check', '.'], ['format', '--check', '.']]) {
    const r = spawnSync('uvx', [ruff, ...args], { cwd: repo, encoding: 'utf8', shell: process.platform === 'win32' });
    assert.equal(r.status, 0, `ruff ${args.join(' ')}:\n${r.stdout}${r.stderr}`);
  }
});
