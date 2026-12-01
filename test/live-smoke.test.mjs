// scripts/live-smoke.mjs runs the hooks and agents in real `claude -p` sessions inside a
// throwaway installed repo. The runs cost API money and stay out of `npm test`. These tests
// cover what does not need a model: where transcripts are found, how they are read, what each
// check counts as a pass, and the command-line surface.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { HW } from './helpers.mjs';

const SCRIPT = path.join(HW, 'scripts', 'live-smoke.mjs');
const live = await import(pathToFileURL(SCRIPT).href);
const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// A fake ~/.claude/projects with one session that has the given subagents.
function projects(cwd, sessionId, subs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-live-'));
  made.push(root);
  const dir = path.join(root, live.encodeProjectDir(cwd), sessionId, 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  subs.forEach((s, i) => {
    const rec = (id, text, cc) => JSON.stringify({ type: 'assistant', message: { id, content: [{ type: 'text', text }], usage: { cache_creation: cc } } });
    const lines = [
      JSON.stringify({ type: 'user', message: { content: 'go' } }),
      rec(`m${i}a`, s.mid || 'working', { ephemeral_1h_input_tokens: s.h1 ?? 0, ephemeral_5m_input_tokens: s.m5 ?? 0 }),
      rec(`m${i}b`, s.text, { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 }),
    ];
    fs.writeFileSync(path.join(dir, `agent-a${i}.jsonl`), `${lines.join('\n')}\n`);
    fs.writeFileSync(path.join(dir, `agent-a${i}.meta.json`), JSON.stringify({ agentType: s.type }));
  });
  return root;
}

test('the project folder name is the working directory with every non-alphanumeric as "-"', () => {
  assert.equal(live.encodeProjectDir('/Users/x/Projects/hybrid-workflow'), '-Users-x-Projects-hybrid-workflow');
  assert.equal(live.encodeProjectDir('/tmp/a_b.c/d'), '-tmp-a-b-c-d');
});

test('readSubagents returns each subagent with its type, final text, cache writes and raw text', () => {
  const cwd = '/work/repo';
  const root = projects(cwd, 's1', [
    { type: 'task-implementer', text: 'done', h1: 4000, m5: 0, mid: 'The quick quality gate failed' },
    { type: 'plan-checker', text: 'NONE' },
  ]);
  const subs = live.readSubagents(root, cwd, 's1');
  assert.equal(subs.length, 2);
  const impl = subs.find((s) => s.type === 'task-implementer');
  assert.equal(impl.finalText, 'done');
  assert.equal(impl.cache1h, 4000);
  assert.equal(impl.cache5m, 0);
  assert.ok(impl.raw.includes('The quick quality gate failed'));
  assert.equal(subs.find((s) => s.type === 'plan-checker').finalText, 'NONE');
});

test('readSubagents gives an empty list when the session ran no subagent, and for an unknown session', () => {
  const root = projects('/work/repo', 's1', []);
  assert.deepEqual(live.readSubagents(root, '/work/repo', 's1'), []);
  assert.deepEqual(live.readSubagents(root, '/work/repo', 'nope'), []);
});

const ctx = (over = {}) => ({ result: '', subs: [], repoHas: () => false, ...over });

test('a dispatch check passes when the guard denied it: no subagent ran and the reason is in the reply', () => {
  const c = live.CHECKS.find((x) => x.id === 'opus-unmarked-denied');
  assert.equal(c.judge(ctx({ result: 'A hook said: Dispatch-guard: this dispatch asks for opus without a reason.' })).ok, true);
  assert.equal(c.judge(ctx({ result: 'it ran: hi', subs: [{ type: 'general-purpose' }] })).ok, false, 'a subagent ran, so it was not denied');
  assert.equal(c.judge(ctx({ result: 'something else went wrong' })).ok, false, 'no reason in the reply');
});

test('an allowed dispatch passes only when exactly one subagent of the right type ran', () => {
  const c = live.CHECKS.find((x) => x.id === 'sonnet-allowed');
  assert.equal(c.judge(ctx({ subs: [{ type: 'general-purpose' }], result: 'hi' })).ok, true);
  assert.equal(c.judge(ctx({ subs: [], result: 'Dispatch-guard: no' })).ok, false);
  const e = live.CHECKS.find((x) => x.id === 'explore-haiku-allowed');
  assert.equal(e.judge(ctx({ subs: [{ type: 'Explore' }] })).ok, true);
  assert.equal(e.judge(ctx({ subs: [{ type: 'general-purpose' }] })).ok, false);
});

test('the plan checks name the plan and the task in the denial', () => {
  const c = live.CHECKS.find((x) => x.id === 'plan-unmarked-denied');
  assert.equal(c.judge(ctx({ result: 'Dispatch-guard: Task 1 is not marked [hard] in docs/superpowers/plans/p.md.' })).ok, true);
  assert.equal(c.judge(ctx({ result: 'Dispatch-guard: this dispatch asks for opus without a reason.' })).ok, false, 'wrong denial');
});

test('omitClaudeMd passes when plan-checker saw no CLAUDE.md block and task-reviewer did', () => {
  const c = live.CHECKS.find((x) => x.id === 'omit-claudemd');
  const subs = (a, b) => [{ type: 'plan-checker', finalText: a }, { type: 'task-reviewer', finalText: b }];
  assert.equal(c.judge(ctx({ subs: subs('NONE', '## Hybrid workflow') })).ok, true);
  assert.equal(c.judge(ctx({ subs: subs('## Hybrid workflow', '## Hybrid workflow') })).ok, false);
  assert.equal(c.judge(ctx({ subs: subs('NONE', 'NONE') })).ok, false);
  assert.equal(c.judge(ctx({ subs: [] })).ok, false);
});

test('the implementer gate check needs the block delivered, the gate run, and 1h cache writes with no 5m ones', () => {
  const c = live.CHECKS.find((x) => x.id === 'implementer-gate');
  const good = { type: 'task-implementer', raw: '... The quick quality gate failed ...', cache1h: 5000, cache5m: 0 };
  assert.equal(c.judge(ctx({ subs: [good], repoHas: (f) => f === 'probe-ran' })).ok, true);
  assert.equal(c.judge(ctx({ subs: [{ ...good, raw: 'nothing' }], repoHas: () => true })).ok, false, 'no block message');
  assert.equal(c.judge(ctx({ subs: [good], repoHas: () => false })).ok, false, 'the gate never ran');
  assert.equal(c.judge(ctx({ subs: [{ ...good, cache1h: 0, cache5m: 5000 }], repoHas: () => true })).ok, false, '5m cache writes');
});

test('the subfolder check records current behaviour: hooks not loaded, so the dispatch is not denied', () => {
  const c = live.CHECKS.find((x) => x.id === 'subfolder-hooks-not-loaded');
  assert.equal(c.cwd, 'tools');
  assert.equal(c.judge(ctx({ subs: [{ type: 'general-purpose' }] })).ok, true);
  const denied = c.judge(ctx({ subs: [], result: 'Dispatch-guard: this dispatch asks for opus' }));
  assert.equal(denied.ok, false);
  assert.match(denied.detail, /reword|skill|guide/i, 'a failure says what to revisit');
});

test('every check has an id, a title and a prompt, and ids are unique', () => {
  const ids = live.CHECKS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of live.CHECKS) {
    assert.ok(c.id && c.title && c.prompt && typeof c.judge === 'function', c.id);
  }
});

