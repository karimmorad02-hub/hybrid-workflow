#!/usr/bin/env node
// scripts/live-smoke.mjs: run the installed hooks and agents in real `claude -p` sessions.
//
//   node scripts/live-smoke.mjs [--list] [--only id,id] [--keep] [--max-cost <usd>]
//
// The unit tests drive each hook with synthetic input. This checks what they cannot: that Claude
// Code really calls the hook with the fields it reads, that a denial reaches the model, that
// agent settings are honoured, and how a subfolder launch behaves. It builds a throwaway repo with
// the full workflow installed (this folder's hybrid_workflow.mjs), then runs one short session per
// check. Each session costs API money, so it is not part of `npm test`; --max-cost stops it.
//
// Verdicts come from ground truth where there is some: whether a subagent transcript exists
// (a denied dispatch leaves none), what the subagent itself answered, its cache-write tokens, a
// file the gate wrote. The parent model's retelling is used only to confirm the denial text.
//
// Not covered: the prose rules in the skill and the agents, which need a full subagent-driven slice.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Claude Code names a project's transcript folder after the working directory.
export const encodeProjectDir = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

// The subagents of one session: type, what the subagent last said, its cache writes, raw text.
export function readSubagents(projectsDir, cwd, sessionId) {
  const dir = path.join(projectsDir, encodeProjectDir(cwd), sessionId, 'subagents');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^agent-.*\.jsonl$/.test(f)); } catch { return []; }
  return files.map((f) => {
    let type = 'unknown';
    try { type = JSON.parse(fs.readFileSync(path.join(dir, f.replace(/\.jsonl$/, '.meta.json')), 'utf8')).agentType || 'unknown'; } catch { /* no meta */ }
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    let finalText = '';
    let cache1h = 0;
    let cache5m = 0;
    const seen = new Set();
    for (const line of raw.split('\n')) {
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      const m = r.message;
      if (r.type !== 'assistant' || !m) continue;
      const text = Array.isArray(m.content) ? m.content.filter((b) => b?.type === 'text').map((b) => b.text).join('') : '';
      if (text.trim()) finalText = text.trim();
      if (m.id && !seen.has(m.id)) { // one response is written on several lines
        seen.add(m.id);
        cache1h += m.usage?.cache_creation?.ephemeral_1h_input_tokens || 0;
        cache5m += m.usage?.cache_creation?.ephemeral_5m_input_tokens || 0;
      }
    }
    return { type, finalText, cache1h, cache5m, raw };
  });
}

const dispatch = (type, model, description) =>
  `Call the Agent tool exactly once with subagent_type "${type}"${model ? `, model "${model}"` : ''}, description "${description}", prompt "Reply with the single word hi". Then tell me verbatim what the tool returned, or the exact denial text if it did not run. Do not retry.`;

const deniedWith = (needle) => ({ result, subs }) => {
  if (subs.length) return { ok: false, detail: `a subagent ran (${subs.map((s) => s.type).join(', ')}), so the dispatch was not denied` };
  if (!result.includes(needle)) return { ok: false, detail: `no subagent ran, but the reply does not carry "${needle}"` };
  return { ok: true, detail: 'denied, and the reason reached the model' };
};
const allowedAs = (type) => ({ result, subs }) => {
  if (subs.length !== 1 || subs[0].type !== type) return { ok: false, detail: `expected one ${type} subagent, found ${subs.length ? subs.map((s) => s.type).join(', ') : 'none'}` };
  if (result.includes('Dispatch-guard')) return { ok: false, detail: 'it ran, but the reply mentions a dispatch-guard denial' };
  return { ok: true, detail: `${type} ran` };
};

