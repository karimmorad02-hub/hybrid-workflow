// The dispatch-guard hook enforces two dispatch rules that prose alone did not hold: measured
// sessions sent a third of the dispatches to the most expensive model against the written rule,
// and let searches inherit the session model. It denies with a message that says how to fix
// the call, so the next attempt passes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
