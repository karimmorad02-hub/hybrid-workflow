// The dep-usage check runs deptry at a pinned version, in the project's environment,
// so a missing or unused dependency shows up in the gate.
import assert from 'node:assert/strict';
import test from 'node:test';

import { makeRepo, read, runInstaller, write } from './helpers.mjs';

test('a Python repo gets the dep-usage check as a warning, pinned like the other tools', () => {
  const repo = makeRepo({ python: true });
  write(repo, 'pyproject.toml', '[project]\nname = "app"\nversion = "0.1.0"\n');
  const r = runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  const cfg = JSON.parse(read(repo, 'tools/quality-gate.config.json'));
  assert.match(cfg.versions.deptry, /^\d+\.\d+\.\d+$/);
  const check = cfg.checks['dep-usage'];
  assert.equal(check.level, 'warn');
  assert.equal(check.requires, 'pyproject.toml');
  assert.equal(check.cmd, 'uv run --with deptry=={deptry} deptry . --extend-exclude docs');
});

test('re-running the installer adds dep-usage to an existing config and keeps your levels', () => {
  const repo = makeRepo({ python: true });
  write(repo, 'pyproject.toml', '[project]\nname = "app"\nversion = "0.1.0"\n');
  assert.equal(runInstaller(repo, ['--minimal', '--vcs', 'none']).code, 0);
  const path = 'tools/quality-gate.config.json';
  const cfg = JSON.parse(read(repo, path));
  delete cfg.checks['dep-usage'];
  cfg.checks.lint.level = 'off';
  write(repo, path, `${JSON.stringify(cfg, null, 2)}\n`);
  assert.equal(runInstaller(repo, ['--minimal', '--vcs', 'none']).code, 0);
  const after = JSON.parse(read(repo, path));
  assert.equal(after.checks['dep-usage'].level, 'warn');
  assert.equal(after.checks.lint.level, 'off');
});
