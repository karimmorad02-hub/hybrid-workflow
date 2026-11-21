// The implementer-gate hook runs the quick quality gate when a task-implementer tries to stop,
// and sends it back once with the gate's output if the gate fails. A check that must hold
// every time belongs in a hook, not in a prose rule the implementer may skip; this catches a
// lint or format failure before the reviewer spends a round on it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { fullInstall, has, makeRepo, read, runInstaller, write, commitAll } from './helpers.mjs';

const HOOK = '.claude/hooks/implementer-gate.mjs';
const CONFIG = 'tools/quality-gate.config.json';

let shared;
const installed = () => (shared ||= fullInstall());

// A throwaway copy of the installed repo, so a test can change its config.
function copyOfInstalled() {
  const repo = makeRepo();
  fs.cpSync(installed(), repo, { recursive: true, filter: (src) => path.basename(src) !== '.git' });
  return repo;
}

// Adds a check to the quick gate that fails and prints a marker.
function failingGate(repo) {
  const cfg = JSON.parse(read(repo, CONFIG));
  cfg.checks.probe = { level: 'error', cmd: 'node -e console.log("PROBE_FAILED_MARKER");process.exit(1)' };
  cfg.quick.push('probe');
  write(repo, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
}

function stop(repo, extra = {}) {
  const r = spawnSync(process.execPath, [path.join(repo, HOOK)], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({
      hook_event_name: 'SubagentStop', agent_type: 'task-implementer', agent_id: 'a1', cwd: repo,
      stop_hook_active: false, last_assistant_message: 'Done.', ...extra,
    }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

const allowed = (r) => { assert.equal(r.code, 0, r.err); assert.equal(r.out, '', 'the hook must print nothing when it lets the agent stop'); };

test('the installer wires the hook on task-implementer stops in full mode, once, and removes it in minimal', () => {
  const repo = makeRepo();
  assert.equal(runInstaller(repo, ['--full', '--vcs', 'none']).code, 0);
  assert.equal(runInstaller(repo, ['--vcs', 'none']).code, 0);
  const stops = JSON.parse(read(repo, '.claude/settings.json')).hooks.SubagentStop;
  const ours = stops.filter((e) => JSON.stringify(e).includes('implementer-gate.mjs'));
  assert.deepEqual(ours.map((e) => e.matcher), ['task-implementer']);
  assert.ok(has(repo, HOOK));

  commitAll(repo, 'full');
  assert.equal(runInstaller(repo, ['--minimal', '--vcs', 'none']).code, 0);
  assert.ok(!has(repo, HOOK));
  assert.ok(!read(repo, '.claude/settings.json').includes('implementer-gate'));
});

test('a passing quick gate lets the implementer stop, silently', () => {
  allowed(stop(installed()));
});

test('a failing quick gate sends the implementer back, with the gate output and what to do', () => {
  const repo = copyOfInstalled();
  failingGate(repo);
  const r = stop(repo);
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /PROBE_FAILED_MARKER/, 'the reason must carry the gate output');
  assert.match(out.reason, /probe/, 'and name the failing check');
  assert.match(out.reason, /commit/i, 'and say what to do next');
  assert.ok(out.reason.length < 4000, 'the reason is read into the implementer context: keep it short');
});

test('it blocks only once: a second stop after a block goes through', () => {
  const repo = copyOfInstalled();
  failingGate(repo);
  allowed(stop(repo, { stop_hook_active: true }));
});

test('other agents are left alone', () => {
  const repo = copyOfInstalled();
  failingGate(repo);
  allowed(stop(repo, { agent_type: 'task-reviewer' }));
  allowed(stop(repo, { agent_type: '' }));
});

test('implementerGate.enabled = false turns it off', () => {
  const repo = copyOfInstalled();
  failingGate(repo);
  const cfg = JSON.parse(read(repo, CONFIG));
  cfg.implementerGate = { enabled: false };
  write(repo, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
  allowed(stop(repo));
});

test('it fails open: no gate script, bad input, or a gate that cannot run', () => {
  const repo = copyOfInstalled();
  failingGate(repo);
  fs.rmSync(path.join(repo, 'tools', 'quality-gate.mjs'));
  allowed(stop(repo));
  const bad = spawnSync(process.execPath, [path.join(installed(), HOOK)], { encoding: 'utf8', input: 'not json', env: { ...process.env, CLAUDE_PROJECT_DIR: installed() } });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
});

test('a config from before implementerGate existed gets the key', () => {
  const repo = copyOfInstalled();
  const cfg = JSON.parse(read(repo, CONFIG));
  delete cfg.implementerGate;
  write(repo, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
  const r = runInstaller(repo, ['--vcs', 'github']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /MERGE.*implementerGate/);
  assert.equal(JSON.parse(read(repo, CONFIG)).implementerGate.enabled, true);
});

test('the skill and the manual describe the hook', () => {
  const repo = installed();
  assert.ok(read(repo, '.claude/skills/hybrid-workflow/SKILL.md').includes('`implementer-gate`'));
  const manual = read(repo, 'docs/workflow/HOW_TO_RUN.md');
  for (const phrase of ['`implementer-gate`', '`implementerGate.enabled`']) assert.ok(manual.includes(phrase), `manual lacks ${phrase}`);
});