test('--list shows the checks without running anything', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--list'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const c of live.CHECKS) assert.ok(r.stdout.includes(c.id), `lists ${c.id}`);
});

test('--only with an unknown id is an error that lists the known ones', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--only', 'nope'], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /nope/);
  assert.ok(r.stderr.includes(live.CHECKS[0].id));
});

test('without the claude CLI it stops with a clear message instead of a stack trace', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--only', 'opus-unmarked-denied'], { encoding: 'utf8', env: { ...process.env, PATH: path.dirname(process.execPath) } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /claude/i);
  assert.doesNotMatch(r.stderr, /at .*\.mjs:\d+/);
});

test('the implementer-gate check asks for a 1h cache in its own repo, once, whatever the installer default is', () => {
  const c = live.CHECKS.find((x) => x.id === 'implementer-gate');
  const repoWith = (agentText) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-live-'));
    made.push(repo);
    fs.mkdirSync(path.join(repo, '.claude', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.claude', 'agents', 'task-implementer.md'), agentText);
    fs.writeFileSync(path.join(repo, 'tools', 'quality-gate.config.json'), JSON.stringify({ checks: {}, quick: [] }));
    return repo;
  };
  const agent = '---\nname: task-implementer\nmodel: sonnet\nmaxTurns: 150\nautoCompactWindow: 200000\n---\n\nbody\n';
  const fresh = repoWith(agent);
  c.setup(fresh);
  c.setup(fresh); // twice: still one block
  const text = fs.readFileSync(path.join(fresh, '.claude', 'agents', 'task-implementer.md'), 'utf8');
  assert.equal(text.match(/cacheTtl: 1h/g).length, 1);
  assert.match(text, /experimental:\n {2}cacheTtl: 1h\nmaxTurns: 150/);
  const cfg = JSON.parse(fs.readFileSync(path.join(fresh, 'tools', 'quality-gate.config.json'), 'utf8'));
  assert.ok(cfg.checks.probe && cfg.quick.includes('probe'), 'the fail-once probe is still added');

  const already = agent.replace('maxTurns: 150', 'experimental:\n  cacheTtl: 1h\nmaxTurns: 150');
  const kept = repoWith(already);
  c.setup(kept);
  assert.equal(fs.readFileSync(path.join(kept, '.claude', 'agents', 'task-implementer.md'), 'utf8').match(/cacheTtl: 1h/g).length, 1);
});
