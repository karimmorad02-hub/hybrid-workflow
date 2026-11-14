// The context-guard hook keeps the main conversation small and makes a compaction safe:
// it tells Claude to stop for a reset once the context passes a token budget, tells the
// compaction what to keep, and restores the working state afterwards.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { commitAll, git, makeRepo, read, runInstaller, write } from './helpers.mjs';

const HOOK = '.claude/hooks/context-guard.mjs';
const CONFIG = 'tools/quality-gate.config.json';

let shared;
function repoWithHook() {
  if (!shared) {
    shared = makeRepo();
    const r = runInstaller(shared, ['--minimal', '--vcs', 'none']);
    if (r.code !== 0) throw new Error(r.out);
    commitAll(shared, 'workflow setup');
  }
  return shared;
}

function runHook(repo, input) {
  const r = spawnSync(process.execPath, [path.join(repo, HOOK)], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify(input),
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

// A transcript whose last main-thread request used `tokens` of context.
function transcript(repo, tokens, { sidechainAfter = false } = {}) {
  const line = (usage, extra = {}) => JSON.stringify({
    type: 'assistant', ...extra, message: { id: `m${Math.random()}`, model: 'claude-x', usage },
  });
  const lines = [
    JSON.stringify({ type: 'user', message: { content: 'hello' } }),
    line({ input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 20000, output_tokens: 5 }),
    JSON.stringify({ type: 'user', message: { content: 'x'.repeat(5000) } }),
    line({ input_tokens: 100, cache_creation_input_tokens: 900, cache_read_input_tokens: tokens - 1000, output_tokens: 7 }),
  ];
  if (sidechainAfter) {
    lines.push(line({ input_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 900000 }, { isSidechain: true }));
  }
  return write(repo, '.tmp-transcript.jsonl', `${lines.join('\n')}\n`);
}

const setBudget = (repo, value) => {
  const cfg = JSON.parse(read(repo, CONFIG));
  cfg.contextGuard = { resetAtTokens: value };
  write(repo, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
};

test('the installer wires the hook for four events, once, and keeps your other hooks', () => {
  const repo = makeRepo();
  write(repo, '.claude/settings.json', JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] },
  }));
  for (let i = 0; i < 2; i++) {
    const r = runInstaller(repo, ['--minimal', '--vcs', 'none']);
    assert.equal(r.code, 0, r.out);
  }
  const hooks = JSON.parse(read(repo, '.claude/settings.json')).hooks;
  const ours = (event) => hooks[event].filter((e) => JSON.stringify(e).includes('context-guard.mjs'));
  assert.equal(ours('UserPromptSubmit').length, 1);
  assert.equal(ours('PreCompact').length, 1);
  assert.deepEqual(ours('PostToolUse').map((e) => e.matcher), ['Agent']);
  assert.deepEqual(ours('SessionStart').map((e) => e.matcher), ['compact']);
  assert.ok(JSON.stringify(hooks.SessionStart).includes('echo mine'), 'a hook of your own was dropped');
  assert.ok(JSON.stringify(hooks.PostToolUse).includes('py-format.mjs'), 'the formatter hook was dropped');
});

test('over the budget, it tells Claude to stop for a reset, on a prompt and after a dispatch', () => {
  const repo = repoWithHook();
  setBudget(repo, 250000);
  const transcript_path = transcript(repo, 310000);
  for (const hook_event_name of ['UserPromptSubmit', 'PostToolUse']) {
    const r = runHook(repo, { hook_event_name, transcript_path });
    assert.equal(r.code, 0, r.err);
    const out = JSON.parse(r.out).hookSpecificOutput;
    assert.equal(out.hookEventName, hook_event_name);
    assert.match(out.additionalContext, /310k tokens/);
    assert.match(out.additionalContext, /250k/);
    assert.match(out.additionalContext, /resume note/);
    assert.match(out.additionalContext, /\/clear/);
    assert.ok(out.additionalContext.length < 600, 'the reminder is repeated, so it must stay short');
  }
});

test('under the budget it says nothing', () => {
  const repo = repoWithHook();
  setBudget(repo, 250000);
  const r = runHook(repo, { hook_event_name: 'UserPromptSubmit', transcript_path: transcript(repo, 120000) });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '');
});

