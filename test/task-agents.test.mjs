// Implementers, task reviewers and the plan checker are project agents whose files pin the
// model, effort, turn limit and compaction window. A prose rule alone did not hold: measured
// sessions sent a third of the dispatches to the most expensive model, and a few implementers
// ran for hundreds of turns at several hundred thousand tokens of context.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { commitAll, fullInstall, has, makeRepo, read, runInstaller, seedVendored, write } from './helpers.mjs';

const IMPLEMENTER = '.claude/agents/task-implementer.md';
const REVIEWER = '.claude/agents/task-reviewer.md';
const CHECKER = '.claude/agents/plan-checker.md';
const CONFIG = 'tools/quality-gate.config.json';

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, 'no frontmatter block');
  const out = {};
  let parent = null; // a key with no value opens a map; its indented lines belong to it
  for (const line of m[1].split('\n')) {
    const nested = line.match(/^ {2}(\w+): (.+)$/);
    if (nested) {
      assert.ok(parent, `indented line with no map above it: ${line}`);
      out[parent][nested[1]] = nested[2];
      continue;
    }
    const open = line.match(/^(\w+):$/);
    if (open) { parent = open[1]; out[parent] = {}; continue; }
    const i = line.indexOf(': ');
    assert.ok(i > 0, `frontmatter line is not "key: value": ${line}`);
    parent = null;
    out[line.slice(0, i)] = line.slice(i + 2);
  }
  return out;
}

const readConfig = (repo) => JSON.parse(read(repo, CONFIG));
const writeConfig = (repo, cfg) => write(repo, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);

test('full mode writes the three task agents with pinned limits', () => {
  const repo = fullInstall();
  const impl = frontmatter(read(repo, IMPLEMENTER));
  assert.equal(impl.name, 'task-implementer');
  assert.equal(impl.model, 'sonnet');
  assert.equal(impl.effort, 'xhigh');
  assert.equal(impl.maxTurns, '150');
  assert.equal(impl.autoCompactWindow, '200000');
  assert.match(impl.disallowedTools, /\bAgent\b/, 'an implementer must not dispatch subagents');
  assert.match(impl.disallowedTools, /\bArtifact\b/, 'an implementer publishes nothing; the tool definition is dead weight');
  assert.ok(!('tools' in impl), 'the implementer keeps the inherited tools');

  const rev = frontmatter(read(repo, REVIEWER));
  assert.equal(rev.name, 'task-reviewer');
  assert.equal(rev.model, 'sonnet');
  assert.equal(rev.maxTurns, '60');
  assert.equal(rev.autoCompactWindow, '200000');
  assert.equal(rev.tools, 'Read, Grep, Glob, Bash');

  const chk = frontmatter(read(repo, CHECKER));
  assert.equal(chk.name, 'plan-checker');
  assert.equal(chk.model, 'sonnet');
  assert.equal(chk.maxTurns, '60');
  assert.equal(chk.tools, 'Read, Grep, Glob, Bash');

  for (const file of [IMPLEMENTER, REVIEWER, CHECKER]) {
    const text = read(repo, file);
    assert.match(text, /Managed by hybrid_workflow\.mjs/, `${file} lacks the managed marker`);
    assert.ok(frontmatter(text).description.length > 40, `${file} needs a description Claude can route on`);
  }
});

test('the agent bodies carry the rules that keep a long run cheap and recoverable', () => {
  const repo = fullInstall();
  const impl = read(repo, IMPLEMENTER);
  for (const phrase of [
    'brief', 'report file', 'summarised', 'turn limit', 'offset and limit',
    'in the background', 'sleep loop', 'in a file', 'Never dispatch a subagent',
  ]) {
    assert.ok(impl.includes(phrase), `implementer lacks: ${phrase}`);
  }
  const rev = read(repo, REVIEWER);
  for (const phrase of ['read-only', 'Never edit', 'recorded decision', 'has not reviewed']) {
    assert.ok(rev.includes(phrase), `reviewer lacks: ${phrase}`);
  }
  const chk = read(repo, CHECKER);
  for (const phrase of ['exists', 'signature', 'Create', 'Modify', 'Report only', 'Never edit']) {
    assert.ok(chk.includes(phrase), `plan checker lacks: ${phrase}`);
  }
});

