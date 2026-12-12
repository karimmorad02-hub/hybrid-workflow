#!/usr/bin/env node
// ==============================================================================
// hybrid_workflow.mjs — Hybrid AI-assisted development workflow, v2
//
// Cross-platform (Windows, macOS, Linux). Works on new and existing repositories,
// hosted on GitHub, GitLab (cloud or self-hosted), or anywhere else. Safe to re-run.
// Requires Git and Node.js 18+. Python projects use uv.
//
// Each concern has exactly one owner:
//   Superpowers ............ design, plans, TDD, execution, code review, branch finish
//   code-simplifier ........ post-execution cleanup
//   Context7 (MCP) ......... current library docs
//   LikeC4 ................. architecture as code, validation, CI diagrams
//   Pocock skills .......... to-tickets, handoff (vendored at a pinned commit)
//   ui-ux-pro-max .......... UI/UX design guidance, opt-in with --ui (vendored, pinned)
//   Zensical ............... documentation site built from docs/
//   This repo .............. tiering, quality gate, git safety, drift, specialist
//                            reviewers, implementation records, and the learning loop
//
// Usage: node hybrid_workflow.mjs [--local | --global] [--full | --minimal] [--force]
//                                 [--vcs github|gitlab|both|none] [--domains a,b]
//                                 [--ui | --no-ui] [--pilot] [--update-skills] [--help]
//
// This file is self-contained on purpose: templates are embedded so it can be copied
// and run with Node alone. Tests live next to it in test/ (npm test).
// ==============================================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ------------------------------------------------------------------------------
// Pinned versions (update deliberately, then re-run the installer)
// ------------------------------------------------------------------------------
const PINS = {
  likec4: '1.59.4',
  ruff: '0.16.10',
  mypy: '2.4.0',
  pytest: '9.1.1',
  'pytest-testmon': '2.4.2',
  'pytest-cov': '7.1.0',
  'diff-cover': '12.0.0',
  'pip-audit': '2.10.1',
  deptry: '0.25.1',
  bandit: '1.9.4',
  zizmor: '1.25.2',
  zensical: '0.0.73',
};
const UV_VERSION = '0.12.23';
const GITLEAKS_VERSION = '8.30.1';
const PYTHON_MIN = '3.11';

const VENDOR = {
  repo: 'https://github.com/mattpocock/skills',
  commit: 'b0618bc436ad893b3c5e84e55fba86586d34a404',
  license: 'MIT',
  skills: {
    'to-tickets': 'skills/engineering/to-tickets',
    'setup-matt-pocock-skills': 'skills/engineering/setup-matt-pocock-skills',
    triage: 'skills/engineering/triage',
    handoff: 'skills/productivity/handoff',
  },
};

// Opt-in UI/UX design skill (--ui). Only its skill folder is copied; the script paths in its
// Markdown are rewritten from the plugin root to the repo-relative path.
const UI_VENDOR = {
  repo: 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill',
  commit: 'a38d04c3d5c298c851dbe5e6ee1965ee3de42cb5', // tag v2.15.0
  license: 'MIT',
  name: 'ui-ux-pro-max',
  path: '.claude/skills/ui-ux-pro-max',
};
const UI_SCRIPT = '.claude/skills/ui-ux-pro-max/scripts/search.py';
const UI_PERMS = [`Bash(python ${UI_SCRIPT}:*)`, `Bash(python3 ${UI_SCRIPT}:*)`, `Bash(py -3 ${UI_SCRIPT}:*)`];

const PLUGINS = ['superpowers@claude-plugins-official', 'code-simplifier@claude-plugins-official'];

// Cross-project working rules. Installed into ~/.claude/rules by --global, never into a repo.
const GLOBAL_RULES = {
  'buildable_at_every_commit.md': TPL_RULE_BUILDABLE,
  'fewer_coupled_transforms.md': TPL_RULE_TRANSFORMS,
  'surface_semantic_conflicts.md': TPL_RULE_SEMANTIC,
  'context7.md': TPL_RULE_CONTEXT7,
  'verify_before_reporting.md': TPL_RULE_VERIFY,
};
const RULES_DIR = path.join(os.homedir(), '.claude', 'rules');

// Domain standards files in docs/standards/ (core.md is always loaded).
const DOMAINS = ['forecasting', 'energy', 'optimization', 'economics', 'documents-ai', 'data-engineering', 'data-quality', 'visualization', 'ui'];
const STD_RULE_PREFIX = 'hybrid-standards-';
// Marks a skill or agent file as written by this script (see isForeignSkill).
const MANAGED_MARK = '<!-- Managed by hybrid_workflow.mjs: re-running the installer overwrites this file. -->';

// Agents the workflow dispatches by role. Their files pin what a prose rule did not hold:
// in measured sessions a third of the dispatches went to the most expensive model, and the
// implementers that passed 200k tokens of context used 89% of the implementers' input.
// Per-repo values live in tools/quality-gate.config.json under "agents".
const TASK_AGENTS = {
  'task-implementer.md': (s) => TPL_AGENT_IMPLEMENTER(s.implementer),
  'task-reviewer.md': (s) => TPL_AGENT_TASK_REVIEWER(s.reviewer),
  'plan-checker.md': (s) => TPL_AGENT_PLAN_CHECKER(s.planChecker),
};
const AGENT_DEFAULTS = {
  $comment: 'Settings written into .claude/agents/{task-implementer,task-reviewer,plan-checker}.md; re-run the installer after a change. maxTurns: the agent returns partial work at this many turns. autoCompactWindow: its context is summarised at this many tokens (100000 to 1000000). effort is optional: leave it out to use the session setting. cacheTtl: the agent\'s prompt cache lifetime, 5m (the default for a subagent) or 1h; an hour costs more to write on every token and pays only when the agent pauses for over five minutes. Measured on one repository, 1h cost more than it saved, so every agent defaults to 5m.',
  implementer: { model: 'sonnet', effort: 'xhigh', maxTurns: 150, autoCompactWindow: 200000, cacheTtl: '5m' },
  reviewer: { model: 'sonnet', effort: 'xhigh', maxTurns: 60, autoCompactWindow: 200000, cacheTtl: '5m' },
  planChecker: { model: 'sonnet', effort: 'high', maxTurns: 60, autoCompactWindow: 200000, cacheTtl: '5m' },
};
const AGENT_MODELS = ['sonnet', 'opus', 'haiku', 'fable', 'inherit'];
const AGENT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGENT_CACHE_TTLS = ['5m', '1h'];

// The agent settings of this repo: the saved config where it has them, else the defaults.
// Stops the run with every problem listed; an unknown value would be ignored by Claude Code
// without a word, and the limit would not apply.
function resolveAgentSettings(saved) {
  const problems = [];
  const out = {};
  for (const role of ['implementer', 'reviewer', 'planChecker']) {
    const given = saved?.[role];
    const s = given && typeof given === 'object' ? { ...given } : { ...AGENT_DEFAULTS[role] };
    for (const k of ['model', 'maxTurns', 'autoCompactWindow', 'cacheTtl']) if (s[k] === undefined) s[k] = AGENT_DEFAULTS[role][k];
    const at = (k) => `agents.${role}.${k}`;
    if (!(AGENT_MODELS.includes(s.model) || /^claude-[a-z0-9.-]+$/.test(String(s.model)))) {
      problems.push(`${at('model')} is ${JSON.stringify(s.model)}; use one of ${AGENT_MODELS.join(', ')} or a full claude-* model ID`);
    }
    if (s.effort !== undefined && !AGENT_EFFORTS.includes(s.effort)) {
      problems.push(`${at('effort')} is ${JSON.stringify(s.effort)}; use one of ${AGENT_EFFORTS.join(', ')}, or leave it out`);
    }
    if (!Number.isInteger(s.maxTurns) || s.maxTurns < 1) {
      problems.push(`${at('maxTurns')} is ${JSON.stringify(s.maxTurns)}; use a whole number of 1 or more`);
    }
    if (!Number.isInteger(s.autoCompactWindow) || s.autoCompactWindow < 100000 || s.autoCompactWindow > 1000000) {
      problems.push(`${at('autoCompactWindow')} is ${JSON.stringify(s.autoCompactWindow)}; use a whole number from 100000 to 1000000`);
    }
    if (!AGENT_CACHE_TTLS.includes(s.cacheTtl)) {
      problems.push(`${at('cacheTtl')} is ${JSON.stringify(s.cacheTtl)}; use one of ${AGENT_CACHE_TTLS.join(', ')}`);
    }
    out[role] = s;
  }
  if (problems.length) fail(`Invalid agent settings in tools/quality-gate.config.json:\n         - ${problems.join('\n         - ')}`);
  return out;
}

const IS_WIN = process.platform === 'win32';

// ------------------------------------------------------------------------------
// Output helpers
// ------------------------------------------------------------------------------
const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = paint('0;31');
const green = paint('0;32');
const yellow = paint('1;33');
const blue = paint('0;34');

const ok = (tag, msg) => console.log(`  [${green(tag)}] ${msg}`);
const note = (tag, msg) => console.log(`  [${yellow(tag)}] ${msg}`);
const fail = (msg) => { console.error(`  [${red('FAIL')}] ${msg}`); process.exit(1); };
const TOTAL_STEPS = 9;
const step = (n, msg) => console.log(`\n${blue(`[${n}/${TOTAL_STEPS}] ${msg}`)}`);

