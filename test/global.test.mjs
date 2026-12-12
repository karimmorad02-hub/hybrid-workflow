import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { fakeHome, fullInstall, makeRepo, read, runInstaller, seedVendored } from './helpers.mjs';

const RULES = [
  'buildable_at_every_commit.md',
  'fewer_coupled_transforms.md',
  'surface_semantic_conflicts.md',
  'context7.md',
  'verify_before_reporting.md',
];

function globalInstall(extraArgs = []) {
  const home = fakeHome();
  seedVendored(home.dir); // home/.claude/skills, so the run stays offline
  const r = runInstaller(makeRepo(), ['--global', ...extraArgs], home.env);
  return { ...home, ...r, rules: path.join(home.dir, '.claude', 'rules') };
}

test('--global installs five rules into the home folder', () => {
  const g = globalInstall();
  assert.equal(g.code, 0, g.out);
  for (const f of RULES) assert.ok(fs.existsSync(path.join(g.rules, f)), `${f} missing`);
});

test('--global keeps a rule the user edited', () => {
  const g = globalInstall();
  const mine = path.join(g.rules, 'context7.md');
  fs.writeFileSync(mine, 'my own version\n', 'utf8');
  const again = runInstaller(makeRepo(), ['--global'], g.env);
  assert.equal(again.code, 0, again.out);
  assert.equal(fs.readFileSync(mine, 'utf8'), 'my own version\n');
  assert.match(again.out, /KEEP.*context7\.md/);
});

test('--global writes nothing into the repository it is run from', () => {
  const home = fakeHome();
  seedVendored(home.dir);
  const repo = makeRepo();
  const r = runInstaller(repo, ['--global'], home.env);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(fs.readdirSync(repo).filter((f) => f !== '.git'), []);
});

test('--local is the per-repo run', () => {
  const repo = makeRepo();
  seedVendored(repo);
  const r = runInstaller(repo, ['--local', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(repo, 'tools', 'quality-gate.mjs')));
});

test('--local with --global is refused', () => {
  const home = fakeHome();
  const r = runInstaller(makeRepo(), ['--local', '--global'], home.env);
  assert.equal(r.code, 1);
  assert.match(r.out, /--local and --global cannot be combined/);
  assert.ok(!fs.existsSync(path.join(home.dir, '.claude')));
});

test('the verify rule is short, always applied, and covers the four habits', () => {
  const g = globalInstall();
  const text = fs.readFileSync(path.join(g.rules, 'verify_before_reporting.md'), 'utf8');
  assert.match(text, /^---\nalwaysApply: true\n---\n/);
  assert.ok(text.split('\n').length <= 25, `rule is ${text.split('\n').length} lines`);
  for (const phrase of ['exit code', 'git branch --show-current', 'in a file', 'measured duration']) {
    assert.ok(text.includes(phrase), `missing: ${phrase}`);
  }
});

test('the core standard carries the acceptance-check rule', () => {
  const repo = fullInstall();
  assert.match(read(repo, 'docs/standards/core.md'), /Make every acceptance check able to fail/);
});

test('the GitHub CI template pins every action to a commit, with its version beside it', () => {
  const repo = fullInstall();
  const ci = read(repo, '.github/workflows/quality-gate.yml');
  const uses = ci.match(/^\s*- uses: .*$/gm);
  assert.ok(uses.length >= 8);
  for (const line of uses) assert.match(line, /@[0-9a-f]{40} {2}# v\d+\.\d+\.\d+$/, line);
  assert.match(ci, /astral-sh\/setup-uv@[0-9a-f]{40} {2}# v10\.2\.0/);
});