test('it measures the main conversation, not a subagent', () => {
  const repo = repoWithHook();
  setBudget(repo, 250000);
  // A subagent's own tool call: the hook fires there too and must stay out of it.
  const inside = runHook(repo, { hook_event_name: 'PostToolUse', agent_id: 'a1', transcript_path: transcript(repo, 800000) });
  assert.equal(inside.code, 0, inside.err);
  assert.equal(inside.out, '');
  // A sidechain record after the last main-thread request does not count.
  const side = runHook(repo, { hook_event_name: 'UserPromptSubmit', transcript_path: transcript(repo, 100000, { sidechainAfter: true }) });
  assert.equal(side.code, 0, side.err);
  assert.equal(side.out, '');
});

test('the budget comes from the config, and 0 turns the reminder off', () => {
  const repo = repoWithHook();
  const transcript_path = transcript(repo, 310000);
  setBudget(repo, 400000);
  assert.equal(runHook(repo, { hook_event_name: 'UserPromptSubmit', transcript_path }).out, '');
  setBudget(repo, 0);
  assert.equal(runHook(repo, { hook_event_name: 'UserPromptSubmit', transcript_path }).out, '');
  setBudget(repo, 250000);
  assert.notEqual(runHook(repo, { hook_event_name: 'UserPromptSubmit', transcript_path }).out, '');
});

test('a missing or unreadable transcript never blocks a prompt', () => {
  const repo = repoWithHook();
  setBudget(repo, 250000);
  const missing = runHook(repo, { hook_event_name: 'UserPromptSubmit', transcript_path: path.join(repo, 'nope.jsonl') });
  assert.equal(missing.code, 0);
  assert.equal(missing.out, '');
  const garbage = write(repo, '.tmp-garbage.jsonl', 'not json\n{"type":"assistant"}\n');
  const bad = runHook(repo, { hook_event_name: 'UserPromptSubmit', transcript_path: garbage });
  assert.equal(bad.code, 0);
  assert.equal(bad.out, '');
  const empty = spawnSync(process.execPath, [path.join(repo, HOOK)], { cwd: repo, encoding: 'utf8', input: '' });
  assert.equal(empty.status, 0);
});

test('before a compaction it says what the summary must keep', () => {
  const repo = repoWithHook();
  const r = runHook(repo, { hook_event_name: 'PreCompact' });
  assert.equal(r.code, 0, r.err);
  for (const phrase of ['branch', 'last commit', 'plan', 'spec', 'next step', 'open review finding', 'decision', 'measured duration']) {
    assert.ok(r.out.includes(phrase), `compaction instructions lack: ${phrase}`);
  }
  assert.throws(() => JSON.parse(r.out), 'PreCompact stdout is read as plain instructions, not JSON');
});

// Replace the repo's resume notes with `notes`: [slice, text, age in hours] each.
function setResumeNotes(repo, notes) {
  fs.rmSync(path.join(repo, '.superpowers', 'sdd'), { recursive: true, force: true });
  for (const [slice, text, ageHours] of notes) {
    const file = write(repo, `.superpowers/sdd/${slice}/resume.md`, text);
    const when = new Date(Date.now() - ageHours * 3600_000);
    fs.utimesSync(file, when, when);
  }
}

const afterCompaction = (repo) => runHook(repo, { hook_event_name: 'SessionStart', source: 'compact' });

test('after a compaction it restores the working state', () => {
  const repo = repoWithHook();
  const branch = git(repo, 'branch', '--show-current');
  write(repo, '.claude/rules/lessons-data.md', '---\npaths:\n  - "packages/ingest/**"\n---\n\n- a lesson\n');
  write(repo, '.claude/rules/always.md', '# No paths: this one loads every session\n');
  setResumeNotes(repo, [
    ['old-slice', `- Branch \`${branch}\`. Next: Task 2.\n`, 1],
    ['new-slice', `- Branch \`${branch}\`. Next: Task 5.\n`, 0],
  ]);
  write(repo, 'dirty.txt', 'uncommitted\n');

  const r = runHook(repo, { hook_event_name: 'SessionStart', source: 'compact' });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(git(repo, 'branch', '--show-current')), 'the branch is missing');
  assert.ok(r.out.includes(git(repo, 'rev-parse', '--short', 'HEAD')), 'the last commit is missing');
  assert.match(r.out, /uncommitted/);
  assert.match(r.out, /\.superpowers\/sdd\/new-slice\/resume\.md/);
  assert.doesNotMatch(r.out, /old-slice/, 'of the notes for this branch, only the newest is named');
  assert.match(r.out, /\.claude\/rules\/lessons-data\.md/);
  assert.doesNotMatch(r.out, /rules\/always\.md/, 'a rule without paths is restored by Claude Code itself');
  assert.match(r.out, /source of truth/);
  assert.ok(r.out.length < 4000, 'well under the 10,000 character cap on hook output');
});