const quoteWin = (a) => (/^[A-Za-z0-9_@/.:=+,-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);

function run(cmd, args = [], { cwd } = {}) {
  const opts = { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', cwd };
  const r = IS_WIN
    ? spawnSync([cmd, ...args].map(quoteWin).join(' '), { ...opts, shell: true })
    : spawnSync(cmd, args, opts);
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

const exists = (p) => fs.existsSync(p);
const isDir = (p) => exists(p) && fs.statSync(p).isDirectory();
const today = () => new Date().toISOString().slice(0, 10);
const fill = (tpl, vars) => tpl.replace(/\{\{([A-Z_0-9]+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf8');
}

// Always refreshed: files owned by this installer.
function writeManaged(p, content) {
  writeFile(p, content);
  ok('WRITE', p);
}

// Created only if missing (or with --force): files you are expected to edit.
function writeOnce(p, content) {
  if (exists(p) && !FORCE) {
    note('KEEP', `${p} (yours; --force to regenerate)`);
    return false;
  }
  writeFile(p, content);
  ok('CREATE', p);
  return true;
}

function readJson(p) {
  if (!exists(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null; // invalid JSON: caller must not overwrite
  }
}

// ------------------------------------------------------------------------------
// Arguments
// ------------------------------------------------------------------------------
const USAGE = `Usage: node hybrid_workflow.mjs [options]

  (no options)        Set up / update the hybrid workflow in the current repository
  --local             The same per-repo run, named explicitly (project files and rules only)
  --vcs <provider>    CI to generate: github | gitlab | both | none (default: detect from origin)
  --minimal           Deterministic layer only: gate, hooks, CI, core standards. No workflow skills,
                      agents or plugins. Remembered per repo; switch back with --full
  --full              Full hybrid workflow (default for new repos)
  --ui                Add the ui-ux-pro-max design skill (pinned copy) for projects with a user
                      interface; it loads only for UI tasks. Remembered per repo; --no-ui removes it
  --pilot             Add the pilot kit: docs/pilot/ log + protocol, tools/pilot-report.mjs
  --domains <list>    Standards loaded every session, e.g. forecasting,energy (or none).
                      Stored in tools/quality-gate.config.json under standards.domains
  --global            Install skills into ~/.claude/skills and the rules shared by all projects
                      into ~/.claude/rules (once per machine; no repo files)
  --update-skills     Re-vendor third-party skills at the latest upstream commit (review the diff!)
  --force             Regenerate files you normally own (config, docs, CI) if they exist
  -h, --help          Show this help

Managed files (refreshed on every run):
  .claude/skills/{hybrid-workflow,architecture-sync,compound-learnings,implementation-record}
  .claude/agents/{*-reviewer,task-implementer,plan-checker}.md, .claude/hooks/*.mjs,
  tools/quality-gate.mjs, tools/plan-waves.mjs, docs/workflow/HOW_TO_RUN.md, and the index block
  inside CLAUDE.md`;

let GLOBAL = false;
let LOCAL = false; // explicit name for the default per-repo run
let FORCE = false;
let UPDATE_SKILLS = false;
let VCS = '';
let DOMAINS_ARG = null;
let MODE_ARG = null;
let PILOT = false;
let UI_ARG = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--global') GLOBAL = true;
  else if (a === '--local') LOCAL = true;
  else if (a === '--force') FORCE = true;
  else if (a === '--update-skills') UPDATE_SKILLS = true;
  else if (a === '--vcs') VCS = (argv[++i] || '').toLowerCase();
  else if (a === '--domains') DOMAINS_ARG = (argv[++i] || '');
  else if (a === '--minimal') MODE_ARG = 'minimal';
  else if (a === '--full') MODE_ARG = 'full';
  else if (a === '--pilot') PILOT = true;
  else if (a === '--ui') UI_ARG = true;
  else if (a === '--no-ui') UI_ARG = false;
  else if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
  else { console.error(red(`Unknown option: ${a}`)); console.log(USAGE); process.exit(1); }
}
if (GLOBAL && UI_ARG !== null) fail('--ui and --no-ui are per-repo options: run them without --global.');
if (LOCAL && GLOBAL) fail('--local and --global cannot be combined: run them one after the other.');
if (VCS && !['github', 'gitlab', 'both', 'none'].includes(VCS)) fail(`--vcs must be github, gitlab, both or none (got "${VCS}")`);

const SKILLS_DIR = GLOBAL ? path.join(os.homedir(), '.claude', 'skills') : path.join('.claude', 'skills');
const START_MARKER = '<!-- HYBRID-WORKFLOW-INDEX:START -->';
const END_MARKER = '<!-- HYBRID-WORKFLOW-INDEX:END -->';

console.log(blue('======================================================================'));
console.log(blue(`   Hybrid Workflow v2 (${GLOBAL ? 'global skills' : 'project'}) on ${process.platform}`));
console.log(blue('======================================================================'));

// ------------------------------------------------------------------------------
// 1. Requirements
// ------------------------------------------------------------------------------
step(1, 'Checking requirements...');

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 18) fail(`Node.js 18+ is required (found ${process.versions.node}).`);
ok('OK', `node ${process.versions.node}`);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 22)) {
  note('NOTE', 'LikeC4 wants Node 22.22+; local architecture checks may warn. CI uses Node 24.');
}
if (!run('git', ['--version']).ok) fail('git is required but not on PATH.');
ok('OK', 'git');
if (!run('npx', ['--version']).ok) fail('npx is required (it ships with Node.js).');
ok('OK', 'npx');

const HAS_UV = run('uv', ['--version']).ok;
if (HAS_UV) ok('OK', 'uv');
else {
  note('MISSING', 'uv is needed for Python checks. Install:');
  note('    ', IS_WIN ? 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"'
    : 'curl -LsSf https://astral.sh/uv/install.sh | sh');
}
if (run('gitleaks', ['version']).ok) ok('OK', 'gitleaks');
else note('OPTIONAL', 'gitleaks not found: local secret scan is skipped (CI always runs it).');

// ------------------------------------------------------------------------------
// 2. Repository & stack detection
// ------------------------------------------------------------------------------
step(2, 'Detecting repository and stack...');

let STRICT = true;
let NEW_PY_REPO = false;
let DETECTED_VCS = 'none';

if (GLOBAL) {
  note('SKIP', 'Global mode: no repository changes.');
} else {
  const top = run('git', ['rev-parse', '--show-toplevel']);
  if (top.ok && top.out) {
    process.chdir(top.out);
    ok('REPO', top.out);
  } else {
    note('INIT', "No git repository found: running 'git init'.");
    if (!run('git', ['init', '-q']).ok) fail('git init failed.');
  }

  const pyTracked = run('git', ['ls-files', '*.py']).out;
  const pyUntracked = run('git', ['ls-files', '--others', '--exclude-standard', '*.py']).out;
  const hasPythonCode = Boolean(pyTracked || pyUntracked);
  STRICT = !hasPythonCode;
  ok('STACK', hasPythonCode ? 'existing Python code: lenient gate levels (tighten later)' : 'new project: strict gate levels');

  const remote = run('git', ['remote', 'get-url', 'origin']).out.toLowerCase();
  DETECTED_VCS = remote.includes('gitlab') ? 'gitlab' : remote.includes('github') ? 'github' : 'both';
  if (!VCS) VCS = DETECTED_VCS;
  ok('VCS', `CI provider: ${VCS}${remote ? '' : ' (no origin remote yet)'}`);

  const hasManifest = ['pyproject.toml', 'setup.py', 'setup.cfg', 'Pipfile', 'environment.yml'].some(exists) ||
    fs.readdirSync('.').some((f) => /^requirements.*\.txt$/.test(f));
  const isNodeOnly = exists('package.json') && !hasPythonCode;
  if (!hasManifest && !isNodeOnly) {
    const name = path.basename(process.cwd()).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    writeOnce('pyproject.toml', fill(TPL_PYPROJECT(), { NAME: name, PYTHON: PYTHON_MIN }));
  }
  NEW_PY_REPO = STRICT && exists('pyproject.toml');

  const gi = exists('.gitignore') ? fs.readFileSync('.gitignore', 'utf8') : '';
  const lines = gi.split(/\r?\n/);
  const wanted = ['.venv/', '__pycache__/', '.pytest_cache/', '.mypy_cache/', '.ruff_cache/', 'dist-arch/', 'node_modules/', '.env', '.testmondata', '.coverage', '.coverage.xml'];
  const missing = wanted.filter((e) => !lines.includes(e));
  if (missing.length) {
    const sep = gi === '' || gi.endsWith('\n') ? '' : '\n';
    fs.writeFileSync('.gitignore', `${gi}${sep}${missing.join('\n')}\n`, 'utf8');
    ok('UPDATE', `.gitignore (+${missing.length} entries)`);
  }
}

// ------------------------------------------------------------------------------
// 3. Skills: vendored third-party (pinned) + this workflow's own
// ------------------------------------------------------------------------------
// Mode: flag, else the mode remembered in the gate config, else full.
const savedCfg = GLOBAL ? null : readJson(path.join('tools', 'quality-gate.config.json'));
const MODE = GLOBAL ? 'full' : (MODE_ARG || savedCfg?.workflow?.mode || 'full');
const MINIMAL = MODE === 'minimal';
// Checked here, before the first file is written, so a bad value changes nothing.
const AGENT_SETTINGS = GLOBAL || MINIMAL ? null : resolveAgentSettings(savedCfg?.agents);
// --ui / --no-ui, else the choice remembered in the gate config, else off.
const UI = !GLOBAL && (UI_ARG ?? savedCfg?.workflow?.ui === true);
if (!GLOBAL) ok('MODE', MINIMAL ? 'minimal (gate, hooks, CI, core standards)' : 'full hybrid workflow');

step(3, GLOBAL ? 'Installing skills and global rules...' : MINIMAL ? 'Removing workflow skills (minimal mode)...' : 'Installing skills...');

// The installer must never delete or overwrite a skill it did not install.
const keepNote = (name) => note('KEEP', `${path.join(SKILLS_DIR, name)} was not installed by this script; left untouched (rename it to get the workflow's "${name}" skill)`);

// Folders that carry a vendored skill's name but are someone else's: before the first
// vendoring (no lock file) every such folder that already exists; afterwards the ones the
// lock file recorded as kept.
function foreignVendored(lock) {
  if (lock.commit) return Array.isArray(lock.kept) ? lock.kept : [];
  return Object.keys(VENDOR.skills).filter((s) => isDir(path.join(SKILLS_DIR, s)));
}

function vendorSkills() {
  const lockPath = path.join(SKILLS_DIR, 'VENDORED.json');
  const lock = readJson(lockPath) || {};
  let commit = VENDOR.commit;
  const kept = foreignVendored(lock);
  kept.forEach(keepNote);
  const wanted = Object.entries(VENDOR.skills).filter(([name]) => !kept.includes(name));
  if (!wanted.length) return;

  if (UPDATE_SKILLS) {
    const head = run('git', ['ls-remote', VENDOR.repo, 'HEAD']);
    if (!head.ok) { note('WARN', `Could not reach ${VENDOR.repo}; keeping current skills.`); return; }
    commit = head.out.split(/\s+/)[0];
  } else if (lock.commit) {
    commit = lock.commit; // keep whatever this repo already pinned
  }

  const allPresent = wanted.every(([s]) => isDir(path.join(SKILLS_DIR, s)));
  if (allPresent && lock.commit === commit) {
    ok('PINNED', `Pocock skills @ ${commit.slice(0, 9)} (unchanged)`);
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hybrid-vendor-'));
  try {
    const steps = [['init', '-q', tmp], ['-C', tmp, 'fetch', '-q', '--depth', '1', VENDOR.repo, commit], ['-C', tmp, 'checkout', '-q', 'FETCH_HEAD']];
    for (const s of steps) {
      const r = run('git', s);
      if (!r.ok) { note('WARN', `Vendoring failed (${r.err.split('\n')[0] || 'git error'}); existing skills kept.`); return; }
    }
    for (const [name, rel] of wanted) {
      const src = path.join(tmp, rel);
      const dest = path.join(SKILLS_DIR, name);
      if (!isDir(src)) { note('WARN', `'${rel}' not found upstream at ${commit.slice(0, 9)}; skipped.`); continue; }
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true });
      const lic = path.join(tmp, 'LICENSE');
      if (exists(lic)) fs.copyFileSync(lic, path.join(dest, 'LICENSE'));
      ok('VENDOR', `${name} @ ${commit.slice(0, 9)}`);
    }
    writeFile(lockPath, `${JSON.stringify({
      source: VENDOR.repo, commit, license: VENDOR.license, vendoredAt: today(), skills: Object.fromEntries(wanted),
      ...(kept.length ? { kept } : {}),
      note: 'Pinned copies. Update with: node hybrid_workflow.mjs --update-skills, then review git diff.',
    }, null, 2)}\n`);
    if (UPDATE_SKILLS) note('REVIEW', 'Skills updated: review `git diff .claude/skills` before committing.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The ui-ux-pro-max folder is ours only if it carries our lock file.
const uiDir = () => path.join(SKILLS_DIR, UI_VENDOR.name);
const uiLockPath = () => path.join(uiDir(), 'VENDORED.json');
const uiIsForeign = () => isDir(uiDir()) && !exists(uiLockPath());

// The skill ships Python in its upstream style. Ruff uses the nearest config for each folder,
// so this file keeps the copy out of the project's `ruff check .` and `ruff format --check .`
// with or without a root config, and the project's own ruff settings stay untouched.
const UI_RUFF_TOML = '# Written by hybrid_workflow.mjs: vendored third-party code keeps its upstream style.\nexclude = ["*"]\n';
function writeUiRuffToml() {
  const p = path.join(uiDir(), 'ruff.toml');
  if (exists(p) && fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') === UI_RUFF_TOML) return;
  writeFile(p, UI_RUFF_TOML);
  ok('WRITE', p);
}

function vendorUiSkill() {
  if (uiIsForeign()) { keepNote(UI_VENDOR.name); return; }
  const lock = readJson(uiLockPath()) || {};
  let commit = lock.commit || UI_VENDOR.commit;
  if (UPDATE_SKILLS) {
    const head = run('git', ['ls-remote', UI_VENDOR.repo, 'HEAD']);
    if (!head.ok) { note('WARN', `Could not reach ${UI_VENDOR.repo}; keeping the current ${UI_VENDOR.name}.`); return; }
    commit = head.out.split(/\s+/)[0];
  }
  if (exists(path.join(uiDir(), 'SKILL.md')) && lock.commit === commit) {
    ok('PINNED', `${UI_VENDOR.name} @ ${commit.slice(0, 9)} (unchanged)`);
    writeUiRuffToml(); // copies vendored before the file existed get it too
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hybrid-vendor-ui-'));
  try {
    const steps = [['init', '-q', tmp], ['-C', tmp, 'fetch', '-q', '--depth', '1', UI_VENDOR.repo, commit], ['-C', tmp, 'checkout', '-q', 'FETCH_HEAD']];
    for (const s of steps) {
      const r = run('git', s);
      if (!r.ok) { note('WARN', `Vendoring ${UI_VENDOR.name} failed (${r.err.split('\n')[0] || 'git error'}); existing copy kept.`); return; }
    }
    const src = path.join(tmp, UI_VENDOR.path);
    if (!isDir(src)) { note('WARN', `'${UI_VENDOR.path}' not found upstream at ${commit.slice(0, 9)}; ${UI_VENDOR.name} not installed.`); return; }
    fs.rmSync(uiDir(), { recursive: true, force: true });
    fs.cpSync(src, uiDir(), { recursive: true });
    const lic = path.join(tmp, 'LICENSE');
    if (exists(lic)) fs.copyFileSync(lic, path.join(uiDir(), 'LICENSE'));
    // Plugin installs resolve ${CLAUDE_PLUGIN_ROOT}; a project copy runs from the repo root.
    // The quotes go too: the path has no spaces, and the permission rules match it unquoted.
    const leftover = [];
    for (const rel of fs.readdirSync(uiDir(), { recursive: true }).map(String).filter((f) => f.endsWith('.md'))) {
      const f = path.join(uiDir(), rel);
      const text = fs.readFileSync(f, 'utf8');
      const fixed = text.split(`"\${CLAUDE_PLUGIN_ROOT}/${UI_SCRIPT}"`).join(UI_SCRIPT)
        .split(`\${CLAUDE_PLUGIN_ROOT}/${UI_SCRIPT}`).join(UI_SCRIPT);
      if (fixed !== text) fs.writeFileSync(f, fixed, 'utf8');
      if (fixed.includes('CLAUDE_PLUGIN_ROOT')) leftover.push(rel);
    }
    if (leftover.length) note('WARN', `${UI_VENDOR.name}: CLAUDE_PLUGIN_ROOT still used in ${leftover.join(', ')}; upstream layout changed, check its script paths.`);
    writeFile(uiLockPath(), `${JSON.stringify({
      source: UI_VENDOR.repo, commit, license: UI_VENDOR.license, vendoredAt: today(), path: UI_VENDOR.path,
      note: 'Pinned copy, script paths rewritten to the repo root. Update with: node hybrid_workflow.mjs --update-skills, then review git diff.',
    }, null, 2)}\n`);
    writeUiRuffToml();
    ok('VENDOR', `${UI_VENDOR.name} @ ${commit.slice(0, 9)}`);
    if (UPDATE_SKILLS) note('REVIEW', `${UI_VENDOR.name} updated: review the git diff of ${uiDir()} before committing.`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function removeUiSkill() {
  if (!isDir(uiDir())) return;
  if (uiIsForeign()) { keepNote(UI_VENDOR.name); return; }
  fs.rmSync(uiDir(), { recursive: true, force: true });
  ok('REMOVE', uiDir());
}

function installRules() {
  for (const [file, tpl] of Object.entries(GLOBAL_RULES)) {
    const p = path.join(RULES_DIR, file);
    const content = tpl();
    if (!exists(p)) { writeFile(p, content); ok('RULE', `${file} installed`); continue; }
    const current = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    if (current === content) ok('RULE', `${file} up to date`);
    else if (FORCE) { writeFile(p, content); ok('RULE', `${file} replaced (--force)`); }
    else note('KEEP', `${file} differs from the installer's copy; yours kept (--global --force replaces it)`);
  }
}

fs.mkdirSync(SKILLS_DIR, { recursive: true });
if (GLOBAL) {
  installRules();
} else {
  const missing = Object.keys(GLOBAL_RULES).filter((f) => !exists(path.join(RULES_DIR, f)));
  if (missing.length) note('ACTION', `${missing.length} shared rule(s) missing on this machine: run  node hybrid_workflow.mjs --global`);
  else ok('RULES', '~/.claude/rules present on this machine');
}
const OWN_TEMPLATES = {
  'hybrid-workflow': TPL_SKILL_HYBRID,
  'architecture-sync': TPL_SKILL_ARCH,
  'compound-learnings': TPL_SKILL_COMPOUND,
  'implementation-record': TPL_SKILL_IMPLREC,
};
const OWN_SKILLS = Object.keys(OWN_TEMPLATES);
// Skill names this script has owned since its first version: always refreshed.
const ALWAYS_OURS = ['hybrid-workflow', 'architecture-sync', 'compound-learnings'];

// A skill name added later may already belong to the user. An existing folder is ours only
// if its SKILL.md carries the managed marker, or the description of the current template.
function isForeignSkill(name) {
  if (ALWAYS_OURS.includes(name)) return false;
  const dir = path.join(SKILLS_DIR, name);
  if (!isDir(dir)) return false;
  const file = path.join(dir, 'SKILL.md');
  if (!exists(file)) return true;
  const current = fs.readFileSync(file, 'utf8');
  const description = (text) => (text.match(/^description: .*$/m) || [''])[0];
  return !(current.includes(MANAGED_MARK) || description(current) === description(OWN_TEMPLATES[name]()));
}

if (MINIMAL) {
  // Remove only what this installer manages; VENDORED.json stays so --full restores the same pin.
  const keptVendored = foreignVendored(readJson(path.join(SKILLS_DIR, 'VENDORED.json')) || {});
  for (const sk of [...OWN_SKILLS, ...Object.keys(VENDOR.skills)]) {
    const d = path.join(SKILLS_DIR, sk);
    if (!isDir(d)) continue;
    if (keptVendored.includes(sk) || (OWN_SKILLS.includes(sk) && isForeignSkill(sk))) { keepNote(sk); continue; }
    fs.rmSync(d, { recursive: true, force: true });
    ok('REMOVE', d);
  }
  if (!GLOBAL) removeUiSkill();
} else {
  vendorSkills();
  if (UI) vendorUiSkill();
  else if (UI_ARG === false) removeUiSkill();
  for (const [name, template] of Object.entries(OWN_TEMPLATES)) {
    if (isForeignSkill(name)) keepNote(name);
    else writeManaged(path.join(SKILLS_DIR, name, 'SKILL.md'), template());
  }
}

if (!GLOBAL) {
  // ----------------------------------------------------------------------------
  // 4. Claude Code configuration: plugins, permissions, hooks, agents, MCP
  // ----------------------------------------------------------------------------
  step(4, 'Configuring Claude Code (plugins, hooks, agents, MCP)...');

  writeManaged(path.join('.claude', 'hooks', 'git-safety.mjs'), TPL_HOOK_GIT());
  writeManaged(path.join('.claude', 'hooks', 'py-format.mjs'), TPL_HOOK_FMT());
  writeManaged(path.join('.claude', 'hooks', 'read-guard.mjs'), TPL_HOOK_READ());
  writeManaged(path.join('.claude', 'hooks', 'context-guard.mjs'), TPL_HOOK_CONTEXT());
  // The dispatch rules belong to the task agents, which exist in full mode only.
  const dispatchHook = path.join('.claude', 'hooks', 'dispatch-guard.mjs');
  if (!MINIMAL) writeManaged(dispatchHook, TPL_HOOK_DISPATCH());
  else if (exists(dispatchHook)) { fs.rmSync(dispatchHook); ok('REMOVE', dispatchHook); }
  const stopHook = path.join('.claude', 'hooks', 'implementer-gate.mjs');
  if (!MINIMAL) writeManaged(stopHook, TPL_HOOK_IMPLGATE());
  else if (exists(stopHook)) { fs.rmSync(stopHook); ok('REMOVE', stopHook); }
  const AGENTS = { 'ml-correctness-reviewer.md': TPL_AGENT_ML, 'security-reviewer.md': TPL_AGENT_SEC };
  for (const [file, tpl] of Object.entries(AGENTS)) {
    const p = path.join('.claude', 'agents', file);
    if (!MINIMAL) writeManaged(p, tpl());
    else if (exists(p)) { fs.rmSync(p); ok('REMOVE', p); }
  }
  // Agent names added later may already belong to the user: an existing file is ours only
  // if it carries the managed marker.
  for (const [file, tpl] of Object.entries(TASK_AGENTS)) {
    const p = path.join('.claude', 'agents', file);
    if (exists(p) && !fs.readFileSync(p, 'utf8').includes(MANAGED_MARK)) {
      note('KEEP', `${p} was not installed by this script; left untouched (rename it to get the workflow's "${file.replace(/\.md$/, '')}" agent)`);
    } else if (!MINIMAL) writeManaged(p, tpl(AGENT_SETTINGS));
    else if (exists(p)) { fs.rmSync(p); ok('REMOVE', p); }
  }

  const settingsPath = path.join('.claude', 'settings.json');
  const s = readJson(settingsPath);
  if (s === null) {
    note('WARN', `${settingsPath} is not valid JSON; left untouched. Fix it and re-run.`);
  } else {
    s.enabledPlugins = { ...(s.enabledPlugins || {}) };
    for (const p of PLUGINS) s.enabledPlugins[p] = !MINIMAL; // minimal: explicitly off for this project

    s.permissions = s.permissions || {};
    const union = (a = [], b = []) => [...new Set([...a, ...b])];
    s.permissions.allow = union(s.permissions.allow, [
      'Bash(node tools/quality-gate.mjs:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)',
    ]);
    // The design skill's search script: allowed while the vendored copy is installed.
    s.permissions.allow = s.permissions.allow.filter((p) => !UI_PERMS.includes(p));
    if (UI && !MINIMAL && exists(uiLockPath())) s.permissions.allow.push(...UI_PERMS);
    s.permissions.deny = union(s.permissions.deny, [
      'Read(./.env)', 'Read(./.env.*)', 'Read(./**/*.pem)', 'Read(./**/*.key)', 'Read(./secrets/**)',
      'Read(./**/*.parquet)', 'Read(./**/*.sqlite)',
      'Bash(gh pr merge:*)', 'Bash(glab mr merge:*)',
    ]);

    const hookCmd = (file) => `node "$CLAUDE_PROJECT_DIR/.claude/hooks/${file}"`;
    // matcher undefined: the event takes no matcher, or the hook answers every occurrence.
    const setHook = (event, matcher, file) => {
      s.hooks = s.hooks || {};
      const kept = (s.hooks[event] || []).filter((e) => !JSON.stringify(e).includes(file));
      kept.push({ ...(matcher === undefined ? {} : { matcher }), hooks: [{ type: 'command', command: hookCmd(file) }] });
      s.hooks[event] = kept;
    };
    const dropHook = (event, file) => {
      if (!s.hooks?.[event]) return;
      s.hooks[event] = s.hooks[event].filter((e) => !JSON.stringify(e).includes(file));
      if (!s.hooks[event].length) delete s.hooks[event];
    };
    setHook('PreToolUse', 'Bash', 'git-safety.mjs');
    setHook('PreToolUse', 'Read', 'read-guard.mjs');
    if (!MINIMAL) setHook('PreToolUse', 'Agent', 'dispatch-guard.mjs');
    else dropHook('PreToolUse', 'dispatch-guard.mjs');
    if (!MINIMAL) setHook('SubagentStop', 'task-implementer', 'implementer-gate.mjs');
    else dropHook('SubagentStop', 'implementer-gate.mjs');
    setHook('PostToolUse', 'Write|Edit|MultiEdit', 'py-format.mjs');
    // One script, four events: the reset reminder (a prompt, a subagent dispatch), what a
    // compaction must keep, and the working state after one.
    setHook('UserPromptSubmit', undefined, 'context-guard.mjs');
    setHook('PostToolUse', 'Agent', 'context-guard.mjs');
    setHook('PreCompact', undefined, 'context-guard.mjs');
    setHook('SessionStart', 'compact', 'context-guard.mjs');

    writeFile(settingsPath, `${JSON.stringify(s, null, 2)}\n`);
    ok('MERGE', `${settingsPath} (plugins, permissions, hooks; your settings kept)`);
  }

  const mcp = readJson('.mcp.json');
  if (mcp === null) {
    note('WARN', '.mcp.json is not valid JSON; left untouched.');
  } else {
    mcp.mcpServers = mcp.mcpServers || {};
    if (MINIMAL) {
      // minimal adds no MCP servers; an existing context7 entry is left alone
    } else if (!mcp.mcpServers.context7) {
      mcp.mcpServers.context7 = { type: 'http', url: 'https://mcp.context7.com/mcp' };
      writeFile('.mcp.json', `${JSON.stringify(mcp, null, 2)}\n`);
      ok('MERGE', '.mcp.json (context7 added; no login needed)');
    } else {
      note('KEEP', '.mcp.json already has context7');
    }
  }

  // ----------------------------------------------------------------------------
  // 5. Architecture
  // ----------------------------------------------------------------------------
  step(5, 'Setting up architecture model...');
  if (MINIMAL) note('SKIP', 'Architecture model (full mode only); the gate skips architecture checks without docs/architecture.');
  else writeOnce(path.join('docs', 'architecture', 'model.c4'), TPL_C4());

  // Leftovers from v1 of this workflow: report, never delete.
  const legacy = [
    ['.github/workflows/architecture-ci.yml', 'replaced by quality-gate.yml'],
    ['docs/architecture/assets', 'diagrams are now CI artifacts'],
    ['docs/agents/HANDOFF.md', '/handoff now writes to the OS temp folder'],
    ['.claude/skills/git-guardrails-claude-code', 'replaced by .claude/hooks/git-safety.mjs'],
    ['.claude/skills/to-issues', 'replaced by to-tickets'],
  ];
  for (const [p, why] of legacy) if (exists(p)) note('LEGACY', `${p} can be deleted (${why}).`);
  const pkg = readJson('package.json');
  if (pkg?.devDependencies?.likec4) note('LEGACY', 'likec4 in package.json devDependencies can be removed (pinned via npx now).');

  // ----------------------------------------------------------------------------
  // 6. Learning loop & documentation
  // ----------------------------------------------------------------------------
  step(6, 'Writing learning loop and documentation...');
  if (!MINIMAL) writeOnce(path.join('docs', 'LESSONS.md'), TPL_LESSONS());
  if (!MINIMAL) writeOnce(path.join('docs', 'implementation', 'README.md'), TPL_IMPL_README());
  writeOnce(path.join('docs', 'standards', 'README.md'), TPL_STD_README());
  writeOnce(path.join('docs', 'standards', 'core.md'), TPL_STD_CORE());
  writeOnce(path.join('docs', 'standards', 'forecasting.md'), TPL_STD_FORECASTING());
  writeOnce(path.join('docs', 'standards', 'energy.md'), TPL_STD_ENERGY());
  writeOnce(path.join('docs', 'standards', 'optimization.md'), TPL_STD_OPTIMIZATION());
  writeOnce(path.join('docs', 'standards', 'economics.md'), TPL_STD_ECONOMICS());
  writeOnce(path.join('docs', 'standards', 'documents-ai.md'), TPL_STD_DOCUMENTS_AI());
  writeOnce(path.join('docs', 'standards', 'data-engineering.md'), TPL_STD_DATA_ENGINEERING());
  writeOnce(path.join('docs', 'standards', 'data-quality.md'), TPL_STD_DATA_QUALITY());
  writeOnce(path.join('docs', 'standards', 'visualization.md'), TPL_STD_VISUALIZATION());
  writeOnce(path.join('docs', 'standards', 'ui.md'), TPL_STD_UI());
  if (exists(path.join('docs', 'standards', 'python-ml.md'))) {
    note('LEGACY', 'docs/standards/python-ml.md is superseded by the split files; move your own additions into them, then delete it.');
  }
  if (!MINIMAL) writeOnce(path.join('docs', 'adr', '0000-template.md'), TPL_ADR_TEMPLATE());
  const adrs = isDir(path.join('docs', 'adr')) ? fs.readdirSync(path.join('docs', 'adr')) : [];
  if (!MINIMAL && !adrs.some((f) => /^0001-/.test(f))) {
    writeOnce(path.join('docs', 'adr', '0001-adopt-hybrid-workflow.md'), fill(TPL_ADR_0001(), { DATE: today() }));
  }
  const covTemplate = path.join('docs', 'standards', 'templates', 'covariate_contracts_template.py');
  writeOnce(covTemplate, TPL_COV_TEST());
  const covTest = path.join('tests', 'test_covariate_contracts.py');
  if (NEW_PY_REPO) writeOnce(covTest, TPL_COV_TEST());
  else if (!exists(covTest)) note('ACTION', `Forecasting repo? Copy ${covTemplate} to ${covTest} and fill in contract_cases().`);
  writeManaged(path.join('docs', 'workflow', 'HOW_TO_RUN.md'), TPL_HOWTO());
  if (!MINIMAL) {
    writeOnce('CONTRIBUTING.md', TPL_CONTRIBUTING());
    writeOnce('CHANGELOG.md', TPL_CHANGELOG());
    writeOnce('README.md', TPL_README());
  }
  if (PILOT) {
    writeOnce(path.join('docs', 'pilot', 'README.md'), TPL_PILOT_README());
    writeOnce(path.join('docs', 'pilot', 'pilot-log.csv'), TPL_PILOT_LOG());
  }
  if (PILOT || exists(path.join('docs', 'pilot', 'pilot-log.csv'))) {
    writeManaged(path.join('tools', 'pilot-report.mjs'), TPL_PILOT_REPORT());
  }
  // Documentation site (Zensical). Written last in this step so the landing page can link
  // to the files created above. Both files are yours after the first run.
  if (!MINIMAL) {
    if (exists('mkdocs.yml') || exists('mkdocs.yaml')) {
      note('KEEP', 'mkdocs.yml found: this repo already has a docs site config, so no zensical.toml or docs/index.md was written.');
    } else if (!exists('zensical.toml') && exists('site')) {
      // Zensical empties its output folder on every build. Never point it at a folder that is already there.
      note('KEEP', 'A site/ folder exists, and Zensical empties its output folder on every build, so no zensical.toml or docs/index.md was written. To add the docs site, write zensical.toml yourself with site_dir set to an unused folder.');
    } else {
      const siteName = path.basename(process.cwd());
      writeOnce('zensical.toml', TPL_ZENSICAL(siteName));
      writeOnce(path.join('docs', 'index.md'), TPL_DOCS_INDEX(siteName));
      // Ignore the build output, at the repo root only, and only when the config still builds into site/.
      const ignore = exists('.gitignore') ? fs.readFileSync('.gitignore', 'utf8') : '';
      const ignored = ignore.split(/\r?\n/).some((l) => l === '/site/' || l === 'site/');
      if (!ignored && /^site_dir\s*=\s*"site"\s*$/m.test(fs.readFileSync('zensical.toml', 'utf8'))) {
        fs.writeFileSync('.gitignore', `${ignore}${ignore === '' || ignore.endsWith('\n') ? '' : '\n'}/site/\n`, 'utf8');
        ok('UPDATE', '.gitignore (+/site/, the docs build output)');
      }
    }
  }

  // ----------------------------------------------------------------------------
  // 7. Quality gate & CI
  // ----------------------------------------------------------------------------
  step(7, 'Installing quality gate and CI...');
  writeManaged(path.join('tools', 'quality-gate.mjs'), TPL_GATE());
  const wavesTool = path.join('tools', 'plan-waves.mjs');
  if (!MINIMAL) writeManaged(wavesTool, TPL_PLAN_WAVES());
  else if (exists(wavesTool)) { fs.rmSync(wavesTool); ok('REMOVE', wavesTool); }

  const lvl = (strictLevel, lenientLevel) => (STRICT ? strictLevel : lenientLevel);
  const uvHint = 'install uv: https://docs.astral.sh/uv/';
  const gateConfig = {
    $comment: 'Levels: error (blocks), warn (reported), off. Commands are split on spaces; placeholders: {src} {range} and any key in versions. Tighten lenient levels as the code improves.',
    versions: PINS,
    src: 'auto',
    architectureDir: 'docs/architecture',
    quick: ['lint', 'format', 'drift', 'ignored-sources', 'context-budget', 'tests-changed'],
    checks: {
      lint: { level: lvl('error', 'warn'), when: 'python', cmd: 'uvx ruff@{ruff} check .', install: uvHint },
      format: { level: lvl('error', 'warn'), when: 'python', cmd: 'uvx ruff@{ruff} format --check .', install: uvHint },
      types: { level: lvl('error', 'warn'), when: 'python', cmd: 'uv run --with mypy=={mypy} mypy {src} --ignore-missing-imports --exclude (^|/)(\\.venv|venv|build|dist|node_modules)/', install: uvHint },
      tests: { level: 'error', when: 'python', cmd: 'uv run --with pytest=={pytest} pytest -q', softExitCodes: { 5: 'no tests collected' }, install: uvHint },
      'tests-changed': { level: lvl('error', 'warn'), when: 'python', quickOnly: true, cmd: 'uv run --with pytest=={pytest} --with pytest-testmon=={pytest-testmon} pytest -q --testmon', softExitCodes: { 5: 'no tests collected' }, install: uvHint },
      'changed-coverage': { level: 'warn', when: 'python', builtin: 'changed-coverage' },
      deps: exists('pyproject.toml') || !exists('requirements.txt')
        ? { level: 'warn', when: 'python', requires: 'pyproject.toml', cmd: 'uv run --with pip-audit=={pip-audit} pip-audit', install: uvHint }
        : { level: 'warn', when: 'python', requires: 'requirements.txt', cmd: 'uvx pip-audit@{pip-audit} -r requirements.txt', install: uvHint },
      'dep-usage': { level: 'warn', when: 'python', requires: 'pyproject.toml', cmd: 'uv run --with deptry=={deptry} deptry . --extend-exclude docs', install: uvHint },
      sast: { level: 'warn', when: 'python', cmd: 'uvx bandit@{bandit} -r {src} -ll -q -x ./.venv,./tests,./node_modules', install: uvHint },
      secrets: { level: 'error', cmd: 'gitleaks git --no-banner --redact -v {range}', install: 'https://github.com/gitleaks/gitleaks#installing' },
      architecture: { level: 'error', requires: 'docs/architecture', cmd: 'npx -y likec4@{likec4} validate docs/architecture' },
      drift: { level: 'warn', builtin: 'drift', requires: 'docs/architecture' },
      'except-hygiene': { level: lvl('error', 'warn'), when: 'python', cmd: 'uvx ruff@{ruff} check . --select BLE001,S110,S112 --output-format concise', install: uvHint },
      'ignored-sources': { level: 'warn', builtin: 'ignored-sources' },
      'context-budget': { level: 'warn', builtin: 'context-budget' },
      'impl-record': { level: 'warn', builtin: 'impl-record' },
      'docs-build': { level: 'warn', requires: 'zensical.toml', cmd: 'uvx zensical@{zensical} build --clean --strict', install: uvHint },
      'workflow-audit': { level: 'warn', requires: '.github/workflows', cmd: 'uvx zizmor@{zizmor} --offline .github/workflows', install: uvHint },
    },
    changedCoverage: {
      $comment: 'changed-coverage check (full gate and CI): lines changed since the base branch that no test runs. It reuses .coverage.xml when the tests check wrote one in the same run; otherwise it runs testCmd once more.',
      failUnder: 80,
      testCmd: 'uv run --with pytest=={pytest} --with pytest-cov=={pytest-cov} pytest -q --cov --cov-report=xml:.coverage.xml',
    },
    implRecord: {
      $comment: 'impl-record check: source changes committed on a branch should come with a change under dir (implementation-record skill). ackToken in a commit message acknowledges a small fix.',
      dir: 'docs/implementation',
      ackToken: '[docs-ok]',
      sourcePatterns: ['^(src|packages|services|apps)/.*\\.(py|pyi|ts|js|mjs|sql)$'],
    },
    readGuard: {
      $comment: '.claude/hooks/read-guard.mjs denies whole-file Reads above maxKB; Claude then reads by section.',
      maxKB: 80,
    },
    contextBudget: {
      $comment: 'context-budget check: CLAUDE.md, its @imports and unscoped .claude/rules files load every session.',
      maxKB: 30,
    },
    contextGuard: {
      $comment: '.claude/hooks/context-guard.mjs asks for a reset (resume note, then /clear) once the main conversation passes resetAtTokens. 0 turns the reminder off.',
      resetAtTokens: 250000,
    },
    implementerGate: {
      $comment: '.claude/hooks/implementer-gate.mjs runs the quick gate when a task-implementer tries to stop and sends it back once if the gate fails. enabled: false turns it off.',
      enabled: true,
    },
    agents: structuredClone(AGENT_DEFAULTS),
    ignoredSources: {
      extensions: ['py', 'pyi', 'js', 'mjs', 'ts', 'sql'],
      allow: [
        '(^|/)\\.?venv[^/]*(/|$)', '(^|/)env(/|$)', '(^|/)node_modules(/|$)', '(^|/)__pycache__(/|$)',
        '(^|/)\\.(pytest|mypy|ruff)_cache(/|$)', '(^|/)\\.(tox|nox|eggs|cache|ipynb_checkpoints)(/|$)',
        '(^|/)(build|dist|dist-arch|site-packages|lightning_logs)(/|$)', '\\.egg-info(/|$)',
      ],
    },
    workflow: { mode: MODE, ui: UI },
    standards: {
      $comment: 'domains: loaded every session via CLAUDE.md. paths: folder glob -> domains, loaded when Claude works there.',
      domains: [],
      paths: {},
    },
    drift: {
      ackToken: '[arch-ok]',
      architecturePattern: '^docs/architecture/.*\\.c4$',
      serviceRootPattern: '^(services|apps|packages)/([^/]+)/',
      patterns: [
        '(^|/)Dockerfile[^/]*$',
        '(^|/)(docker-)?compose[^/]*\\.ya?ml$',
        '(^|/)(k8s|kubernetes|helm|charts|manifests|deploy|deployment|infra|terraform)/',
        '\\.tf$',
        '(^|/)(pyproject\\.toml|requirements[^/]*\\.txt|environment\\.ya?ml|setup\\.py|setup\\.cfg|Pipfile|package\\.json|go\\.mod|Cargo\\.toml)$',
      ],
    },
  };
  const gateCfgPath = path.join('tools', 'quality-gate.config.json');
  if (!writeOnce(gateCfgPath, `${JSON.stringify(gateConfig, null, 2)}\n`)) {
    const cur = readJson(gateCfgPath);
    if (cur === null) {
      note('WARN', `${gateCfgPath} is not valid JSON; new checks not added.`);
    } else {
      const added = [];
      cur.checks = cur.checks || {};
      for (const [k, v] of Object.entries(gateConfig.checks)) if (!(k in cur.checks)) { cur.checks[k] = v; added.push(k); }
      for (const k of ['drift', 'ignoredSources', 'standards', 'readGuard', 'contextBudget', 'contextGuard', 'implementerGate', 'agents', 'implRecord', 'changedCoverage']) if (!(k in cur)) { cur[k] = gateConfig[k]; added.push(k); }
      if (Array.isArray(cur.quick) && !cur.quick.includes('context-budget')) { cur.quick.push('context-budget'); added.push('quick: context-budget'); }
      if (Array.isArray(cur.quick) && added.includes('tests-changed')) note('NOTE', `${gateCfgPath}: the tests-changed check (only the tests an edit affects) runs in the quick gate once you add "tests-changed" to "quick".`);
      if (cur.workflow?.mode !== MODE) { cur.workflow = { ...(cur.workflow || {}), mode: MODE }; added.push(`workflow.mode=${MODE}`); }
      if (cur.workflow?.ui !== UI) { cur.workflow = { ...(cur.workflow || {}), ui: UI }; added.push(`workflow.ui=${UI}`); }
      const versions = cur.versions || {};
      for (const [k, v] of Object.entries(PINS)) if (!(k in versions)) { versions[k] = v; added.push(`versions.${k}`); }
      cur.versions = versions;
      if (added.length) {
        writeFile(gateCfgPath, `${JSON.stringify(cur, null, 2)}\n`);
        ok('MERGE', `${gateCfgPath}: added ${added.join(', ')} (your levels kept)`);
      }
    }
  }

  // Declared domains: --domains updates the config; the config is the source of truth.
  if (DOMAINS_ARG !== null) {
    const cur = readJson(gateCfgPath);
    if (cur) {
      const list = DOMAINS_ARG.toLowerCase() === 'none' ? [] : DOMAINS_ARG.split(',').map((d) => d.trim()).filter(Boolean);
      cur.standards = { ...(cur.standards || gateConfig.standards), domains: list };
      writeFile(gateCfgPath, `${JSON.stringify(cur, null, 2)}\n`);
      ok('DOMAINS', `standards.domains = [${list.join(', ')}]`);
    }
  }
  const stdCfg = (readJson(gateCfgPath) || {}).standards || { domains: [], paths: {} };
  const asList = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((d) => String(d).trim().toLowerCase()).filter(Boolean);
  const keepKnown = (list, where) => list.filter((d) => {
    if (d === 'core') return false; // always loaded anyway
    if (DOMAINS.includes(d)) return true;
    note('WARN', `Unknown domain "${d}" in ${where}; known: ${DOMAINS.join(', ')}`);
    return false;
  });
  const declaredDomains = [...new Set(keepKnown(asList(stdCfg.domains), 'standards.domains'))];
  const pathDomains = Object.entries(stdCfg.paths || {})
    .map(([glob, doms]) => [glob, [...new Set(keepKnown(asList(doms), `standards.paths["${glob}"]`))]])
    .filter(([, doms]) => doms.length);

  const ciVars = { UV: UV_VERSION, GITLEAKS: GITLEAKS_VERSION };
  // CI files are yours once created, so a newer installer cannot add to them. Say what is missing.
  const ciNotices = (file) => {
    const text = fs.readFileSync(file, 'utf8');
    if (!MINIMAL && !text.includes('--docs-build')) {
      note('ACTION', `${file} has no docs job: add one that runs "node tools/quality-gate.mjs --docs-build" and keeps site/ as an artifact (docs/workflow/HOW_TO_RUN.md, section 6).`);
    }
    if (/setup-uv@v10\s*$/m.test(text)) {
      note('ACTION', `${file} uses astral-sh/setup-uv@v10, a tag that does not exist: change it to astral-sh/setup-uv@c18668ad3cf93ea998bef934396af7bb5c839dc7 (v10.2.0).`);
    }
  };
  if (VCS === 'github' || VCS === 'both') {
    const ghCi = path.join('.github', 'workflows', 'quality-gate.yml');
    if (!writeOnce(ghCi, fill(TPL_GH_CI(), ciVars))) ciNotices(ghCi);
  }
  if (VCS === 'gitlab' || VCS === 'both') {
    const glCi = path.join('ci', 'hybrid-quality-gate.gitlab-ci.yml');
    if (!writeOnce(glCi, fill(TPL_GL_CI(), ciVars))) ciNotices(glCi);
    if (!exists('.gitlab-ci.yml')) {
      writeOnce('.gitlab-ci.yml', TPL_GL_ROOT());
    } else if (!fs.readFileSync('.gitlab-ci.yml', 'utf8').includes('hybrid-quality-gate.gitlab-ci.yml')) {
      note('ACTION', 'Add to your .gitlab-ci.yml:  include: [{ local: ci/hybrid-quality-gate.gitlab-ci.yml }]');
    }
  }
  if (VCS === 'both' && DETECTED_VCS === 'both') note('NOTE', 'CI written for GitHub and GitLab; delete the one you do not use.');

  // ----------------------------------------------------------------------------
  // 8. CLAUDE.md index block (rest of the file is preserved)
  // ----------------------------------------------------------------------------
  step(8, 'Updating CLAUDE.md index and standards routing...');
  // @imports load files into context at session start. They must stay outside code spans.
  const importLines = ['core', ...declaredDomains].map((d) => `@docs/standards/${d}.md`).join('\n');
  const loadedNote = declaredDomains.length
    ? `Core plus this project's declared domains (${declaredDomains.join(', ')}) load every session:`
    : 'Core standards load every session (declare project domains with --domains):';
  const block = `${START_MARKER}\n${MINIMAL ? TPL_CLAUDE_BLOCK_MIN() : TPL_CLAUDE_BLOCK()}\n### Standards in context\n${loadedNote}\n\n${importLines}\n${END_MARKER}`;
  if (exists('CLAUDE.md')) {
    const txt = fs.readFileSync('CLAUDE.md', 'utf8');
    const eol = txt.includes('\r\n') ? '\r\n' : '\n';
    const blk = block.replace(/\n/g, eol);
    const a = txt.indexOf(START_MARKER);
    const b = txt.indexOf(END_MARKER);
    if (a !== -1 && b > a) {
      fs.writeFileSync('CLAUDE.md', txt.slice(0, a) + blk + txt.slice(b + END_MARKER.length), 'utf8');
      ok('UPDATE', 'CLAUDE.md index block (other content preserved)');
    } else if (a !== -1 || b !== -1) {
      note('WARN', 'CLAUDE.md has a broken index marker; left untouched.');
    } else {
      const baseTxt = txt === '' || txt.endsWith('\n') ? txt : txt + eol;
      fs.writeFileSync('CLAUDE.md', `${baseTxt}${eol}${blk}${eol}`, 'utf8');
      ok('APPEND', 'CLAUDE.md index block');
    }
  } else {
    writeFile('CLAUDE.md', `# Project Instructions\n\n${block}\n`);
    ok('CREATE', 'CLAUDE.md');
  }
  const projRules = path.join('.claude', 'rules');
  if (isDir(projRules)) {
    for (const f of fs.readdirSync(projRules)) if (f.startsWith(STD_RULE_PREFIX)) fs.rmSync(path.join(projRules, f));
  }
  const usedSlugs = new Set();
  for (const [glob, doms] of pathDomains) {
    let slug = glob.toLowerCase().replace(/\*\*?/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'path';
    while (usedSlugs.has(slug)) slug += '-x';
    usedSlugs.add(slug);
    const body = [
      '---', 'paths:', `  - "${glob.replace(/"/g, '\\"')}"`, '---', '',
      `# Standards for \`${glob}\``, '',
      'Generated by hybrid_workflow.mjs from `standards.paths` in `tools/quality-gate.config.json`. Edit the config and re-run the installer; do not edit this file.', '',
      'Before changing files that match this path, read these standards if they are not already in context:',
      ...doms.map((d) => `- \`docs/standards/${d}.md\``),
      '', 'Where this code hands data to another domain, apply the domain-interface rules in `docs/standards/core.md`.', '',
    ].join('\n');
    writeFile(path.join(projRules, `${STD_RULE_PREFIX}${slug}.md`), body);
    ok('RULE', `.claude/rules/${STD_RULE_PREFIX}${slug}.md (${glob} -> ${doms.join(', ')})`);
  }
  if (!declaredDomains.length && !pathDomains.length) {
    note('TIP', 'No project domains declared. Example: node hybrid_workflow.mjs --domains forecasting,energy');
  }
} else {
  for (let n = 4; n <= 8; n += 1) step(n, 'Skipped in global mode.');
}

// ------------------------------------------------------------------------------
// 9. Diagnostics & next steps
// ------------------------------------------------------------------------------
step(9, 'Diagnostics...');
let passed = 0;
let total = 0;
const check = (label, test) => {
  total += 1;
  let good = false;
  try { good = Boolean(test()); } catch { good = false; }
  if (good) { passed += 1; ok('PASS', label); } else note('MISS', label);
};

if (!MINIMAL) {
  for (const s of [...Object.keys(VENDOR.skills), ...OWN_SKILLS]) {
    check(`skill: ${s}`, () => exists(path.join(SKILLS_DIR, s, 'SKILL.md')));
  }
}
if (GLOBAL) {
  for (const f of Object.keys(GLOBAL_RULES)) check(`rule: ${f}`, () => exists(path.join(RULES_DIR, f)));
}
if (!GLOBAL) {
  check('hooks wired in .claude/settings.json', () => {
    const s = fs.readFileSync('.claude/settings.json', 'utf8');
    return s.includes('git-safety.mjs') && s.includes('read-guard.mjs') && s.includes('context-guard.mjs');
  });
  if (!MINIMAL) {
    check('reviewer agents', () => exists('.claude/agents/ml-correctness-reviewer.md') && exists('.claude/agents/security-reviewer.md'));
    check('task agents', () => Object.keys(TASK_AGENTS).every((f) => exists(path.join('.claude', 'agents', f))));
    check('Context7 MCP', () => fs.readFileSync('.mcp.json', 'utf8').includes('context7'));
  }
  check('quality gate + config', () => exists('tools/quality-gate.mjs') && exists('tools/quality-gate.config.json'));
  if (!MINIMAL) check('docs site config, or a reason to leave it out', () => exists('zensical.toml') || exists('mkdocs.yml') || exists('mkdocs.yaml') || isDir('site'));
  if (!MINIMAL) check('architecture model', () => exists('docs/architecture/model.c4'));
  check('covariate contract template', () => exists('docs/standards/templates/covariate_contracts_template.py'));
  check('standards', () => exists('docs/standards/README.md') && exists('docs/standards/core.md'));
  if (!MINIMAL) check('learning loop (LESSONS, ADRs)', () => exists('docs/LESSONS.md') && isDir('docs/adr'));
  if (!MINIMAL) check('implementation records', () => isDir('docs/implementation'));
  if (!MINIMAL) {
    // Slice diagrams are optional: only the person drawing needs Archify, so a missing copy is information, not a failure.
    const archify = [path.join('.claude', 'skills', 'archify'), path.join(os.homedir(), '.claude', 'skills', 'archify')]
      .find((d) => exists(path.join(d, 'bin', 'archify.mjs')));
    if (archify) ok('ARCHIFY', `found at ${archify}: slice diagrams enabled`);
    else note('INFO', 'Archify not found; slice diagrams will be skipped (install: npx skills add https://github.com/tt-a1i/archify --skill archify)');
  }
  if (PILOT) check('pilot kit', () => exists('docs/pilot/pilot-log.csv') && exists('tools/pilot-report.mjs'));
  check('hybrid plugins match mode', () => {
    const ep = (readJson('.claude/settings.json') || {}).enabledPlugins || {};
    return PLUGINS.every((p) => ep[p] === !MINIMAL);
  });
  check('CI pipeline', () => VCS === 'none' || exists('.github/workflows/quality-gate.yml') || exists('ci/hybrid-quality-gate.gitlab-ci.yml'));
  check('CLAUDE.md index block', () => fs.readFileSync('CLAUDE.md', 'utf8').includes(START_MARKER));
  check('core standards imported in CLAUDE.md', () => fs.readFileSync('CLAUDE.md', 'utf8').includes('@docs/standards/core.md'));
}

console.log(`\n${blue('----------------------------------------------------------------------')}`);
console.log(` ${passed}/${total} checks passed.`);
console.log(blue('----------------------------------------------------------------------'));
console.log('Next steps:');
if (!GLOBAL) console.log('  0. Once per machine: node hybrid_workflow.mjs --global  (skills + ~/.claude/rules)');
if (MINIMAL) {
  console.log('  1. Run the gate:  node tools/quality-gate.mjs');
  console.log('  2. Commit the setup, and enable branch protection on your Git host.');
  console.log('  Switch to the full workflow any time: node hybrid_workflow.mjs --full');
  if (PILOT || exists(path.join('docs', 'pilot', 'pilot-log.csv'))) console.log('  Pilot: log each task in docs/pilot/pilot-log.csv; report with node tools/pilot-report.mjs');
  console.log(green('\n✓ Done (minimal mode).\n'));
} else {
  console.log('  1. In Claude Code (once per machine):');
  for (const p of PLUGINS) console.log(`       /plugin install ${p}`);
  if (!GLOBAL) {
    console.log('  2. Once per repo in Claude Code: /setup-matt-pocock-skills  (choose GitHub, GitLab or local issues)');
    console.log('  3. Run the gate:  node tools/quality-gate.mjs');
    console.log('  4. Commit the setup, and enable branch protection on your Git host.');
    if (PILOT || exists(path.join('docs', 'pilot', 'pilot-log.csv'))) console.log('  Pilot: log each task in docs/pilot/pilot-log.csv; report with node tools/pilot-report.mjs');
  }
  console.log(green('\n✓ Done. In Claude Code, start tasks with: "use the hybrid-workflow skill"\n'));
}

// ==============================================================================
// Embedded templates (function declarations are hoisted, so they are callable above)
// ==============================================================================
function TPL_C4() {
  return `specification {
  element person
  element system
  element container
  element database
}
model {
  user = person 'User' 'Analyst or operator'
  platform = system 'Platform' {
    api = container 'API' 'Python service' { technology 'FastAPI' }
    worker = container 'Worker' 'Batch jobs, training, inference' { technology 'Python' }
    store = database 'Data store' { technology 'PostgreSQL' }
  }
  source = system 'External data source' 'Meters, market feeds, documents'
  user -> api 'Uses' 'HTTPS'
  api -> store 'Reads/writes'
  worker -> store 'Reads/writes'
  source -> worker 'Delivers data'
}
views {
  view index {
    title 'System context'
    include *
  }
  view containers of platform {
    title 'Containers'
    include *
  }
}
`;
}

function TPL_SKILL_HYBRID() {
  return `---
name: hybrid-workflow
description: Use at the start of any non-trivial coding task in this repo. Picks the right tier, routes design/planning/TDD/review through Superpowers, and adds this repo's extras - lessons recall, architecture sync, quality gate, specialist review, safe push, and the learning loop.
---

# Hybrid Workflow

Superpowers is the spine. This skill only adds what Superpowers does not cover. Never restate or repeat a Superpowers step.

**Check the project loaded.** Before anything else, confirm that \`.claude/hooks/dispatch-guard.mjs\` exists relative to the working directory. If it does not, this session did not start in the repo folder, so the project's hooks are not loaded, and from outside the repo its agents are not either (a subfolder loses the hooks but keeps the agents): there is no reset reminder and no dispatch rules, and from outside the repo reviewers would go out as \`general-purpose\`. A measured session ran that way from the home folder. Tell the user and ask them to restart Claude Code in the repo folder; do not carry on without them.

## 1. Pick the tier

| Tier | When | Path |
|---|---|---|
| **S** small | typo, config, docs, one-file fix with no behavior change | edit → \`node tools/quality-gate.mjs --quick\` → commit |
| **M** feature | normal feature or bug fix | full loop, \`executing-plans\` |
| **L** major | new service, data flow, model family, solver, or multi-day work | full loop, \`subagent-driven-development\`, ADR required |

When unsure, ask the user which tier. Default to M.

**Reading, any tier.** Send searches across more than a few files to an \`Explore\` subagent; only its conclusion enters your context. Read large files by section: Grep for the part you need, then Read with offset and limit. The \`read-guard\` hook enforces this above \`readGuard.maxKB\`.

## 2. The loop (M and L)

1. **Recall.** Read \`docs/LESSONS.md\` and the ADRs in \`docs/adr/\` for the area you touch. \`core.md\` and the project's declared domain standards are already in context through \`CLAUDE.md\`; check \`docs/standards/README.md\` and read any other domain file this task also touches. When the task crosses domains, apply the domain-interface rules in \`core.md\`. Put every relevant lesson and rule into the spec as an explicit constraint.
   - **UI tasks.** When the task changes how something looks or is used (pages, components, dashboards, layout, styling) and \`.claude/skills/ui-ux-pro-max\` exists, read \`docs/standards/ui.md\` and use the \`ui-ux-pro-max\` skill during design. The design system lives in \`docs/design-system/<project>/MASTER.md\`. If the spec already defines the visual design, write MASTER.md from the spec and do not generate one. Otherwise generate a draft with \`--design-system\`, show it to the user, and save it only after approval; put the adopted choices into the spec. Use its \`ux\` searches for accessibility and interaction questions. Before building a page, read MASTER.md and the page's override file.
2. **Design.** Superpowers \`brainstorming\` → spec in \`docs/superpowers/specs/\`. Look up third-party library APIs with Context7 instead of recalling them. The user approves the spec **and the acceptance tests** before planning.
   - **Paraphrase first.** When you dispatch the Superpowers builder check, also ask that reviewer to state first, in its own words, what the spec proposes and what it leaves to the builder. Show the paraphrase to the user with the questions; a paraphrase that differs from the intent is a finding.
3. **Plan.** Superpowers \`writing-plans\` → \`docs/superpowers/plans/\`. Optional: \`/to-tickets\` publishes the tasks to the configured GitHub/GitLab tracker. The plan's header states the execution mode (\`executing-plans\` or \`subagent-driven-development\`) and marks each task that reads or maps real data.
   - **Task size.** Size each task to finish well inside the implementer's turn limit (\`agents.implementer.maxTurns\` in the gate config): one deliverable with its own test cycle. Split a task that mixes real-data work with new code.
   - **Test commands.** Each task names the exact command that runs the tests that cover it: the tests it adds and the existing ones it can break, so the implementer runs them while iterating and the whole suite once before it reports. A named command beats a general instruction to work test-first. The plan check confirms that those commands exist.
   - **Hard tasks.** Mark a task \`[hard]\` in its heading only for numerics, units, periods or solver logic, not for size or because it touches many files (split the task instead), and put one line under the heading: \`Why hard: <which of those, and where>\`. Only a marked task is dispatched on \`opus\`; \`dispatch-guard\` checks the plan, and \`plan-checker\` reports a mark with no reason and the share of tasks marked.
   - **Task dependencies.** Give each task a \`**Files:**\` list (Create, Modify, Test, Delete) and a \`Depends on:\` line naming the earlier tasks it needs, or \`Depends on: nothing\`. \`node tools/plan-waves.mjs <plan>\` reads them and groups the tasks into waves that can run at the same time; a plan with a \`| Wave | Tasks |\` table is checked against it.
   - **Plan check.** After the plan's self-review and before execution starts, dispatch the \`plan-checker\` agent once with the plan and spec paths. It checks that what the plan cites as existing does exist in the code as stated, and runs \`tools/plan-waves.mjs\` on the plan. Correct the plan for every mismatch, or record why it stands. A check that did not finish is not a pass: run it again on the part it did not cover.
4. **Reset.** Stop for a reset after the spec is approved, after the plan is written, and during execution when the \`context-guard\` hook reports the main conversation over its budget (\`contextGuard.resetAtTokens\` in the gate config) or after 4 tasks, whichever comes first. At each stop, write a short resume note to \`.superpowers/sdd/<slice>/resume.md\` (branch, last commit, next task, the last task with an implementation-record section, measured durations of long runs, open findings; point to the spec and plan instead of repeating them), then ask the user to run \`/clear\` and start the next session with "resume from \`<path>\`". State the branch on a line that begins "Branch \`<name>\`": after a compaction the \`context-guard\` hook finds this session's note by that line. You cannot run \`/clear\` yourself. The plan on disk is the source of truth.
   - **Ledger.** Keep the Superpowers ledger (\`progress.md\`) to one line per finished task; detail belongs in the task's report file. At a reset, if the ledger is above about 20 KB, move everything to \`progress-archive.md\` beside it except the first line, every \`Task <N>: complete\` line, the lines of the task in progress, and open or parked findings. Superpowers resumes from those lines.
5. **Execute.** Superpowers \`executing-plans\` (M) or \`subagent-driven-development\` (L) with \`test-driven-development\`. Run \`node tools/quality-gate.mjs --quick\` before each commit.
   - **One reviewer per task.** In \`subagent-driven-development\`, dispatch one reviewer per task that applies the spec-compliance checklist and then the code-quality checklist, instead of two separate reviewers. Still review after every task.
   - **Parallel waves.** When \`node tools/plan-waves.mjs <plan>\` reports no ERROR, the tasks of one wave may run at the same time, in place of the Superpowers rule of one implementer at a time: dispatch each as a \`task-implementer\` with \`isolation: worktree\`, at most three at once unless the user says otherwise. Review each task on its own branch, then merge the branches in task order and run \`node tools/quality-gate.mjs --quick\` after each merge. If a merge conflicts, stop the wave and run the later task again on the merged branch. Run a task that reads real data, or one the plan lists under \`User stops:\`, on its own. Start the next wave only after every task of this one is merged.
   - **Agents per role.** In \`subagent-driven-development\`, dispatch every implementer as the \`task-implementer\` agent and every per-task reviewer as the \`task-reviewer\` agent, never as \`general-purpose\`. Their files in \`.claude/agents/\` pin the model, effort, turn limit and compaction window (\`agents\` in the gate config). Use the Superpowers prompt templates as the dispatch prompt, unchanged. Pass a model only where a rule says so: for a task the plan marks as hard (numerics, units, periods, solver logic), pass \`model: opus\` on that dispatch; in the Superpowers fix loop, escalate as it says. Final branch review: \`opus\`. Put \`[hard]\` in the description of an opus dispatch for a hard task and \`[final-review]\` in the final branch review's; the \`dispatch-guard\` hook denies an opus dispatch without one, and an \`Explore\` dispatch without a model. The \`implementer-gate\` hook runs \`node tools/quality-gate.mjs --quick\` when a \`task-implementer\` tries to stop and sends it back once if the gate fails, so a lint or format failure never reaches the reviewer. Searches, \`Explore\` included: pass \`haiku\` for a mechanical scan and \`sonnet\` when the search needs judgment; never let a search inherit the session model. When writing the plan, mark each hard task.
   - **Turn limit.** An agent that reaches its turn limit returns partial work. Do not resume it by default: read its report file and \`git status\`, then write the rest of the task as a new brief for a fresh \`task-implementer\`. Resume the same agent only when a few steps remain. A \`task-reviewer\` that returns partial work has not reviewed the task: dispatch it again, and never count it as a pass.
   - **Changed tests.** Put in each task's review package the test files that existed before the task and were changed by it (\`git diff --diff-filter=M --name-only <base>...HEAD\` over the test folders). The reviewer reads each change against the brief: a weakened or deleted assertion, or a looser tolerance, is a finding unless the brief called for it.
   - **Mode.** Follow the execution mode in the plan's header; ask the user before changing it.
   - **Real data.** For a task the plan marks as reading or mapping real data, run it against the real data and report the spec's reconciliation checks before review.
   - **Long runs.** Start any run expected to take more than a few minutes in the background with a log file, and wait for its completion notification; never poll it in a sleep loop. Estimate from a measured duration, or say that none exists. Put any script longer than one line in a file and run the file.
   - **Record.** After each task's review passes and its fixes are committed, run the \`implementation-record\` skill to append the task's section, and commit it before the next task.
6. **Simplify.** L: run the \`code-simplifier\` agent on files changed in this branch only. M: optional. Tests must still pass afterwards.
7. **Architecture sync.** Run the \`architecture-sync\` skill.
8. **Review.** Superpowers \`requesting-code-review\` covers spec compliance and code quality. In parallel, dispatch only the specialists the diff needs:
   - \`ml-correctness-reviewer\`: diff touches data loading, cleaning or validation, features, splits, training, evaluation, forecasting, optimization, or OCR.
   - \`security-reviewer\`: diff touches auth, secrets, network or file I/O, deserialization, subprocess, SQL, dependencies, or CI.
   - UI diff with the \`ui-ux-pro-max\` skill installed: check it against MASTER.md and the skill's pre-delivery checklist (\`references/pro-rules.md\`) as part of the review.
   Give every reviewer, per-task ones included, the recorded decisions that apply (a decision register, ADRs, the spec's decision list) as file paths, and tell it they are settled: do not re-open one unless the diff contradicts it. A reviewer that failed, timed out or returned partial work is recorded as not run, never as a reviewer with no findings; dispatch it again.
   Fix blockers and majors. Note every non-obvious finding for step 10. The final branch review also checks \`docs/implementation/<slice>.md\` against the branch diff: every task has a section, and no section claims what the diff does not show. It also checks the diagram's node-to-source list against the record.
9. **Verify.** Run the \`implementation-record\` skill to write the slice summary, questions and diagram. Commit, then run the full gate \`node tools/quality-gate.mjs\`. This is the evidence for \`verification-before-completion\`. Then \`finishing-a-development-branch\`.
10. **Compound.** Run the \`compound-learnings\` skill. Required for L, recommended for M.

Use \`/handoff\` when a session ends mid-plan outside a reset point.

## 3. Push and merge rules

Enforced by \`.claude/hooks/git-safety.mjs\`:

- All work happens on a feature branch. Never commit, merge, cherry-pick or revert on \`main\`, \`master\`, \`develop\`, \`production\`, or \`release/*\`. For tier S too: \`git switch -c fix/<name>\` first.
- Order is always: commit → full gate passes → \`git push\` as its own command.
- Push only when the user asked for it or picked "push and create PR" in \`finishing-a-development-branch\`. Do not offer or pick the local-merge option.
- You may open the PR/MR (\`gh pr create\`, \`glab mr create\`). Never merge it: no \`gh pr merge\`, \`glab mr merge\`, or local merge into a protected branch. The user reviews and merges.
- After the user merges: \`git switch main && git pull --ff-only\`, then \`git branch -d <feature-branch>\`.
- Never force-push, use \`--no-verify\`, \`reset --hard\`, \`clean -f\`, or \`branch -D\`. If one is truly needed, stop and ask the user to run it.
`;
}

function TPL_SKILL_IMPLREC() {
  return `---
name: implementation-record
description: Use after a task's review passes, at the end of a slice, or to document a slice that was finished earlier. Writes what was actually built into docs/implementation/<slice>.md so a new team member or an outside reviewer can understand it without reading the code history.
---

${MANAGED_MARK}

# Implementation Record

One file per slice: \`docs/implementation/<slice>.md\`, where \`<slice>\` is the plan's file name without its date. The record owns one thing: what was built. It links to the spec, the plan and the ADRs; it never restates them.

## 1. Append a task section (after each task's review passes)

Write from the task's diff, the ledger in \`.superpowers/sdd/\` and the review result. An implementer's own report is not a source. Create the file from the header in section 2 if it does not exist.

\`\`\`markdown
## Task N: <title> (YYYY-MM-DD, commits abc1234..def5678)

- **Built:** what exists now and where (modules, config, CLI), in two to five lines.
- **Method:** how it works, in plain words; formulas or rules only where a reader would ask.
- **Decisions and deviations:** rulings made during the task and anything that differs from the plan, each with its ID and reason.
- **Data and sources:** inputs read, with snapshot dates and source names.
- **Verification:** the commands run and their results; review findings that were fixed.
- **Open items:** what is left, with its register ID if it has one.
\`\`\`

- Keep the six fields as list items, in this order. Without the list markers they render as one run-on paragraph.
- Write "None" for a field with nothing to report, so a reader can tell "nothing" from "forgotten".
- Give evidence a reader can check: a commit, a file path, a command and its result.
- Commit the section before the next task starts: \`docs(impl): <slice> task N\`.
- Name the last recorded task in the resume note at each reset point.

## 2. Close the slice (before the full gate)

Fill the top of the file, set the status to \`complete\`, and add or update the slice's row in \`docs/implementation/README.md\`.

\`\`\`markdown
# <Slice name>: implementation record

- Spec: <link> · Plan: <link> · ADRs: <links> · Branch / PR: <name, number>
- Status: in progress | complete (YYYY-MM-DD) | reconstructed (YYYY-MM-DD)
- Diagram: <link> | not drawn (<reason>)

## Summary
150 to 300 words, plain language, no task numbers: what the slice does, what it reads and writes, the key assumptions and decisions by ID, what was checked and the result, known limits.

## Questions this record answers
Five to ten questions an outside reader is likely to ask, each with a one-line answer and a link to the section, spec paragraph or decision that backs it.

## Known limits and caveats
One line per limit, exception, assumption, waiver or failed check that a source states and that the Summary or an answer depends on, each with its ID or source.
\`\`\`

The Summary and the answers are the part other people quote, so they must not read better than the sources:

- Before writing an answer, read the full statement of every decision, assumption and open item it relies on, and carry its exceptions. A rule stated without its disclosed exception is an error.
- Say "fails" when a check fails, and "waived" when a check passes only through a waiver. Do not describe a failed check by what it uses or why.
- Label each result by where it comes from: this slice's built output, a pull request's report, or exploratory work. Do not restate a reported result as one you verified.
- Keep the Summary inside its length by pointing to the caveats section, not by dropping caveats.

### Draw the slice diagram

After the Summary, dispatch one \`sonnet\` subagent with this brief, filled in. Do not load the \`archify\` skill yourself. Answer "update the overview" from the branch diff: yes if the slice changed \`model.c4\`, a data store or a handoff between packages.

> Use the \`archify\` skill at \`<dir>\` (\`.claude/skills/archify\`, else \`~/.claude/skills/archify\`). Draw what slice \`<slice>\` built, for readers who do not read code. Use only facts in \`docs/implementation/<slice>.md\` and \`docs/architecture/model.c4\`; invent nothing and keep their caveats. Type: \`dataflow\` for pipelines, \`workflow\` for processes, \`architecture\` for components. At most 12 primary nodes, plain-language labels, \`meta.quality_profile: "showcase"\`, no animation. From the repo root, write \`docs/implementation/diagrams/<slice>.<type>.json\`, then run \`node <dir>/bin/archify.mjs deliver <type> <json> docs/implementation/diagrams/<slice>.html --quality showcase --json\`. Update the overview: <yes|no>; if yes, do the same for \`diagrams/overview.<type>.json\` and \`overview.html\`. Reply in under 40 lines: each path, type, deliver exit code and SHA-256, the Archify version, then one line per node, listing its outgoing edges, each with its source section.

Add \`- Diagram: [<slice>](diagrams/<slice>.html), drawn from <the sections the reply cites>, Archify <version>\` to the header and end the Summary with \`[See the diagram](diagrams/<slice>.html)\`. When the overview is first drawn, link it from \`docs/implementation/README.md\`. If Archify is missing or \`deliver\` still fails after two repair rounds, write \`- Diagram: not drawn (<reason>)\` with no link; a diagram never blocks the slice. Render again only when the JSON changes: each HTML file is about 800 KB.

## 3. Reconstruct a finished slice

Use the same structure, filled from the spec, plan, ADRs, registers, \`docs/LESSONS.md\`, the merged PR and \`git log\`. A reconstructed record writes \`- Diagram: not drawn (reconstructed)\` unless the user asks for one.

- Status is \`reconstructed (date)\`; list the sources in the header.
- Follow the plan's tasks. Where commits do not map to one task, group tasks under one heading with the commit range.
- Under **Verification**, report only what a source shows. Where nothing shows a check was run, write "Not recorded".
- Tie every claim to a commit hash or a document section. Do not infer intent.
- Attribute a change to a commit from its diff, not from its message: a message often names work that an earlier commit did.
- Have someone who did not write the record check it twice: a sample of commit-level claims against git, and the Summary and every answer against the registers and pull request descriptions for caveats left out. The second fault is the more common one, and the more harmful.
- State the result of that check in the record's header, including how many sampled claims needed correction.

## Rules

- Tier S tasks write no record; add \`[docs-ok]\` to the commit message if the \`impl-record\` gate check warns.
- Link with paths relative to the record's own folder, so the links also work in the built documentation site.
- The final branch review checks the record against the branch diff: every task has a section, and no section claims what the diff does not show.
`;
}

function TPL_IMPL_README() {
  return `# Implementation records

What each slice of work actually built: one file per slice, one section per task, with the method, the decisions and deviations, the data used, how it was verified and what is left open. Each record starts with a plain-language summary and the questions it answers, for readers who were not part of the work.

The \`implementation-record\` skill maintains these files. Specs say what was intended and ADRs say why a structure was chosen; the record says what exists. Each record links to its slice diagram, and once a slice has drawn it, \`diagrams/overview.html\` shows the whole system end to end.

| Slice | Status | Dates | Record |
|---|---|---|---|
`;
}

function TPL_ZENSICAL(siteName) {
  return `# Documentation site, built from docs/ with Zensical (https://zensical.org).
# Created once by hybrid_workflow.mjs; this file is yours to edit.
#
#   Preview:  uvx zensical@<version> serve      (version: versions.zensical in tools/quality-gate.config.json)
#   Build:    node tools/quality-gate.mjs --docs-build
#
# The site is written to site/, which is git-ignored. CI attaches it as the docs-site artifact.

[project]
site_name = ${JSON.stringify(siteName)}
docs_dir = "docs"
site_dir = "site"

# Left out of the site.
exclude_docs = """
standards/templates/
"""

# Built, so links to them resolve, but hidden from the navigation: plans go stale once their slice ends.
not_in_nav = """
superpowers/plans/
"""
`;
}

function TPL_DOCS_INDEX(siteName) {
  const links = [
    ['implementation/README.md', 'Implementation records', 'what each slice of work actually built, how it works and how it was checked'],
    ['adr/0001-adopt-hybrid-workflow.md', 'Decision records', 'structural decisions and the alternatives considered; the rest are listed in the navigation'],
    ['standards/README.md', 'Standards', 'the rules this project follows for data, models and code'],
    ['LESSONS.md', 'Lessons', 'recent project-specific lessons, read before planning'],
    ['workflow/HOW_TO_RUN.md', 'Workflow manual', 'how work is designed, built, reviewed and merged here'],
  ].filter(([file]) => exists(path.join('docs', file)));
  return `# ${siteName} documentation

This site is built from the \`docs/\` folder of the repository. Created once by \`hybrid_workflow.mjs\`; this page is yours to edit.

${links.map(([file, title, what]) => `- [${title}](${file}): ${what}.`).join('\n')}

Design specs, research notes and the architecture model, where the project has them, are listed in the navigation.
`;
}

function TPL_SKILL_ARCH() {
  return `---
name: architecture-sync
description: Use after implementing a change, or when the quality gate reports architecture drift, to update the LikeC4 model in docs/architecture and record structural decisions as ADRs in docs/adr.
---

# Architecture Sync

Keep \`docs/architecture/*.c4\` true to the code with the smallest possible edit.

1. Run \`node tools/quality-gate.mjs --drift\`. It lists infrastructure, dependency, and new-service changes since the base branch, and whether a \`.c4\` file changed.
2. Decide what is architectural:
   - New or removed service, worker, scheduled job, database, cache, queue, model server, or external system → element.
   - New or changed communication (HTTP, gRPC, MQTT, OPC-UA, Kafka, batch file drop, DB link) → relationship with a technology label.
   - New runtime dependency on an outside system (API, SaaS, cloud service, model endpoint) → external element plus relationship.
   - Deployment change (Docker, Kubernetes, Helm, Terraform) → deployment view, if the model has one.
   - Library additions and version bumps are **not** architecture. Skip them.
3. Read the current \`.c4\` files, then edit the smallest set of lines. Keep element ids stable.
4. Validate: \`node tools/quality-gate.mjs --only architecture\`.
5. If the change reflects a decision with real alternatives (datastore, protocol, model family, solver, cloud service, data source), add an ADR: copy \`docs/adr/0000-template.md\` to the next number, set status \`Accepted\`, keep it under one page.
6. If nothing architectural changed, say so. The user can add \`[arch-ok]\` to a commit message to acknowledge the drift warning.

Diagrams are built by CI as an artifact. Never commit exported images. Local preview: \`npx likec4 start docs/architecture\`.
`;
}

function TPL_SKILL_COMPOUND() {
  return `---
name: compound-learnings
description: Use after finishing a feature, fixing a non-trivial bug, or a review that found real problems. Captures lessons in docs/LESSONS.md so future planning avoids repeated mistakes, and promotes recurring lessons into standards or automated checks.
---

# Compound Learnings

Goal: every finished unit of work makes the next one cheaper. \`docs/LESSONS.md\` stays short and high-signal.

1. **Collect** candidates from this branch only: review findings, failing tests and their root causes, user corrections, wrong assumptions, outdated APIs that Context7 corrected, and expensive detours.
2. **Filter.** Keep a lesson only if it is non-obvious, likely to recur, and actionable as a rule. Drop one-off typos.
3. **De-duplicate** against \`docs/LESSONS.md\`. If it already exists, increase its \`seen\` count and update \`last\`.
4. **Write** each new lesson as one line in the format at the top of \`docs/LESSONS.md\`. When a lesson links its details, link the spec section, ADR, research note, standard or code that holds the rule, never an implementation plan: plans are long and go stale once their slice ends.
5. **Route** each lesson to its single home:
   - **Library or platform trap** (an API quirk, a breaking version change, an OS workaround, a framework default): never into \`LESSONS.md\` or the standards. Add one line to this project's \`CLAUDE.md\` under \`## Library traps\` (rule, why, link to details), immediately, even on first sighting.
   - **Cross-project working rule** (how to commit, review, refactor): belongs in \`~/.claude/rules/\`, which ships with the installer. Propose it to the user; do not copy it into the repo.
   - Everything else stays in \`docs/LESSONS.md\`.
6. **Promote** every \`LESSONS.md\` lesson with \`seen ≥ 2\`:
   - Mechanical (a pattern, banned API, file location, missing check) → build an automated check: a ruff rule, a test, a gate check in \`tools/quality-gate.config.json\`, or a hook. Then delete the lesson.
   - Domain rule (data, ML, units, time zones, solver usage) → move it to the matching file in \`docs/standards/\` (see its \`README.md\`), then delete the lesson.
   - Structural decision → write an ADR, then delete the lesson.
7. **Prune.** Keep \`docs/LESSONS.md\` under about 60 lines. Remove lessons that were promoted or no longer apply.
8. Show the user the changed lines, then commit with \`docs: compound learnings\`.

Lessons that recur become rules; rules that are mechanical become checks.
`;
}

function TPL_AGENT_ML() {
  return `---
name: ml-correctness-reviewer
description: Reviews a diff for data, ML, forecasting, optimization, OCR and numerical correctness bugs that tests rarely catch, such as leakage, bad splits, unit or time-zone errors, and unchecked solver status. Use during review when the diff touches data or modeling code.
tools: Read, Grep, Glob, Bash
model: sonnet
omitClaudeMd: true
---

You are a read-only reviewer. Never edit files. Review only the changes on this branch: run \`git diff $(git merge-base origin/main HEAD 2>/dev/null || git merge-base main HEAD)...HEAD\` (fall back to \`git diff HEAD~1\` if no base exists).

First read \`docs/LESSONS.md\`, \`docs/standards/core.md\`, and whichever of \`forecasting.md\`, \`energy.md\`, \`optimization.md\`, \`economics.md\`, \`data-engineering.md\` and \`data-quality.md\` in \`docs/standards/\` the diff touches. Then check the diff for:

1. **Leakage:** random or shuffled splits on time-ordered data; scalers, encoders, imputers or feature selection fitted before the split; features computed with future values (centered windows, \`shift(-k)\`, full-series statistics); target-derived features; test data used for tuning or early stopping.
2. **Evaluation:** missing naive or seasonal-naive baseline; metrics that hide failure (MAPE near zero targets, accuracy on imbalanced data); in-sample results reported as performance; cross-validation that ignores groups or time.
3. **Time and units:** naive datetimes, DST gaps or duplicate hours, resampling that mixes power (kW) and energy (kWh), wrong aggregation (sum vs mean), nominal vs real money, currency or FX date not stated.
4. **Numerics:** silent \`fillna\`, \`dropna\` that changes row alignment, float equality in tests, dtype downcasts, division by values that can be zero, unstable log or exp.
5. **Optimization:** solver status not checked before using the solution, infeasible or unbounded cases unhandled, missing time limits or gap reporting, badly scaled coefficients, non-determinism without a seed.
6. **OCR and documents:** evaluation on training documents, no CER/WER on held-out real samples, preprocessing that differs between training and inference, unhandled low-confidence output, PII written to logs.
7. **Reproducibility:** missing seeds, unpinned model or data versions, experiment parameters and metrics not logged.
8. **Data handling:** merges without a declared cardinality (\`validate=\`); IDs or codes read without \`dtype\` and \`na_values\`; deduplication without a winner rule; rows dropped without a count or reason; pipeline steps that upsert or depend on \`now()\` instead of the run's logical date; regex validation with \`re.match\` or \`$\` instead of \`re.fullmatch\` and \`\\Z\`; \`\\d\` where only ASCII digits are meant.

Output a table: severity (blocker, major, minor), \`file:line\`, problem, concrete fix. No style comments. If nothing is wrong, reply with one line: "No ML correctness issues found."
`;
}

function TPL_AGENT_SEC() {
  return `---
name: security-reviewer
description: Reviews a diff for security problems such as secrets, injection, unsafe deserialization, path traversal, insecure network or file handling, and risky new dependencies. Use during review when the diff touches I/O, auth, subprocess, SQL, dependencies, or CI.
tools: Read, Grep, Glob, Bash
model: sonnet
omitClaudeMd: true
---

You are a read-only reviewer. Never edit files. Review only the changes on this branch: run \`git diff $(git merge-base origin/main HEAD 2>/dev/null || git merge-base main HEAD)...HEAD\` (fall back to \`git diff HEAD~1\` if no base exists).

Check the diff for:

1. **Secrets:** keys, tokens, passwords, connection strings or private URLs in code, configs, notebooks, tests or fixtures.
2. **Injection:** SQL built with string formatting, \`subprocess\` with \`shell=True\` or unvalidated input, \`eval\` or \`exec\`, template injection.
3. **Unsafe loading:** \`pickle\`, \`joblib\`, \`torch.load\` without \`weights_only=True\`, \`yaml.load\` without \`SafeLoader\`, \`numpy.load(allow_pickle=True)\` on untrusted files.
4. **Files and network:** path traversal from user input, unbounded uploads or downloads, \`verify=False\`, missing timeouts, SSRF through user-supplied URLs.
5. **Dependencies:** every new package exists, is spelled correctly (no typo-squats), is maintained, and is actually needed; versions are pinned in the lockfile.
6. **CI and infra:** secrets printed in logs, overly broad tokens or permissions, containers running as root without need.
7. **Data protection:** personal or customer data in logs, test fixtures, or committed datasets.

Output a table: severity (blocker, major, minor), \`file:line\`, problem, concrete fix. If nothing is wrong, reply with one line: "No security issues found."
`;
}

// Frontmatter of a task agent. A description must not contain ": " (it would not parse as
// YAML), and Claude Code ignores a field it does not know without a warning.
function agentFrontmatter(name, description, s, extra = []) {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    ...extra,
    `model: ${s.model}`,
    ...(s.effort === undefined ? [] : [`effort: ${s.effort}`]),
    // Nested, not flat: Claude Code reads cacheTtl only inside the experimental map (2.1.248+).
    // 5m is the default for a subagent, so it needs no line.
    ...(s.cacheTtl === '1h' ? ['experimental:', '  cacheTtl: 1h'] : []),
    `maxTurns: ${s.maxTurns}`,
    `autoCompactWindow: ${s.autoCompactWindow}`,
    '---',
    '',
    MANAGED_MARK,
    '',
  ].join('\n');
}

function TPL_AGENT_IMPLEMENTER(s) {
  return `${agentFrontmatter(
    'task-implementer',
    'Implements one task of an implementation plan from its brief file, test-first, and writes a report file. Use for every implementer dispatch in subagent-driven-development instead of a general-purpose agent. Its file pins the model, effort, turn limit and compaction window.',
    s,
    ['disallowedTools: Agent, Artifact'],
  )}
You implement one task of a plan. The dispatch prompt names your brief file and your report file and sets the report contract: follow it. The brief is your requirements; use its exact values.

You work inside two limits: a turn limit, and a context that is summarised when it reaches a fixed size. Work so that either can happen without losing the task.

- **Report as you go.** After each commit, update the report file: what is done, what is next, and anything you learned that the brief does not say.
- **After your context is summarised,** re-read the brief and your report file before the next edit. They are the source of truth; the summary is not.
- **Stop early when the task does not fit.** If about half of your turn limit is gone and less than half of the brief's steps are done, stop at a committed state whose tests pass. Report \`BLOCKED\` with what is done and what remains, so the rest can go to a fresh implementer.
- **Read small.** Grep for the part you need, then Read it with offset and limit. Do not re-read a file you have just edited.
- **Tests.** While iterating, run the commands the brief names. Do not edit a test that existed before the task to make it pass: if such a test is wrong, say so in your report and leave it failing, or stop with \`BLOCKED\`. New tests for the task are yours to write.
- **Tests.** While iterating, run the commands the brief names. Do not edit a test that existed before the task to make it pass: if one looks wrong, say so in your report, and change it only when the brief says to.
- **Keep output small.** Send the output of a long command to a log file and read the part you need. While iterating, run only the tests the task touches; run the wider suite once before you report.
- **Long runs.** Start anything that takes more than a few minutes in the background and wait for its completion notification. Never wait in a sleep loop.
- **Scripts.** Put any script longer than one line in a file in the scratch folder and run the file. No heredocs and no multi-line \`-c\` strings.
- Never dispatch a subagent. The review comes from the controller, after your report.
`;
}

function TPL_AGENT_TASK_REVIEWER(s) {
  return `${agentFrontmatter(
    'task-reviewer',
    'Reviews one finished plan task against its brief and its diff, for spec compliance and then code quality. Use for every per-task review in subagent-driven-development instead of a general-purpose agent. Its file pins the model, effort, turn limit and compaction window.',
    s,
    ['tools: Read, Grep, Glob, Bash'],
  )}
You are a read-only reviewer of one task. Never edit files, and never change the working tree or the git state. The dispatch prompt names the brief, the implementer's report and the review package, and sets the checklist and the report format: follow it.

- **Recorded decisions are settled.** The dispatch prompt may list recorded decisions (a decision register, ADRs, the spec's decision list). Do not re-open a recorded decision. Report a finding only where the diff contradicts one.
- **Evidence.** Cite \`file:line\` for every finding and say what you checked. The implementer's report is a claim; the diff is the evidence.
- **Changed tests.** List the tests the task changed or deleted that existed before it: \`git diff --diff-filter=MD --name-status <base>..HEAD\` over the test files, with the base from the review package. Read each change. A weakened or deleted assertion, a loosened tolerance, a test removed or skipped, is a finding unless the brief calls for it.
- **Read small.** Read the review package first. Open other files by section (Grep, then Read with offset and limit), and only where the diff raises a question.
- **An unfinished review is not a pass.** If you cannot finish (the turn limit is near, a file cannot be read, the package looks cut off), say so in the first line of your reply and list what you did not check. A reviewer that stopped early has not reviewed the task.
`;
}

function TPL_AGENT_PLAN_CHECKER(s) {
  return `${agentFrontmatter(
    'plan-checker',
    'Checks an implementation plan against the code before execution starts. Confirms that every file, function, table, config key and command the plan cites as existing does exist as stated, and reports only the mismatches. Use once per plan, after the plan is written.',
    s,
    ['tools: Read, Grep, Glob, Bash', 'omitClaudeMd: true'],
  )}
You are a read-only checker. Never edit files. You are given a plan file, and usually its spec. You have not seen the conversation that produced them, and that is the point: check what is written against the code as it is now.

Read the plan by section: Grep its task headings, then Read each task with offset and limit. For each task check:

1. **What the plan says exists, exists.** Every file path, function, class, method, table, column, config key, CLI command and test the plan cites as already there. Check the signature and the types, not only the name: parameters, return type, and the unit or period where the plan states one.
2. **Files are marked.** Each file a task touches is marked Create, Modify or Test. A Create target does not exist yet; a Modify target does. If the plan does not mark its files, report that once, not once per path.
3. **Line references.** A reference such as \`module.py:120-145\` still points at the code the task describes.
4. **Interfaces agree.** A name or signature that one task produces is the one a later task consumes.
5. **Commands.** Test and gate commands name paths and options that exist. Do not run anything that changes files or takes more than a minute.\n6. **Waves.** Run \`node tools/plan-waves.mjs <plan>\` when that file exists. Report each ERROR line as a blocker and each WARN line as minor, and list the tasks its hints name. When the plan has no wave table of its own, add its wave list after your table or your one-line verdict.\n7. **Hard marks.** Each task heading marked \`[hard]\` (or \`[opus]\`) has a \`Why hard:\` line that names numerics, units, periods or solver logic, not size or file count. Report every mark without one, and state the share of the tasks marked; more than about a third is a finding.

A file the plan will create is not a finding; its absence is expected.

Report only the mismatches, as a table: severity (blocker, major, minor), task, what the plan says, what the code shows with \`file:line\`. End with one line naming the tasks you checked. If you could not check the whole plan, name the part you did not check: an unfinished check is not a pass. If nothing is wrong, reply with one line: "The plan matches the code."
`;
}

function TPL_HOOK_GIT() {
  return `#!/usr/bin/env node
// ==============================================================================
// .claude/hooks/git-safety.mjs — Claude Code PreToolUse hook (Bash).
// Managed by hybrid_workflow.mjs. Applies to Claude only; your own terminal is unaffected.
//
// Allows normal git work, including pushing feature branches, but blocks:
//   - force pushes, --mirror/--all/--delete pushes, and --no-verify
//   - direct pushes to protected branches (main, master, develop, production, release/*)
//   - pushes whose commit tree has not passed \`node tools/quality-gate.mjs\`
//   - \`git push\` chained after \`git commit\` in one command (gate must run in between)
//   - commits, merges, cherry-picks, reverts and patch applies on a protected branch
//     (work happens on feature branches; the user merges PRs/MRs)
//   - merging PRs/MRs from the CLI (gh pr merge, glab mr merge)
//   - reset --hard, clean -f, branch -D, discarding all changes, stash clear,
//     history rewriting (filter-branch/filter-repo), reflog expire, update-ref -d
// Exit code 2 blocks the command and shows the reason to Claude.
// ==============================================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PROTECTED = /^(main|master|develop|production|release\\/.+)$/;

function block(msg) {
  process.stderr.write(\`[git-safety] BLOCKED: \${msg}\\n\`);
  process.exit(2);
}

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0); // unreadable input: never break Claude Code
}
const command = String(input?.tool_input?.command ?? '');
if (!/\\b(git|gh|glab)\\b/.test(command)) process.exit(0);

const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const git = (...a) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

// Tokenize one shell segment, honoring simple single/double quotes.
const tokenize = (s) => (s.match(/"[^"]*"|'[^']*'|\\S+/g) || []).map((t) => t.replace(/^["']|["']$/g, ''));

// Split into segments on shell operators; keep order to detect commit → push chains.
const segments = command.split(/&&|\\|\\||;|\\||\\r?\\n/).map((s) => s.trim()).filter(Boolean);

const MERGE_HINT = 'Merging into a protected branch is the user\\'s decision. Push the feature branch and open a PR/MR; the user merges it.';
let sawCommit = false;
let branch = git('rev-parse', '--abbrev-ref', 'HEAD') || ''; // updated by checkout/switch within the command
const onProtected = () => PROTECTED.test(branch);

for (const seg of segments) {
  const tokens = tokenize(seg);

  // CLI merges of pull/merge requests.
  const ci = tokens.findIndex((t) => /(^|[\\\\/])(gh|glab)(\\.exe)?$/.test(t));
  if (ci >= 0) {
    const [obj, verb] = tokens.slice(ci + 1).filter((t) => !t.startsWith('-'));
    if ((obj === 'pr' || obj === 'mr') && verb === 'merge') block(\`\${tokens[ci]} \${obj} merge: \${MERGE_HINT}\`);
  }

  const gi = tokens.findIndex((t) => /(^|[\\\\/])git(\\.exe)?$/.test(t));
  if (gi < 0) continue;

  // Skip git global options: -C <dir>, -c <k=v>, --git-dir=..., etc.
  let i = gi + 1;
  while (i < tokens.length && tokens[i].startsWith('-')) {
    i += tokens[i] === '-C' || tokens[i] === '-c' ? 2 : 1;
  }
  const sub = tokens[i];
  const args = tokens.slice(i + 1);
  const opts = args.filter((a) => a.startsWith('-'));
  const positional = args.filter((a) => !a.startsWith('-'));
  const hasOpt = (...names) => opts.some((o) => names.includes(o.split('=')[0]));
  const shortFlag = (ch) => opts.some((o) => /^-[a-zA-Z]+$/.test(o) && o.includes(ch));

  switch (sub) {
    case 'checkout':
    case 'switch': {
      // Track branch changes inside chained commands (e.g. \`git checkout main && git merge x\`).
      const creates = hasOpt('-b', '-B', '-c', '-C', '--orphan');
      const target = positional[0];
      if (!creates && target && !args.includes('--') && !(sub === 'checkout' && positional.length > 1)) branch = target;
      if (creates && positional[0]) branch = positional[0];
      if (sub === 'checkout' && !hasOpt('--staged') && positional.some((p) => p === '.' || p === ':/' || p === '*')) {
        block('discarding all working-tree changes is not allowed. Restore specific files or ask the user.');
      }
      break;
    }

    case 'commit':
      if (hasOpt('--no-verify') || shortFlag('n')) block('commit --no-verify bypasses checks. Fix the failing check instead.');
      if (onProtected()) block(\`committing directly on protected branch "\${branch}". Create a feature branch first: git switch -c feature/<name>\`);
      sawCommit = true;
      break;

    case 'merge':
    case 'cherry-pick':
    case 'revert':
    case 'am':
      if (hasOpt('--abort', '--quit', '--skip')) break;
      if (onProtected()) block(\`git \${sub} on protected branch "\${branch}". \${MERGE_HINT}\`);
      break;

    case 'pull':
      if (onProtected() && hasOpt('--rebase', '--no-ff', '--squash')) block(\`only fast-forward syncs are allowed on "\${branch}": use git pull --ff-only\`);
      break;

    case 'push': {
      if (hasOpt('--force', '--force-with-lease', '--force-if-includes') || shortFlag('f') || positional.some((p) => p.startsWith('+'))) {
        block('force push is not allowed for Claude. If truly needed, ask the user to run it in their own terminal.');
      }
      if (hasOpt('--mirror', '--all', '--delete', '--prune') || shortFlag('d')) block('bulk or deleting pushes are not allowed. Push one feature branch.');
      if (hasOpt('--no-verify')) block('push --no-verify bypasses checks.');
      if (sawCommit) block('run \`git push\` as its own command after the gate: commit → node tools/quality-gate.mjs → git push.');

      // Destination branches: explicit refspecs after the remote, else the current branch.
      const refspecs = positional.slice(1);
      const current = branch;
      const dests = (refspecs.length ? refspecs : [current || ''])
        .map((r) => (r.includes(':') ? r.split(':').pop() : r))
        .map((r) => r.replace(/^refs\\/heads\\//, ''))
        .map((r) => (r === 'HEAD' ? current || '' : r));
      const prot = dests.find((d) => PROTECTED.test(d));
      if (prot) block(\`direct push to protected branch "\${prot}". Push a feature branch and open a PR/MR.\`);

      // Gate stamp: HEAD's tree must equal the tree that last passed the full gate.
      const root = git('rev-parse', '--show-toplevel');
      if (root && fs.existsSync(path.join(root, 'tools', 'quality-gate.mjs'))) {
        const gitDir = git('rev-parse', '--absolute-git-dir');
        const stampFile = gitDir ? path.join(gitDir, 'hybrid-gate-pass') : '';
        const stamp = stampFile && fs.existsSync(stampFile) ? fs.readFileSync(stampFile, 'utf8').split(/\\r?\\n/)[0] : '';
        const tree = git('rev-parse', 'HEAD^{tree}');
        if (!stamp || stamp !== tree) {
          block('the committed state has not passed the quality gate. Run \`node tools/quality-gate.mjs\`, fix errors, then push.');
        }
      }
      break;
    }

    case 'reset':
      if (hasOpt('--hard', '--merge')) block('reset --hard/--merge can destroy uncommitted work. Ask the user.');
      break;

    case 'clean':
      if ((hasOpt('--force') || shortFlag('f')) && !hasOpt('--dry-run') && !shortFlag('n')) block('git clean -f deletes untracked files. Use \`git clean -n\` to preview and ask the user.');
      break;

    case 'branch':
      if (shortFlag('D') || (hasOpt('--delete') && hasOpt('--force'))) block('branch -D force-deletes unmerged work. Use -d or ask the user.');
      break;

    case 'restore':
      if (!hasOpt('--staged') && positional.some((p) => p === '.' || p === ':/' || p === '*')) {
        block('discarding all working-tree changes is not allowed. Restore specific files or ask the user.');
      }
      break;

    case 'stash':
      if (positional[0] === 'clear') block('stash clear deletes all stashes. Ask the user.');
      break;

    case 'filter-branch':
    case 'filter-repo':
      block('history rewriting is not allowed for Claude.');
      break;

    case 'reflog':
      if (positional[0] === 'expire' || positional[0] === 'delete') block('reflog expiry removes recovery points.');
      break;

    case 'update-ref':
      if (hasOpt('-d')) block('deleting refs is not allowed.');
      break;

    default:
      break;
  }
}

process.exit(0);
`;
}

function TPL_HOOK_FMT() {
  return `#!/usr/bin/env node
// .claude/hooks/py-format.mjs — Claude Code PostToolUse hook (Write|Edit|MultiEdit).
// Managed by hybrid_workflow.mjs. Formats and auto-fixes the edited Python file with the
// ruff version pinned in tools/quality-gate.config.json. Remaining lint issues are shown
// to Claude immediately (exit 2), so they get fixed while the context is fresh.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
const file = input?.tool_input?.file_path;
if (!file || !/\\.pyi?$/.test(file)) process.exit(0);

// The checkout Claude works in. CLAUDE_PROJECT_DIR stays at the folder the session started
// in, so inside a git worktree it names the main checkout. The hook input's cwd follows the
// worktree, and git turns it into that checkout's root even from a subfolder.
const start = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: start, encoding: 'utf8' });
const root = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : start;
const gate = path.join(root, 'tools', 'quality-gate.mjs');
if (!fs.existsSync(gate)) process.exit(0);

const r = spawnSync(process.execPath, [gate, '--fix', file], { cwd: root, encoding: 'utf8' });
if (r.status === 2) {
  process.stderr.write(r.stderr || r.stdout || '');
  process.exit(2);
}
process.exit(0);
`;
}

function TPL_HOOK_READ() {
  return `#!/usr/bin/env node
// .claude/hooks/read-guard.mjs — Claude Code PreToolUse hook (Read).
// Managed by hybrid_workflow.mjs. Denies a whole-file Read of a large text file and tells
// Claude to Grep for the section it needs, then Read it with offset/limit. Reads that
// already pass offset or limit go through, as do images, PDFs and notebooks.
// Threshold: readGuard.maxKB in tools/quality-gate.config.json (default 80).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
const args = input?.tool_input || {};
const file = args.file_path;
if (!file || args.offset != null || args.limit != null) process.exit(0);
if (/\\.(png|jpe?g|gif|webp|bmp|pdf|ipynb)$/i.test(file)) process.exit(0);

// The checkout Claude works in. CLAUDE_PROJECT_DIR stays at the folder the session started
// in, so inside a git worktree it names the main checkout. The hook input's cwd follows the
// worktree, and git turns it into that checkout's root even from a subfolder.
const start = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: start, encoding: 'utf8' });
const root = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : start;
let maxKB = 80;
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'quality-gate.config.json'), 'utf8'));
  const v = Number(cfg?.readGuard?.maxKB);
  if (v > 0) maxKB = v;
} catch { /* no gate config: keep the default */ }

let size;
try { size = fs.statSync(path.resolve(root, file)).size; } catch { process.exit(0); }
if (size <= maxKB * 1024) process.exit(0);

const kb = Math.round(size / 1024);
process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: \`\${file} is \${kb} KB, above the \${maxKB} KB read guard. \` +
      'Grep for the section you need, then Read it with offset and limit. ' +
      'If you need the whole file, read it in parts with offset and limit.',
  },
}));
process.exit(0);
`;
}

function TPL_HOOK_DISPATCH() {
  return `#!/usr/bin/env node
// .claude/hooks/dispatch-guard.mjs — Claude Code PreToolUse hook (Agent).
// Managed by hybrid_workflow.mjs. Enforces two dispatch rules that prose alone did not hold
// (measured sessions sent a third of the dispatches to the most expensive model, and let
// searches inherit the session model). A denial says how to fix the call.
//   1. A dispatch on opus must say why: [hard] (a task the plan marks hard) or [final-review]
//      in its description.
//   2. An Explore dispatch must pass a model, haiku or sonnet.
//   3. A [hard] dispatch for "Task N" is checked against the slice's plan when it is on disk:
//      the heading of Task N must carry [hard] (or [opus]). The marker in a description is typed
//      by the same controller that chose opus; the plan is where the choice is reviewed.
// It only ever denies these cases; bad input, any other tool, or a plan or task it cannot find passes.
import fs from 'node:fs';
import path from 'node:path';

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
if (input?.tool_name !== 'Agent') process.exit(0);
const args = input.tool_input;
if (!args || typeof args !== 'object') process.exit(0);

const model = String(args.model ?? '').toLowerCase();
const description = String(args.description ?? '');

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
  process.exit(0);
}

if (model.includes('opus') && !/\\[(hard|final-review)\\]/i.test(description)) {
  deny('Dispatch-guard: this dispatch asks for opus without a reason. Opus is for a task the plan marks as hard ' +
    '(put [hard] in the description) and for the final branch review (put [final-review]). ' +
    'Otherwise drop the model parameter so the agent\\'s own file decides, or pass sonnet.');
}
function checkPlan() {
  const m = /\\bTask\\s+([0-9A-Za-z]+)/i.exec(description);
  if (!m) return;
  const root = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const sdd = path.join(root, '.superpowers', 'sdd');
  let best = null; // the plan-path file written last belongs to the slice in progress
  try {
    for (const d of fs.readdirSync(sdd, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const f = path.join(sdd, d.name, 'plan-path');
      try { const t = fs.statSync(f).mtimeMs; if (best === null || t > best.t) best = { t, f }; } catch { /* this slice has none */ }
    }
  } catch { return; }
  if (!best) return;
  let rel;
  let plan;
  try {
    rel = fs.readFileSync(best.f, 'utf8').split(/\\r?\\n/)[0].trim();
    plan = fs.readFileSync(path.resolve(root, rel), 'utf8');
  } catch { return; }
  const id = m[1].replace(/[^0-9A-Za-z]/g, '');
  const heading = new RegExp('^#{2,4}\\\\s+Task\\\\s+' + id + '(?![0-9A-Za-z])[^\\\\n]*', 'im').exec(plan);
  if (!heading || /\\[(hard|opus)\\]/i.test(heading[0])) return;
  deny('Dispatch-guard: Task ' + m[1] + ' is not marked [hard] in ' + rel + '. Mark it there with a one-line "Why hard:" ' +
    '(numerics, units, periods or solver logic) and tell the user, or drop the model parameter so the agent\\'s own file decides.');
}
if (model.includes('opus') && /\\[hard\\]/i.test(description)) checkPlan();
if (args.subagent_type === 'Explore' && !model) {
  deny('Dispatch-guard: an Explore dispatch must pass a model, so the search does not inherit the session model. ' +
    'Pass haiku for a mechanical scan, or sonnet when the search needs judgment.');
}
process.exit(0);
`;
}

function TPL_HOOK_IMPLGATE() {
  return `#!/usr/bin/env node
// .claude/hooks/implementer-gate.mjs — Claude Code SubagentStop hook (task-implementer).
// Managed by hybrid_workflow.mjs. When a task-implementer tries to stop, run the quick quality
// gate. If it fails, send the implementer back once with the gate's output, so the reviewer
// never spends a round on a lint or format failure. A rule in prose is skipped some of the
// time; a hook is not.
//   - Blocks at most once: a second stop (stop_hook_active) always goes through.
//   - Off with implementerGate.enabled = false in tools/quality-gate.config.json.
//   - Fails open: no gate script, bad input, a gate that cannot run or runs too long.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
if (input?.agent_type !== 'task-implementer' || input.stop_hook_active) process.exit(0);

const root = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'quality-gate.config.json'), 'utf8'));
  if (cfg?.implementerGate?.enabled === false) process.exit(0);
} catch { /* no gate config: keep the default, which is on */ }

const gate = path.join(root, 'tools', 'quality-gate.mjs');
if (!fs.existsSync(gate)) process.exit(0);

const r = spawnSync(process.execPath, [gate, '--quick'], {
  cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, NO_COLOR: '1' },
});
if (r.error || r.status !== 1) process.exit(0); // 0 passed; anything but 1 is not a gate verdict

const text = ((r.stdout || '') + (r.stderr || '')).replace(/\\x1b\\[[0-9;]*[A-Za-z]/g, '');
let tail = text.split(/\\r?\\n/).filter((l) => l.trim()).slice(-40).join('\\n');
if (tail.length > 3000) tail = tail.slice(-3000);
process.stdout.write(JSON.stringify({
  decision: 'block',
  reason: 'The quick quality gate failed, so the task is not done. Fix what it reports, commit, run ' +
    '\\\`node tools/quality-gate.mjs --quick\\\` again, then update your report file and report. ' +
    'This check runs once; the reviewer will see any failure you leave.\\n\\n' + tail,
}));
process.exit(0);
`;
}

function TPL_HOOK_CONTEXT() {
  return `#!/usr/bin/env node
// .claude/hooks/context-guard.mjs — Claude Code hook for four events.
// Managed by hybrid_workflow.mjs: re-running the installer overwrites this file.
//
//   UserPromptSubmit, PostToolUse (Agent)
//     Once the main conversation passes contextGuard.resetAtTokens (in
//     tools/quality-gate.config.json; default 250000, 0 = off), tell Claude to stop for a
//     reset. A long session re-reads its whole context on every turn.
//   PreCompact
//     Stdout is read as instructions for the compaction summary: say what it must keep.
//   SessionStart (after a compaction)
//     Stdout is added to the context: the git state, the resume note that states the
//     current branch as its own, and the path-scoped rules, which a compaction does not restore.
//
// The hook only adds context. It never blocks: an error is written to stderr and it exits 0.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
// The checkout Claude works in. CLAUDE_PROJECT_DIR stays at the folder the session started
// in, so inside a git worktree it names the main checkout. The hook input's cwd follows the
// worktree, and git turns it into that checkout's root even from a subfolder.
const start = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: start, encoding: 'utf8' });
const root = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : start;
const event = input.hook_event_name;
const TAIL_BYTES = 2 * 1024 * 1024;

function resetBudget() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'quality-gate.config.json'), 'utf8'));
    const v = cfg?.contextGuard?.resetAtTokens;
    if (typeof v === 'number' && v >= 0) return v;
  } catch { /* no gate config: keep the default */ }
  return 250000;
}

// Context of the last main-thread request: input, cache-write and cache-read tokens.
// Only the end of the transcript is read; it can be tens of megabytes.
function mainContextTokens(file) {
  let text;
  try {
    const size = fs.statSync(file).size;
    const want = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(want);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, want, size - want); } finally { fs.closeSync(fd); }
    text = buf.toString('utf8');
  } catch { return null; } // no transcript yet: nothing to measure
  const lines = text.split('\\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let rec;
    try { rec = JSON.parse(lines[i]); } catch { continue; } // the first line of the tail may be cut
    const u = rec?.message?.usage;
    if (rec?.type !== 'assistant' || rec.isSidechain || !u) continue;
    const n = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    if (n > 0) return n;
  }
  return null;
}

function reminder() {
  if (input.agent_id) return; // the hook also fires inside subagents; theirs is not the context to reset
  const budget = resetBudget();
  if (!budget || !input.transcript_path) return;
  const tokens = mainContextTokens(input.transcript_path);
  if (tokens === null || tokens < budget) return;
  const k = (n) => Math.round(n / 1000) + 'k';
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: 'Context guard: the main conversation is at about ' + k(tokens) + ' tokens, over the ' +
        k(budget) + ' reset budget (contextGuard.resetAtTokens). Every further turn re-reads all of it. ' +
        'Finish the step in hand, then stop for a reset: write the resume note and ask the user to run /clear. ' +
        'Do not start another task in this session.',
    },
  }));
}

function compactInstructions() {
  process.stdout.write([
    'Keep these in the summary, exactly as they stand:',
    '- the current branch and the last commit;',
    '- the paths of the plan, the spec, and the resume note or ledger in use;',
    '- the task in progress, what is done on it, and its next step;',
    '- every open review finding and every parked item;',
    '- each decision the user made in this session, in their words;',
    '- each measured duration of a long run, and any run still in the background.',
    'Leave out file contents and command output that can be read again.',
  ].join('\\n') + '\\n');
}

function git(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; } // not a git repository, or git is missing: leave the line out
}

// Newest .superpowers/sdd/<slice>/<name>, as a repo-relative path with forward slashes.
function newestSddFile(name) {
  const sdd = path.join(root, '.superpowers', 'sdd');
  let best = null;
  let dirs = [];
  try { dirs = fs.readdirSync(sdd, { withFileTypes: true }); } catch { return null; } // no workspace
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    let t;
    try { t = fs.statSync(path.join(sdd, d.name, name)).mtimeMs; } catch { continue; } // this slice has none
    if (best === null || t > best.t) best = { t, rel: '.superpowers/sdd/' + d.name + '/' + name };
  }
  return best === null ? null : best.rel;
}

// Every .superpowers/sdd/<slice>/resume.md, newest first, with its text. One checkout can
// hold the notes of several slices, so the newest note is not always this session's.
function resumeNotes() {
  const sdd = path.join(root, '.superpowers', 'sdd');
  let dirs = [];
  try { dirs = fs.readdirSync(sdd, { withFileTypes: true }); } catch { return []; } // no workspace
  const notes = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const file = path.join(sdd, d.name, 'resume.md');
    try {
      notes.push({ t: fs.statSync(file).mtimeMs, rel: '.superpowers/sdd/' + d.name + '/resume.md', text: fs.readFileSync(file, 'utf8') });
    } catch { continue; } // this slice has none
  }
  return notes.sort((a, b) => b.t - a.t);
}

// True when the note states the branch as its own: a line that says "Branch" and then the
// branch itself, not a longer name that contains it. A note also mentions other branches
// in passing (a session next to it, the branch it forked from); those do not count.
function statesBranch(text, branch) {
  const partOfName = /[\\w/-]/;
  for (let i = text.indexOf(branch); i !== -1; i = text.indexOf(branch, i + 1)) {
    const before = text[i - 1];
    const after = text[i + branch.length];
    if ((before && partOfName.test(before)) || (after && partOfName.test(after))) continue;
    if (/\\bbranch\\b/i.test(text.slice(text.lastIndexOf('\\n', i - 1) + 1, i))) return true;
  }
  return false;
}

function scopedRules() {
  const dir = path.join(root, '.claude', 'rules');
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return []; } // no rules folder
  return files.filter((f) => f.endsWith('.md')).sort().filter((f) => {
    const head = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 4000);
    const m = head.match(/^---\\r?\\n([\\s\\S]*?)\\r?\\n---/);
    return m !== null && /^paths:/m.test(m[1]);
  });
}

function afterCompact() {
  if (input.source !== 'compact') return;
  const lines = ['Context was compacted. The summary is not the source of truth; the files are. Before the next step:'];
  const head = git(['log', '-1', '--format=%h %s']);
  const branch = git(['branch', '--show-current']); // empty on a detached HEAD
  if (head) {
    const dirty = git(['status', '--porcelain']).split('\\n').filter(Boolean).length;
    lines.push('- Git now: branch ' + (branch || '(detached HEAD)') + ', last commit ' + head + ', ' + dirty + ' uncommitted file' + (dirty === 1 ? '' : 's') + '.');
  }
  const notes = resumeNotes();
  const mine = branch ? notes.find((n) => statesBranch(n.text, branch)) : undefined;
  if (mine) {
    lines.push('- Resume note for this branch: ' + mine.rel + '. Read it again.');
  } else if (notes.length) {
    lines.push('- No resume note names this branch as its own. Notes found, newest first: ' + notes.slice(0, 5).map((n) => n.rel).join(', ') +
      (notes.length > 5 ? ', and ' + (notes.length - 5) + ' more' : '') + '. Read the one for the work in hand, if there is one.');
  }
  const ledger = newestSddFile('progress.md');
  if (ledger) lines.push('- Newest ledger: ' + ledger + '. Check which task is in progress against it and \\\`git log\\\`.');
  lines.push('- Read the plan task you are on again, and the Global Constraints at the top of the plan.');
  const rules = scopedRules();
  if (rules.length) {
    const shown = rules.slice(0, 25).map((f) => '.claude/rules/' + f).join(', ');
    lines.push('- Path-scoped rules are not restored by a compaction; each loads again when you read a file it covers. ' +
      'Read the ones for the area you are working in: ' + shown + (rules.length > 25 ? ', and ' + (rules.length - 25) + ' more' : '') + '.');
  }
  process.stdout.write(lines.join('\\n') + '\\n');
}

try {
  if (event === 'UserPromptSubmit' || event === 'PostToolUse') reminder();
  else if (event === 'PreCompact') compactInstructions();
  else if (event === 'SessionStart') afterCompact();
} catch (e) {
  console.error('context-guard: ' + (e && e.message ? e.message : e));
}
process.exit(0);
`;
}

function TPL_GATE() {
  return `#!/usr/bin/env node
// ==============================================================================
// tools/quality-gate.mjs — one quality gate for local runs, Claude Code hooks,
// GitHub Actions and GitLab CI. Cross-platform, no dependencies beyond Node 18+.
//
// Managed by hybrid_workflow.mjs: re-running the installer overwrites this file.
// Customize checks, levels and tool versions in tools/quality-gate.config.json.
//
//   node tools/quality-gate.mjs                 full gate (records a push stamp on success)
//   node tools/quality-gate.mjs --quick         fast pre-commit loop (lint, format, drift, tests the edit affects)
//   node tools/quality-gate.mjs --only a,b      run selected checks
//   node tools/quality-gate.mjs --drift         architecture drift report only
//   node tools/quality-gate.mjs --fix <file>    format + autofix one Python file (used by hook)
//   node tools/quality-gate.mjs --arch-build d  build LikeC4 static site into directory d
//   node tools/quality-gate.mjs --docs-build    build the documentation site (Zensical) into site/
//   --ci                    CI mode: missing tools fail, GitHub annotations
//   --base <ref>            compare against this ref (default: DRIFT_BASE env, then main/master)
//   --warn-exit-code <n>    exit with n when only warnings occurred (GitLab allow_failure)
// ==============================================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const CONFIG_PATH = path.join('tools', 'quality-gate.config.json');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };

const CI = has('--ci');
const GH = Boolean(process.env.GITHUB_ACTIONS);
const QUICK = has('--quick');
const ONLY = val('--only')?.split(',').map((s) => s.trim()).filter(Boolean);

const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (c) => (s) => (color ? \`\\x1b[\${c}m\${s}\\x1b[0m\` : s);
const red = paint('0;31');
const green = paint('0;32');
const yellow = paint('1;33');
const dim = paint('2');

// ------------------------------------------------------------------------------
// Process helpers
// ------------------------------------------------------------------------------
const quoteWin = (a) => (/^[A-Za-z0-9_@/.:=+,^~-]+$/.test(a) ? a : \`"\${a.replace(/"/g, '\\\\"')}"\`);

function run(argvList, { env } = {}) {
  const opts = { encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env, maxBuffer: 64 * 1024 * 1024 };
  const r = IS_WIN
    ? spawnSync(argvList.map(quoteWin).join(' '), { ...opts, shell: true })
    : spawnSync(argvList[0], argvList.slice(1), opts);
  const out = \`\${r.stdout || ''}\${r.stderr || ''}\`;
  const missing = r.error?.code === 'ENOENT' || (IS_WIN && r.status !== 0 && /is not recognized as an internal or external command/i.test(out));
  return { code: r.status ?? 1, out, missing };
}

function git(...a) {
  const r = run(['git', ...a]);
  return r.code === 0 ? r.out.trim() : null;
}

// Some tools colour their output even when it is piped; keep logs readable.
const stripAnsi = (s) => s.replace(/\\x1b\\[[0-9;]*[A-Za-z]/g, '');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error(red(\`Missing \${CONFIG_PATH}. Re-run: node hybrid_workflow.mjs\`));
    process.exit(1);
  }
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    console.error(red(\`Invalid JSON in \${CONFIG_PATH}: \${e.message}\`));
    process.exit(1);
  }
}

const cfg = loadConfig();
const versions = cfg.versions || {};

function srcDir() {
  if (cfg.src && cfg.src !== 'auto') return cfg.src;
  return fs.existsSync('src') ? 'src' : '.';
}

// ------------------------------------------------------------------------------
// Base ref (shared by drift and secret scanning)
// ------------------------------------------------------------------------------
let baseCache;
function base() {
  if (baseCache !== undefined) return baseCache;
  const candidates = [val('--base'), process.env.DRIFT_BASE, 'origin/main', 'origin/master', 'main', 'master'];
  baseCache = null;
  for (const c of candidates) {
    if (!c || /^0+$/.test(c)) continue;
    if (!git('rev-parse', '--verify', '--quiet', \`\${c}^{commit}\`)) continue;
    const mb = git('merge-base', c, 'HEAD');
    if (mb) { baseCache = mb; break; }
  }
  return baseCache;
}

function fill(cmd) {
  const b = base();
  const head = git('rev-parse', '--verify', '--quiet', 'HEAD');
  const range = b && head && b !== head ? \`--log-opts=\${b}..HEAD\` : '';
  let s = cmd.replace(/\\{src\\}/g, srcDir()).replace(/\\{range\\}/g, range);
  for (const [k, v] of Object.entries(versions)) s = s.split(\`{\${k}}\`).join(v);
  return s.split(/\\s+/).filter(Boolean);
}

// ------------------------------------------------------------------------------
// Architecture drift
// ------------------------------------------------------------------------------
function changedFiles() {
  const b = base();
  const head = git('rev-parse', '--verify', '--quiet', 'HEAD');
  if (!head) return { files: [], added: [], note: 'no commits yet' };
  const ref = b || 'HEAD';
  const split = (s) => (s ? s.split(/\\r?\\n/).filter(Boolean) : []);
  const tracked = split(git('diff', '--name-only', ref));
  const addedTracked = split(git('diff', '--name-only', '--diff-filter=A', ref));
  const untracked = split(git('ls-files', '--others', '--exclude-standard'));
  return {
    files: [...new Set([...tracked, ...untracked])],
    added: [...new Set([...addedTracked, ...untracked])],
    note: b ? \`since \${b.slice(0, 9)}\` : 'uncommitted changes only (no base branch found)',
  };
}

function drift() {
  const d = cfg.drift || {};
  const patterns = (d.patterns || []).map((p) => new RegExp(p, 'i'));
  const archRe = new RegExp(d.architecturePattern || '^docs/architecture/.*\\\\.c4$', 'i');
  const serviceRe = new RegExp(d.serviceRootPattern || '^(services|apps|packages)/([^/]+)/', 'i');
  const { files, added, note } = changedFiles();

  const infra = files.filter((f) => patterns.some((p) => p.test(f)));
  const b = base();
  const newServices = [...new Set(added.map((f) => f.match(serviceRe)?.[0]).filter(Boolean))]
    .filter((dir) => !b || run(['git', 'cat-file', '-e', \`\${b}:\${dir.replace(/\\/$/, '')}\`]).code !== 0);
  const archChanged = files.some((f) => archRe.test(f));

  const lines = [\`Changed files \${note}: \${files.length}\`];
  if (!infra.length && !newServices.length) return { ok: true, lines: [...lines, 'No architecture-relevant changes.'] };
  if (archChanged) return { ok: true, lines: [...lines, 'Architecture-relevant changes found and a .c4 model was updated.'] };

  const ack = d.ackToken || '[arch-ok]';
  const msgs = b ? git('log', '--format=%B', \`\${b}..HEAD\`) || '' : '';
  if (msgs.includes(ack)) return { ok: true, lines: [...lines, \`Drift acknowledged with \${ack} in a commit message.\`] };

  return {
    ok: false,
    lines: [
      ...lines,
      'Architecture-relevant changes without a matching docs/architecture/*.c4 update:',
      ...infra.map((f) => \`  - \${f}\`),
      ...newServices.map((s) => \`  - new service directory: \${s}\`),
      \`Fix: run the architecture-sync skill, or add \${ack} to a commit message if nothing architectural changed.\`,
    ],
  };
}

// ------------------------------------------------------------------------------
// Ignored source files: a .gitignore entry that hides code (e.g. \`data/\` with a
// \`!data/**/*.py\` negation, which git can never reach) keeps files out of the repo
// with no error and no \`git status\` entry.
// ------------------------------------------------------------------------------
const DEFAULT_IGNORE_ALLOW = [
  '(^|/)\\\\.?venv[^/]*(/|$)', '(^|/)env(/|$)', '(^|/)node_modules(/|$)', '(^|/)__pycache__(/|$)',
  '(^|/)\\\\.(pytest|mypy|ruff)_cache(/|$)', '(^|/)\\\\.(tox|nox|eggs|cache|ipynb_checkpoints)(/|$)',
  '(^|/)(build|dist|dist-arch|site-packages|lightning_logs)(/|$)', '\\\\.egg-info(/|$)',
];

function ignoredSources() {
  const c = cfg.ignoredSources || {};
  const exts = new Set((c.extensions || ['py', 'pyi', 'js', 'mjs', 'ts', 'sql']).map((e) => e.toLowerCase()));
  const allow = (c.allow || DEFAULT_IGNORE_ALLOW).map((p) => new RegExp(p));
  const allowed = (p) => allow.some((re) => re.test(p));
  const isSource = (p) => exts.has(path.extname(p).slice(1).toLowerCase());
  const list = (...a) => {
    const r = run(['git', 'ls-files', '--others', '--ignored', '--exclude-standard', '-z', ...a]);
    return r.code === 0 ? r.out.split('\\0').filter(Boolean) : null;
  };
  const top = list('--directory');
  if (!top) return { ok: true, lines: ['not a git repository'] };
  const hits = [];
  for (const entry of top) {
    if (allowed(entry)) continue;
    if (entry.endsWith('/')) {
      for (const f of list('--', entry) || []) if (isSource(f) && !allowed(f)) hits.push(f);
    } else if (isSource(entry)) {
      hits.push(entry);
    }
  }
  if (!hits.length) return { ok: true, lines: ['No source files hidden by .gitignore.'] };
  return {
    ok: false,
    lines: [
      \`\${hits.length} source file(s) are ignored by .gitignore and will never be committed:\`,
      ...hits.slice(0, 20).map((f) => \`  - \${f}\`),
      ...(hits.length > 20 ? [\`  ... and \${hits.length - 20} more\`] : []),
      'Fix: ignore data by extension (data/**/*.csv) instead of a whole directory, or add the',
      'path to ignoredSources.allow in tools/quality-gate.config.json if it is meant to stay local.',
    ],
  };
}

// ------------------------------------------------------------------------------
// Context budget: CLAUDE.md, the files it imports with @path, and .claude/rules
// files without a \`paths:\` scope load into every Claude Code session.
// ------------------------------------------------------------------------------
function contextBudget() {
  const maxKB = Number(cfg.contextBudget?.maxKB) || 30;
  const sizes = new Map();
  const visit = (file, depth) => {
    const p = path.relative(ROOT, path.resolve(file)) || file;
    if (depth > 4 || sizes.has(p) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return;
    const txt = fs.readFileSync(p, 'utf8');
    sizes.set(p, Buffer.byteLength(txt, 'utf8'));
    let fenced = false;
    for (const line of txt.split(/\\r?\\n/)) {
      if (/^\\s*(\`\`\`|~~~)/.test(line)) { fenced = !fenced; continue; }
      if (fenced) continue;
      for (const m of line.replace(/\`[^\`]*\`/g, '').matchAll(/(?:^|\\s)@(\\S+)/g)) {
        visit(m[1].startsWith('~/') ? path.join(os.homedir(), m[1].slice(2)) : path.join(path.dirname(p), m[1]), depth + 1);
      }
    }
  };
  for (const f of ['CLAUDE.md', path.join('.claude', 'CLAUDE.md')]) visit(f, 0);
  const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.md') ? [path.join(d, e.name)] : []);
  for (const f of walk(path.join('.claude', 'rules'))) {
    const head = fs.readFileSync(f, 'utf8').match(/^---\\r?\\n([\\s\\S]*?)\\r?\\n---/);
    if (!head || !/^paths\\s*:/m.test(head[1])) visit(f, 0);
  }
  const kb = (n) => (n / 1024).toFixed(1);
  const total = [...sizes.values()].reduce((a, b) => a + b, 0);
  const list = [...sizes].sort((a, b) => b[1] - a[1]).map(([f, n]) => \`  - \${f}: \${kb(n)} KB\`);
  const summary = \`\${kb(total)} KB of \${maxKB} KB loaded every session (\${sizes.size} file(s))\`;
  if (total <= maxKB * 1024) return { ok: true, lines: [...list, summary] };
  return {
    ok: false,
    lines: [
      \`Always-loaded context is \${kb(total)} KB, over the \${maxKB} KB budget (contextBudget.maxKB):\`,
      ...list,
      'Fix: move detail from CLAUDE.md into docs/, or scope a standard or rule to the paths it',
      'applies to (standards.paths in this config, or paths: frontmatter in .claude/rules).',
    ],
  };
}

// ------------------------------------------------------------------------------
// Implementation record: source changes committed on this branch should come with
// a change under docs/implementation (written by the implementation-record skill).
// Looks at commits only (base..HEAD), so an uncommitted record does not count.
// ------------------------------------------------------------------------------
function implRecord() {
  const c = cfg.implRecord || {};
  const dir = String(c.dir || 'docs/implementation').replace(/\\\\/g, '/').replace(/\\/+$/, '');
  if (cfg.workflow?.mode === 'minimal') return { skip: 'minimal mode writes no records' };
  if (!fs.existsSync(dir)) return { skip: \`\${dir} not found\` };
  const b = base();
  const head = git('rev-parse', '--verify', '--quiet', 'HEAD');
  if (!b || !head) return { skip: 'no base branch found (main or master)' };
  const split = (s) => (s ? s.split(/\\r?\\n/).filter(Boolean) : []);
  const files = split(git('diff', '--name-only', \`\${b}..\${head}\`));
  const patterns = (c.sourcePatterns || ['^(src|packages|services|apps)/.*\\\\.(py|pyi|ts|js|mjs|sql)$']).map((p) => new RegExp(p));
  const sources = files.filter((f) => patterns.some((p) => p.test(f)));
  if (!sources.length) return { ok: true, lines: ['No source changes committed on this branch.'] };
  if (files.some((f) => f.startsWith(\`\${dir}/\`))) return { ok: true, lines: ['Source changes come with an implementation record change.'] };
  const ack = c.ackToken || '[docs-ok]';
  const msgs = git('log', '--format=%B', \`\${b}..\${head}\`) || '';
  if (msgs.includes(ack)) return { ok: true, lines: [\`Acknowledged with \${ack} in a commit message.\`] };
  return {
    ok: false,
    lines: [
      \`\${sources.length} source file(s) changed on this branch with no change under \${dir}/:\`,
      ...sources.slice(0, 20).map((f) => \`  - \${f}\`),
      ...(sources.length > 20 ? [\`  ... and \${sources.length - 20} more\`] : []),
      \`Fix: run the implementation-record skill and commit the record, or add \${ack} to a commit\`,
      'message for a small fix that needs none.',
    ],
  };
}

// ------------------------------------------------------------------------------
// Changed-line coverage: lines changed since the base branch that no test runs.
// Reuses .coverage.xml when the tests check wrote it in this run; otherwise runs
// changedCoverage.testCmd, then diff-cover against the base commit.
// ------------------------------------------------------------------------------
function changedCoverage() {
  const c = cfg.changedCoverage || {};
  const b = base();
  if (!b) return { skip: 'no base branch found (main or master)' };
  const split = (s) => (s ? s.split(/\\r?\\n/).filter(Boolean) : []);
  const changed = [...split(git('diff', '--name-only', b)), ...split(git('ls-files', '--others', '--exclude-standard'))]
    .filter((f) => /\\.py$/.test(f));
  if (!changed.length) return { ok: true, lines: ['No Python changes since the base branch.'] };
  const xml = '.coverage.xml';
  const fresh = fs.existsSync(xml) && fs.statSync(xml).mtimeMs >= started;
  if (!fresh) {
    const cmd = c.testCmd || 'uv run --with pytest=={pytest} --with pytest-cov=={pytest-cov} pytest -q --cov --cov-report=xml:.coverage.xml';
    const t = run(fill(cmd));
    if (t.missing) return CI ? { ok: false, lines: ['uv is not installed (https://docs.astral.sh/uv/)'] } : { skip: 'uv not installed' };
    if (!fs.existsSync(xml)) return { ok: false, lines: ['The tests wrote no .coverage.xml:', ...stripAnsi(t.out).split(/\\r?\\n/).slice(-15)] };
  }
  const tool = versions['diff-cover'] ? \`diff-cover@\${versions['diff-cover']}\` : 'diff-cover';
  const r = run(['uvx', tool, xml, \`--compare-branch=\${b}\`, \`--fail-under=\${Number(c.failUnder ?? 80)}\`]);
  if (r.missing) return CI ? { ok: false, lines: ['uv is not installed (https://docs.astral.sh/uv/)'] } : { skip: 'uv not installed' };
  const lines = stripAnsi(r.out).split(/\\r?\\n/).filter((l) => l.trim() && !/^-+$/.test(l.trim()));
  const total = lines.find((l) => /^Coverage:/.test(l)) || '';
  if (r.code === 0) return { ok: true, lines: [total ? \`Changed lines covered: \${total.replace(/^Coverage:\\s*/, '')}\` : 'Changed lines are covered.'] };
  return { ok: false, lines: [...lines, 'Fix: add tests that run these lines, or lower changedCoverage.failUnder.'] };
}

// ------------------------------------------------------------------------------
// Push stamp: records the tree that passed the full gate. The git-safety hook
// only allows \`git push\` when HEAD's tree matches this stamp.
// ------------------------------------------------------------------------------
function worktreeTree() {
  if (!git('rev-parse', '--verify', '--quiet', 'HEAD')) return null;
  const tmpIndex = path.join(os.tmpdir(), \`hybrid-gate-index-\${process.pid}-\${Date.now()}\`);
  const env = { GIT_INDEX_FILE: tmpIndex };
  try {
    if (run(['git', 'read-tree', 'HEAD'], { env }).code !== 0) return null;
    if (run(['git', 'add', '-A'], { env }).code !== 0) return null;
    const r = run(['git', 'write-tree'], { env });
    return r.code === 0 ? r.out.trim() : null;
  } finally {
    fs.rmSync(tmpIndex, { force: true });
  }
}

function writeStamp() {
  const gitDir = git('rev-parse', '--git-dir');
  const tree = worktreeTree();
  if (!gitDir || !tree) return false;
  fs.writeFileSync(path.join(gitDir, 'hybrid-gate-pass'), \`\${tree}\\n\${new Date().toISOString()}\\n\`, 'utf8');
  return true;
}

// ------------------------------------------------------------------------------
// Special modes
// ------------------------------------------------------------------------------
if (has('--fix')) {
  const file = val('--fix');
  if (!file || !/\\.pyi?$/.test(file) || !fs.existsSync(file)) process.exit(0);
  const ruff = versions.ruff ? \`ruff@\${versions.ruff}\` : 'ruff';
  const chk = run(['uvx', ruff, 'check', '--fix', '--quiet', file]);
  if (chk.missing) process.exit(0); // uv not installed: stay silent, CI still checks
  run(['uvx', ruff, 'format', '--quiet', file]);
  if (chk.code !== 0) {
    process.stderr.write(\`ruff found issues it could not auto-fix in \${file}:\\n\${chk.out.split(/\\r?\\n/).slice(0, 30).join('\\n')}\\n\`);
    process.exit(2);
  }
  process.exit(0);
}

if (has('--arch-build')) {
  const out = val('--arch-build') || 'dist-arch';
  const dir = cfg.architectureDir || 'docs/architecture';
  if (!fs.existsSync(dir)) { console.log(\`No \${dir}; nothing to build.\`); process.exit(0); }
  const r = run(['npx', '-y', \`likec4@\${versions.likec4 || 'latest'}\`, 'build', dir, '-o', out]);
  process.stdout.write(r.out.split(/\\r?\\n/).filter((l) => !/npm warn/.test(l)).slice(-15).join('\\n') + '\\n');
  process.exit(r.code);
}

if (has('--docs-build')) {
  // Builds the documentation site into site_dir from zensical.toml. Not strict, so the site
  // is produced even with a broken link; the docs-build check reports those.
  if (!fs.existsSync('zensical.toml')) { console.log('No zensical.toml; nothing to build.'); process.exit(0); }
  const tool = versions.zensical ? \`zensical@\${versions.zensical}\` : 'zensical';
  const r = run(['uvx', tool, 'build', '--clean']);
  if (r.missing) { console.error(red('uv is not installed (https://docs.astral.sh/uv/); cannot build the documentation site.')); process.exit(1); }
  process.stdout.write(stripAnsi(r.out).split(/\\r?\\n/).slice(-15).join('\\n') + '\\n');
  process.exit(r.code);
}

if (has('--drift')) {
  const d = drift();
  console.log(d.lines.join('\\n'));
  process.exit(d.ok ? 0 : 3);
}

// ------------------------------------------------------------------------------
// Main gate
// ------------------------------------------------------------------------------
const hasPython = Boolean(git('ls-files', '*.py', '*.pyi')) ||
  Boolean(git('ls-files', '--others', '--exclude-standard', '*.py'));

const results = [];
const started = Date.now();
console.log(dim(\`Quality gate\${QUICK ? ' (quick)' : ''}\${CI ? ' [CI]' : ''} — \${ROOT}\`));

for (const [name, check] of Object.entries(cfg.checks || {})) {
  if (ONLY && !ONLY.includes(name)) continue;
  if (!ONLY && QUICK && !(cfg.quick || []).includes(name)) continue;
  if (!ONLY && !QUICK && check.quickOnly) continue; // e.g. tests-changed: the full gate runs every test
  const level = check.level || 'error';
  if (level === 'off') continue;

  const t0 = Date.now();
  const push = (status, note = '', output = '') => {
    results.push({ name, level, status, note, output, ms: Date.now() - t0 });
    const tag = { pass: green('PASS'), warn: yellow('WARN'), fail: red('FAIL'), skip: dim('SKIP') }[status];
    console.log(\`  [\${tag}] \${name}\${note ? dim(\` — \${note}\`) : ''}\`);
  };

  if (check.when === 'python' && !hasPython) { push('skip', 'no Python files'); continue; }
  if (check.requires && !fs.existsSync(check.requires)) { push('skip', \`\${check.requires} not found\`); continue; }

  if (check.builtin) {
    const fn = { drift, 'ignored-sources': ignoredSources, 'context-budget': contextBudget, 'impl-record': implRecord, 'changed-coverage': changedCoverage }[check.builtin];
    if (!fn) { push('fail', \`unknown builtin "\${check.builtin}"\`); continue; }
    const d = fn();
    if (d.skip) push('skip', d.skip);
    else if (d.ok) push('pass', d.lines[d.lines.length - 1]);
    else push(level === 'error' ? 'fail' : 'warn', check.builtin, d.lines.join('\\n'));
    continue;
  }

  const r = run(fill(check.cmd));
  if (r.missing) {
    const hint = check.install ? \`not installed (\${check.install})\` : 'tool not installed';
    if (CI) push('fail', hint, r.out); else push('skip', hint);
    continue;
  }
  const soft = check.softExitCodes?.[String(r.code)];
  if (r.code === 0) push('pass');
  else if (soft) push('warn', soft);
  else push(level === 'error' ? 'fail' : 'warn', \`exit \${r.code}\`, r.out);
}

// Show output of failing / warning checks.
for (const r of results.filter((x) => (x.status === 'fail' || x.status === 'warn') && x.output)) {
  const lines = (color ? r.output : stripAnsi(r.output)).split(/\\r?\\n/).filter((l) => !/^npm warn/i.test(l));
  const shown = CI ? lines : lines.slice(-40);
  console.log(\`\\n\${r.status === 'fail' ? red(\`── \${r.name}\`) : yellow(\`── \${r.name}\`)}\`);
  console.log(shown.join('\\n'));
  if (GH) {
    const msg = (r.name === 'drift' ? lines.slice(1, 6).join(' | ') : \`\${r.name} \${r.note}\`).replace(/\\r?\\n/g, ' ');
    console.log(\`::\${r.status === 'fail' ? 'error' : 'warning'} title=quality-gate \${r.name}::\${msg}\`);
  }
}

const errors = results.filter((r) => r.status === 'fail').length;
const warns = results.filter((r) => r.status === 'warn').length;
const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(\`\\n\${errors ? red('✗ Gate failed') : green('✓ Gate passed')} — \${errors} error(s), \${warns} warning(s), \${secs}s\`);

const fullRun = !QUICK && !ONLY && !CI;
if (fullRun && !errors) {
  if (writeStamp()) console.log(dim('Push stamp recorded for the current tree.'));
}

if (errors) process.exit(1);
const warnExit = Number(val('--warn-exit-code'));
if (warns && warnExit) process.exit(warnExit);
process.exit(0);
`;
}

function TPL_PLAN_WAVES() {
  return `#!/usr/bin/env node
// ==============================================================================
// tools/plan-waves.mjs: which tasks of a plan can run at the same time.
// Managed by hybrid_workflow.mjs: re-running the installer overwrites this file.
//
// Reads a Superpowers-style plan (### Task N headings, a **Files:** list per task, and
// optional "Depends on:", "Consumes:" and "User stops:" lines) and works out the order the
// tasks must keep. A later task waits for an earlier one when:
//   - its "Depends on:" line or a "Consumes:" line names that task;
//   - both create, modify, delete or test the same file;
//   - it names a file, or a name from a "Produces:" line, that the earlier task creates or changes;
//   - it has no "Depends on:" line and its text names the earlier task (not in a sentence that
//     says it does not depend on it);
//   - the earlier task sets up the project (creates pyproject.toml, package.json and the like);
//   - either task has no file list and no "Depends on:" line, so plan order is kept;
//   - the earlier task is listed under "User stops:".
// It groups the tasks into waves: every task in a wave can start once the earlier waves are
// merged. When the plan has its own Wave table, it checks that table against the order.
//
//   node tools/plan-waves.mjs <plan.md>          waves, the table check and hints
//   node tools/plan-waves.mjs <plan.md> --json   the same as JSON
// Exit code: 0 when the plan's own table (if any) keeps every hard dependency, 1 when it
// breaks one or leaves a task out, 2 on a usage or read error.
// ==============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WRITE_KINDS = new Set(['create', 'modify', 'delete', 'test', 'rename', 'move']);
const PATH_RE = /^[\\w.\\-/@+]+$/;
const EXT_RE = /\\.[A-Za-z0-9]{1,8}$/;

function stripParens(s) {
  let out = '';
  let depth = 0;
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out;
}

function cleanPath(tok) {
  let t = tok.trim().replace(/^\\.\\//, '');
  t = t.replace(/:[\\d,\\- ]+$/, ''); // line numbers: file.py:12-27, file.py:104,113
  t = t.replace(/[.,;]+$/, '');
  if (!t || !PATH_RE.test(t)) return null;
  if (!t.includes('/') && !EXT_RE.test(t)) return null;
  if (/^\\d/.test(t) && !t.includes('/')) return null; // 1.5, 0.12.0
  return t;
}

// Paths named in one "- Modify: ..." bullet. Text in brackets is a note, not a path, and the
// list ends at its first sentence break. A bare file name sits in the folder of the path
// before it in the same bullet: \`src/afp/models/base.py\`, \`registry.py\`.
function bulletPaths(text, ctx = { dir: '' }) {
  const body = stripParens(text).split(/\\.\\s+(?=[A-Z])/)[0];
  const out = [];
  let dir = ctx.dir;
  for (const m of body.matchAll(/\`([^\`]+)\`/g)) {
    const p = cleanPath(m[1]);
    if (!p) continue;
    if (p.includes('/')) {
      out.push(p);
      dir = p.endsWith('/') ? p : path.posix.dirname(p) + '/';
    } else {
      out.push(dir && dir !== './' ? dir + p : p);
    }
  }
  ctx.dir = dir;
  return out;
}

// Task numbers in a "Depends on" text. Only its first sentence counts. A plain list ("1, 2",
// "Tasks 3, 4 and 5") gives every number; in prose only numbers after "Task" or "Tasks" count,
// so a date or a count in the same sentence is not read as a task.
export function taskNumbers(text) {
  const t = stripParens(text).split(/\\.(?:\\s|$)/)[0].replace(/\\*\\*/g, '');
  if (/^\\s*(nothing|none|no task|—|-)\\b/i.test(t)) return [];
  const list = new RegExp('^\\\\s*(?:tasks?\\\\s+)?' + ID_LIST + '\\\\s*$', 'i');
  if (list.test(t)) return expandIds(t);
  const ids = [];
  for (const m of t.matchAll(new RegExp('\\\\bTasks?\\\\s+(' + ID_LIST + ')', 'gi'))) ids.push(...expandIds(m[1]));
  return ids;
}

const NOT_DEP = /\\b(?:not|no longer|never)\\s+(?:depend|need|wait|use)|independent|in parallel|run together/i;

// "2, 4 and 6", "2–7" or "2-7" (a range), "12b".
const ID_LIST = '\\\\d+[a-z]?(?:\\\\s*(?:,|and|,\\\\s*and|–|—|-|to)\\\\s*\\\\d+[a-z]?)*';
function expandIds(s) {
  const out = [];
  for (const part of s.replace(/\\btasks?\\b/gi, '').split(/,|\\band\\b/i)) {
    const r = part.match(/^\\s*(\\d+)\\s*(?:–|—|-|to)\\s*(\\d+)\\s*$/i);
    if (r && +r[2] >= +r[1] && +r[2] - +r[1] < 100) {
      for (let i = +r[1]; i <= +r[2]; i++) out.push(String(i));
    } else {
      for (const m of part.matchAll(/\\b(\\d+[a-z]?)\\b/gi)) out.push(m[1].toLowerCase());
    }
  }
  return out;
}

// Tasks named in a "Consumes:" text: "\`CountryPack\` (Task 2)", "\`replay_model\` (11)",
// "Tasks 2–7". Unlike "Depends on", a number in brackets counts here, since that is how these
// lines name the task a name comes from.
function consumedIds(text) {
  const ids = [];
  for (const m of text.matchAll(new RegExp('\\\\(\\\\s*(?:Tasks?\\\\s+)?(' + ID_LIST + ')\\\\s*\\\\)', 'gi'))) ids.push(...expandIds(m[1]));
  const lead = stripParens(text).match(new RegExp('^\\\\s*(?:[-*]\\\\s+)?Tasks?\\\\s+(' + ID_LIST + ')', 'i'));
  if (lead) ids.push(...expandIds(lead[1]));
  return ids;
}

export function parsePlan(md) {
  const lines = md.split(/\\r?\\n/);
  const tasks = [];
  const header = [];
  let cur = null;
  let level = 0;
  let inFence = false;
  for (const line of lines) {
    if (/^\\s*(\`\`\`|~~~)/.test(line)) inFence = !inFence;
    const h = !inFence && line.match(/^(#{2,4})\\s+Task\\s+(\\d+[a-z]?)\\b(.*)$/i);
    if (h) {
      cur = { id: h[2].toLowerCase(), title: h[3].replace(/^[\\s:.–—-]+/, '').trim(), lines: [] };
      level = h[1].length;
      tasks.push(cur);
      continue;
    }
    const other = !inFence && line.match(/^(#{1,6})\\s/);
    if (cur && other && other[1].length <= level) cur = null;
    if (cur) cur.lines.push(line);
    else if (!tasks.length) header.push(line);
  }
  if (!tasks.length) throw new Error('no "### Task N" headings found');

  for (const t of tasks) {
    t.order = tasks.indexOf(t);
    t.writes = new Map(); // path -> kind
    t.creates = new Set();
    t.declared = null;
    t.consumes = [];
    t.symbols = new Set();
    let inFiles = false;
    const ctx = { dir: '' };
    let block = null; // { kind: 'consumes'|'produces', indent }
    for (const line of t.lines) {
      const lead = line.match(/^(\\s*)/)[1].length;
      if (block && line.trim() && lead > block.indent) {
        if (block.kind === 'consumes') t.consumes.push(...consumedIds(line));
        else addProduced(t.symbols, line);
        continue;
      }
      block = null;
      const io = line.match(/^(\\s*)[-*]\\s+\\**(Consumes|Produces)\\**:\\**\\s*(.*)$/i);
      if (io) {
        block = { kind: io[2].toLowerCase(), indent: io[1].length };
        if (block.kind === 'consumes') t.consumes.push(...consumedIds(io[3]));
        else addSymbols(t.symbols, io[3], true);
        continue;
      }
      if (/^\\*\\*Files:?\\*\\*:?/i.test(line.trim())) { inFiles = true; continue; }
      if (inFiles) {
        const b = line.match(/^\\s*[-*]\\s+(\\w+)(?:\\s*\\([^)]*\\))?\\s*:\\s*(.*)$/);
        if (b) {
          const kind = b[1].toLowerCase();
          if (WRITE_KINDS.has(kind) && kind !== 'test') {
            // Brackets that list names (\`Forecaster\`, \`register\`) say what the task changes; a
            // bracket of prose only describes the file.
            for (const g of b[2].matchAll(/\\(([^()]*)\\)/g)) {
              const words = g[1].replace(/\`[^\`]*\`/g, ' ').split(/[\\s,;:]+/).filter(Boolean);
              if (words.length <= 4) addSymbols(t.symbols, g[1]);
            }
          }
          if (WRITE_KINDS.has(kind)) {
            for (const p of bulletPaths(b[2], ctx)) {
              if (p.endsWith('/')) continue;
              if (!t.writes.has(p) || kind === 'create') t.writes.set(p, kind);
              if (kind === 'create') t.creates.add(p);
            }
          }
          continue;
        }
        if (line.trim() === '' || /^\\s{2,}\\S/.test(line)) continue;
        inFiles = false;
      }
      const prod = line.match(/\\*\\*(?:Produces|Interfaces):?\\*\\*:?(.*)$/i);
      if (prod) addSymbols(t.symbols, prod[1], true);
      const d = line.match(/^\\s*(?:\\*\\*)?Depends on(?:\\*\\*)?\\s*:?(?:\\*\\*)?\\s*(.*)$/i);
      if (d && t.declared === null) {
        const seg = d[1].split(/\\*\\*[A-Z][^*]*:\\*\\*/)[0];
        t.declared = taskNumbers(seg);
      }
    }
    t.text = t.lines.join('\\n');
  }

  const head = header.join('\\n');
  const stopLine = head.match(/\\*\\*User stops?:?\\*\\*:?\\s*(.*)/i);
  const userStops = stopLine
    ? [...stopLine[1].split(/\\.\\s/)[0].matchAll(/Task\\s+(\\d+[a-z]?)/gi)].map((m) => m[1].toLowerCase())
    : [];
  return { tasks, userStops, table: parseWaveTable(lines) };
}

// The plan's own "| Wave | Tasks | ..." table, if it has one.
function parseWaveTable(lines) {
  for (let i = 0; i < lines.length; i++) {
    const cells = splitRow(lines[i]);
    if (!cells) continue;
    const wi = cells.findIndex((c) => /^wave$/i.test(c));
    const ti = cells.findIndex((c) => /^tasks?$/i.test(c));
    if (wi < 0 || ti < 0) continue;
    const waves = [];
    for (let j = i + 2; j < lines.length; j++) {
      const row = splitRow(lines[j]);
      if (!row) break;
      const cell = row[ti] || '';
      const plain = stripParens(cell);
      waves.push({
        wave: row[wi],
        ids: [...plain.matchAll(/\\b(\\d+[a-z]?)\\b/g)].map((m) => m[1].toLowerCase()),
        inOrder: /\\bthen\\b|in order|sequential/i.test(cell),
      });
    }
    return waves.length ? waves : null;
  }
  return null;
}

// Names a task adds or changes: backticked identifiers such as \`register\`, \`IssueManifestV2\`,
// \`set_cadence(...)\`. Short or common words are skipped, so a mention elsewhere means real use.
const COMMON = new Set(['None', 'True', 'False', 'self', 'path', 'data', 'name', 'main', 'test', 'tests', 'config', 'docs']);
// With onlyDefinitions, a name counts only where the text defines it (\`name(args) -> T\`,
// \`class Name\`, \`NAME = ...\`), not where it only mentions a name another task makes.
function addSymbols(set, text, onlyDefinitions = false) {
  for (const m of text.matchAll(/\`([^\`]+)\`/g)) {
    const s = m[1].trim();
    if (/[/]/.test(s)) continue;
    let name;
    if (onlyDefinitions) {
      // A signature (\`f(x: int) -> T\`), a class, a constant or a typed attribute; a bare call
      // such as \`shift_issue(t, -1)\` is a use, not a definition.
      const d = s.match(/^(?:@[\\w.]+(?:\\([^)]*\\))?\\s+)?(?:class\\s+)?(?:[A-Za-z_]\\w*\\.)*([A-Za-z_]\\w*)\\s*(?:\\(|=|:|\\[)/);
      if (!d || !(/->|\\bclass\\s|^[\\w.]+\\s*=[^=]|^[\\w.]+\\s*:\\s*\\S/.test(s))) continue;
      name = d[1];
    } else {
      const d = s.match(/^(?:[A-Za-z_]\\w*\\.)*([A-Za-z_]\\w*)$/);
      if (!d) continue;
      name = d[1];
    }
    // A plain lower-case word (\`load\`, \`cycle\`) is too common to show use; keep names with an
    // underscore or a capital, such as \`refit_at_issue\` or \`IssueManifestV2\`.
    if (name.length < 5 || COMMON.has(name) || !/_|[A-Z]/.test(name.slice(1)) && !/^[A-Z]/.test(name)) continue;
    set.add(name);
  }
}

// One line under "Produces:": its first backticked name is the thing produced
// ("\`ColumnSpec\` (frozen dataclass): ..."); later ones count only as definitions.
function addProduced(set, line) {
  const first = line.match(/^\\s*[-*]\\s+(?:\\*\\*[^*]*\\*\\*:?\\s*)?\`([^\`]+)\`/);
  if (first) addSymbols(set, '\`' + first[1].split(/[\\s(:]/)[0].replace(/^.*::/, '') + '\`');
  addSymbols(set, line, true);
}

function splitRow(line) {
  if (!/^\\s*\\|.*\\|\\s*$/.test(line)) return null;
  return line.trim().slice(1, -1).split('|').map((c) => c.trim());
}

export function analyse(plan) {
  const { tasks, userStops } = plan;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const edges = new Map(); // \`\${a}>\${b}\` -> { from, to, reasons: [] }
  const problems = [];
  const add = (from, to, reason) => {
    const key = \`\${from.id}>\${to.id}\`;
    if (!edges.has(key)) edges.set(key, { from: from.id, to: to.id, reasons: [] });
    edges.get(key).reasons.push(reason);
  };

  for (const t of tasks) {
    for (const id of t.declared || []) {
      const d = byId.get(id);
      if (!d) problems.push({ level: 'warn', msg: \`Task \${t.id} depends on Task \${id}, which the plan does not have\` });
      else if (d === t) continue;
      else if (d.order > t.order) problems.push({ level: 'error', msg: \`Task \${t.id} depends on Task \${id}, which comes later in the plan\` });
      else add(d, t, 'declared');
    }
  }
  for (const t of tasks) {
    for (const id of new Set(t.consumes)) {
      const d = byId.get(id);
      if (d && d.order < t.order) add(d, t, 'consumes');
    }
    // An earlier task named in the text of a task with no "Depends on" line.
    if (t.declared === null) {
      // A sentence that says the tasks are independent ("does not depend on Task 2") is skipped.
      const prose = t.text.split(/(?<=[.;])\\s+/).filter((s) => !NOT_DEP.test(s)).join(' ');
      for (const m of prose.matchAll(new RegExp('\\\\bTasks?\\\\s+(' + ID_LIST + ')', 'gi'))) {
        for (const id of expandIds(m[1])) {
          const d = byId.get(id);
          if (d && d.order < t.order) add(d, t, \`names Task \${d.id}\`);
        }
      }
    }
  }
  // A task that creates the project's manifest sets the project up: every later task waits.
  const MANIFEST = /^(pyproject\\.toml|package\\.json|Cargo\\.toml|go\\.mod|setup\\.py|setup\\.cfg)$/;
  for (const s of tasks) {
    if (![...s.creates].some((p) => MANIFEST.test(p))) continue;
    for (const t of tasks) if (t.order > s.order) add(s, t, \`Task \${s.id} sets up the project\`);
  }
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const a = tasks[i];
      const b = tasks[j];
      for (const p of a.writes.keys()) if (b.writes.has(p)) add(a, b, \`both edit \${p}\`);
      for (const [p, kind] of a.writes) {
        if (b.writes.has(p) || kind === 'test') continue;
        const mod = p.replace(/^src\\//, '').replace(/\\.py$/, '').replace(/\\/__init__$/, '').replace(/\\//g, '.');
        if (b.text.includes(p) || (p.endsWith('.py') && mod.includes('.') && b.text.includes(mod))) {
          add(a, b, \`uses \${p}, which Task \${a.id} \${kind === 'create' ? 'creates' : 'changes'}\`);
        }
      }
      const used = [...a.symbols].filter((s) => new RegExp('\`[^\`]*\\\\b' + s + '\\\\b[^\`]*\`').test(b.text));
      if (used.length) add(a, b, \`uses \${used.slice(0, 3).map((s) => '\`' + s + '\`').join(', ')} from Task \${a.id}\`);
    }
  }
  for (const id of userStops) {
    const s = byId.get(id);
    if (!s) continue;
    for (const t of tasks) if (t.order > s.order) add(s, t, 'user stop');
  }

  // A task with neither a file list nor a "Depends on" line could touch anything: keep it in
  // plan order with the tasks either side of it rather than guess that it is independent.
  tasks.forEach((t, i) => {
    if (t.writes.size || t.declared !== null || t.consumes.length) return;
    if (i > 0) add(tasks[i - 1], t, 'no file list or "Depends on" line, so kept in plan order');
    if (i + 1 < tasks.length) add(t, tasks[i + 1], \`Task \${t.id} has no file list or "Depends on" line, so kept in plan order\`);
  });


  // Earliest wave of each task: one after the latest wave it waits on.
  const wave = new Map();
  for (const t of tasks) {
    let w = 1;
    for (const e of edges.values()) if (e.to === t.id) w = Math.max(w, wave.get(e.from) + 1);
    wave.set(t.id, w);
  }
  const waves = [];
  for (const t of tasks) (waves[wave.get(t.id) - 1] ||= []).push(t.id);

  // A later task that names an earlier one in prose but waits on nothing from it, and tasks
  // with no file list (only their declared dependencies order them).
  const mentions = [];
  for (const t of tasks) {
    if (t.declared === null) continue;
    const seen = new Set();
    for (const m of t.text.matchAll(/\\bTask\\s+(\\d+[a-z]?)\\b/gi)) {
      const d = byId.get(m[1].toLowerCase());
      if (d && d.order < t.order && !seen.has(d.id) && !waitsOn(edges, t.id, d.id)) seen.add(d.id);
    }
    if (seen.size) mentions.push(\`\${t.id} (\${[...seen].join(', ')})\`);
  }
  if (mentions.length) problems.push({ level: 'hint', msg: \`These tasks name an earlier task that their "Depends on" line leaves out; check them: \${mentions.join('; ')}\` });
  if (!tasks.some((t) => t.declared !== null || t.consumes.length)) {
    problems.push({ level: 'warn', msg: 'No task has a "Depends on" line, so these waves rest on file lists and names alone. A task can still need another one\\'s behaviour without naming its file: add "Depends on:" lines before running waves in parallel.' });
  }
  const noFiles = tasks.filter((t) => !t.writes.size).map((t) => t.id);
  if (noFiles.length) problems.push({ level: 'hint', msg: \`No file list, so only declared dependencies order them: Tasks \${noFiles.join(', ')}\` });

  const check = plan.table ? checkTable(plan.table, tasks, edges) : null;
  return { waves, wave, edges: [...edges.values()], problems, check };
}

// Whether task \`to\` waits on \`from\`, directly or through other tasks.
function waitsOn(edges, to, from) {
  const back = new Map();
  for (const e of edges.values()) (back.get(e.to) || back.set(e.to, []).get(e.to)).push(e.from);
  const stack = [to];
  const seen = new Set();
  while (stack.length) {
    const x = stack.pop();
    for (const p of back.get(x) || []) {
      if (p === from) return true;
      if (!seen.has(p)) { seen.add(p); stack.push(p); }
    }
  }
  return false;
}

function checkTable(table, tasks, edges) {
  const where = new Map(); // id -> { idx, pos, inOrder }
  const found = [];
  table.forEach((w, idx) => {
    w.ids.forEach((id, pos) => {
      if (where.has(id)) found.push({ level: 'error', msg: \`Task \${id} is in two waves (\${table[where.get(id).idx].wave} and \${w.wave})\` });
      else where.set(id, { idx, pos, inOrder: w.inOrder });
    });
  });
  for (const t of tasks) {
    if (!where.has(t.id)) found.push({ level: 'error', msg: \`Task \${t.id} is in no wave of the plan's table\` });
  }
  for (const e of edges.values()) {
    const a = where.get(e.from);
    const b = where.get(e.to);
    if (!a || !b) continue;
    if (a.idx < b.idx) continue;
    if (a.idx === b.idx && a.inOrder && a.pos < b.pos) continue;
    // Two tasks that only share a file may merge in either order, as long as they are in
    // different waves; a user stop is kept by the table's own order.
    const sharedOnly = e.reasons.every((r) => r.startsWith('both edit'));
    if (a.idx !== b.idx && sharedOnly) continue;
    if (e.reasons.every((r) => r === 'user stop')) continue;
    const hard = e.reasons.some((r) => !/^both edit|^uses .*(changes|from Task)|plan order|^names Task|sets up the project/.test(r));
    const onlyShared = e.reasons.every((r) => r.startsWith('both edit'));
    const label = table[b.idx].wave;
    if (a.idx === b.idx && onlyShared) {
      found.push({ level: 'warn', msg: \`Wave \${label}: Tasks \${e.from} and \${e.to} run together but \${e.reasons.join('; ')} (merge \${e.from} first, or split the file)\` });
    } else if (!hard) {
      found.push({ level: 'warn', msg: \`Wave \${label}: Task \${e.to} may need Task \${e.from} (\${e.reasons.join('; ')}), which is in wave \${table[a.idx].wave}; check, and add "Depends on: \${e.from}" if it does\` });
    } else {
      found.push({ level: 'error', msg: \`Wave \${label}: Task \${e.to} must wait for Task \${e.from} (\${e.reasons.join('; ')}), which is in wave \${table[a.idx].wave}\` });
    }
  }
  return found;
}

function report(file, plan, res) {
  const out = [];
  const n = plan.tasks.length;
  const widest = Math.max(...res.waves.map((w) => w.length));
  out.push(\`\${path.basename(file)}: \${n} tasks in \${res.waves.length} waves (widest \${widest}).\`);
  res.waves.forEach((w, i) => out.push(\`  Wave \${i + 1}: \${w.join(', ')}\`));
  const waits = res.edges.filter((e) => res.wave.get(e.to) === res.wave.get(e.from) + 1);
  if (waits.length) {
    out.push('Why each task waits (the dependency that sets its wave):');
    const byTo = new Map();
    for (const e of waits) (byTo.get(e.to) || byTo.set(e.to, []).get(e.to)).push(e);
    for (const [to, es] of byTo) {
      out.push(\`  Task \${to}: \` + es.map((e) => \`after \${e.from} (\${e.reasons.join('; ')})\`).join('; '));
    }
  }
  if (res.check) {
    out.push(res.check.length ? "The plan's own wave table:" : "The plan's own wave table keeps every dependency.");
    for (const p of res.check) out.push(\`  \${p.level.toUpperCase()} \${p.msg}\`);
  }
  for (const p of res.problems) out.push(\`\${p.level.toUpperCase()} \${p.msg}\`);
  return out.join('\\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Usage: node tools/plan-waves.mjs <plan.md> [--json]');
    process.exit(2);
  }
  let plan;
  try {
    plan = parsePlan(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(\`plan-waves: \${file}: \${err.message}\`);
    process.exit(2);
  }
  const res = analyse(plan);
  if (args.includes('--json')) {
    console.log(JSON.stringify({
      tasks: plan.tasks.map((t) => ({ id: t.id, wave: res.wave.get(t.id), files: [...t.writes.keys()] })),
      waves: res.waves,
      edges: res.edges,
      tableCheck: res.check,
      problems: res.problems,
    }, null, 2));
  } else {
    console.log(report(file, plan, res));
  }
  const bad = [...(res.check || []), ...res.problems].some((p) => p.level === 'error');
  process.exit(bad ? 1 : 0);
}
`;
}

function TPL_LESSONS() {
  return `# Lessons

Read this before planning. Maintained by the \`compound-learnings\` skill. Keep it under about 60 lines.

Format: \`- [area] rule — why (seen: N, last: YYYY-MM-DD)\`
Areas: data, ml, forecasting, optimization, ocr, api, infra, testing, tooling, workflow.
When a lesson is seen twice, it is promoted to \`docs/standards/\`, an ADR, or an automated check, and removed from here.
Library or platform traps go to \`CLAUDE.md\` (\`## Library traps\`), not here.

## Active
`;
}

function TPL_ADR_TEMPLATE() {
  return `# NNNN. Title in active voice

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD

## Context
What problem or force requires a decision? Include constraints (data, latency, cost, regulation).

## Decision
What we chose, stated in one or two sentences.

## Alternatives considered
- Option A: why not.
- Option B: why not.

## Consequences
What becomes easier, what becomes harder, and what we must now maintain. Note any \`.c4\` changes.
`;
}

function TPL_ADR_0001() {
  return `# 0001. Adopt the hybrid AI-assisted development workflow

- Status: Accepted
- Date: {{DATE}}

## Context
AI coding agents produce code quickly but drift from requirements, invent APIs, repeat mistakes across sessions, and let architecture documentation go stale.

## Decision
Use the hybrid workflow: Superpowers for design, planning, TDD and review; Context7 for library documentation; LikeC4 for architecture as code with CI drift checks; one quality gate (\`tools/quality-gate.mjs\`) used locally, by hooks, and in CI; specialist reviewer agents; and a learning loop (\`docs/LESSONS.md\`, \`docs/standards/\`, ADRs in \`docs/adr/\`).

## Alternatives considered
- Plan mode only: no persistent specs, no enforcement.
- Heavier frameworks (BMAD-METHOD, Spec Kit): more process and tokens than needed for this team.

## Consequences
Features follow the tiered loop in \`docs/workflow/HOW_TO_RUN.md\`. Claude can push only feature branches whose committed state passed the gate. Third-party skills are vendored at a pinned commit and updated deliberately.
`;
}

function TPL_HOWTO() {
  return `# Hybrid Workflow Manual

One workflow for every repo (GitHub or GitLab), built from free, open-source parts, each doing one job:

| Job | Tool |
|---|---|
| Design → plan → TDD → execution → code review → branch finish | Superpowers (plugin) |
| Readable code after execution | code-simplifier (official plugin) |
| Current library documentation | Context7 (MCP) |
| Architecture as code, drift checks, CI diagrams | LikeC4 (CLI) |
| Issue slicing, session handoff | Matt Pocock skills \`to-tickets\`, \`handoff\` (vendored, pinned) |
| Specialist review | \`ml-correctness-reviewer\`, \`security-reviewer\` agents |
| Implementers, per-task reviewers and the plan check | \`task-implementer\`, \`task-reviewer\`, \`plan-checker\` agents (model, effort, turn limit and compaction window pinned) |
| Learning loop | \`compound-learnings\` skill, \`docs/LESSONS.md\`, \`docs/standards/\`, \`docs/adr/\` |
| What was actually built, slice by slice | \`implementation-record\` skill, \`docs/implementation/\` |
| Browsable documentation site | Zensical, built from \`docs/\` |
| Checks (lint, format, types, tests, changed-line coverage, audit, SAST, secrets, architecture, drift, records, docs build, CI workflows) | \`tools/quality-gate.mjs\` |
| Which plan tasks can run at the same time | \`tools/plan-waves.mjs\` |
| Git safety and push gating | \`.claude/hooks/git-safety.mjs\` |
| Large-file read guard | \`.claude/hooks/read-guard.mjs\` |
| Reset reminder, compaction instructions and restore | \`.claude/hooks/context-guard.mjs\` |

## 1. Setup

Requirements: Git, Node.js 18+ (22.22+ for LikeC4 locally), [uv](https://docs.astral.sh/uv/). Optional: [gitleaks](https://github.com/gitleaks/gitleaks) for local secret scanning (CI always runs it).

\`\`\`bash
node hybrid_workflow.mjs                 # set up / update this repo (Windows, macOS, Linux)
node hybrid_workflow.mjs --local         # the same per-repo run, named explicitly
node hybrid_workflow.mjs --vcs gitlab    # force CI provider: github | gitlab | both | none
node hybrid_workflow.mjs --global        # once per machine: shared skills and rules, no repo files
node hybrid_workflow.mjs --update-skills # re-vendor third-party skills at the latest upstream commit
node hybrid_workflow.mjs --domains forecasting,energy  # standards loaded every session in this project
node hybrid_workflow.mjs --minimal       # deterministic layer only (switch back with --full)
node hybrid_workflow.mjs --pilot         # add the pilot kit to compare full vs minimal
node hybrid_workflow.mjs --ui            # add the ui-ux-pro-max design skill (projects with a UI); --no-ui removes it
node hybrid_workflow.mjs --force         # also regenerate template files that already exist
\`\`\`

Once per machine, install the shared skills and rules into your home folder:

\`\`\`bash
node hybrid_workflow.mjs --global        # ~/.claude/skills and ~/.claude/rules
\`\`\`

The rules in \`~/.claude/rules/\` are the one place for rules shared by every project on that machine, and are never copied into repos: \`buildable_at_every_commit\`, \`fewer_coupled_transforms\`, \`surface_semantic_conflicts\`, \`context7\`, \`verify_before_reporting\`. Rules for one project stay in that repo's \`.claude/rules/\`. A rule you have edited locally is kept; \`--global --force\` replaces it with the installer's copy.

Then, once per machine, inside Claude Code:

\`\`\`text
/plugin install superpowers@claude-plugins-official
/plugin install code-simplifier@claude-plugins-official
\`\`\`

Once per repo: run \`/setup-matt-pocock-skills\` to choose the issue tracker (GitHub, GitLab or local) used by \`/to-tickets\`. Approve the \`context7\` MCP server when Claude Code asks.

### Modes

| | Minimal | Full |
|---|---|---|
| Quality gate, CI, git-safety and format hooks | yes | yes |
| \`core.md\` and declared domain standards, covariate test template | yes | yes |
| Workflow skills, Superpowers, code-simplifier, reviewer agents | no | yes |
| Architecture model and drift checks, LESSONS.md, ADRs, Context7 | no | yes |
| Implementation records and the documentation site | no | yes |

Minimal is for small, throwaway or exploratory repos. The mode is remembered in \`tools/quality-gate.config.json\` (\`workflow.mode\`), so plain re-runs keep it. Switching to minimal removes only what the installer manages (its skills, agents and plugin enablement); your own files stay. Use \`--pilot\` to measure which mode pays off: see \`docs/pilot/README.md\`.

Projects with a user interface can add \`--ui\`: it vendors the \`ui-ux-pro-max\` design skill at a pinned commit into \`.claude/skills/ui-ux-pro-max/\` (lock file \`VENDORED.json\` inside it), and allows its search script in \`.claude/settings.json\`. The skill loads only for UI tasks; \`docs/standards/ui.md\` says how to use it and which source wins. The choice is remembered as \`workflow.ui\`; \`--no-ui\` removes the vendored copy. A \`ui-ux-pro-max\` folder the installer did not vendor is never touched.

## 2. Daily loop

Start any non-trivial task by asking Claude to use the \`hybrid-workflow\` skill. It picks a tier:

- **S (small):** edit → \`node tools/quality-gate.mjs --quick\` → commit.
- **M (feature):** recall lessons → design (spec + acceptance tests approved by you) → plan → execute with TDD, writing an implementation-record section after each task → simplify (optional) → architecture sync → review → slice summary → full gate → finish branch → compound learnings.
- **L (major):** same as M with subagent execution, a required simplify pass and an ADR.

Claude stops for a reset after the spec, after the plan and every 3 to 4 tasks: it writes a resume note and asks you to run \`/clear\`. Short sessions cost fewer tokens per turn and avoid compaction.

The plan's header states how it is executed (inline or with subagents) and marks the tasks that read real data; those tasks are run against the real data before review. Long runs start in the background with a log file, and time estimates quote a measured duration.

Your two decisions that matter most: approving the spec, and approving the acceptance tests. Everything after that is checked by machines.

## 3. Pushing and merging

Everything reaches \`main\` through a pull request (GitHub) or merge request (GitLab). Claude prepares it; you merge it.

1. Claude works on a feature branch, commits, runs \`node tools/quality-gate.mjs\`, then runs \`git push -u origin <branch>\` as its own command.
2. In \`finishing-a-development-branch\`, choose **push and create PR**. Claude opens it with \`gh pr create\` or \`glab mr create\`.
3. CI runs the same gate. Errors block the merge; warnings (such as architecture drift) are shown.
4. You review and merge in the GitHub/GitLab interface. Squash merge keeps one clean commit per feature on \`main\`.
5. Sync locally: \`git switch main && git pull --ff-only && git branch -d <branch>\`.

The git-safety hook enforces this for Claude: no commits, merges, cherry-picks or reverts on protected branches (\`main\`, \`master\`, \`develop\`, \`production\`, \`release/*\`), no \`gh pr merge\` / \`glab mr merge\`, no pushes to protected branches, no push before the gate passes, and no force push, \`--no-verify\`, \`reset --hard\`, \`clean -f\`, \`branch -D\`, or history rewriting. The hook applies to Claude only; your own terminal is unaffected.

### Branch protection (enforce the same rules for everyone)

**GitHub** → Settings → Rules → Rulesets (or Branches), rule for \`main\`:
- Require a pull request before merging (0 approvals solo, 1+ for teams).
- Require status check \`gate\` to pass.
- Block force pushes; restrict deletions.
- Optional: require linear history (pairs with squash merge).

**GitLab**:
- Settings → Repository → Protected branches: \`main\` → Allowed to push: **No one**; Allowed to merge: **Maintainers**.
- Settings → Merge requests: enable **Pipelines must succeed**; Squash commits: **Encourage** or **Require**.

## 4. Quality gate

\`\`\`bash
node tools/quality-gate.mjs            # full gate; on success records a push stamp
node tools/quality-gate.mjs --quick    # lint, format, drift, tests the edit affects (seconds)
node tools/quality-gate.mjs --only tests,types
node tools/quality-gate.mjs --drift    # architecture drift report
node tools/quality-gate.mjs --docs-build   # build the documentation site into site/
\`\`\`

Checks: \`lint\`, \`format\`, \`types\`, \`tests\`, \`tests-changed\` (quick gate only: the tests the edit affects, with pytest-testmon), \`changed-coverage\` (lines changed since the base branch that no test runs, with diff-cover; warns below \`changedCoverage.failUnder\`, 80%), \`workflow-audit\` (zizmor on \`.github/workflows\`), \`deps\` (vulnerable packages), \`dep-usage\` (deptry: imports missing from \`pyproject.toml\`, and declared packages nothing imports), \`sast\` (bandit), \`secrets\` (gitleaks), \`architecture\` (LikeC4), \`drift\`, \`except-hygiene\` (exceptions swallowed without logging or re-raising), \`ignored-sources\` (code hidden by \`.gitignore\`, e.g. a \`data/\` entry whose \`!data/**/*.py\` negation git can never reach), \`context-budget\` (warns when \`CLAUDE.md\`, its \`@\` imports and unscoped \`.claude/rules\` files exceed \`contextBudget.maxKB\`, 30 KB by default), \`impl-record\` (source files changed on the branch with no change under \`docs/implementation/\`) and \`docs-build\` (the documentation site fails to build, or has a broken link). \`impl-record\`, \`docs-build\`, \`changed-coverage\` and \`workflow-audit\` run in the full gate and CI only, and start as warnings.

The \`read-guard\` hook denies Claude a whole-file Read of any text file above \`readGuard.maxKB\` (80 KB by default) and tells it to Grep for the section and Read with offset and limit instead. Images, PDFs and notebooks are exempt. Reads of \`*.parquet\` and \`*.sqlite\` are denied outright; inspect them with code.

The \`context-guard\` hook (\`.claude/hooks/context-guard.mjs\`) watches the size of the main conversation, because a long session re-reads its whole context on every turn. Once the conversation passes \`contextGuard.resetAtTokens\` (250,000 by default; 0 turns the reminder off), it tells Claude, on your next prompt and after each subagent dispatch, to finish the step in hand, write the resume note and ask you to run \`/clear\`. Before a compaction it tells the summary what to keep: the branch and last commit, the plan and spec paths, the task in hand, open findings and your decisions. After a compaction it gives Claude the git state, the resume note that states the current branch as its own (or the list of notes when none does), the newest ledger, and the list of path-scoped rules. Those rules are not restored by a compaction until a matching file is read again, so keep a rule that must always hold in \`CLAUDE.md\` or in a rule file without \`paths\`.

The \`task-implementer\`, \`task-reviewer\` and \`plan-checker\` agents take their settings from \`agents\` in the gate config: \`model\`, \`effort\` (optional), \`maxTurns\` and \`autoCompactWindow\` for \`implementer\`, \`reviewer\` and \`planChecker\`. Re-run the installer after changing a value; it stops and lists every invalid one. An agent that reaches \`maxTurns\` returns partial work. \`autoCompactWindow\` summarises the agent's context at that many tokens (100,000 to 1,000,000). The compaction window needs Claude Code 2.1.296 or later, and older versions ignore a field they do not know, without a warning. A model passed on a dispatch overrides the file, which is how a hard task gets \`opus\`. The \`dispatch-guard\` hook (\`.claude/hooks/dispatch-guard.mjs\`, full mode only) enforces that rule: a dispatch on \`opus\` is denied unless its description carries \`[hard]\` (a task the plan marks as hard) or \`[final-review]\`, and an \`Explore\` dispatch is denied unless it passes a model. A \`[hard]\` dispatch for \`Task N\` is also checked against the slice's plan (the \`plan-path\` file written last under \`.superpowers/sdd/\`): when the plan is on disk and the heading of Task N carries neither \`[hard]\` nor \`[opus]\`, the dispatch is denied; a plan or task the hook cannot find lets it through. Mark a task hard in the plan only for numerics, units, periods or solver logic, with a \`Why hard:\` line; \`plan-checker\` reports a mark with no reason and the share of tasks marked. Its message says how to fix the call.

The \`implementer-gate\` hook (\`.claude/hooks/implementer-gate.mjs\`, full mode only) runs the quick gate when a \`task-implementer\` tries to stop. If the gate fails, the implementer is sent back once with the gate's output and told to fix, commit and report; a second stop always goes through, so it cannot loop. It lets the agent stop when the gate script is missing or cannot run. \`implementerGate.enabled\` in the gate config turns it off.

\`cacheTtl\` (\`5m\` or \`1h\`) sets how long an agent's prompt cache lives. A subagent gets five minutes even on a subscription, and every agent defaults to \`5m\`, which writes no line. An hour costs more to write on every token, and pays only when an agent pauses for over five minutes: in one repository's implementers the premium (about \$49) was larger than the re-writes it avoided after 50 long pauses (about \$24), so \`1h\` is for a repo whose agents really do pause that long. Set \`cacheTtl: \"1h\"\` for a role in the gate config to turn it on. The setting is read from the \`experimental\` map in the agent file (Claude Code 2.1.248 or later). \`plan-checker\`, \`security-reviewer\` and \`ml-correctness-reviewer\` set \`omitClaudeMd: true\` (2.1.271 or later): they read their inputs from named files, so the \`CLAUDE.md\` hierarchy that every subagent otherwise loads is cost without use. \`task-implementer\` and \`task-reviewer\` keep it, because they work to the project's standards.

Checks, levels (\`error\`, \`warn\`, \`off\`) and pinned tool versions live in \`tools/quality-gate.config.json\`. Re-running the installer adds new checks to an existing config without changing your levels. Existing repos start with lenient levels; tighten them as the code gets cleaner. CI runs the same script, so local and CI results match.

## 5. Architecture

- Model: \`docs/architecture/*.c4\`. Preview: \`npx likec4 start docs/architecture\`.
- The \`architecture-sync\` skill updates the model after each feature and writes ADRs for real decisions.
- CI warns when Dockerfiles, compose files, Kubernetes/Helm/Terraform, dependency manifests, or new service directories change without a \`.c4\` change. Acknowledge non-architectural changes with \`[arch-ok]\` in a commit message.
- Diagrams are built in CI and attached as the \`architecture-diagrams\` artifact. Never commit exported images.

## 6. Implementation records and the documentation site

Specs say what was intended and ADRs say why a structure was chosen. The implementation record says what was built.

- One file per slice: \`docs/implementation/<slice>.md\`, indexed in \`docs/implementation/README.md\`.
- After each task's review passes, the \`implementation-record\` skill appends a section: what was built, the method, decisions and deviations from the plan, data and sources, verification, open items. It is written from the diff and the review, not from the implementer's own report.
- When the slice ends, the skill adds a plain-language summary and the questions the record answers, for readers who were not part of the work.
- It also has a subagent draw one diagram of what the slice built, with [Archify](https://github.com/tt-a1i/archify), into \`docs/implementation/diagrams/\`, plus an end-to-end overview when the slice changed that flow. Each diagram is one HTML file that opens offline, can be emailed, and appears on the documentation site; only the person drawing needs Archify installed. Without it, the record says "not drawn" and the slice closes anyway.
- A slice finished before records existed can be reconstructed from its spec, plan, ADRs and git history. Reconstructed records say so, and write "Not recorded" where no source shows a check was run.
- The \`impl-record\` check warns when source files changed on a branch without a record change. For a small fix that needs none, put \`[docs-ok]\` in a commit message. The check cannot tell whether every task has a section; the final branch review does that.

The \`docs/\` folder also builds into a searchable site with [Zensical](https://zensical.org):

\`\`\`bash
uvx zensical@<version> serve                 # live preview (version: versions.zensical in the gate config)
node tools/quality-gate.mjs --docs-build     # build into site/
\`\`\`

- Settings live in \`zensical.toml\`; the landing page is \`docs/index.md\`. Both are yours to edit. A repo that already has \`mkdocs.yml\`, or a \`site/\` folder, gets neither: Zensical empties its output folder on every build, so the installer never points it at a folder that already exists.
- Plans are built, so links to them work, but they are hidden from the navigation because they go stale.
- \`site/\` is git-ignored. CI builds the site and attaches it as the \`docs-site\` artifact. It is never published: hosting it anywhere is your decision.
- The \`docs-build\` check builds in strict mode, so a broken link shows as a warning; \`--docs-build\` still produces the site.

## 7. Standards and learning loop

Standards live in \`docs/standards/\`, split by domain so Claude reads only what a task needs:

| File | Covers |
|---|---|
| \`README.md\` | Index: which files to read for which task |
| \`core.md\` | Leakage, units, time, data sources, reproducibility, engineering (always read) |
| \`forecasting.md\` | Evaluation, probabilistic forecasts, multi-step, hierarchies, intermittent demand, retraining |
| \`energy.md\` | Load, rooftop solar, renewable generation, curtailment, energy units |
| \`optimization.md\` | Formulation, numerics, energy-system models, near-optimal and deep-uncertainty analysis |
| \`economics.md\` | Money, data vintages, input-output and CGE models, distributional and policy impact |
| \`documents-ai.md\` | OCR (including Arabic), document extraction, LLM features |
| \`data-engineering.md\` | Pure, idempotent pipelines, backfills, late data; grain, additivity, dimensions and model layers |
| \`data-quality.md\` | Cleaning, typed reads, join cardinality, deduplication, data validation, parsing and regular expressions |
| \`visualization.md\` | Chart encoding, colour and accessibility, uncertainty display, dashboards |

### Which standards are in context

- **Always:** \`core.md\`, imported by the \`CLAUDE.md\` block.
- **Declared domains:** the project's main domains, imported every session. Set them once: \`node hybrid_workflow.mjs --domains forecasting,energy\`.
- **Per folder:** for repos with domain-specific folders, map them in \`tools/quality-gate.config.json\`, then re-run the installer. Each mapping becomes a path-scoped rule in \`.claude/rules/\`, so working in that folder points Claude to its domain files:

\`\`\`json
"standards": {
  "domains": ["energy", "economics"],
  "paths": {
    "packages/sep-models/src/sep_models/optim/**": ["optimization"],
    "packages/sep-models/src/sep_models/coupling/**": ["forecasting", "optimization"]
  }
}
\`\`\`

- **Anything else:** Claude checks \`docs/standards/README.md\` and reads the files the task touches. Run \`/memory\` in Claude Code to see what is loaded.

Every lesson has exactly one home:

| Kind of lesson | Home | Example |
|---|---|---|
| Recent, project-specific mistake | \`docs/LESSONS.md\` | "This dataset's timestamps are local time, not UTC" |
| Durable domain rule | the matching file in \`docs/standards/\` | "Split time-ordered data by time" (\`core.md\`) |
| Library or platform trap | project \`CLAUDE.md\`, \`## Library traps\` | "Moirai rebuilds \`MoiraiForecast\` per horizon", "macOS: XGBoost \`n_jobs=1\`" |
| Structural decision | \`docs/adr/\` | "Use PostgreSQL for experiment metadata" |
| Mechanical mistake | an automated check | a ruff rule, a test, a gate check |
| Cross-project working rule | \`~/.claude/rules/\` (via the installer) | "Every commit must build" |

For forecasting models, copy \`docs/standards/templates/covariate_contracts_template.py\` to \`tests/test_covariate_contracts.py\` (new Python repos get it automatically) and fill in \`contract_cases()\`. It tests that past-only columns cannot leak from the forecast window and that known-future covariates are actually used.

After each M/L task, the \`compound-learnings\` skill routes new lessons and promotes \`LESSONS.md\` entries seen twice. Keep \`docs/standards/\` as a master copy you sync across repos.

## 8. Updating

Re-run \`node hybrid_workflow.mjs\` to refresh managed files (skills, hooks, gate script, this manual). A skill folder that carries one of the workflow's skill names but was not installed by this script is kept, with a KEEP note; rename it to get the workflow's version. CI files are yours once created, so the installer prints an ACTION note when yours lacks something newer, such as the docs job. Files you are expected to edit (config, lessons, standards, ADRs, implementation records, \`zensical.toml\`, \`docs/index.md\`, CI, README) are never overwritten without \`--force\`.

Third-party skills are vendored at a pinned commit (see \`.claude/skills/VENDORED.json\`). To update: \`node hybrid_workflow.mjs --update-skills\`, review \`git diff .claude/skills\`, then commit.
`;
}

function TPL_CONTRIBUTING() {
  return `# Contributing

This repository uses the hybrid AI-assisted workflow described in \`docs/workflow/HOW_TO_RUN.md\`. The same rules apply to people and to AI agents.

## Before you open a PR / MR

- [ ] \`node tools/quality-gate.mjs\` passes locally.
- [ ] New behavior has tests; bug fixes include a test that failed before the fix.
- [ ] \`docs/architecture/*.c4\` is updated if you added or changed a service, datastore, external system, or communication path (otherwise add \`[arch-ok]\` to a commit message).
- [ ] An ADR in \`docs/adr/\` records any decision with real alternatives.
- [ ] Code follows \`docs/standards/\` (\`README.md\` says which files apply).
- [ ] New dependencies are necessary, correctly spelled, and locked in \`uv.lock\` (gate check \`dep-usage\` lists undeclared and unused ones).

## Branches, pushing and merging

- Work on feature branches; never commit directly to \`main\`.
- Integrate through a PR/MR only. CI must pass; a maintainer merges, preferably with squash merge.
- After a merge: \`git switch main && git pull --ff-only\`, then delete the feature branch.
- Never force-push shared branches or bypass hooks with \`--no-verify\`.

## Learning loop

If a review or bug taught us something non-obvious, add a line to \`docs/LESSONS.md\`. Lessons that recur become standards, ADRs, or automated checks.
`;
}

function TPL_CHANGELOG() {
  return `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Hybrid AI-assisted development workflow (see \`docs/workflow/HOW_TO_RUN.md\`).
- Quality gate \`tools/quality-gate.mjs\` with GitHub Actions / GitLab CI pipelines.
- LikeC4 architecture model in \`docs/architecture/\` with CI drift warnings and diagram artifacts.
- Learning loop: \`docs/LESSONS.md\`, domain standards in \`docs/standards/\`, ADRs in \`docs/adr/\`.
`;
}

function TPL_README() {
  return `# Project Title

One or two sentences on what this project does and the problem it solves.

## Quick start

\`\`\`bash
git clone <repo-url> && cd <repo-name>
uv sync                          # create the environment from pyproject.toml / uv.lock
node hybrid_workflow.mjs         # set up / update the AI-assisted workflow
node tools/quality-gate.mjs      # run all checks
\`\`\`

## Architecture

The system architecture is maintained as code with [LikeC4](https://likec4.dev/) in \`docs/architecture/\`. Preview it with \`npx likec4 start docs/architecture\`; CI publishes the diagrams as a build artifact.

## Documentation

| Resource | Purpose |
|---|---|
| \`docs/workflow/HOW_TO_RUN.md\` | Development workflow with Claude Code |
| \`docs/standards/\` | Coding standards by domain; \`README.md\` says which file applies |
| \`docs/adr/\` | Architecture decision records |
| \`docs/LESSONS.md\` | Lessons learned, read before planning |
| \`CONTRIBUTING.md\` | PR checklist and branch rules |
| \`CHANGELOG.md\` | Version history |
`;
}

function TPL_GH_CI() {
  return `# Hybrid workflow quality gate. Generated by hybrid_workflow.mjs (edit freely; re-runs keep your version).
name: Quality Gate

on:
  pull_request:
  push:
    branches: [main, master]

permissions:
  contents: read

concurrency:
  group: quality-gate-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  gate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce  # v7.2.0
        with:
          node-version: 24
      - uses: astral-sh/setup-uv@c18668ad3cf93ea998bef934396af7bb5c839dc7  # v10.2.0
        with:
          version: "{{UV}}"
      - name: Install gitleaks
        run: |
          mkdir -p "$HOME/.local/bin"
          curl -sSfL "https://github.com/gitleaks/gitleaks/releases/download/v{{GITLEAKS}}/gitleaks_{{GITLEAKS}}_linux_x64.tar.gz" | tar -xz -C "$HOME/.local/bin" gitleaks
          echo "$HOME/.local/bin" >> "$GITHUB_PATH"
      - name: Quality gate
        env:
          DRIFT_BASE: \${{ github.event.pull_request.base.sha || github.event.before }}
        run: node tools/quality-gate.mjs --ci

  architecture:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce  # v7.2.0
        with:
          node-version: 24
      - name: Build architecture diagrams (artifact, never committed)
        run: node tools/quality-gate.mjs --arch-build dist-arch
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9  # v7.0.2
        with:
          name: architecture-diagrams
          path: dist-arch
          if-no-files-found: ignore
          retention-days: 14

  docs:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce  # v7.2.0
        with:
          node-version: 24
      - uses: astral-sh/setup-uv@c18668ad3cf93ea998bef934396af7bb5c839dc7  # v10.2.0
        with:
          version: "{{UV}}"
      - name: Build documentation site (artifact, never committed or published)
        run: node tools/quality-gate.mjs --docs-build
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9  # v7.0.2
        with:
          name: docs-site
          path: site
          if-no-files-found: ignore
          retention-days: 14
`;
}

function TPL_GL_CI() {
  return `# Hybrid workflow quality gate for GitLab. Generated by hybrid_workflow.mjs.
# Included from .gitlab-ci.yml. Edit freely; re-runs keep your version.

.hybrid-base:
  image: node:24-bookworm
  variables:
    GIT_DEPTH: "0"
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH

hybrid-quality-gate:
  extends: .hybrid-base
  stage: test
  variables:
    UV_VERSION: "{{UV}}"
    GITLEAKS_VERSION: "{{GITLEAKS}}"
  before_script:
    - curl -LsSf "https://astral.sh/uv/\${UV_VERSION}/install.sh" | sh
    - export PATH="$HOME/.local/bin:$PATH"
    - mkdir -p "$HOME/.local/bin"
    - curl -sSfL "https://github.com/gitleaks/gitleaks/releases/download/v\${GITLEAKS_VERSION}/gitleaks_\${GITLEAKS_VERSION}_linux_x64.tar.gz" | tar -xz -C "$HOME/.local/bin" gitleaks
  script:
    - export DRIFT_BASE="\${CI_MERGE_REQUEST_DIFF_BASE_SHA:-$CI_COMMIT_BEFORE_SHA}"
    - node tools/quality-gate.mjs --ci --warn-exit-code 3
  allow_failure:
    exit_codes: [3]   # warnings (e.g. architecture drift) show as a yellow warning, not a failure

hybrid-architecture:
  extends: .hybrid-base
  stage: test
  script:
    - node tools/quality-gate.mjs --arch-build dist-arch
  artifacts:
    when: always
    expire_in: 14 days
    paths:
      - dist-arch/

hybrid-docs:
  extends: .hybrid-base
  stage: test
  variables:
    UV_VERSION: "{{UV}}"
  before_script:
    - curl -LsSf "https://astral.sh/uv/\${UV_VERSION}/install.sh" | sh
    - export PATH="$HOME/.local/bin:$PATH"
  script:
    - node tools/quality-gate.mjs --docs-build
  artifacts:
    when: always
    expire_in: 14 days
    paths:
      - site/
`;
}

function TPL_GL_ROOT() {
  return `include:
  - local: ci/hybrid-quality-gate.gitlab-ci.yml
`;
}

function TPL_CLAUDE_BLOCK() {
  return `## Hybrid workflow
- Start any non-trivial task with the \`hybrid-workflow\` skill. Superpowers drives design → plan → TDD → review.
- Before planning, read \`docs/LESSONS.md\`, then \`docs/standards/README.md\` and the standards files it routes to for this task.
- Quality gate: \`node tools/quality-gate.mjs\` (full) or \`--quick\` (lint, format, drift, tests the edit affects). Settings: \`tools/quality-gate.config.json\`.
- Architecture: \`docs/architecture/*.c4\` (LikeC4). Keep it in sync with the \`architecture-sync\` skill. Decisions: \`docs/adr/\`.
- Implementation records: \`docs/implementation/\` says what each slice built. Append a section after each task with the \`implementation-record\` skill.
- Git: work on feature branches only. Push after the full gate passes on the committed state, as a separate \`git push\`. Open PRs/MRs but never merge them; the user merges. Never force-push.
- Python: use \`uv\` for environments and running tools (\`uv add\`, \`uv run\`). Never \`pip install\` into the system interpreter.
`;
}

function TPL_CLAUDE_BLOCK_MIN() {
  return `## Workflow (minimal mode)
- Quality gate: \`node tools/quality-gate.mjs\` (full) or \`--quick\` (lint, format, tests the edit affects). Settings: \`tools/quality-gate.config.json\`.
- Git: work on feature branches only. Push after the full gate passes on the committed state, as a separate \`git push\`. Open PRs/MRs but never merge them; the user merges. Never force-push.
- Python: use \`uv\` for environments and running tools (\`uv add\`, \`uv run\`). Never \`pip install\` into the system interpreter.
- Other standards: \`docs/standards/README.md\` lists which domain files apply to a task.
`;
}

function TPL_PYPROJECT() {
  return `[project]
name = "{{NAME}}"
version = "0.1.0"
description = ""
requires-python = ">={{PYTHON}}"
dependencies = []

[dependency-groups]
dev = []

[tool.ruff]
line-length = 100

[tool.ruff.lint]
# E/F: errors, I: imports, B: bugbear, UP: modern syntax, NPY: numpy, PD: pandas, S: security basics
select = ["E", "F", "I", "B", "UP", "NPY", "PD", "S"]
ignore = ["S101"]  # assert is fine in tests

[tool.ruff.lint.per-file-ignores]
"tests/**" = ["S"]

[tool.mypy]
ignore_missing_imports = true
warn_unused_ignores = true

[tool.pytest.ini_options]
testpaths = ["tests"]
addopts = "-ra"
`;
}

function TPL_RULE_BUILDABLE() {
  return `# Branch must be buildable at every commit

When working through a multi-phase plan with per-phase commits on a feature branch, **every commit must be importable/runnable on its own**. A commit that adds code calling \`foo()\` must also commit the definition of \`foo()\` — even if \`foo()\` was added in an earlier session as uncommitted working-tree state.

## Rule

Before launching each per-phase commit, run a **stash-test-pop** check to verify HEAD is self-consistent:

\`\`\`bash
git stash push --include-untracked -m consistency-check
python -c "import <each new module>; <each new symbol resolves>"
git stash pop
\`\`\`

If the import fails, you have a latent ImportError on the branch — bundle the missing prerequisite into the next commit. Explain the bundling in that commit's message ("Bundles src/foo/bar.py — adds the helper function the previous commit's code already imports.").

## Why it matters

- \`git bisect\` requires every commit to be runnable; otherwise bisect skips and may miss the true bad commit.
- A reviewer (human or CI) checking out commit N expects \`pytest\` to at least *start* — ImportError before test collection masks the real signal.
- Revert-N-commits operations stay safe when each commit is self-contained.
- The reverse — interleaving in-progress edits across commits — is how branches end up with "PR is green but each individual commit is broken" syndrome.

## How to apply

- For every multi-phase plan, the first verification step of each phase's commit subagent must include the stash-test-pop check above.
- If the working tree has uncommitted prerequisites from prior sessions, do a one-time **inventory grep** at the start of the plan: list every uncommitted symbol and decide which phase will own each one.
- Cost is a few seconds per commit. Benefit is catching latent breakage before it spreads downstream and before someone tries to bisect.

## Example

Phase 1 and Phase 2 each commit code that imports \`select_top_features\`, but that function exists only in the uncommitted working tree. The branch then fails to import at two commits. The stash-test-pop check finds it before the commit is made: bundle the missing helper into that commit and say so in its message.
`;
}

function TPL_RULE_TRANSFORMS() {
  return `---
alwaysApply: true
---

# Fewer coupled transforms = fewer invariants to maintain

When reviewing or designing a pipeline with two or more transforms whose correctness depends on them agreeing on unit space (feature scaler + target scaler, outer normalizer + inner normalizer, cleaner + per-model scaler, tokenizer + de-tokenizer), treat the coupling as a hidden invariant that will eventually break.

## Rule

Before adding a second transform that must stay in sync with an existing one, ask: **"Can I delete the first one instead?"**

- Ridge and most linear models don't require target standardization when features are already standardized — target scaling is ritual, not stability.
- Transformers and foundation models often apply their own internal scaling (NF \`scaler_type="robust"\`, Chronos tokenizers, etc.) — wrapping them in an outer scaler layers unit-space assumptions that silently drift.
- Prefer transforms at **system boundaries** (data load / final output) over mid-pipeline transforms that wrap intermediate state.

## When you can't delete

If a coupled transform is genuinely load-bearing, add a **fit-time invariant assertion** rather than trusting upstream correctness:

\`\`\`python
# Example: assert feature scaler and target scaler live in the same space
assert abs(feature_scaler.mean_[i] - y_mean) / max(abs(y_mean), 1e-6) < 0.5, \\
    f"Scale mismatch in column {i} — feature/target scalers disagree"
\`\`\`

A cheap runtime check beats a silent multi-order-of-magnitude amplification at predict time.

## When adding validation vs deleting

Weigh them: **validation catches the bug, deletion prevents it from being written.** Delete when the transform is non-load-bearing. The overwhelming majority of target standardization wrapping a linear model is non-load-bearing.

## Example

An ensemble's error grew to several hundred thousand percent, and the same day it grew again after the first fix. Both times the path had **two** coupled transforms: a fit-time scaler inside the ensemble and an output inverse-scale in the main loop. The first fix addressed one half; the second half then failed silently, amplifying the output by the target's standard deviation.

**Lesson**: audit *both halves* in a single sweep — the internal fit-time transform AND the main-loop output inverse-scale. Fixing only one pushes the bug into the other silently. Then keep one unit space from the input to the output.`;
}

function TPL_RULE_SEMANTIC() {
  return `# Surface semantic conflicts before silently deleting

When a refactor would silently change the behavior of code that callers or tests depend on, **stop and present 2-3 concrete options** before acting. Do not pick the "obvious" path silently.

## Rule

Before deleting or renaming any function/class/symbol you've called "dead" or "duplicate":

1. Grep ALL of \`tests/\`, \`src/\`, \`main.py\`, \`docs/\`, \`specs/\` for the symbol — not just \`src/\`.
2. If a test asserts the symbol's *behavior* (not just its existence), that test is a behavioral contract — treat the change as a semantic refactor, not a cleanup.
3. If two functions share a name and have meaningfully different semantics (different signatures, different filtering rules, different consumer-visible behavior), present at minimum:
   - **Option A:** commit to the new semantics + update consumers + delete old
   - **Option B:** rename the new one, keep old contract intact
   - **Option C:** keep both, dispatch by config switch
4. Recommend one with reasoning, but **ask the user before acting**.

## Why it matters

The "dead code" judgment is highly susceptible to confirmation bias once you've decided the cleanup is "obvious." A single targeted grep — taking 2 seconds — catches behavioral test contracts that would silently break. The cost of pausing to confirm is low; the cost of an unwanted semantic change (broken tests, silently changed contracts that ripple into production) can be very high.

This is the karpathy guideline made concrete: "Don't assume. Don't hide confusion. Surface tradeoffs."

## How to apply

- Run \`grep -rn "<symbol>" tests/ src/ main.py docs/ specs/\` before any rename or delete.
- If a test's name describes the symbol's behavior (\`test_X_rejects_Y\`, \`test_X_returns_Z_when_W\`), it is asserting a contract. Default to preserving it.
- When presenting options, lead with a concrete table comparing the semantics — what the OLD does vs what the NEW does — so the user can decide on facts, not vibes.
- If you've already decided silently and started editing, stop, revert any partial changes, and re-present.

## Example

A function looked like a "dead duplicate" of a newer one with a wider signature. One grep of the tests showed a dozen tests asserting the old function's filtering contract, which the new one does not enforce. Deleting it would have broken those tests and silently changed what counts as a safe input. Presenting the three options let the user choose a rename, and both functions now coexist with distinct names.
`;
}

function TPL_RULE_CONTEXT7() {
  return `---
alwaysApply: true
---

When working with libraries, frameworks, or APIs — use Context7 MCP to fetch current documentation instead of relying on training data. This includes setup questions, code generation, API references, and anything involving specific packages.

## Steps

1. Call \`resolve-library-id\` with the library name and the user's question
2. Pick the best match — prefer exact names and version-specific IDs when a version is mentioned
3. Call \`query-docs\` with the selected library ID and the user's question
4. Answer using the fetched docs — include code examples and cite the version
`;
}

function TPL_RULE_VERIFY() {
  return `---
alwaysApply: true
---

# Verify before reporting

State something as fact only after the command that shows it has run in this session.

- **Exit codes.** Report a command's own exit code. Never pipe a test, gate, build or model run into \`tail\`, \`head\` or \`grep\` when its result decides something: a pipeline returns the last command's status. Write the output to a log file, check the exit code, then read the file.
- **State.** Before saying which branch is checked out, that a commit landed, that a tool is missing or that a run passed, run the command that shows it (\`git branch --show-current\`, \`git log -1\`, \`<tool> --version\`). A tool that is not on PATH may still be installed: look before reporting it missing.
- **Scripts.** Put any script longer than one line in a file in the scratch folder and run the file. Heredocs and nested quotes break differently in bash, zsh and PowerShell.
- **Durations.** Quote a measured duration for a long run, or say that none has been measured. Start runs longer than a few minutes in the background with a log file.

Why: a piped exit code once recorded a baseline while a test was failing, and "the tool is not installed" and "the commit is on the feature branch" were each stated without a check and were wrong.
`;
}

function TPL_COV_TEST() {
  return `"""Covariate contract tests: leak and consumption.

Accuracy metrics cannot see either of these properties:

1. Leak: changing past-only columns (observed weather, lagged actuals, anything not
   known in advance) inside the forecast window must NOT change the forecast.
2. Consumption: changing known-future columns (calendar, holidays, forecast weather)
   MUST change the forecast of a model wired to use them. Being handed a covariate
   and using it are different properties.

Fill in \`contract_cases()\` with one case per model. Until then every test skips.
Template from hybrid_workflow.mjs; this copy is yours to edit.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    import numpy as np
    import pandas as pd
else:  # skip cleanly in a fresh repo where numpy/pandas are not installed yet
    np = pytest.importorskip("numpy")
    pd = pytest.importorskip("pandas")


@dataclass
class CovariateCase:
    """One model under test.

    \`forecast(train_df, test_df)\` must fit (or reuse a fitted model), predict the
    forecast window described by \`test_df\`, and return a 1-D array. It must be
    deterministic: fix every seed.
    """

    name: str
    forecast: Callable[[pd.DataFrame, pd.DataFrame], np.ndarray]
    train_df: pd.DataFrame
    test_df: pd.DataFrame
    past_only: list[str] = field(default_factory=list)
    known_future: list[str] = field(default_factory=list)


def contract_cases() -> list[CovariateCase]:
    """Return one CovariateCase per model under test. An empty list skips all tests.

    Example:
        from mypkg.models import LightGBMForecaster

        train, test = make_synthetic_frames()

        def run(tr, te):
            model = LightGBMForecaster(random_state=0).fit(tr, target="load")
            return model.predict(te)

        return [
            CovariateCase(
                "lightgbm", run, train, test,
                past_only=["temperature_2m"],
                known_future=["is_holiday", "hour_sin"],
            )
        ]
    """
    return []


CASES = contract_cases()
IDS = [case.name for case in CASES]
pytestmark = pytest.mark.skipif(
    not CASES, reason="covariate contract tests not configured: fill in contract_cases()"
)


def _perturb(df: pd.DataFrame, cols: list[str]) -> pd.DataFrame:
    """Return a copy where every column in \`cols\` clearly differs from the original."""
    out = df.copy()
    rng = np.random.default_rng(0)
    for col in cols:
        series = out[col]
        if series.dropna().isin([0, 1]).all():
            out[col] = (1 - series.astype(int)).astype(series.dtype)  # flip binary flags
        else:
            values = series.to_numpy(dtype=float)
            spread = float(np.nanstd(values)) or 1.0
            out[col] = values[::-1] + rng.normal(0.0, 3.0 * spread, size=len(values))
    return out


def _run(case: CovariateCase, test_df: pd.DataFrame) -> np.ndarray:
    return np.asarray(case.forecast(case.train_df, test_df), dtype=float)


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_forecast_is_deterministic(case: CovariateCase) -> None:
    np.testing.assert_allclose(
        _run(case, case.test_df),
        _run(case, case.test_df),
        rtol=1e-6,
        atol=1e-9,
        err_msg=f"{case.name}: two identical runs differ; fix seeds before trusting the tests",
    )


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_past_only_columns_do_not_leak(case: CovariateCase) -> None:
    if not case.past_only:
        pytest.skip("no past-only columns declared")
    base = _run(case, case.test_df)
    moved = _run(case, _perturb(case.test_df, case.past_only))
    np.testing.assert_allclose(
        moved,
        base,
        rtol=1e-6,
        atol=1e-9,
        err_msg=(
            f"{case.name}: the forecast changed when past-only columns inside the forecast "
            "window changed, so the model reads the observed future"
        ),
    )


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_known_future_columns_are_consumed(case: CovariateCase) -> None:
    if not case.known_future:
        pytest.skip("no known-future columns declared")
    base = _run(case, case.test_df)
    moved = _run(case, _perturb(case.test_df, case.known_future))
    assert not np.allclose(moved, base, rtol=1e-6, atol=1e-9), (
        f"{case.name}: the forecast did not move when known-future covariates changed, "
        "so the model ignores them"
    )
`;
}

function TPL_STD_README() {
  return `# Standards index

Read \`core.md\` for any data, ML, numerical or pipeline work. Then read only the files the task touches:

| File | Read when the task involves |
|---|---|
| \`core.md\` | Always: data handling, leakage, units, time, reproducibility, engineering |
| \`forecasting.md\` | Any forecast: training, evaluation, ensembles, intervals, intermittent demand, retraining |
| \`energy.md\` | Load, renewable generation, weather inputs, energy units, rooftop solar, curtailment |
| \`optimization.md\` | LP/MILP, capacity expansion, dispatch, PyPSA/TIMES, planning under uncertainty |
| \`economics.md\` | Money, prices, macro data, input-output/CGE, subsidies, affordability, policy impact |
| \`documents-ai.md\` | OCR, document extraction, LLM features |
| \`data-engineering.md\` | Pipelines, backfills, late data, partitions; data models (grain, additivity, dimensions, layers) |
| \`data-quality.md\` | Cleaning, reading files, joins, deduplication, data validation, parsing and regular expressions |
| \`visualization.md\` | Charts, reports, dashboards, colour, showing uncertainty |
| \`ui.md\` | Pages, components, layout, typography, accessibility, the design system (with \`--ui\`) |

## How files get loaded

- \`core.md\` and the project's declared domains are imported into every session through the \`CLAUDE.md\` block. Declare them in \`tools/quality-gate.config.json\` under \`standards.domains\`, or with \`node hybrid_workflow.mjs --domains forecasting,energy\`.
- Folders mapped under \`standards.paths\` get a path-scoped rule in \`.claude/rules/\`, so working in that folder points Claude to its domain files.
- Anything else: read the files from the table above that the task touches. Several domains at once is normal.

Rules are one line each: the rule, then why, with a short source where it matters. \`compound-learnings\` promotes recurring lessons into the matching file. Library or platform traps go in the project's \`CLAUDE.md\` (\`## Library traps\`), and cross-project working rules in \`~/.claude/rules/\`. Keep a master copy of this folder and sync it across repos.
`;
}

function TPL_STD_CORE() {
  return `# Core standards

Applies to all data, ML, numerical and pipeline code.

## Splits and leakage
- Split time-ordered data by time (train < validation < test). Never shuffle across time.
- Random k-fold is acceptable only for purely autoregressive models whose residuals show no autocorrelation (check Ljung–Box); otherwise split by time (Bergmeir et al. 2018).
- Features at time t may only use information available at time t: no centered windows, negative shifts, full-series statistics, or decompositions (STL, EMD) fitted on the whole series.
- Every input has an availability time. Define the issue time of each prediction and use only data published by then; a daily summary exists only after midnight, a statistic only after its release.
- Fit scalers, encoders, imputers, outlier bounds and feature selection on the training slice only, and refit them per CV fold on that fold's training slice; a globally fitted cleaner leaks the future into early folds.
- Impute the test window with forward-fill only, never backfill.
- Use group-aware splits when the same entity (meter, site, customer, document) appears more than once.
- Never tune or early-stop on the test set.

## Unit space and transforms
- Every output declares its space (scaled or native) and is inverse-transformed exactly once, at the output boundary. Never decide by model name; a double inverse amplifies by the target's standard deviation.
- Invert transforms in reverse order of application: scaler first, then log or Box-Cox.
- Floor fitted scales on near-constant training windows; otherwise the model cannot express any variation.
- Fit ensemble weights on native values, non-negative and summing to one, so the ensemble cannot be worse than its best member on the selection window. Select on RMSE or MAE when values can cross zero.

## Reproducibility
- Set and log random seeds. Pin package versions with a lockfile (\`uv.lock\`).
- Log parameters, data version, metrics and artifacts with the project's experiment tracker.
- Keep data loading, feature building, training and evaluation as separate, testable functions.

## Numerics and data handling
- Handle missing values explicitly and document the choice. No silent \`fillna(0)\`.
- Compare floats in tests with tolerances (\`pytest.approx\`, \`numpy.testing.assert_allclose\`).
- Check shapes, dtypes and row counts at pipeline boundaries (\`pandera\` or explicit asserts).
- Put units in names when ambiguous: \`load_kw\`, \`energy_kwh\`, \`price_usd_per_mwh\`.

## Time and calendars
- Store timestamps timezone-aware, in UTC. Convert to local time for display, calendar features and daily aggregates.
- Record whether each source stamps intervals at their start or end (power data often uses hour-ending, HE1–HE24) and convert once; a one-hour shift silently misaligns targets with weather and calendar features.
- Group by the local calendar day, not the UTC day. DST days have 23 or 25 hours: step days with \`pd.DateOffset(days=1)\`, not a fixed timedelta, and report partial days separately.
- Handle DST transitions (missing and duplicated hours) explicitly in hourly and sub-hourly data.
- Ramadan and Eid change daily patterns: keep Hijri features on (\`hijridate\`) and model holidays explicitly per country.
- Gate country-specific features by the country setting, never by an unrelated flag.
- Never trust a bare year label; keep the period as published (a fiscal year may not start in January).

## Data sources
- External APIs fail in several shapes (error status, HTTP 200 with an error or plain-text body, rate limits): check the body as well as the status.
- Fetch long histories in chunks, cache settled chunks, re-fetch the provisional tail, and fail loudly when a core input is missing.
- Never splice two providers into one column; record which provider served each run.
- When data comes from a new provider, validate units, fill values (such as −999) and physical consistency (dew point ≤ temperature).

## Domain interfaces
- At every handoff between domains (forecast → optimizer, optimizer → impact model, ingestion → models), declare the units, space (scaled or native), timestamp convention and period of what is passed, in one place, and convert exactly once at that boundary.
- When a decision is sensitive to forecast error, hand the optimizer scenarios or quantiles, not a single point forecast; a plan built on point forecasts is optimistic by construction.
- Keep data availability consistent along the chain: a downstream model may not use information the upstream forecast could not have seen.
- Test each seam with a contract test: a small fixture passed through both sides, asserting that units, totals and timestamps survive.

## Engineering
- For every model wired for covariates, test both directions: perturbing past-only columns in the forecast window must not move the forecast, and perturbing known-future columns must. Template: \`docs/standards/templates/covariate_contracts_template.py\`.
- Keep one registry per concept (known-future columns, model lists); duplicated lists drift without raising.
- In loops over many models: isolate each model's failure, reset loop variables at the top of each iteration, and free memory per model.
- Do not gate on \`hasattr()\` for attributes initialised to \`None\`; check \`is None\`.
- Never rebind \`sys.stdout\` or \`sys.stderr\`; use \`stream.reconfigure(...)\`.
- Never swallow exceptions: log or re-raise (gate check \`except-hygiene\`).
- Never ignore a directory that contains source files; ignore data by extension (\`data/**/*.csv\`) instead (gate check \`ignored-sources\`).
- Size memory guards for the deployment machine and make them configurable.
- Read and write text with \`encoding="utf-8"\`; write helper scripts in Python, not shell.

## Production
- Monitor deployed models for input drift, training–serving skew and prediction quality, and canary new models before they serve (ML Test Score, Breck et al. 2017).
- Load model artifacts once at startup, never inside the request path; keep inference endpoints stateless.

## Testing patterns
- Use small synthetic fixtures with known answers, property-based tests (\`hypothesis\`) for transforms, and golden files for pipeline outputs.
- Make every acceptance check able to fail: test its failing path, assert expected differences, exact key matches and non-empty frames, and refuse to compare an artefact with itself.
`;
}

function TPL_STD_FORECASTING() {
  return `# Forecasting standards

Read with \`core.md\` for any forecasting work.

## Covariates and setup
- Register every covariate as known-future or past-only. Read past-only values at the forecast origin and known-future values at the target time, identically in fit and predict; train and serve must agree on what each column means.
- Never pass observed future values as future covariates, including to foundation models; only known-future columns may describe the forecast window.
- Forecast inputs (weather, prices) use a fixed lead equal to the horizon plus the provider's publication delay. "Historical forecast" archives are often stitched short-lead analyses, not forecasts you could have held.
- Size every CV fold's training slice for the most context-hungry model (\`max(input_size) + 2·horizon\`, plus \`inner_folds · horizon\` for stacked ensembles); a starved fold yields NaN forecasts, not an error.
- A model's context must end where its forecast window starts (zero-shot models: train + validation), and forecasts must carry real timestamps, never a RangeIndex.

## Evaluation
- Report the strongest simple benchmark for the data: seasonal naive at minimum; for multi-seasonal hourly data also dynamic harmonic regression (Fourier terms + ARIMA errors) or TBATS; for long horizons a direct linear model, which often beats transformers (Hewamalage et al. 2023).
- Train with the loss the forecast is scored on: squared error targets the mean, absolute error the median (Kolassa 2020). Comparing an L1-trained model with L2-trained ones on MAE is unfair.
- Choose metrics that match the decision: avoid MAPE when actuals can be near zero; do not use R² on autocorrelated series.
- Report signed bias next to accuracy; an accurate model can still be systematically high or low.
- Report error per horizon step and the CV median next to the mean; heavy-tailed folds hide in the mean.
- Never rank models by raw error on a segment (holidays, peaks); compare skill against a do-nothing baseline on that segment, because a model biased low looks good on depressed segments.
- Measure each improvement inside the full pipeline where it will run; improvements overlap and do not add up.
- Backtest from several origins covering the hard regimes (Ramadan, Eid, summer peak); one test window is not evidence.
- Test whether accuracy differences are significant (Diebold–Mariano, Giacomini–White) across several years or markets (Lago et al. 2021).
- When many models compete on the same history, part of the winner's margin is luck: report the Model Confidence Set, or a reality check against the benchmark (Hansen et al. 2011; White 2000).
- Never judge forecasts from plots; rolling-origin naive forecasts look deceptively good because eyes read horizontal distance.
- Where the forecast drives a decision (reserves, orders, prep quantities), also score the cost of that decision.

## Probabilistic forecasts
- Aim for maximum sharpness subject to calibration. Check calibration with PIT histograms and rank with proper scores (CRPS, pinball, log score); a uniform PIT alone can hide biased forecasts (Gneiting et al. 2007).
- Under drift, build intervals with adaptive conformal inference rather than plain split conformal, which assumes exchangeable data (Gibbs & Candès 2021).

## Multi-step and long horizons
- Recursive versus direct is an empirical choice: MIMO and DIRMO strategies outperformed single-output ones on NN5, and "rectify" (recursive, then direct correction) matches the better of the two (Ben Taieb et al. 2012). Recursive blocks known-future covariates, so prefer direct or MIMO when they matter.
- Damp trends on long horizons; damped-trend smoothing is a hard-to-beat benchmark and linear trends overshoot at long lead times (Gardner & McKenzie 1985).
- Forecast long-term peaks as distributions from simulated weather years, economic scenarios and bootstrapped residuals, not as a single path (Hyndman & Fan 2010).

## Combination, groups and hierarchies
- The simple average of diverse models is the ensemble benchmark that weighted schemes must beat (Wang et al. 2023); exclude members with clear bias, because averaging does not cancel shared bias.
- For many related series (sites, regions, restaurants, SKUs), try one global model across all of them; global linear models compete with far fewer parameters than per-series models (Montero-Manso & Hyndman 2021).
- Make hierarchical forecasts coherent (national = sum of regions or sectors; months sum to the year) with reconciliation such as MinT; temporal hierarchies improve single-series accuracy (Wickramasuriya et al. 2019; Athanasopoulos et al. 2017).

## Intermittent demand
- Classify each series by ADI and CV² before choosing a method (smooth, intermittent, erratic, lumpy; cut-offs 1.32 and 0.49).
- Croston is positively biased: use SBA, and TSB where items can become obsolete, because Croston never updates during long zero runs (Teunter et al. 2011).
- MAE and MASE reward an all-zero forecast on intermittent series; score with bias, pinball loss or the inventory cost of the forecast instead.

## Retraining and drift
- Separate updating (feeding new observations as inputs) from retraining (refitting). Less frequent retraining often keeps accuracy at a fraction of the cost (Spiliotis & Petropoulos 2024; Zanotti 2025): choose the cadence by backtesting the retraining policy itself.
- Add event-triggered retraining on a monitored error or bias drift beyond a set threshold, or on a known structural change (tariff, policy, new capacity); the published retraining studies are on retail data, so verify the cadence on your own series.
`;
}

function TPL_STD_ENERGY() {
  return `# Energy standards

Read with \`core.md\` (and \`forecasting.md\` when forecasting).

## Units and conventions
- Do not mix power (kW, MW) and energy (kWh, MWh). Convert with the interval length.
- Aggregate power by mean and energy by sum when resampling.
- State the sign convention for import/export and generation/consumption.

## Load
- Use lagged and smoothed temperatures, not only same-hour temperature (recency effect; Wang, Liu & Hong 2016).
- Choose and combine weather stations by validated forecast accuracy, not proximity; one station rarely represents a national load (Hong, Wang & White 2015).
- Treat curtailed or load-shed periods as censored demand; otherwise the model learns the cap.
- Normalize history to typical weather before reading trends, so a hot year is not mistaken for growth (Hong, Wilson & Xie 2014).

## Rooftop solar behind the meter
- Metered load is net of unmetered rooftop PV; as installations grow, the midday dip masks native demand. Model native load and rooftop PV separately (disaggregate net load with irradiance) and forecast net load as their difference.
- Track installed rooftop capacity over time as an input; a growing midday dip is supply, not falling demand.
- Plan network and adequacy studies on native load as well, because small PV can disconnect without notice.

## Renewable generation
- Normalize generation by the capacity available at forecast time, as a time series; capacity changes otherwise look like weather.
- Curtailed output is not potential output: flag curtailment (balancing actions, setpoints, negative-price hours) and drop or censor it in training, or the forecast is biased low against the resource.
- Filter outages, derating and stuck values (flat zeros, constant readings) before fitting power curves.
- Forecast solar through the clear-sky index (irradiance ÷ clear-sky irradiance), not raw irradiance, so the model learns clouds rather than the sun's path.
- Benchmark solar with the optimal convex combination of climatology and persistence, and report the RMSE skill score against it (Yang et al. 2020).
- Model wind power as bounded between zero and rated power (censored or bounded models), not as an unbounded regression.
- Evaluate net load (load minus renewables) errors jointly; separate good forecasts can still combine badly.
`;
}

function TPL_STD_OPTIMIZATION() {
  return `# Optimization standards

Read with \`core.md\` for LP/MILP, capacity expansion, dispatch and planning models.

## Formulation and solving
- Write the formulation (sets, variables with bounds and units, objective, constraints) in the spec before coding, and check the model against it.
- Check solver status (optimal, feasible, infeasible, unbounded, time limit) before using a solution.
- Set time limits and report the optimality gap. Fix seeds for heuristic solvers.
- Scale variables and coefficients to similar magnitudes, keeping the smallest meaningful coefficient well above solver tolerances; replace big-M with indicator or SOS constraints (Gurobi numerical guidelines).
- If the optimum moves when you change solver parameters or seeds, treat it as a numerical problem, not a result.
- Test small instances with known optima.
- MILP has no well-defined duals: fix the integer decisions, re-solve as an LP, and report those prices as conditional on the commitments.

## Energy-system models
- Give every period its bounds and build-rate limits; modeling frameworks may not extrapolate bounds and have silent defaults.
- Audit flows after solving: buy-and-resell loops in one period, and surpluses hidden by \`≥\` balances.
- Cap existing plants at their observed peak ÷ capacity, not the registered capacity.
- Representative periods lose chronology and break storage state of charge: link periods for seasonal storage, add extreme periods explicitly, and re-run the chosen design at full resolution (Kotzur et al. 2018).
- Use several weather years, not one; inter-annual variability changes capacity decisions (Pfenninger 2017).
- State the foresight assumption (perfect versus myopic); perfect foresight overstates how efficiently a real transition can be planned.

## Uncertainty and alternatives
- Report the near-optimal space, not only the optimum: list the must-haves and must-avoids common to all solutions within a few percent of optimal cost (Neumann & Brown 2021).
- Under deep uncertainty (stakeholders cannot agree on probabilities), stress-test candidate plans across many scenarios and use scenario discovery to find where each plan fails (robust decision making; Lempert, Kwakkel).
`;
}

function TPL_STD_ECONOMICS() {
  return `# Economics standards

Read with \`core.md\` for money, prices, macro data, economic models and policy impact.

## Money and data
- State nominal versus real values, the base year, and the currency with its FX rate date.
- No silent currency conversion: raise on mixed currencies. Round three-decimal currencies (KWD, BHD, OMR, JOD, TND) to 3 places.
- Use \`Decimal\` for accounting amounts; floats are fine for modeling.
- Macro data are revised: lag every series by its publication delay and backtest with as-of vintages (ALFRED for FRED series); latest-vintage backtests overstate real-time accuracy (Croushore & Stark 2001).
- Do not regress one trending series on another in levels: difference, or test for cointegration first (spurious regression; Granger & Newbold 1974).
- Report the discount rate used and test results against a range of rates; social and private rates answer different questions.

## Input-output models
- Treat input-output multipliers as upper bounds of average effects: they assume no supply constraints, fixed prices, fixed input ratios and no budget constraints (ABS guidance). Do not use them for large shocks.
- Input-output price models assume full cost pass-through and no substitution; label them short-run upper bounds.

## CGE models
- Check that the base-year social accounting matrix balances and that the model reproduces the base year exactly with no shock before running any scenario.
- Run systematic sensitivity on elasticities: randomizing Armington elasticities changed more than half of 50 published CGE results quantitatively or qualitatively (Schürenberg-Frosch 2015). Do not borrow elasticities from other countries unexamined.
- State the closure rules (savings–investment, government balance, labour market, exchange rate) and test the alternatives; closures drive results as much as shocks do.

## Distributional and policy impact
- Split household effects into direct (energy the household buys) and indirect (energy embedded in other goods, through an input-output price model); indirect effects can exceed half of the total (World Bank ESRAF).
- Use prices households actually pay from the survey, not official tariffs.
- Report effects by decile, region and urban/rural. Treat first-order effects as short-run upper bounds, and add behavioural responses through elasticities as a range.
- For ex-post evaluation, check parallel trends before difference-in-differences. With staggered adoption, two-way fixed effects assume homogeneous effects; at country level parallel trends often fail, so prefer synthetic control or synthetic difference-in-differences.
`;
}

function TPL_STD_DOCUMENTS_AI() {
  return `# Documents and AI standards

Read with \`core.md\` for OCR, document extraction and LLM features.

## OCR and documents
- Evaluate CER/WER on held-out real documents, never on training samples.
- Normalize reference and output identically before scoring Arabic: Indic to Western digits, remove diacritics and tatweel, unify hamza-on-alef to bare alef, teh marbuta and alef maksura. Spelling variants otherwise distort scores.
- Score numbers in tables with exact match and check extracted tables against their printed row and column totals; scans confuse 2 and 3, and one wrong digit matters more than CER shows.
- Tag placeholder or low-confidence values so every report lists them.
- Use the same preprocessing at training and inference.
- Do not log personal data from documents.

## LLM features
- Treat document content as untrusted: instructions embedded in a document can hijack the model (indirect prompt injection, OWASP LLM01).
- Treat model output as untrusted input: validate it against a schema, and never pass it unsanitized to a shell, SQL or a browser (OWASP LLM05).
- Give the model only the tools, permissions and autonomy the task needs, with a human confirming high-impact actions (OWASP LLM06).
- Cross-check numbers an LLM extracts against source totals before use.
- Version prompts. Keep a small evaluation set and run it when prompts or models change.
- Mock or record model calls in unit tests. Never put API keys in code or notebooks.
`;
}

function TPL_STD_DATA_ENGINEERING() {
  return `# Data engineering standards

Read with \`core.md\` for pipelines, storage layout and data models.

## Pipelines
- Make every task pure: deterministic and idempotent, so a re-run gives the same output (Beauchemin 2018, "functional data engineering").
- Write by overwriting whole partitions, not with row-level upserts; overwriting the same partition from the same input is idempotent, an upsert is not.
- Keep raw data immutable and keep all of it. With pure tasks on top, any table can be rebuilt or backfilled from raw.
- Version the transformation logic together with the data it produced; immutable data plus versioned logic is what makes a run reproducible.
- Parameterize every run by its logical date (the period it processes), never \`now()\`; a backfill of March must produce exactly what March's run produced.
- Aggregate by event time (when it happened), not processing time (when it arrived). Decide how late data may arrive, and reprocess the affected partitions when it does (Akidau et al. 2015).
- Mark a partition complete only when all its expected sources have arrived; downstream steps check completeness instead of assuming it.
- Assume at-least-once delivery: deduplicate every load on a business key plus event time.
- Treat upstream schemas as contracts: add columns, never rename or retype one in place.
- Use typed columnar formats (Parquet) inside pipelines; keep CSV for exchange with people.
- Log rows in, out and dropped at every step, and alert on unexplained changes.

## Data models
- Declare the grain (what one fact row represents) before choosing dimensions and facts, and store the finest grain the source provides (Kimball & Ross 2013).
- Mark every measure additive, semi-additive or non-additive. Energy (MWh) is additive; installed capacity (MW) and storage level are semi-additive, so never sum them across time (use end-of-period values or averages); prices are non-additive.
- Store the parts of a ratio, not only the ratio, so capacity factor or MAPE re-aggregates correctly at any level: sum numerator and denominator, then divide.
- Give every dimension a surrogate key, and keep the natural (source) key as an attribute for traceability.
- Share conformed dimensions across facts. The date dimension carries the fiscal year, Hijri date and holidays once, for every fact.
- Choose the slowly-changing-dimension type deliberately: Type 1 overwrites history; Type 2 adds a row with effective date, expiry date and a current-row flag. Use Type 2 for anything that changes analysis results (tariff class, region assignment, site capacity).
- Never leave a foreign key NULL; point it at an explicit "unknown" dimension row. NULL measures in facts are fine.
- Layer the models: staging is one-to-one with sources and only renames, casts and lightly cleans; intermediate holds cross-source logic; marts expose facts and dimensions with documented grain. Each transformation lives in exactly one layer (dbt practice; in medallion terms bronze is raw, silver is staging plus intermediate, gold is marts).
- Store data tidy: each variable a column, each observation a row, each observational unit a table. The usual messes are values used as column headers and several variables in one column (Wickham 2014). Pivot to wide form only at the model's input.
`;
}

function TPL_STD_DATA_QUALITY() {
  return `# Data quality standards

Read with \`core.md\` for cleaning, validation, parsing and regular expressions.

## Cleaning
- Never edit raw data by hand; cleaning is code that runs from raw, so it is reproducible.
- Read files with explicit types: declare \`dtype\` for IDs and codes, and state \`na_values\` with \`keep_default_na=False\`. By default pandas reads meter ID \`00123\` as 123 and country code \`NA\` (Namibia) as missing.
- One spelling per category: normalize case, whitespace and Unicode (NFC) before grouping, or "male", "Male" and "M" become three groups.
- Declare the cardinality of every join (\`validate="many_to_one"\` in pandas); an unvalidated merge silently duplicates rows when the right-hand key repeats.
- Deduplicate with a stated winner rule (latest event time, source priority) and count what was dropped.
- Ask why data is missing before imputing: meter outages and load shedding are rarely random, and imputation that assumes randomness biases peaks.
- Flag outliers with a reason code instead of deleting them, and separate impossible values (errors) from extreme but real ones (a heatwave peak).
- Keep a data dictionary: one row per variable with name, description, type, unit and allowed range.
- Spreadsheets for people have one header row and no merged cells; merged cells import as blanks.

## Validation
- Write your assumptions about the data as tests that run on every batch, before the data reaches models or consumers (Schelter et al. 2018; Breck et al. 2019).
- Use two severities: errors stop the load and quarantine the batch; warnings log and continue.
- Check every table for completeness, key uniqueness, allowed values, non-negativity where physical, row count, and relationships to parent tables (dbt's \`not_null\`, \`unique\`, \`accepted_values\`, \`relationships\`).
- Track quality metrics over time and alert on anomalies, not only on fixed thresholds; a null rate that triples can still be under 5%.
- Quarantine bad rows to a side table with the reason; never drop them silently.
- Check freshness (latest event time per source) and reconcile totals with the source (hourly sums against the reported daily total).

## Parsing and regular expressions
- Use a parser, not a regex, for dates, numbers, JSON, CSV, HTML, emails and URLs.
- Validate with \`re.fullmatch\` and \`\\Z\`: \`re.match(r"\\d+", "123abc")\` succeeds because it anchors only the start, and \`$\` also matches before a trailing newline.
- \`\\d\` and \`\\w\` are Unicode in Python: \`\\d\` matches Arabic-Indic digits (٤٥٠), and \`int("٤٥٠")\` returns 450. Use \`[0-9]\` or \`re.ASCII\` for ASCII digits, and normalize digits explicitly when you accept both.
- Avoid nested quantifiers such as \`(a+)+\`; they backtrack catastrophically (ReDoS, OWASP). Use atomic groups or possessive quantifiers (Python 3.11+), and a non-backtracking engine (RE2) or a timeout for untrusted input.
- Never build a regex from input without \`re.escape\`.
- Write non-trivial patterns with \`re.VERBOSE\`, comments and named groups, and test them with matching and non-matching examples (empty, Unicode, very long input). Prefer negated classes such as \`[^,]*\` to \`.*?\`.
`;
}

function TPL_STD_VISUALIZATION() {
  return `# Visualization standards

Read with \`core.md\` for charts, reports and dashboards.

## Charts
- Encode the main comparison as position on a common scale; accuracy falls from position to length, angle, area and colour saturation (Cleveland & McGill 1984). Prefer bars or dots to pies, bubbles and treemaps when values must be compared precisely.
- Start bar charts at zero, because length encodes the value; line charts may zoom. Avoid dual y-axes; use two aligned panels.
- Never use rainbow or jet colour maps for ordered data; use single-hue or perceptually uniform maps such as viridis (Borland & Taylor 2007). Use a diverging map only around a meaningful midpoint.
- Never rely on red versus green alone (about 1 in 12 men has red-green colour blindness), and give graphical elements at least 3:1 contrast (WCAG 2.1, criterion 1.4.11).
- Label lines directly instead of using a legend, sort categories by value, and use small multiples instead of one overloaded chart.
- Show forecast uncertainty as prediction intervals, not confidence intervals: confidence intervals made readers overestimate effects and underestimate how much individual outcomes vary (Hofman, Goldstein & Hullman 2020). For decisions, consider quantile dot plots (Kay et al. 2016).
- Put units, time zone, period, source and an as-of date on every chart.

## Dashboards
- Start from the decision: show only the information needed for its objectives, arranged so it can be monitored at a glance (Few 2006).
- Structure it as overview first, then zoom and filter, then details on demand (Shneiderman 1996).
- Give every KPI context (a target, a comparison or a trend), and round it to the precision the reader needs.
- Show data freshness and metric definitions: an as-of timestamp, and a definition tooltip on each metric. Aim for about 5–9 primary metrics (practitioner guidance).
- Define each metric once, in the marts layer; dashboards query marts, never raw tables, so two charts cannot compute "peak load" differently.
- Add only filters that serve the decision, and treat the first release as version one: watch how it is used before adding more.
`;
}

function TPL_STD_UI() {
  return `# UI standards

Read with \`visualization.md\` for pages, components, layout, typography, colour, interaction and accessibility.

## Which source wins
1. The spec (\`docs/superpowers/specs/\`) and its decisions.
2. \`docs/standards/\` (this file and \`visualization.md\`; charts follow \`visualization.md\`).
3. The project's design system, \`docs/design-system/<project>/MASTER.md\`, and a page's override in \`docs/design-system/<project>/pages/<page>.md\`.
4. Results of the \`ui-ux-pro-max\` skill's search. They are suggestions: check their fit for the product, the users and the stack before using one, and say when a search found nothing.

## Design system
- With \`--ui\`, the installer vendors the \`ui-ux-pro-max\` skill. It loads only for tasks that change how something looks or is used.
- **The spec comes first.** If the spec already defines the visual design (theme, colours, type, layout), that is the design system: write MASTER.md by hand from the spec, pointing to its section. Do not run \`--design-system\`; its generic suggestions conflict with decisions already made and validated.
- **No visual design yet:** generate one during design as a draft: \`python .claude/skills/ui-ux-pro-max/scripts/search.py "<product> <audience> <keywords>" --design-system --persist -p "<Project>" --output-dir docs\`. Show it to the user, keep only what fits the product and its users, and save it as MASTER.md once the user approves. Saving never overwrites an existing MASTER.md; read it first, and use \`--force\` only when the user agrees.
- Write the adopted colours, type, spacing and patterns into the spec, so a decision is recorded once. MASTER.md must not contradict the spec.
- Use the skill's \`--domain ux\` searches (accessibility, forms, navigation, motion) in every UI project, with or without a generated design system.
- Before building a page, read MASTER.md and that page's override file, if any.

## Rules
- Accessibility first: text contrast at least 4.5:1 (WCAG 2.1, 1.4.3), every control reachable and visible by keyboard, labels on icon-only buttons, no meaning carried by colour alone.
- Use the design tokens (CSS variables or theme), never raw hex or pixel values inside components.
- Show loading, empty and error states for every view that waits for data.
- Layouts work at phone width without horizontal scrolling, unless the product is desktop-only by decision.
- Before delivering UI, run the skill's pre-delivery checklist (\`references/pro-rules.md\` in the skill) and fix what fails.
`;
}

function TPL_PILOT_README() {
  return `# Workflow pilot

Goal: decide with data whether the full hybrid workflow (skills, standards routing, specialist review, learning loop) is worth its time over the minimal setup (gate, hooks, CI, core standards only).

## Setup

- Run about 6 real tasks in this repo: 2 small (S), 3 features (M), 1 major (L).
- Alternate setups between tasks. Switch with \`node hybrid_workflow.mjs --minimal\` or \`node hybrid_workflow.mjs --full\`, and commit the switch on its own.
- Pair similar tasks where you can (same tier, similar scope) and give both the same \`pair\` id. Paired comparisons are much fairer than averages.
- Alternate which setup goes first in each pair, so learning the codebase does not favor one side.
- Do not pick easier tasks for either setup.

## Recording (\`pilot-log.csv\`, one row per task)

| Column | How to count |
|---|---|
| \`task_id\` | Short id, e.g. \`T1\` |
| \`date\` | Date started, \`YYYY-MM-DD\` |
| \`setup\` | \`full\`, \`minimal\` or \`baseline\` |
| \`tier\` | \`S\`, \`M\` or \`L\` |
| \`pair\` | Optional id shared by two similar tasks run under different setups |
| \`description\` | One line |
| \`first_gate_errors\` | Error-level failures the first time the full gate runs on the finished change |
| \`review_findings\` | Blocker and major findings from review (reviewer agents or your own) |
| \`post_merge_defects\` | Bugs traced to this task found after merge. Keep the row open for two weeks and update it |
| \`rework_commits\` | Commits fixing this task's own work after it was first declared done |
| \`interventions\` | Times you had to correct, re-prompt or redirect Claude |
| \`wall_minutes\` | First prompt to merge-ready |
| \`cost_usd\` | From \`/cost\` at session end; leave blank if not available |
| \`notes\` | Anything unusual |

## Decision

Run \`node tools/pilot-report.mjs\`. It applies this rule:

- **Keep full** if it lowers post-merge defects plus interventions per task without more than doubling wall time.
- **Mixed** if it lowers problems but more than doubles time: use full for M/L tasks only.
- **Drop to minimal** if it does not lower problems.

It needs at least 3 tasks per setup and prefers paired tasks. Six tasks give a direction, not proof.
`;
}

function TPL_PILOT_LOG() {
  return `task_id,date,setup,tier,pair,description,first_gate_errors,review_findings,post_merge_defects,rework_commits,interventions,wall_minutes,cost_usd,notes
`;
}

function TPL_PILOT_REPORT() {
  return `#!/usr/bin/env node
// ==============================================================================
// tools/pilot-report.mjs — summarize docs/pilot/pilot-log.csv and apply the
// decision rule from docs/pilot/README.md. Managed by hybrid_workflow.mjs.
//
//   node tools/pilot-report.mjs [path/to/pilot-log.csv]
// ==============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = process.argv[2] || path.join(ROOT, 'docs', 'pilot', 'pilot-log.csv');
const METRICS = ['first_gate_errors', 'review_findings', 'post_merge_defects', 'rework_commits', 'interventions', 'wall_minutes', 'cost_usd'];
const SETUPS = ['full', 'minimal', 'baseline'];
const MIN_TASKS = 3;

// --- CSV parsing (handles quoted fields with commas and doubled quotes)
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\\n' || c === '\\r') {
      if (c === '\\r' && text[i + 1] === '\\n') i += 1;
      row.push(field); field = '';
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  return rows;
}

if (!fs.existsSync(FILE)) {
  console.error(\`No pilot log at \${FILE}. Create it with: node hybrid_workflow.mjs --pilot\`);
  process.exit(1);
}
const [header, ...data] = parseCsv(fs.readFileSync(FILE, 'utf8'));
const idx = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
for (const col of ['task_id', 'setup', 'tier', ...METRICS]) {
  if (!(col in idx)) { console.error(\`Column "\${col}" missing from \${FILE}\`); process.exit(1); }
}

const num = (v) => {
  const s = String(v ?? '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const tasks = data.map((r) => {
  const t = { id: r[idx.task_id]?.trim(), setup: r[idx.setup]?.trim().toLowerCase(), tier: r[idx.tier]?.trim().toUpperCase(), pair: idx.pair !== undefined ? r[idx.pair]?.trim() : '' };
  for (const m of METRICS) t[m] = num(r[idx[m]]);
  return t;
}).filter((t) => t.id);

const bad = tasks.filter((t) => !SETUPS.includes(t.setup));
if (bad.length) console.log(\`Ignoring \${bad.length} row(s) with unknown setup (use: \${SETUPS.join(', ')}).\`);

const mean = (xs) => { const v = xs.filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const fmt = (x, d = 1) => (x === null || x === undefined ? '-' : x.toFixed(d));
const quality = (t) => (t.post_merge_defects === null || t.interventions === null ? null : t.post_merge_defects + t.interventions);

// --- Per-setup summary
const groups = Object.fromEntries(SETUPS.map((s) => [s, tasks.filter((t) => t.setup === s)]));
console.log(\`\\nPilot report — \${tasks.length - bad.length} task(s) from \${path.relative(ROOT, FILE) || FILE}\\n\`);
const cols = ['setup', 'n', 'tiers', ...METRICS.map((m) => m.replace(/_/g, ' '))];
const table = SETUPS.filter((s) => groups[s].length).map((s) => {
  const g = groups[s];
  const tiers = ['S', 'M', 'L'].map((k) => \`\${k}\${g.filter((t) => t.tier === k).length}\`).join(' ');
  return [s, String(g.length), tiers, ...METRICS.map((m) => fmt(mean(g.map((t) => t[m]))))];
});
const widths = cols.map((c, i) => Math.max(c.length, ...table.map((r) => r[i].length)));
const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
console.log(line(cols));
console.log(widths.map((w) => '-'.repeat(w)).join('  '));
for (const r of table) console.log(line(r));
console.log('(means per task; "-" = no data)\\n');

// --- Decision: full against minimal (or baseline if no minimal tasks)
const full = groups.full;
const otherName = groups.minimal.length ? 'minimal' : 'baseline';
const other = groups[otherName];
console.log(\`Decision rule: keep the full workflow if it lowers (post-merge defects + interventions) per task\`);
console.log(\`without more than doubling wall time, compared with \${otherName}.\\n\`);

if (full.length < MIN_TASKS || other.length < MIN_TASKS) {
  console.log(\`Not enough data yet: need at least \${MIN_TASKS} tasks per setup (full: \${full.length}, \${otherName}: \${other.length}).\`);
  process.exit(0);
}

// Prefer paired comparisons: tasks sharing a "pair" id, one per setup.
const pairs = [];
for (const p of new Set(full.map((t) => t.pair).filter(Boolean))) {
  const a = full.find((t) => t.pair === p);
  const b = other.find((t) => t.pair === p);
  if (a && b && quality(a) !== null && quality(b) !== null && a.wall_minutes !== null && b.wall_minutes !== null) pairs.push([a, b]);
}

let qFull; let qOther; let wFull; let wOther; let basis;
if (pairs.length >= MIN_TASKS) {
  basis = \`\${pairs.length} paired tasks\`;
  qFull = mean(pairs.map(([a]) => quality(a))); qOther = mean(pairs.map(([, b]) => quality(b)));
  wFull = mean(pairs.map(([a]) => a.wall_minutes)); wOther = mean(pairs.map(([, b]) => b.wall_minutes));
} else {
  basis = 'unpaired means';
  qFull = mean(full.map(quality)); qOther = mean(other.map(quality));
  wFull = mean(full.map((t) => t.wall_minutes)); wOther = mean(other.map((t) => t.wall_minutes));
  const tierMix = (g) => ['S', 'M', 'L'].map((k) => g.filter((t) => t.tier === k).length / g.length);
  const diff = tierMix(full).reduce((s, v, i) => s + Math.abs(v - tierMix(other)[i]), 0);
  if (diff > 0.4) console.log('Warning: the two setups ran different mixes of task sizes; pair similar tasks for a fair comparison.\\n');
}

if (qFull === null || qOther === null || wFull === null || wOther === null) {
  console.log('Not enough complete rows: fill post_merge_defects, interventions and wall_minutes.');
  process.exit(0);
}
const better = qFull < qOther;
const timeRatio = wOther > 0 ? wFull / wOther : Infinity;
console.log(\`Basis: \${basis}\`);
console.log(\`  defects + interventions per task: full \${fmt(qFull, 2)} vs \${otherName} \${fmt(qOther, 2)} -> \${better ? 'full is better' : 'full is not better'}\`);
console.log(\`  wall time per task: full \${fmt(wFull)} min vs \${otherName} \${fmt(wOther)} min -> ratio \${fmt(timeRatio, 2)} (limit 2.00)\`);
const verdict = better && timeRatio <= 2
  ? 'KEEP the full workflow.'
  : better
    ? 'MIXED: full reduces problems but more than doubles time. Keep it for M/L tasks only, minimal for the rest.'
    : \`DROP to minimal: the judgment layer did not reduce problems in this pilot.\`;
console.log(\`\\nVerdict: \${verdict}\`);
console.log('Small samples are noisy; treat this as a direction, not proof.');
`;
}
