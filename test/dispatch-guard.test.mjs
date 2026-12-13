// The dispatch-guard hook enforces two dispatch rules that prose alone did not hold: measured
// sessions sent a third of the dispatches to the most expensive model against the written rule,
// and let searches inherit the session model. It denies with a message that says how to fix
// the call, so the next attempt passes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { fullInstall, makeRepo, has, read, runInstaller, commitAll } from './helpers.mjs';

const HOOK = '.claude/hooks/dispatch-guard.mjs';

let shared;
const installed = () => (shared ||= fullInstall());

function dispatch(repo, tool_input, extra = {}) {
  const r = spawnSync(process.execPath, [path.join(repo, HOOK)], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input, ...extra }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function denied(r) {
  assert.equal(r.code, 0, r.err);
  const o = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(o.hookEventName, 'PreToolUse');
  assert.equal(o.permissionDecision, 'deny');
  return o.permissionDecisionReason;
}

function allowed(r) {
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '', 'an allowed dispatch must print nothing');
}

test('the installer wires the hook on Agent dispatches in full mode, once, and keeps your hooks', () => {
  const repo = makeRepo();
  runInstaller(repo, ['--full', '--vcs', 'none']);
  for (let i = 0; i < 2; i++) assert.equal(runInstaller(repo, ['--vcs', 'none']).code, 0);
  const pre = JSON.parse(read(repo, '.claude/settings.json')).hooks.PreToolUse;
  const ours = pre.filter((e) => JSON.stringify(e).includes('dispatch-guard.mjs'));
  assert.deepEqual(ours.map((e) => e.matcher), ['Agent']);
  assert.ok(JSON.stringify(pre).includes('read-guard.mjs'), 'the read guard was dropped');
  assert.ok(has(repo, HOOK));
});

test('minimal mode has no dispatch-guard, and switching to it removes the hook and its entry', () => {
  const repo = makeRepo();
  assert.equal(runInstaller(repo, ['--minimal', '--vcs', 'none']).code, 0);
  assert.ok(!has(repo, HOOK));
  assert.ok(!read(repo, '.claude/settings.json').includes('dispatch-guard'));

  assert.equal(runInstaller(repo, ['--full', '--vcs', 'none']).code, 0);
  assert.ok(read(repo, '.claude/settings.json').includes('dispatch-guard'));
  commitAll(repo, 'full');
  assert.equal(runInstaller(repo, ['--minimal', '--vcs', 'none']).code, 0);
  assert.ok(!has(repo, HOOK));
  assert.ok(!read(repo, '.claude/settings.json').includes('dispatch-guard'));
});

test('an opus dispatch needs [hard] or [final-review] in its description', () => {
  const repo = installed();
  const why = denied(dispatch(repo, { subagent_type: 'task-implementer', model: 'opus', description: 'Implement Task 3', prompt: 'x' }));
  assert.match(why, /\[hard\]/);
  assert.match(why, /\[final-review\]/);
  assert.match(why, /drop the model/i, 'say how to fix the call');
  allowed(dispatch(repo, { subagent_type: 'task-implementer', model: 'opus', description: 'Implement Task 3 [hard]', prompt: 'x' }));
  allowed(dispatch(repo, { subagent_type: 'general-purpose', model: 'opus', description: 'Final branch review [final-review]', prompt: 'x' }));
  allowed(dispatch(repo, { subagent_type: 'task-implementer', model: 'OPUS', description: 'Task 3 [HARD]', prompt: 'x' }));
});

test('a full model ID that names opus is held to the same rule', () => {
  denied(dispatch(installed(), { subagent_type: 'task-reviewer', model: 'claude-opus-5-5', description: 'Review Task 2', prompt: 'x' }));
});

test('other models and a dispatch with no model pass for agents that pin their own', () => {
  const repo = installed();
  allowed(dispatch(repo, { subagent_type: 'task-implementer', description: 'Implement Task 1', prompt: 'x' }));
  allowed(dispatch(repo, { subagent_type: 'task-reviewer', model: 'sonnet', description: 'Review Task 1', prompt: 'x' }));
  allowed(dispatch(repo, { subagent_type: 'general-purpose', model: 'haiku', description: 'Find usages', prompt: 'x' }));
});

test('an Explore dispatch must pass a model, so a search never inherits the session model', () => {
  const repo = installed();
  const why = denied(dispatch(repo, { subagent_type: 'Explore', description: 'Find the loaders', prompt: 'x' }));
  assert.match(why, /haiku/);
  assert.match(why, /sonnet/);
  allowed(dispatch(repo, { subagent_type: 'Explore', model: 'haiku', description: 'Find the loaders', prompt: 'x' }));
  allowed(dispatch(repo, { subagent_type: 'Explore', model: 'sonnet', description: 'Find the loaders', prompt: 'x' }));
});

test('it fails open: bad input, no tool_input, or another tool never blocks', () => {
  const repo = installed();
  const bad = spawnSync(process.execPath, [path.join(repo, HOOK)], { cwd: repo, encoding: 'utf8', input: 'not json', env: { ...process.env, CLAUDE_PROJECT_DIR: repo } });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
  allowed(dispatch(repo, undefined));
  allowed(dispatch(repo, { subagent_type: 'Explore', description: 'x' }, { tool_name: 'Bash' }));
});

