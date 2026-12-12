// In a git worktree, CLAUDE_PROJECT_DIR still names the folder the session started in,
// while the hook input's cwd follows the worktree. The hooks must work on the worktree.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { commitAll, git, makeRepo, read, runInstaller, write } from './helpers.mjs';

let shared;
function mainAndWorktree() {
  if (!shared) {
    const main = makeRepo();
    const r = runInstaller(main, ['--minimal', '--vcs', 'none']);
    if (r.code !== 0) throw new Error(r.out);
    commitAll(main, 'workflow setup');
    const wt = path.join(main, '.claude', 'worktrees', 'slice');
    git(main, 'worktree', 'add', '-q', '-b', 'worktree-slice', wt);
    shared = { main, wt };
  }
  return shared;
}

// Claude Code runs the hook script from the main checkout and passes the worktree as cwd.
function runHook(main, hook, input) {
  const r = spawnSync(process.execPath, [path.join(main, '.claude', 'hooks', hook)], {
    cwd: main,
    encoding: 'utf8',
    input: JSON.stringify(input),
    env: { ...process.env, CLAUDE_PROJECT_DIR: main },
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

test('after a compaction in a worktree, context-guard gives the worktree branch and its resume note', () => {
  const { main, wt } = mainAndWorktree();
  write(wt, '.superpowers/sdd/slice/resume.md', '- Branch `worktree-slice`. Next: Task 3.\n');
  const r = runHook(main, 'context-guard.mjs', { hook_event_name: 'SessionStart', source: 'compact', cwd: wt });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /branch worktree-slice/);
  assert.doesNotMatch(r.out, /branch main\b|branch feat\/x\b/, 'it reported the main checkout');
  assert.match(r.out, /\.superpowers\/sdd\/slice\/resume\.md/);
});

test('from a subfolder of the worktree, context-guard still finds the worktree root', () => {
  const { main, wt } = mainAndWorktree();
  write(wt, '.superpowers/sdd/slice/resume.md', '- Branch `worktree-slice`. Next: Task 3.\n');
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  const r = runHook(main, 'context-guard.mjs', { hook_event_name: 'SessionStart', source: 'compact', cwd: path.join(wt, 'src') });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\.superpowers\/sdd\/slice\/resume\.md/);
});

test('read-guard uses the worktree config and resolves a relative path in the worktree', () => {
  const { main, wt } = mainAndWorktree();
  write(wt, 'big.txt', 'x'.repeat(40 * 1024));
  const cfgPath = 'tools/quality-gate.config.json';
  const cfg = JSON.parse(read(wt, cfgPath));
  cfg.readGuard = { maxKB: 20 };
  write(wt, cfgPath, `${JSON.stringify(cfg, null, 2)}\n`);
  const r = runHook(main, 'read-guard.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Read', cwd: wt, tool_input: { file_path: 'big.txt' } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /"permissionDecision":"deny"/, 'the 40 KB file passed a 20 KB worktree limit');
  assert.match(read(main, cfgPath), /"maxKB": 80/, 'the main checkout keeps its own limit');
});

test('outside git, the hooks fall back to the folder they were given', () => {
  const { main } = mainAndWorktree();
  const r = runHook(main, 'context-guard.mjs', { hook_event_name: 'SessionStart', source: 'startup', cwd: fs.mkdtempSync(path.join(main, '..', 'plain-')) });
  assert.equal(r.code, 0, r.err);
});
