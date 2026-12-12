import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { commitAll, fullInstall, git, has, makeRepo, read, runGate, runInstaller, write } from './helpers.mjs';

const PIN = '0.0.73';
const ONLY = ['--only', 'docs-build'];

test('full mode scaffolds the site config and a landing page', () => {
  const repo = fullInstall();
  const toml = read(repo, 'zensical.toml');
  assert.match(toml, /^\[project\]$/m);
  assert.match(toml, new RegExp(`^site_name = "${path.basename(repo)}"$`, 'm'));
  assert.match(toml, /^docs_dir = "docs"$/m);
  assert.match(toml, /^site_dir = "site"$/m);
  assert.match(toml, /exclude_docs = """\nstandards\/templates\/\n"""/);
  assert.match(toml, /not_in_nav = """\nsuperpowers\/plans\/\n"""/);

  const index = read(repo, 'docs/index.md');
  for (const link of ['implementation/README.md', 'standards/README.md', 'LESSONS.md', 'workflow/HOW_TO_RUN.md']) {
    assert.ok(index.includes(`(${link})`), `landing page lacks a link to ${link}`);
  }
  assert.ok(read(repo, '.gitignore').split('\n').includes('/site/'));

  const cfg = JSON.parse(read(repo, 'tools/quality-gate.config.json'));
  assert.equal(cfg.versions.zensical, PIN);
  assert.equal(cfg.checks['docs-build'].level, 'warn');
  assert.equal(cfg.checks['docs-build'].requires, 'zensical.toml');
  assert.match(cfg.checks['docs-build'].cmd, /^uvx zensical@\{zensical\} build .*--strict/);
  assert.ok(!cfg.quick.includes('docs-build'));
});

test('the installer reports the site config in its diagnostics', () => {
  const r = runInstaller(makeRepo(), ['--full', '--vcs', 'none']);
  assert.match(r.out, /PASS\] docs site config/);
});

test('a second run after a build leaves the working tree clean', () => {
  const repo = fullInstall();
  assert.equal(runGate(repo, ['--docs-build']).code, 0);
  assert.ok(has(repo, 'site/index.html'));
  runInstaller(repo, ['--vcs', 'github']);
  assert.equal(git(repo, 'status', '--porcelain'), '', 'site/ must be ignored and nothing else changed');
});

test('minimal mode writes no site config or landing page', () => {
  const repo = makeRepo();
  runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.ok(!has(repo, 'zensical.toml'));
  assert.ok(!has(repo, 'docs/index.md'));
});

test('an existing zensical.toml and landing page are kept', () => {
  const repo = makeRepo();
  write(repo, 'zensical.toml', '[project]\nsite_name = "Mine"\n');
  write(repo, 'docs/index.md', '# Mine\n');
  runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.equal(read(repo, 'zensical.toml'), '[project]\nsite_name = "Mine"\n');
  assert.equal(read(repo, 'docs/index.md'), '# Mine\n');
});

test('with mkdocs.yml present no Zensical scaffold is written, and the output says why', () => {
  const repo = makeRepo();
  write(repo, 'mkdocs.yml', 'site_name: Mine\n');
  const r = runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  assert.ok(!has(repo, 'zensical.toml'));
  assert.ok(!has(repo, 'docs/index.md'));
  assert.match(r.out, /mkdocs\.yml/);
});

test('the scaffold builds, and plans are built but stay out of the navigation', () => {
  const repo = fullInstall();
  write(repo, 'docs/superpowers/plans/2026-01-01-thing.md', '# Thing plan\n');
  write(repo, 'docs/superpowers/specs/2026-01-01-thing-design.md', '# Thing design\n\nPlan: [thing](../plans/2026-01-01-thing.md)\n');
  commitAll(repo, 'spec and plan');

  const check = runGate(repo, ONLY);
  assert.match(check.out, /\[PASS\] docs-build/, check.out);

  const build = runGate(repo, ['--docs-build']);
  assert.equal(build.code, 0, build.out);
  const home = read(repo, 'site/index.html');
  assert.ok(has(repo, 'site/superpowers/plans/2026-01-01-thing/index.html'), 'plan page should be built');
  assert.ok(home.includes('Thing design'), 'spec should be in the navigation');
  assert.ok(!home.includes('Thing plan'), 'plan should not be in the navigation');
});

test('a broken link warns in the gate, and the site is still built', () => {
  const repo = fullInstall();
  write(repo, 'docs/notes.md', '# Notes\n\nSee [the missing page](missing-page.md).\n');
  commitAll(repo, 'notes');

  const check = runGate(repo, ONLY);
  assert.equal(check.code, 0, check.out); // warn level
  assert.match(check.out, /\[WARN\] docs-build/);
  assert.doesNotMatch(check.out, /\x1b\[/, 'gate output should carry no colour codes when piped');

  const build = runGate(repo, ['--docs-build']);
  assert.equal(build.code, 0, build.out);
  assert.ok(has(repo, 'site/notes/index.html'));
});

test('a broken site config fails the build and warns in the gate', () => {
  const repo = fullInstall();
  write(repo, 'zensical.toml', '[project\nsite_name = \n');
  assert.notEqual(runGate(repo, ['--docs-build']).code, 0);
  assert.match(runGate(repo, ONLY).out, /\[WARN\] docs-build/);
});

test('--docs-build without a site config does nothing and succeeds', () => {
  const repo = makeRepo();
  runInstaller(repo, ['--minimal', '--vcs', 'none']);
  const r = runGate(repo, ['--docs-build']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /nothing to build/);
});

test('with uv missing the check is skipped locally and fails in CI', () => {
  const repo = fullInstall();
  const env = { PATH: path.dirname(process.execPath) }; // node only: no uv, no git
  const local = runGate(repo, ONLY, env);
  assert.equal(local.code, 0, local.out);
  assert.match(local.out, /\[SKIP\] docs-build.*not installed/);
  const ci = runGate(repo, [...ONLY, '--ci'], env);
  assert.equal(ci.code, 1, ci.out);
  assert.match(ci.out, /\[FAIL\] docs-build/);
});

test('the GitHub CI template builds and uploads the site', () => {
  const repo = fullInstall();
  const ci = read(repo, '.github/workflows/quality-gate.yml');
  assert.match(ci, /\n  docs:\n/);
  assert.match(ci, /run: node tools\/quality-gate\.mjs --docs-build/);
  assert.match(ci, /name: docs-site\n\s+path: site\n/);
  assert.equal(ci.match(/astral-sh\/setup-uv@c18668ad3cf93ea998bef934396af7bb5c839dc7 {2}# v10\.2\.0/g).length, 2);
});

test('the GitLab CI template builds the site and keeps it as an artifact', () => {
  const repo = fullInstall({}, ['--full', '--vcs', 'gitlab']);
  const ci = read(repo, 'ci/hybrid-quality-gate.gitlab-ci.yml');
  assert.match(ci, /\nhybrid-docs:\n/);
  assert.match(ci, /- node tools\/quality-gate\.mjs --docs-build/);
  assert.match(ci, /- site\//);
});
