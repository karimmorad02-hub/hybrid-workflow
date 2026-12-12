// tests-changed runs only the tests an edit affects (pytest-testmon) in the quick gate,
// changed-coverage reports changed lines that no test runs (diff-cover) in the full gate, and
// workflow-audit checks GitHub workflow files (zizmor). uv and uvx are replaced by small
// scripts that log their arguments, so these tests need no network and no Python.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { commitAll, git, makeRepo, read, runGate, runInstaller, write } from './helpers.mjs';

const posix = process.platform !== 'win32';

function pythonRepo() {
  const repo = makeRepo({ python: true });
  write(repo, 'pyproject.toml', '[project]\nname = "app"\nversion = "0.1.0"\n');
  const r = runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  return repo;
}

// Turn every check off except the ones named, so a gate run touches nothing else.
function only(repo, names) {
  const p = 'tools/quality-gate.config.json';
  const cfg = JSON.parse(read(repo, p));
  for (const [k, c] of Object.entries(cfg.checks)) c.level = names.includes(k) ? (c.level === 'off' ? 'warn' : c.level) : 'off';
  write(repo, p, `${JSON.stringify(cfg, null, 2)}\n`);
  commitAll(repo, 'gate config');
}

// Fake uv and uvx: log the arguments; uv writes .coverage.xml when asked to; uvx prints
// what diff-cover prints for one untested line and exits 1.
function fakeTools(repo) {
  const bin = path.join(repo, '.fakebin');
  const log = path.join(repo, '.fakebin', 'calls.log');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'uv'), `#!/bin/sh
echo "uv $*" >> "${log}"
case "$*" in *cov-report=xml:.coverage.xml*) echo '<coverage/>' > .coverage.xml ;; esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'uvx'), `#!/bin/sh
echo "uvx $*" >> "${log}"
printf 'Diff Coverage\\n-------------\\nsrc/app.py (50.0%%): Missing lines 3\\n-------------\\nCoverage: 50%%\\n'
exit 1
`, { mode: 0o755 });
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '.fakebin/\n');
  return { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
}

test('a Python repo gets tests-changed in the quick gate, changed-coverage and workflow-audit', () => {
  const repo = pythonRepo();
  const cfg = JSON.parse(read(repo, 'tools/quality-gate.config.json'));
  assert.ok(cfg.quick.includes('tests-changed'));
  const tc = cfg.checks['tests-changed'];
  assert.equal(tc.quickOnly, true);
  assert.equal(tc.cmd, 'uv run --with pytest=={pytest} --with pytest-testmon=={pytest-testmon} pytest -q --testmon');
  assert.deepEqual(cfg.checks['changed-coverage'], { level: 'warn', when: 'python', builtin: 'changed-coverage' });
  assert.equal(cfg.changedCoverage.failUnder, 80);
  assert.deepEqual(cfg.checks['workflow-audit'], {
    level: 'warn', requires: '.github/workflows', cmd: 'uvx zizmor@{zizmor} --offline .github/workflows', install: 'install uv: https://docs.astral.sh/uv/',
  });
  for (const tool of ['pytest-testmon', 'pytest-cov', 'diff-cover', 'zizmor']) assert.match(cfg.versions[tool], /^\d+\.\d+\.\d+$/, tool);
  const ignore = read(repo, '.gitignore').split('\n');
  for (const e of ['.testmondata', '.coverage', '.coverage.xml']) assert.ok(ignore.includes(e), e);
});

test('re-running the installer adds the new checks but leaves your quick list as it is', () => {
  const repo = pythonRepo();
  const p = 'tools/quality-gate.config.json';
  const cfg = JSON.parse(read(repo, p));
  for (const k of ['tests-changed', 'changed-coverage', 'workflow-audit']) delete cfg.checks[k];
  delete cfg.changedCoverage;
  cfg.quick = ['lint', 'format', 'context-budget'];
  write(repo, p, `${JSON.stringify(cfg, null, 2)}\n`);
  const r = runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  const after = JSON.parse(read(repo, p));
  assert.ok(after.checks['tests-changed'] && after.checks['changed-coverage'] && after.checks['workflow-audit']);
  assert.equal(after.changedCoverage.failUnder, 80);
  assert.deepEqual(after.quick, ['lint', 'format', 'context-budget']);
  assert.match(r.out, /add "tests-changed" to "quick"/);
});

test('tests-changed runs in the quick gate and never in the full gate', { skip: !posix }, () => {
  const repo = pythonRepo();
  only(repo, ['tests-changed']);
  const fake = fakeTools(repo);
  const full = runGate(repo, [], fake.env);
  assert.doesNotMatch(full.out, /tests-changed/);
  assert.equal(fake.calls(), '');
  const quick = runGate(repo, ['--quick'], fake.env);
  assert.match(quick.out, /\[PASS\] tests-changed/);
  assert.match(fake.calls(), /^uv run --with pytest==\S+ --with pytest-testmon==\S+ pytest -q --testmon$/m);
});

test('changed-coverage passes with no Python change and reports untested changed lines', { skip: !posix }, () => {
  const repo = pythonRepo();
  only(repo, ['changed-coverage']);
  git(repo, 'switch', '-q', 'main');
  git(repo, 'merge', '-q', '--ff-only', 'feat/x');
  git(repo, 'switch', '-q', 'feat/x');
  const fake = fakeTools(repo);
  const quiet = runGate(repo, [], fake.env);
  assert.match(quiet.out, /\[PASS\] changed-coverage — No Python changes since the base branch\./);
  assert.equal(fake.calls(), '');

  write(repo, 'src/app.py', 'VALUE = 1\n\ndef double(x):\n    return 2 * x\n');
  commitAll(repo, 'add double');
  const r = runGate(repo, [], fake.env);
  assert.match(r.out, /\[WARN\] changed-coverage/);
  assert.match(r.out, /src\/app\.py \(50\.0%\): Missing lines 3/);
  assert.match(r.out, /lower changedCoverage\.failUnder/);
  const mb = git(repo, 'merge-base', 'main', 'HEAD');
  const calls = fake.calls();
  assert.match(calls, /^uv run --with pytest==\S+ --with pytest-cov==\S+ pytest -q --cov --cov-report=xml:\.coverage\.xml$/m);
  assert.ok(calls.includes(`uvx diff-cover@12.0.0 .coverage.xml --compare-branch=${mb} --fail-under=80`), calls);
});

test('changed-coverage reuses the coverage file the tests check wrote in the same run', { skip: !posix }, () => {
  const repo = pythonRepo();
  const p = 'tools/quality-gate.config.json';
  const cfg = JSON.parse(read(repo, p));
  cfg.checks.tests.cmd = 'uv run --with pytest=={pytest} --with pytest-cov=={pytest-cov} pytest -q --cov --cov-report=xml:.coverage.xml';
  write(repo, p, `${JSON.stringify(cfg, null, 2)}\n`);
  only(repo, ['tests', 'changed-coverage']);
  write(repo, 'src/app.py', 'VALUE = 2\n');
  commitAll(repo, 'change app');
  const fake = fakeTools(repo);
  runGate(repo, [], fake.env);
  assert.equal(fake.calls().match(/^uv run /gm).length, 1, fake.calls());
});

test('workflow-audit runs zizmor offline only when the repo has GitHub workflows', { skip: !posix }, () => {
  const repo = pythonRepo();
  only(repo, ['workflow-audit']);
  const fake = fakeTools(repo);
  assert.match(runGate(repo, [], fake.env).out, /\[SKIP\] workflow-audit — \.github\/workflows not found/);
  write(repo, '.github/workflows/ci.yml', 'on: push\njobs: {}\n');
  runGate(repo, [], fake.env);
  assert.match(fake.calls(), /^uvx zizmor@\S+ --offline \.github\/workflows$/m);
});