test('the limits come from the gate config, and a re-run applies a changed value', () => {
  const repo = fullInstall();
  const cfg = readConfig(repo);
  assert.deepEqual(cfg.agents.implementer, { model: 'sonnet', effort: 'xhigh', maxTurns: 150, autoCompactWindow: 200000, cacheTtl: '5m' });
  assert.deepEqual(cfg.agents.reviewer, { model: 'sonnet', effort: 'xhigh', maxTurns: 60, autoCompactWindow: 200000, cacheTtl: '5m' });
  assert.deepEqual(cfg.agents.planChecker, { model: 'sonnet', effort: 'high', maxTurns: 60, autoCompactWindow: 200000, cacheTtl: '5m' });

  cfg.agents.implementer.maxTurns = 90;
  cfg.agents.implementer.autoCompactWindow = 300000;
  cfg.agents.reviewer.model = 'opus';
  delete cfg.agents.reviewer.effort; // an omitted effort leaves the choice to the session settings
  writeConfig(repo, cfg);
  const r = runInstaller(repo, ['--vcs', 'github']);
  assert.equal(r.code, 0, r.out);
  const impl = frontmatter(read(repo, IMPLEMENTER));
  assert.equal(impl.maxTurns, '90');
  assert.equal(impl.autoCompactWindow, '300000');
  const rev = frontmatter(read(repo, REVIEWER));
  assert.equal(rev.model, 'opus');
  assert.ok(!('effort' in rev), 'no effort line when the config omits it');
  assert.equal(rev.maxTurns, '60', 'values the user did not change keep their defaults');
});

test('an invalid agent setting stops the run and names every problem', () => {
  const repo = fullInstall();
  const before = read(repo, IMPLEMENTER);
  const cfg = readConfig(repo);
  cfg.agents.implementer.autoCompactWindow = 50000; // below the documented 100000 floor
  cfg.agents.implementer.model = 'gpt-9';
  cfg.agents.reviewer.maxTurns = 0;
  cfg.agents.planChecker.effort = 'extreme';
  writeConfig(repo, cfg);
  const r = runInstaller(repo, ['--vcs', 'github']);
  assert.notEqual(r.code, 0, 'an invalid setting must not pass silently');
  for (const phrase of [
    'agents.implementer.autoCompactWindow', 'agents.implementer.model',
    'agents.reviewer.maxTurns', 'agents.planChecker.effort',
  ]) {
    assert.ok(r.out.includes(phrase), `the error does not name ${phrase}:\n${r.out}`);
  }
  assert.equal(read(repo, IMPLEMENTER), before, 'no agent file may change on a failed run');
});

test('a config written by an earlier installer gets the new keys, and keeps its own values', () => {
  const repo = fullInstall();
  const cfg = readConfig(repo);
  delete cfg.agents;
  delete cfg.contextGuard;
  cfg.readGuard.maxKB = 55;
  writeConfig(repo, cfg);
  commitAll(repo, 'older config');
  const r = runInstaller(repo, ['--vcs', 'github']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /MERGE.*agents/);
  assert.match(r.out, /MERGE.*contextGuard/);
  const after = readConfig(repo);
  assert.equal(after.agents.implementer.maxTurns, 150);
  assert.equal(after.contextGuard.resetAtTokens, 250000);
  assert.equal(after.readGuard.maxKB, 55, 'an existing value must survive the merge');
});

test('an agent file of your own with one of the new names is kept, in full and in minimal mode', () => {
  const mine = '---\nname: task-implementer\ndescription: My own implementer.\n---\n\nMine.\n';
  const repo = makeRepo();
  write(repo, IMPLEMENTER, mine);
  seedVendored(repo);
  const full = runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.equal(full.code, 0, full.out);
  assert.equal(read(repo, IMPLEMENTER), mine);
  assert.match(full.out, /KEEP.*task-implementer/);
  assert.ok(has(repo, REVIEWER), 'the other agents are still written');

  const minimal = runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.equal(minimal.code, 0, minimal.out);
  assert.equal(read(repo, IMPLEMENTER), mine, 'minimal mode must not delete a file it does not own');
  assert.ok(!has(repo, REVIEWER), 'minimal mode removes the managed agents');
});

