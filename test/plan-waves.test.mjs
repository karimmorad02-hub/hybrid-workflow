// tools/plan-waves.mjs reads a plan's Files, Depends on and Consumes lines and groups its
// tasks into waves that can run at the same time. These tests import the copy a full install
// writes, so they check the file users get.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { fullInstall, has, read, runInstaller, makeRepo, write } from './helpers.mjs';

const repo = fullInstall();
const tool = path.join(repo, 'tools', 'plan-waves.mjs');
const { parsePlan, analyse, taskNumbers } = await import(pathToFileURL(tool).href);

const plan = (body, head = '') => `# Plan\n${head}\n${body}`;
const task = (n, files, extra = '') =>
  `### Task ${n}: thing ${n}\n\n**Files:**\n${files.map((f) => `- ${f}`).join('\n')}\n\n${extra}\n`;
const run = (md) => analyse(parsePlan(md));

test('tasks with separate files share wave 1', () => {
  const r = run(plan(task(1, ['Create: `src/a.py`']) + task(2, ['Create: `src/b.py`'])));
  assert.deepEqual(r.waves, [['1', '2']]);
});

test('two tasks that edit one file go one after the other', () => {
  const r = run(plan(task(1, ['Modify: `src/a.py`']) + task(2, ['Modify: `src/a.py:10-20` (`f`)'])));
  assert.deepEqual(r.waves, [['1'], ['2']]);
  assert.match(r.edges[0].reasons[0], /both edit src\/a.py/);
});

test('a declared dependency and a Consumes line both order tasks', () => {
  const md = plan(
    task(1, ['Create: `src/a.py`']) +
      task(2, ['Create: `src/b.py`']) +
      task(3, ['Create: `src/c.py`'], '**Depends on:** 1.') +
      task(4, ['Create: `src/d.py`'], '**Interfaces:**\n- Consumes: `thing` (Task 2).'),
  );
  assert.deepEqual(run(md).waves, [['1', '2'], ['3', '4']]);
});

test('a task that names a file an earlier task creates waits for it', () => {
  const md = plan(task(1, ['Create: `src/afp/store/log.py`']) + task(2, ['Create: `src/z.py`'], 'Reads events through `afp.store.log`.'));
  assert.deepEqual(run(md).waves, [['1'], ['2']]);
});

test('a bare file name sits in the folder named before it', () => {
  const t = parsePlan(plan(task(1, ['Modify: `src/m/base.py` (`X`), `registry.py`', 'Modify: `dhr.py`']))).tasks[0];
  assert.deepEqual([...t.writes.keys()], ['src/m/base.py', 'src/m/registry.py', 'src/m/dhr.py']);
});

test('a task with no file list and no Depends line stays in plan order', () => {
  const md = plan(task(1, ['Create: `src/a.py`']) + '### Task 2: run it\n\nRun the job.\n' + task(3, ['Create: `src/c.py`']));
  assert.deepEqual(run(md).waves, [['1'], ['2'], ['3']]);
});

test('a sentence that says two tasks are independent does not order them', () => {
  const md = plan(task(1, ['Create: `src/a.py`']) + task(2, ['Create: `src/b.py`'], 'Task 2 does not depend on Task 1, so they run in parallel.'));
  assert.deepEqual(run(md).waves, [['1', '2']]);
});

test("Depends on reads only its first sentence and skips dates", () => {
  assert.deepEqual(taskNumbers('Tasks 7 and 8. The store from 2026-11-30.'), ['7', '8']);
  assert.deepEqual(taskNumbers('1, 2.'), ['1', '2']);
  assert.deepEqual(taskNumbers('2–4'), ['2', '3', '4']);
  assert.deepEqual(taskNumbers("the controller's package commit."), []);
});

test("the plan's own wave table is checked", () => {
  const table = '| Wave | Tasks |\n|---|---|\n| 1 | 1, 2 |\n';
  const md = plan(task(1, ['Create: `src/a.py`']) + task(2, ['Create: `src/b.py`'], '**Depends on:** 1.') + task(3, ['Create: `src/c.py`']), table);
  const levels = run(md).check.map((p) => `${p.level} ${p.msg}`);
  assert.ok(levels.some((m) => /^error Task 3 is in no wave/.test(m)));
  assert.ok(levels.some((m) => /^error Wave 1: Task 2 must wait for Task 1/.test(m)));
});

test('a shared file inside one wave is a warning, not an error', () => {
  const table = '| Wave | Tasks |\n|---|---|\n| 1 | 1, 2 |\n';
  const md = plan(task(1, ['Modify: `src/a.py`'], '**Depends on:** nothing.') + task(2, ['Modify: `src/a.py`'], '**Depends on:** nothing.'), table);
  assert.deepEqual(run(md).check.map((p) => p.level), ['warn']);
});

test('a full install writes the checker and plan-checker runs it; a minimal install does not', () => {
  assert.ok(has(repo, 'tools/plan-waves.mjs'));
  assert.match(read(repo, '.claude/agents/plan-checker.md'), /node tools\/plan-waves\.mjs <plan>/);
  const rules = read(repo, '.claude/skills/hybrid-workflow/SKILL.md');
  assert.match(rules, /\*\*Parallel waves\.\*\*/);
  assert.match(rules, /isolation: worktree/);
  const small = makeRepo();
  assert.equal(runInstaller(small, ['--minimal', '--vcs', 'none']).code, 0);
  assert.ok(!has(small, 'tools/plan-waves.mjs'));
});

test('from the command line it prints the waves and exits 1 when the wave table leaves a task out', () => {
  const md = plan(
    task(1, ['Create: `src/a.py`']) + task(2, ['Create: `src/b.py`']) + task(3, ['Modify: `src/a.py`']),
    '| Wave | Tasks |\n|---|---|\n| 1 | 1, 2 |\n',
  );
  const file = write(repo, 'docs/superpowers/plans/demo.md', md);
  const r = spawnSync(process.execPath, [tool, file], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /Wave 1: 1, 2/);
  assert.match(r.stdout, /ERROR.*3/);
  const j = spawnSync(process.execPath, [tool, file, '--json'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(j.stdout).waves, [['1', '2'], ['3']]);
});
