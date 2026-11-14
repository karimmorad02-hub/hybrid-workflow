import assert from 'node:assert/strict';
import test from 'node:test';

import { commitAll, fakeHome, fullInstall, git, has, makeRepo, read, runInstaller, seedVendored, write } from './helpers.mjs';

const SKILL = '.claude/skills/implementation-record/SKILL.md';
const INDEX = 'docs/implementation/README.md';

test('full mode installs the record skill and the index', () => {
  const repo = fullInstall();
  assert.ok(has(repo, SKILL), 'skill missing');
  assert.ok(has(repo, INDEX), 'index missing');
  const skill = read(repo, SKILL);
  assert.match(skill, /^---\nname: implementation-record\ndescription: .+\n---\n/);
  for (const heading of [
    '**Built:**', '**Method:**', '**Decisions and deviations:**', '**Data and sources:**',
    '**Verification:**', '**Open items:**', '## Summary', '## Questions this record answers',
  ]) {
    assert.ok(skill.includes(heading), `skill lacks ${heading}`);
  }
  for (const phrase of ['Not recorded', 'reconstructed', 'docs/implementation/<slice>.md', '[docs-ok]']) {
    assert.ok(skill.includes(phrase), `skill lacks ${phrase}`);
  }
  assert.match(read(repo, INDEX), /\| Slice \| Status \| Dates \| Record \|/);
});

test('the task template renders as a list, one item per field', () => {
  // Consecutive "**Field:** text" lines with no list marker collapse into one paragraph
  // when the Markdown is rendered.
  const skill = read(fullInstall(), SKILL);
  for (const field of ['Built', 'Method', 'Decisions and deviations', 'Data and sources', 'Verification', 'Open items']) {
    assert.match(skill, new RegExp(`^- \\*\\*${field}:\\*\\* `, 'm'), `${field} is not a list item`);
  }
  assert.match(skill, /\(YYYY-MM-DD, commits abc1234\.\.def5678\)\n\n- \*\*Built:\*\*/);
  // Two spaces in a heading become two hyphens in its GitHub anchor, which breaks in-page links.
  assert.doesNotMatch(skill, /^#+ .*\S {2,}\S/m, 'a heading in the template has a double space');
});

test('the skill makes caveats a required part of the outward-facing text', () => {
  // Reconstructed records stated results while leaving out exceptions, waivers and failed
  // checks that their sources disclosed. The skill has to ask for them explicitly.
  const skill = read(fullInstall(), SKILL);
  assert.match(skill, /^## Known limits and caveats$/m, 'the slice header lacks a caveats section');
  for (const phrase of [
    'full statement of every decision, assumption and open item',
    'disclosed exception',
    'Say "fails" when a check fails',
    'where it comes from',
    'caveats left out',
  ]) {
    assert.ok(skill.includes(phrase), `skill lacks: ${phrase}`);
  }
});

test('the installer reports the record skill and folder in its diagnostics', () => {
  const repo = makeRepo();
  const r = runInstaller(repo, ['--full', '--vcs', 'none']);
  assert.match(r.out, /PASS\] skill: implementation-record/);
  assert.match(r.out, /PASS\] implementation records/);
});

test('a fresh minimal install has neither the skill nor the record folder', () => {
  const repo = makeRepo();
  const r = runInstaller(repo, ['--minimal', '--vcs', 'none']);
  assert.equal(r.code, 0, r.out);
  assert.ok(!has(repo, SKILL));
  assert.ok(!has(repo, 'docs/implementation'));
});

test('switching to minimal removes the skill and keeps the records', () => {
  const repo = fullInstall();
  write(repo, 'docs/implementation/s1.md', '# S1\n');
  commitAll(repo, 'a record');
  const r = runInstaller(repo, ['--minimal']);
  assert.equal(r.code, 0, r.out);
  assert.ok(!has(repo, SKILL), 'skill should be removed in minimal mode');
  assert.ok(has(repo, INDEX), 'index is the user\'s file and must stay');
  assert.equal(read(repo, 'docs/implementation/s1.md'), '# S1\n');
});