test('a fresh minimal install has no task agents, and the installer refreshes its own copies', () => {
  const minimal = makeRepo();
  const r = runInstaller(minimal, ['--minimal', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  for (const file of [IMPLEMENTER, REVIEWER, CHECKER]) assert.ok(!has(minimal, file));

  const repo = fullInstall();
  const original = read(repo, REVIEWER);
  fs.writeFileSync(path.join(repo, REVIEWER), original.replace('maxTurns: 60', 'maxTurns: 999'), 'utf8');
  runInstaller(repo, ['--vcs', 'github']);
  assert.equal(read(repo, REVIEWER), original, 'a managed copy should be refreshed');
});

test('the diagnostics report the task agents', () => {
  const repo = makeRepo();
  seedVendored(repo);
  const r = runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.match(r.out, /PASS\] task agents/);
});

// A subagent's prompt cache lives five minutes unless its file asks for an hour. An
// implementer that waits on a long test run or a review round pays for its whole context
// again when the cache has expired; a short-lived agent does not need the dearer hour.
test('by default no task agent asks for a one-hour prompt cache', () => {
  // Measured on one repository's implementers: the 1h write premium on every written token
  // (about $49) outweighed the re-writes it avoided after 50 long pauses (about $24).
  const repo = fullInstall();
  for (const file of [IMPLEMENTER, REVIEWER, CHECKER]) assert.ok(!('experimental' in frontmatter(read(repo, file))), `${file} asks for a 1h cache`);
});

test('cacheTtl comes from the gate config: 1h writes the block, 5m writes none, a bad value stops the run', () => {
  const repo = fullInstall();
  const cfg = readConfig(repo);
  cfg.agents.implementer.cacheTtl = '1h';
  cfg.agents.reviewer.cacheTtl = '5m';
  writeConfig(repo, cfg);
  const r = runInstaller(repo, ['--vcs', 'github']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(frontmatter(read(repo, IMPLEMENTER)).experimental, { cacheTtl: '1h' });
  assert.ok(!('experimental' in frontmatter(read(repo, REVIEWER))));

  cfg.agents.implementer.cacheTtl = '5m';
  writeConfig(repo, cfg);
  assert.equal(runInstaller(repo, ['--vcs', 'github']).code, 0);
  assert.ok(!('experimental' in frontmatter(read(repo, IMPLEMENTER))), 'back to 5m removes the block');

  const before = read(repo, REVIEWER);
  cfg.agents.reviewer.cacheTtl = 'forever';
  writeConfig(repo, cfg);
  const bad = runInstaller(repo, ['--vcs', 'github']);
  assert.notEqual(bad.code, 0);
  assert.ok(bad.out.includes('agents.reviewer.cacheTtl'), bad.out);
  assert.equal(read(repo, REVIEWER), before);
});

test('a config from before cacheTtl existed gets the 5m default, so no agent asks for a 1h cache', () => {
  const repo = fullInstall();
  const cfg = readConfig(repo);
  for (const role of ['implementer', 'reviewer', 'planChecker']) delete cfg.agents[role].cacheTtl;
  writeConfig(repo, cfg);
  const r = runInstaller(repo, ['--vcs', 'github']);
  assert.equal(r.code, 0, r.out);
  assert.ok(!('experimental' in frontmatter(read(repo, IMPLEMENTER))));
});

test('agents that read their own inputs start without CLAUDE.md; the others keep it', () => {
  const repo = fullInstall();
  for (const file of [CHECKER, '.claude/agents/security-reviewer.md', '.claude/agents/ml-correctness-reviewer.md']) {
    assert.equal(frontmatter(read(repo, file)).omitClaudeMd, 'true', `${file} should set omitClaudeMd`);
  }
  for (const file of [IMPLEMENTER, REVIEWER]) {
    assert.ok(!('omitClaudeMd' in frontmatter(read(repo, file))), `${file} needs the project standards in context`);
  }
});
