// Test helpers: run the installer and the generated gate in throwaway repositories.
// Nothing here touches the real home folder or any real repository.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const INSTALLER = path.join(HW, 'hybrid_workflow.mjs');
const CACHE = path.join(HW, 'test', '.cache', 'skills');
const VENDORED = ['to-tickets', 'setup-matt-pocock-skills', 'triage', 'handoff'];

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  NO_COLOR: '1',
};

const created = [];
process.on('exit', () => {
  for (const d of created) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix) {
  // realpath: on Windows os.tmpdir() can be an 8.3 short path, which git reports differently.
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.push(d);
  return d;
}

export function git(repo, ...args) {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed (${r.status}): ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

export function write(repo, rel, content) {
  const p = path.join(repo, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

export const read = (repo, rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
export const has = (repo, rel) => fs.existsSync(path.join(repo, rel));

export function commitAll(repo, message) {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

// A repo with one commit on `main`. By default it is left on a feature branch `feat/x`.
export function makeRepo({ python = false, onMain = false, defaultBranch = 'main' } = {}) {
  const repo = tempDir('hw-test-');
  git(repo, 'init', '-q', '-b', defaultBranch);
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  if (python) {
    write(repo, 'src/app.py', 'VALUE = 1\n');
    commitAll(repo, 'add app');
  }
  if (!onMain) git(repo, 'switch', '-q', '-c', 'feat/x');
  return repo;
}

function run(file, args, cwd, env) {
  const merged = { ...process.env, ...GIT_ENV };
  if ('PATH' in env) {
    // Windows names the variable "Path"; drop every spelling so the override is the only one.
    for (const k of Object.keys(merged)) if (k.toUpperCase() === 'PATH') delete merged[k];
  }
  const r = spawnSync(process.execPath, [file, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...merged, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

export const runInstaller = (repo, args = [], env = {}) => run(INSTALLER, args, repo, env);
export const runGate = (repo, args = [], env = {}) => run(path.join(repo, 'tools', 'quality-gate.mjs'), args, repo, env);

// Third-party skills are fetched from GitHub on a first full install. Cache them once so
// the other full-mode tests run offline.
export function seedVendored(repo) {
  if (!fs.existsSync(CACHE)) return false;
  fs.cpSync(CACHE, path.join(repo, '.claude', 'skills'), { recursive: true });
  return true;
}

export function saveVendored(repo) {
  if (fs.existsSync(CACHE)) return;
  const src = path.join(repo, '.claude', 'skills');
  if (!VENDORED.every((s) => fs.existsSync(path.join(src, s))) || !fs.existsSync(path.join(src, 'VENDORED.json'))) return;
  for (const s of VENDORED) fs.cpSync(path.join(src, s), path.join(CACHE, s), { recursive: true });
  fs.copyFileSync(path.join(src, 'VENDORED.json'), path.join(CACHE, 'VENDORED.json'));
}

// The opt-in ui-ux-pro-max skill (--ui) is cached separately, so only the tests that ask
// for it get it.
const UI_CACHE = path.join(HW, 'test', '.cache', 'ui-skill', 'ui-ux-pro-max');

export function seedUiSkill(repo) {
  if (!fs.existsSync(UI_CACHE)) return false;
  fs.cpSync(UI_CACHE, path.join(repo, '.claude', 'skills', 'ui-ux-pro-max'), { recursive: true });
  return true;
}

export function saveUiSkill(repo) {
  if (fs.existsSync(UI_CACHE)) return;
  const src = path.join(repo, '.claude', 'skills', 'ui-ux-pro-max');
  if (!fs.existsSync(path.join(src, 'VENDORED.json'))) return;
  fs.cpSync(src, UI_CACHE, { recursive: true });
}

// A full-mode install in a fresh repo, committed. Returns the repo path.
export function fullInstall(opts = {}, args = ['--full', '--vcs', 'github']) {
  const repo = makeRepo(opts);
  seedVendored(repo);
  const r = runInstaller(repo, args);
  if (r.code !== 0) throw new Error(`installer failed (${r.code}):\n${r.out}`);
  saveVendored(repo);
  commitAll(repo, 'workflow setup');
  return repo;
}

export function fakeHome() {
  const dir = tempDir('hw-home-');
  return { dir, env: { HOME: dir, USERPROFILE: dir } };
}