test('an edited record index survives a re-run', () => {
  const repo = fullInstall();
  write(repo, INDEX, '# My index\n');
  commitAll(repo, 'edit index');
  runInstaller(repo, ['--vcs', 'github']); // same provider as the first run, or new CI files appear
  assert.equal(read(repo, INDEX), '# My index\n');
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('the hybrid skill routes to the record and carries the adopted rules', () => {
  const repo = fullInstall();
  const skill = read(repo, '.claude/skills/hybrid-workflow/SKILL.md');
  const step = (n) => skill.slice(skill.indexOf(`\n${n}. **`), skill.indexOf(`\n${n + 1}. **`));
  assert.match(step(3), /execution mode/);
  assert.match(step(3), /reads or maps real data/);
  assert.match(step(4), /implementation-record section/);
  assert.match(step(4), /measured durations/);
  assert.match(step(5), /\*\*Mode\.\*\*/);
  assert.match(step(5), /\*\*Real data\.\*\*/);
  assert.match(step(5), /background with a log file/);
  assert.match(step(5), /`implementation-record` skill/);
  assert.match(step(8), /docs\/implementation\/<slice>\.md/);
  assert.match(step(9), /`implementation-record`/);
});

test('the record skill draws a slice diagram through a subagent', () => {
  // A diagram drawn in the main session would load Archify's 16 KB of instructions;
  // the skill hands it to a subagent and keeps its own text short.
  const skill = read(fullInstall(), SKILL);
  assert.match(skill, /^### Draw the slice diagram$/m);
  for (const phrase of [
    'sonnet', 'Do not load the `archify` skill yourself',
    'docs/implementation/diagrams/<slice>.<type>.json', 'docs/implementation/diagrams/<slice>.html',
    '--quality showcase', 'invent nothing', 'At most 12 primary nodes', 'overview.html',
    'under 40 lines', 'SHA-256', 'one line per node, listing its outgoing edges',
    'node <dir>/bin/archify.mjs deliver', 'From the repo root', 'Update the overview: <yes|no>',
    '[See the diagram](diagrams/<slice>.html)', 'link it from `docs/implementation/README.md`', 'keep their caveats',
    '- Diagram: [<slice>](diagrams/<slice>.html)', 'not drawn (<reason>)',
    'never blocks the slice', 'Render again only when the JSON changes',
  ]) assert.ok(skill.includes(phrase), `skill lacks: ${phrase}`);
  assert.match(skill, /^- Diagram: <link> \| not drawn \(<reason>\)$/m, 'slice header lacks the Diagram line');
  const section = skill.split('### Draw the slice diagram')[1].split(/\n## /)[0];
  assert.ok(Buffer.byteLength(section) <= 2000, `diagram section is ${Buffer.byteLength(section)} bytes`);
});

test('the workflow skill names the diagram at slice close and in the final review', () => {
  const wf = read(fullInstall(), '.claude/skills/hybrid-workflow/SKILL.md');
  assert.match(wf, /9\. \*\*Verify\.\*\*.*diagram/);
  assert.match(wf, /node-to-source list/);
});

test('the record index mentions the overview diagram without linking to a missing file', () => {
  const index = read(fullInstall(), INDEX);
  assert.ok(index.includes('`diagrams/overview.html`'), 'index lacks the overview diagram');
  assert.doesNotMatch(index, /\]\(diagrams\/overview\.html\)/, 'a link would break the strict docs build');
});

// A fresh repo seeded with the cached third-party skills, so the run stays offline.
function seededRepo() {
  const repo = makeRepo();
  seedVendored(repo);
  return repo;
}

test('diagnostics report Archify as INFO when missing, never as a failure', () => {
  const r = runInstaller(seededRepo(), ['--full', '--vcs', 'none'], fakeHome().env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\[INFO\] Archify not found; slice diagrams will be skipped/);
});

test('diagnostics find Archify in the home folder', () => {
  const home = fakeHome();
  write(home.dir, '.claude/skills/archify/bin/archify.mjs', '');
  assert.match(runInstaller(seededRepo(), ['--full', '--vcs', 'none'], home.env).out, /\[ARCHIFY\] found at /);
});

test('diagnostics find Archify installed in the repo only', () => {
  const repo = seededRepo();
  write(repo, '.claude/skills/archify/bin/archify.mjs', '');
  assert.match(runInstaller(repo, ['--full', '--vcs', 'none'], fakeHome().env).out, /\[ARCHIFY\] found at /);
});

test('a reconstructed record does not draw a diagram unless asked', () => {
  // Drawing costs a subagent about six minutes; backfilling every old slice is not the default.
  const skill = read(fullInstall(), SKILL);
  const reconstruct = skill.split('## 3. Reconstruct a finished slice')[1].split(/\n## /)[0];
  assert.ok(reconstruct.includes('`- Diagram: not drawn (reconstructed)` unless the user asks for one'));
});