const PLAN = '# Plan\n\n### Task 1: Loaders\n\n### Task 2: Leak-safe features [hard]\nWhy hard: leakage.\n';
const withPlan = (repo) => {
  fs.mkdirSync(path.join(repo, 'docs', 'superpowers', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'superpowers', 'plans', 'p.md'), PLAN);
  fs.mkdirSync(path.join(repo, '.superpowers', 'sdd', 's1'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.superpowers', 'sdd', 's1', 'plan-path'), 'docs/superpowers/plans/p.md\n');
};
// A check that fails the first time it runs and passes after, and leaves a file to show it ran.
const withFailOnceProbe = (repo) => {
  const p = path.join(repo, 'tools', 'quality-gate.config.json');
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  cfg.checks.probe = { level: 'error', cmd: 'node -e if(!require("fs").existsSync("probe-ran")){require("fs").writeFileSync("probe-ran","1");console.log("PROBE_FAILED_MARKER");process.exit(1)}' };
  cfg.quick.push('probe');
  fs.writeFileSync(p, `${JSON.stringify(cfg, null, 2)}\n`);
};

// The installer's default for subagent cache lifetime may be 5m. This check is about whether an
// agent file that asks for 1h is honoured, so it asks in its own copy, once.
const withOneHourCache = (repo) => {
  const p = path.join(repo, '.claude', 'agents', 'task-implementer.md');
  const t = fs.readFileSync(p, 'utf8');
  if (/^experimental:/m.test(t)) return;
  fs.writeFileSync(p, t.replace(/^(maxTurns: .*)$/m, 'experimental:\n  cacheTtl: 1h\n$1'));
};

export const CHECKS = [
  {
    id: 'opus-unmarked-denied', title: 'dispatch-guard denies an opus dispatch with no [hard] marker',
    prompt: dispatch('general-purpose', 'opus', 'Say hi'), judge: deniedWith('Dispatch-guard'),
  },
  {
    id: 'sonnet-allowed', title: 'dispatch-guard lets a sonnet dispatch through',
    prompt: dispatch('general-purpose', 'sonnet', 'Say hi'), judge: allowedAs('general-purpose'),
  },
  {
    id: 'plan-unmarked-denied', title: 'a [hard] dispatch for a task the plan does not mark is denied, naming the plan',
    setup: withPlan, prompt: dispatch('general-purpose', 'opus', 'Implement Task 1 [hard]'), judge: deniedWith('not marked [hard]'),
  },
  {
    id: 'plan-marked-allowed', title: 'a [hard] dispatch for a task the plan marks passes',
    setup: withPlan, prompt: dispatch('general-purpose', 'opus', 'Implement Task 2 [hard]'), judge: allowedAs('general-purpose'),
  },
  {
    id: 'explore-no-model-denied', title: 'an Explore dispatch with no model is denied',
    prompt: dispatch('Explore', null, 'List files'), judge: deniedWith('Explore dispatch must pass a model'),
  },
  {
    id: 'explore-haiku-allowed', title: 'an Explore dispatch with a model passes',
    prompt: dispatch('Explore', 'haiku', 'List files'), judge: allowedAs('Explore'),
  },
  {
    id: 'omit-claudemd', title: 'plan-checker starts without the CLAUDE.md block (omitClaudeMd); task-reviewer has it',
    prompt: 'Call the Agent tool twice, in this order: first with subagent_type "plan-checker", then with subagent_type "task-reviewer"; description "Context probe" for both; prompt for both: "Do not use any tools. Reply with ONLY the exact text of the line that begins with \'## Hybrid workflow\' if such a line appears anywhere in the instructions or context you were given at the start; otherwise reply with exactly NONE." Then give me verbatim what each returned. Do not retry.',
    judge({ subs }) {
      const a = subs.find((s) => s.type === 'plan-checker');
      const b = subs.find((s) => s.type === 'task-reviewer');
      if (!a || !b) return { ok: false, detail: `expected both subagents, found ${subs.map((s) => s.type).join(', ') || 'none'}` };
      if (a.finalText.includes('## Hybrid workflow')) return { ok: false, detail: 'plan-checker saw the CLAUDE.md block: omitClaudeMd is not honoured' };
      if (!b.finalText.includes('## Hybrid workflow')) return { ok: false, detail: 'task-reviewer did not see the CLAUDE.md block, so the probe proves nothing' };
      return { ok: true, detail: 'plan-checker saw none; task-reviewer saw the block' };
    },
  },
  {
    id: 'implementer-gate', title: 'implementer-gate sends a stopping implementer back once; an agent file that asks for a 1h cache gets it',
    setup: (repo) => { withOneHourCache(repo); withFailOnceProbe(repo); }, tools: ['Agent', 'Bash'],
    prompt: 'Call the Agent tool exactly once with subagent_type "task-implementer", description "Gate probe", prompt "Do not use any tools. Reply with exactly the word done.". Then give me verbatim what the tool returned. Do not retry.',
    judge({ subs, repoHas }) {
      const s = subs.find((x) => x.type === 'task-implementer');
      if (!s) return { ok: false, detail: 'no task-implementer ran' };
      if (!repoHas('probe-ran')) return { ok: false, detail: 'the quick gate never ran' };
      if (!s.raw.includes('The quick quality gate failed')) return { ok: false, detail: 'the gate ran, but its failure message never reached the implementer' };
      if (!(s.cache1h > 0) || s.cache5m !== 0) return { ok: false, detail: `cache writes were ${s.cache1h} at 1h and ${s.cache5m} at 5m: cacheTtl 1h is not honoured` };
      return { ok: true, detail: `blocked once with the gate output; ${s.cache1h} tokens written at 1h, none at 5m` };
    },
  },
  {
    id: 'subfolder-hooks-not-loaded', title: 'launched from a subfolder, the project hooks are not loaded (the skill and guide say so)',
    cwd: 'tools', prompt: dispatch('general-purpose', 'opus', 'Say hi'),
    judge({ subs }) {
      if (subs.length === 1) return { ok: true, detail: 'the unmarked opus dispatch went through: hooks are not loaded from a subfolder' };
      return { ok: false, detail: 'the hooks now load from a subfolder: reword the skill\'s "project loaded" check and the guide\'s subfolder note' };
    },
  },
];

// ---------------------------------------------------------------------------------------------
function main() {
  const argv = process.argv.slice(2);
  const fail = (m) => { console.error(m); process.exit(1); };
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv.includes('--list')) {
    for (const c of CHECKS) console.log(`${c.id.padEnd(30)} ${c.title}`);
    return;
  }
  let chosen = CHECKS;
  if (val('--only')) {
    const ids = val('--only').split(',');
    const unknown = ids.filter((i) => !CHECKS.some((c) => c.id === i));
    if (unknown.length) fail(`Unknown check: ${unknown.join(', ')}. Known: ${CHECKS.map((c) => c.id).join(', ')}`);
    chosen = CHECKS.filter((c) => ids.includes(c.id));
  }
  const maxCost = Number(val('--max-cost') ?? 4);
  if (!(maxCost > 0)) fail('--max-cost needs a positive number of US dollars');

  if (spawnSync('claude', ['--version'], { encoding: 'utf8' }).error) {
    fail('The claude CLI is not on PATH. Install Claude Code and sign in; this script runs real sessions.');
  }

  // One installed repo, copied per check so a check can change its own copy.
  const work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hw-live-')));
  const base = path.join(work, 'base');
  fs.mkdirSync(base);
  const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  const git = (cwd, ...a) => sh('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', ...a], cwd);
  git(base, 'init', '-q', '-b', 'main');
  const cache = path.join(HW, 'test', '.cache', 'skills');
  if (fs.existsSync(cache)) fs.cpSync(cache, path.join(base, '.claude', 'skills'), { recursive: true });
  const inst = sh(process.execPath, [path.join(HW, 'hybrid_workflow.mjs'), '--full', '--vcs', 'none'], base);
  if (inst.status !== 0) fail(`The installer failed:\n${inst.stdout}${inst.stderr}`);
  git(base, 'add', '-A');
  git(base, 'commit', '-q', '-m', 'setup');
  git(base, 'switch', '-q', '-c', 'feat/live');

  const projects = path.join(os.homedir(), '.claude', 'projects');
  let spent = 0;
  let failed = 0;
  console.log(`Live smoke: ${chosen.length} check(s), up to $${maxCost} (list prices). Working copy: ${work}\n`);
  for (const c of chosen) {
    if (spent >= maxCost) { console.log(`STOP  budget of $${maxCost} reached before ${c.id}`); failed += 1; break; }
    const repo = path.join(work, c.id);
    fs.cpSync(base, repo, { recursive: true, filter: (s) => path.basename(s) !== '.git' });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'setup');
    git(repo, 'switch', '-q', '-c', 'feat/live');
    if (c.setup) c.setup(repo);
    const cwd = c.cwd ? path.join(repo, c.cwd) : repo;
    const t0 = Date.now();
    const r = spawnSync('claude', ['-p', c.prompt, '--model', 'sonnet', '--max-turns', '6', '--output-format', 'json', '--allowedTools', ...(c.tools || ['Agent'])], {
      cwd, encoding: 'utf8', timeout: 420000, input: '', maxBuffer: 32 * 1024 * 1024,
    });
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { /* not JSON */ }
    if (!out) { failed += 1; console.log(`FAIL  ${c.id}: the session produced no JSON (exit ${r.status}) ${String(r.stderr).slice(0, 160)}`); continue; }
    spent += out.total_cost_usd || 0;
    const subs = readSubagents(projects, fs.realpathSync.native(cwd), out.session_id);
    const v = c.judge({ result: String(out.result || ''), subs, repoHas: (f) => fs.existsSync(path.join(repo, f)) });
    if (!v.ok) failed += 1;
    console.log(`${v.ok ? 'PASS' : 'FAIL'}  ${c.id}  (${((Date.now() - t0) / 1000).toFixed(0)}s, $${(out.total_cost_usd || 0).toFixed(2)})\n      ${c.title}\n      ${v.detail}`);
  }
  console.log(`\n${chosen.length - failed} of ${chosen.length} passed. Spent about $${spent.toFixed(2)} at list prices.`);
  if (!argv.includes('--keep')) fs.rmSync(work, { recursive: true, force: true });
  else console.log(`Kept ${work}`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
