// The workflow skill, the manual and the user guide state the rules that came out of
// measuring real sessions: agents per role, turn limits, resets on a context budget,
// a plan check against the code, and what a reviewer is given.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { HW, fullInstall, makeRepo, read, runInstaller } from './helpers.mjs';

let shared;
const installed = () => (shared ||= fullInstall());

function assertPhrases(text, phrases, what) {
  for (const phrase of phrases) assert.ok(text.includes(phrase), `${what} lacks: ${phrase}`);
}

test('the skill dispatches the task agents and never a general-purpose implementer', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, [
    '`task-implementer`', '`task-reviewer`', 'never as `general-purpose`',
    'pass `model: opus` on that dispatch', 'never let a search inherit the session model',
  ], 'skill');
  assert.doesNotMatch(skill, /\*\*Model per role\.\*\*/, 'the prose-only model rule should be gone');
});

test('the skill says what to do when an agent reaches its turn limit', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, [
    '**Turn limit.**', 'returns partial work', 'Do not resume it by default',
    'a new brief', 'has not reviewed', 'never count it as a pass',
    'well inside the implementer\'s turn limit',
  ], 'skill');
});

test('the skill resets on a context budget and keeps the ledger short', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, [
    '`context-guard`', '`contextGuard.resetAtTokens`', 'whichever comes first',
    'progress.md', '`Task <N>: complete`', 'progress-archive.md',
  ], 'skill');
});

test('the skill tells a resume note to state its branch the way the context-guard hook reads it', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, ['Branch `<name>`', 'finds this session\'s note by that line'], 'skill');
});

test('the skill checks the plan against the code and gives reviewers the recorded decisions', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, [
    '`plan-checker`', 'before execution starts', 'in its own words',
    'recorded decisions', 'do not re-open', 'not run',
  ], 'skill');
});

test('the skill forbids sleep loops and inline scripts in long runs', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, ['sleep loop', 'completion notification', 'in a file'], 'skill');
});

test('the manual documents the agents, the hook and their settings', () => {
  const manual = read(installed(), 'docs/workflow/HOW_TO_RUN.md');
  assertPhrases(manual, [
    '`task-implementer`', '`task-reviewer`', '`plan-checker`', 'context-guard.mjs',
    '`agents`', 'maxTurns', 'autoCompactWindow', '`contextGuard.resetAtTokens`',
    'not restored', '2.1.296',
  ], 'manual');
});

test('--help lists the new managed files', () => {
  const r = runInstaller(makeRepo(), ['--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /task-implementer/);
  assert.match(r.out, /plan-checker/);
});

test('the user guide describes the agents, the hook and the measured reasons', () => {
  const guide = fs.readFileSync(path.join(HW, 'Hybrid Workflow Setup and User Guide.md'), 'utf8');
  assertPhrases(guide, [
    '`task-implementer`', '`task-reviewer`', '`plan-checker`', 'context-guard',
    '`contextGuard.resetAtTokens`', 'maxTurns', 'autoCompactWindow', 'updated Nov 21, 2026',
  ], 'guide');
});

// Telling the agent which tests cover a task lowered regressions, while a TDD ritual alone
// raised them; and agents have been seen to edit a test until it passes. So the plan names
// the commands, and the reviewer is handed every pre-existing test the task changed.
test('the skill has the plan name each task\'s test commands, and the plan check verify them', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, [
    '**Test commands.**', 'exact command', 'the tests that cover it', 'the implementer runs them while iterating',
    'plan-checker', 'commands exist',
  ], 'skill');
});

test('the skill hands the reviewer every pre-existing test file the task changed', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, [
    '**Changed tests.**', 'existed before the task', 'review package', 'a weakened or deleted assertion',
  ], 'skill');
});

test('the implementer and the reviewer agents carry the same rules', () => {
  const repo = installed();
  const impl = read(repo, '.claude/agents/task-implementer.md');
  for (const phrase of ['commands the brief names', 'Do not edit a test that existed before the task to make it pass']) {
    assert.ok(impl.includes(phrase), `implementer lacks: ${phrase}`);
  }
  const rev = read(repo, '.claude/agents/task-reviewer.md');
  for (const phrase of ['--diff-filter=M', 'weakened', 'deleted']) {
    assert.ok(rev.includes(phrase), `reviewer lacks: ${phrase}`);
  }
});

// A measured session ran from the home folder: the project's hooks and agents were not loaded,
// so there was no reset reminder and reviewers went out as general-purpose. No hook can warn
// about being absent, so the skill checks first.
test('the skill checks that the project loaded before it picks a tier', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assertPhrases(skill, [
    '**Check the project loaded.**', '.claude/hooks/dispatch-guard.mjs', 'restart Claude Code', 'general-purpose',
  ], 'skill');
  assert.ok(skill.indexOf('**Check the project loaded.**') < skill.indexOf('## 1. Pick the tier'), 'the check must come before the tier');
});

// In a workspace Claude Code does not yet trust, project hooks still run but the project's
// permissions.allow entries are ignored (verified in a live session), so gate commands ask.
test('the user guide says what an untrusted workspace does and does not apply', () => {
  const guide = fs.readFileSync(path.join(HW, 'Hybrid Workflow Setup and User Guide.md'), 'utf8');
  assertPhrases(guide, ['does not yet trust', 'permissions.allow', 'hooks still run'], 'guide');
});

// Verified in a live session: launched from a subfolder of an installed repo, Claude Code did
// not load the project's hooks (an opus dispatch with no marker was not denied).
test('the skill and the guide say that a subfolder launch also leaves the project unloaded', () => {
  const skill = read(installed(), '.claude/skills/hybrid-workflow/SKILL.md');
  assert.ok(skill.includes('a subfolder loses the hooks but keeps the agents'), 'skill lacks the subfolder case');
  const guide = fs.readFileSync(path.join(HW, 'Hybrid Workflow Setup and User Guide.md'), 'utf8');
  assert.ok(guide.includes('a subfolder of the repo'), 'guide lacks: a subfolder of the repo');
  assert.ok(guide.includes('its agents still loaded there'), 'guide lacks: its agents still loaded there');
});