test('the skill and the manual tell Claude about the markers and the hook', () => {
  const repo = installed();
  const skill = read(repo, '.claude/skills/hybrid-workflow/SKILL.md');
  for (const phrase of ['`[hard]`', '`[final-review]`', '`dispatch-guard`']) assert.ok(skill.includes(phrase), `skill lacks ${phrase}`);
  const manual = read(repo, 'docs/workflow/HOW_TO_RUN.md');
  for (const phrase of ['`dispatch-guard`', '`[hard]`', 'cacheTtl', 'omitClaudeMd']) assert.ok(manual.includes(phrase), `manual lacks ${phrase}`);
});

// The marker in a description is typed by the same controller that chose opus. Where the slice's
// plan is on disk, the guard also checks the plan: a task is hard only if its heading says so.
const PLAN = [
  '# Plan', '', '### Task 1: Loaders', '', '### Task 2: Leak-safe features [hard]', 'Why hard: leakage.', '',
  '### Task 3: Cutoffs **[opus]**', '', '### Task 8: Plain', '', '### Task 8b: Units [hard]', 'Why hard: units.', '',
  '### Task 9: Reserves **[hard → opus]**', 'Why hard: solver logic.', '', '### Task 10: Hardware [hardware]', '',
].join('\n');

function planRepo({ plan = PLAN, planPath = 'docs/superpowers/plans/p.md', write = true } = {}) {
  const repo = makeRepo();
  fs.cpSync(installed(), repo, { recursive: true, filter: (src) => path.basename(src) !== '.git' });
  if (write) {
    fs.mkdirSync(path.join(repo, 'docs/superpowers/plans'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'docs/superpowers/plans/p.md'), plan);
  }
  if (planPath) {
    fs.mkdirSync(path.join(repo, '.superpowers/sdd/s1'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.superpowers/sdd/s1/plan-path'), `${planPath}\n`);
  }
  return repo;
}
const opus = (description) => ({ subagent_type: 'task-implementer', model: 'opus', description, prompt: 'x' });

test('an opus dispatch for a task the plan does not mark hard is denied, naming the plan and the fix', () => {
  const why = denied(dispatch(planRepo(), opus('Implement Task 1 [hard]')));
  assert.match(why, /Task 1/);
  assert.match(why, /docs\/superpowers\/plans\/p\.md/);
  assert.match(why, /Why hard/);
  assert.match(why, /drop the model/i);
});

test('a task the plan marks [hard] or [opus] passes, including ids like 8b', () => {
  const repo = planRepo();
  allowed(dispatch(repo, opus('Implement Task 2 [hard]')));
  allowed(dispatch(repo, opus('Implement Task 3 [hard]')));
  allowed(dispatch(repo, opus('Implement Task 8b [hard]')));
});

test('a mark with more text after hard, such as [hard → opus], passes; [hardware] does not', () => {
  const repo = planRepo();
  allowed(dispatch(repo, opus('Implement Task 9 [hard]')));
  denied(dispatch(repo, opus('Implement Task 10 [hard]')));
});

test('Task 8 is not satisfied by the heading of Task 8b', () => {
  denied(dispatch(planRepo(), opus('Implement Task 8 [hard]')));
});

test('the plan is not consulted for [final-review], and cannot be when it is unreadable', () => {
  const repo = planRepo();
  allowed(dispatch(repo, { subagent_type: 'general-purpose', model: 'opus', description: 'Final branch review [final-review]', prompt: 'x' }));
  allowed(dispatch(planRepo({ planPath: null }), opus('Implement Task 1 [hard]'))); // no plan-path file
  allowed(dispatch(planRepo({ write: false }), opus('Implement Task 1 [hard]'))); // plan-path points nowhere
  allowed(dispatch(repo, opus('Implement the loaders [hard]'))); // no task id to look up
  allowed(dispatch(repo, opus('Implement Task 99 [hard]'))); // task not in the plan: cannot verify
});

test('with several slices the plan-path file written last is the one used', () => {
  const repo = planRepo();
  fs.mkdirSync(path.join(repo, '.superpowers/sdd/s0'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs/superpowers/plans/old.md'), '### Task 1: Old [hard]\n');
  const old = path.join(repo, '.superpowers/sdd/s0/plan-path');
  fs.writeFileSync(old, 'docs/superpowers/plans/old.md\n');
  const past = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(old, past, past);
  denied(dispatch(repo, opus('Implement Task 1 [hard]'))); // s1 is newer and does not mark Task 1
});

test('the skill and the plan-checker carry the marking rule', () => {
  const repo = installed();
  const skill = read(repo, '.claude/skills/hybrid-workflow/SKILL.md');
  for (const phrase of ['**Hard tasks.**', 'numerics, units, periods or solver logic', 'Why hard:', 'not for size', 'checks the plan']) {
    assert.ok(skill.includes(phrase), `skill lacks: ${phrase}`);
  }
  const checker = read(repo, '.claude/agents/plan-checker.md');
  for (const phrase of ['[hard]', 'Why hard', 'share of the tasks']) assert.ok(checker.includes(phrase), `plan-checker lacks: ${phrase}`);
});
