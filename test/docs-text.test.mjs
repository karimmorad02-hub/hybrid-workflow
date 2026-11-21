import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { HW, fullInstall, makeRepo, read, runInstaller } from './helpers.mjs';

test('--help lists --local and the record skill', () => {
  const r = runInstaller(makeRepo(), ['--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /--local /);
  assert.match(r.out, /implementation-record/);
});

test('the manual documents records, the site, the two checks and the new rule', () => {
  const manual = read(fullInstall(), 'docs/workflow/HOW_TO_RUN.md');
  for (const phrase of [
    'implementation-record', 'docs/implementation/', 'impl-record', 'docs-build', '--docs-build',
    'Zensical', '[docs-ok]', 'verify_before_reporting', '--local', 'never published',
  ]) {
    assert.ok(manual.includes(phrase), `manual lacks: ${phrase}`);
  }
});

test('the CLAUDE.md block points to the records', () => {
  const claude = read(fullInstall(), 'CLAUDE.md');
  assert.match(claude, /Implementation records: `docs\/implementation\/`.*`implementation-record` skill/);
});

test('the minimal CLAUDE.md block does not mention records', () => {
  const repo = makeRepo();
  runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.doesNotMatch(read(repo, 'CLAUDE.md'), /implementation-record/);
});

test('the user guide describes what the installer now does', () => {
  const guide = fs.readFileSync(path.join(HW, 'Hybrid Workflow Setup and User Guide.md'), 'utf8');
  for (const phrase of [
    'implementation-record', 'docs/implementation/', 'impl-record', 'docs-build', '--docs-build',
    'Zensical', '[docs-ok]', 'verify_before_reporting', '--local', 'updated Nov 21, 2026',
  ]) {
    assert.ok(guide.includes(phrase), `guide lacks: ${phrase}`);
  }
});

test('the manual and the user guide explain slice diagrams', () => {
  const manual = read(fullInstall(), 'docs/workflow/HOW_TO_RUN.md');
  const guide = fs.readFileSync(path.join(HW, 'Hybrid Workflow Setup and User Guide.md'), 'utf8');
  for (const [name, text] of [['manual', manual], ['guide', guide]]) {
    assert.ok(text.includes('docs/implementation/diagrams/'), `${name} lacks the diagrams folder`);
    assert.ok(text.includes('only the person drawing needs Archify'), `${name} lacks who needs Archify`);
  }
});
