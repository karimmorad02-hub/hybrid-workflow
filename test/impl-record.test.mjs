import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { HW, commitAll, fullInstall, git, makeRepo, read, runGate, runInstaller, write } from './helpers.mjs';

const ONLY = ['--only', 'impl-record'];

// Workflow installed and committed on the default branch, then a feature branch for the work.
function workRepo(opts = {}) {
  const repo = fullInstall({ python: true, onMain: true, ...opts });
  git(repo, 'switch', '-q', '-c', 'feat/work');
  return repo;
}

function changeSource(repo, message = 'change app') {
  write(repo, 'src/app.py', 'VALUE = 2\n');
  commitAll(repo, message);
}

test('a source change without a record warns and names the file', () => {
  const repo = workRepo();
  changeSource(repo);
  const r = runGate(repo, ONLY);
  assert.equal(r.code, 0, r.out); // warn level does not fail the gate
  assert.match(r.out, /\[WARN\] impl-record/);
  assert.match(r.out, /src\/app\.py/);
  assert.match(r.out, /implementation-record skill/);
});

test('at error level the same change fails the gate', () => {
  const repo = workRepo();
  const cfgPath = path.join(repo, 'tools', 'quality-gate.config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.checks['impl-record'].level = 'error';
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  changeSource(repo);
  const r = runGate(repo, ONLY);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /\[FAIL\] impl-record/);
});

test('a committed record change passes', () => {
  const repo = workRepo();
  write(repo, 'src/app.py', 'VALUE = 2\n');
  write(repo, 'docs/implementation/s1.md', '# S1\n\n## Task 1\n');
  commitAll(repo, 'change app with its record');
  assert.match(runGate(repo, ONLY).out, /\[PASS\] impl-record/);
});

test('an uncommitted record change does not pass', () => {
  const repo = workRepo();
  changeSource(repo);
  write(repo, 'docs/implementation/s1.md', '# S1\n');
  assert.match(runGate(repo, ONLY).out, /\[WARN\] impl-record/);
});

test('[docs-ok] in a commit message passes', () => {
  const repo = workRepo();
  changeSource(repo, 'fix: typo in app [docs-ok]');
  assert.match(runGate(repo, ONLY).out, /\[PASS\] impl-record/);
});

test('a docs-only branch passes', () => {
  const repo = workRepo();
  write(repo, 'docs/notes.md', '# Notes\n');
  commitAll(repo, 'notes');
  assert.match(runGate(repo, ONLY).out, /\[PASS\] impl-record/);
});

test('a non-source file under a source folder does not count', () => {
  const repo = workRepo();
  write(repo, 'src/data.csv', 'a,b\n');
  commitAll(repo, 'data');
  assert.match(runGate(repo, ONLY).out, /\[PASS\] impl-record/);
});

test('with no main or master branch the check is skipped, not warned', () => {
  const repo = workRepo({ defaultBranch: 'trunk' });
  changeSource(repo);
  const r = runGate(repo, ONLY);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\[SKIP\] impl-record.*no base branch/);
});

test('in minimal mode the check is skipped even when records exist', () => {
  const repo = fullInstall({ python: true, onMain: true });
  const r = runInstaller(repo, ['--minimal', '--vcs', 'github']);
  assert.equal(r.code, 0, r.out);
  commitAll(repo, 'switch to minimal');
  assert.ok(fs.existsSync(path.join(repo, 'docs', 'implementation', 'README.md')));
  git(repo, 'switch', '-q', '-c', 'feat/work');
  changeSource(repo);
  assert.match(runGate(repo, ONLY).out, /\[SKIP\] impl-record.*minimal/);
});

test('without a record folder the check is skipped', () => {
  const repo = fullInstall({ python: true, onMain: true });
  fs.rmSync(path.join(repo, 'docs', 'implementation'), { recursive: true });
  commitAll(repo, 'no records here');
  git(repo, 'switch', '-q', '-c', 'feat/work');
  changeSource(repo);
  assert.match(runGate(repo, ONLY).out, /\[SKIP\] impl-record.*not found/);
});

test('--quick does not run impl-record', () => {
  const repo = workRepo();
  changeSource(repo);
  assert.doesNotMatch(runGate(repo, ['--quick']).out, /impl-record/);
});

test('merging into an existing config adds the new keys and changes no level', () => {
  const fixture = fs.readFileSync(path.join(HW, 'test', 'fixtures', 'existing-gate-config.json'), 'utf8');
  const before = JSON.parse(fixture);
  const repo = makeRepo({ python: true });
  write(repo, 'tools/quality-gate.config.json', fixture);
  const r = runInstaller(repo, ['--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  const after = JSON.parse(read(repo, 'tools/quality-gate.config.json'));

  assert.deepEqual(after.checks['impl-record'], { level: 'warn', builtin: 'impl-record' });
  assert.equal(after.checks['docs-build'].level, 'warn');
  assert.equal(after.versions.zensical, '0.0.73');
  assert.equal(after.implRecord.dir, 'docs/implementation');
  assert.equal(after.implRecord.ackToken, '[docs-ok]');
  assert.ok(new RegExp(after.implRecord.sourcePatterns[0]).test('packages/sep-core/src/sep_core/units.py'));
  for (const [name, check] of Object.entries(before.checks)) {
    assert.deepEqual(after.checks[name], check, `check ${name} was changed`);
  }
  assert.deepEqual(after.standards, before.standards);
  assert.deepEqual(after.quick, before.quick);
  for (const [tool, version] of Object.entries(before.versions)) assert.equal(after.versions[tool], version);
});

test('an invalid gate config is left byte-identical', () => {
  const repo = makeRepo();
  const broken = '{ "checks": { "lint": \n';
  write(repo, 'tools/quality-gate.config.json', broken);
  const r = runInstaller(repo, ['--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /not valid JSON/);
  assert.equal(read(repo, 'tools/quality-gate.config.json'), broken);
});