// Two slices can share one checkout (one of them worked in a worktree, its note written here).
test('it names the resume note of the current branch, not a newer note of another branch', () => {
  const repo = repoWithHook();
  const branch = git(repo, 'branch', '--show-current');
  setResumeNotes(repo, [
    ['this-slice', `- Branch \`${branch}\`. Nothing pushed. Next: Task 4.\n`, 24],
    ['other-slice', '| Branch | `feat/other-work`. Not pushed |\n', 0],
  ]);
  const r = afterCompaction(repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\.superpowers\/sdd\/this-slice\/resume\.md/);
  assert.doesNotMatch(r.out, /other-slice/, 'the note of another branch was offered');
});

// A note states its own branch on a line that says "Branch" first; it may also mention
// the branch of a session next to it.
const PASSING_MENTION = (branch) =>
  `| Branch | \`feat/other-work\`. Not pushed |\n- **Another session works in the main tree** on \`${branch}\`. Do not edit there.\n`;

test('a newer note that only mentions the branch in passing does not win', () => {
  const repo = repoWithHook();
  const branch = git(repo, 'branch', '--show-current');
  setResumeNotes(repo, [
    ['this-slice', `- Branch \`${branch}\`. Nothing pushed. Next: Task 4.\n`, 24],
    ['other-slice', PASSING_MENTION(branch), 0],
  ]);
  const r = afterCompaction(repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Resume note for this branch: \.superpowers\/sdd\/this-slice\/resume\.md/);
  assert.doesNotMatch(r.out, /other-slice/, 'the note of another branch was offered');
});

test('a note that only mentions the branch in passing is not taken as its note', () => {
  const repo = repoWithHook();
  const branch = git(repo, 'branch', '--show-current');
  setResumeNotes(repo, [['other-slice', PASSING_MENTION(branch), 0]]);
  const r = afterCompaction(repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /No resume note names/);
  assert.doesNotMatch(r.out, /Resume note for this branch/);
  assert.match(r.out, /other-slice/, 'the note is still listed, for Claude to judge');
});

test('a branch whose name only starts or ends the same is another branch', () => {
  const repo = repoWithHook();
  const branch = git(repo, 'branch', '--show-current');
  setResumeNotes(repo, [
    ['this-slice', `Branch ${branch}.\n`, 24],
    ['longer-name', `Branch \`${branch}-part-2\`, forked from \`${branch}/base\`.\n`, 1],
    ['prefixed-name', `Branch \`pre-${branch}\`.\n`, 0],
  ]);
  const r = afterCompaction(repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\.superpowers\/sdd\/this-slice\/resume\.md/);
  assert.doesNotMatch(r.out, /longer-name|prefixed-name/);
});

test('when no resume note names the branch it lists them all, newest first, and says so', () => {
  const repo = repoWithHook();
  setResumeNotes(repo, [
    ['slice-b', 'Branch `feat/b`.\n', 2],
    ['slice-a', 'no branch stated\n', 0],
    ['slice-c', 'Branch `feat/c`.\n', 5],
  ]);
  const r = afterCompaction(repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /No resume note names/);
  const at = (slice) => r.out.indexOf(`.superpowers/sdd/${slice}/resume.md`);
  assert.ok(at('slice-a') > -1 && at('slice-b') > -1 && at('slice-c') > -1, `a note is missing:\n${r.out}`);
  assert.ok(at('slice-a') < at('slice-b') && at('slice-b') < at('slice-c'), `not newest first:\n${r.out}`);
});

test('on a detached HEAD no note is taken as the one for the branch', () => {
  const repo = repoWithHook();
  const branch = git(repo, 'branch', '--show-current');
  setResumeNotes(repo, [
    ['slice-a', `Branch \`${branch}\`.\n`, 0],
    ['slice-b', 'Branch `feat/b`.\n', 2],
  ]);
  git(repo, 'checkout', '--detach', '--quiet');
  try {
    const r = afterCompaction(repo);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /No resume note names/);
    assert.match(r.out, /slice-a/);
    assert.match(r.out, /slice-b/);
  } finally {
    git(repo, 'checkout', '--quiet', branch);
  }
});

test('with no resume notes it names none', () => {
  const repo = repoWithHook();
  setResumeNotes(repo, []);
  const r = afterCompaction(repo);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /resume note/i);
});

test('an ordinary session start says nothing', () => {
  const repo = repoWithHook();
  for (const source of ['startup', 'resume', 'clear']) {
    const r = runHook(repo, { hook_event_name: 'SessionStart', source });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, '');
  }
});
