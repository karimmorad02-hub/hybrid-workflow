import assert from 'node:assert/strict';
import test from 'node:test';

import { commitAll, git, makeRepo, runInstaller, saveVendored, seedVendored } from './helpers.mjs';

test('full install passes its own diagnostics and is idempotent', () => {
  const repo = makeRepo();
  seedVendored(repo);
  const first = runInstaller(repo, ['--full', '--vcs', 'github']);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /(\d+)\/\1 checks passed/);
  saveVendored(repo);
  commitAll(repo, 'setup');

  const second = runInstaller(repo, ['--vcs', 'github']);
  assert.equal(second.code, 0, second.out);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});
