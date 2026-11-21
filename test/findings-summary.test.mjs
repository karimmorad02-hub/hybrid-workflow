// scripts/findings-summary.mjs validates findings CSVs (Phase B of the component ablation
// protocol) and totals them per review stage: how many findings, how serious, how many were
// fixed, and how many only that stage raised.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HW } from './helpers.mjs';

const SCRIPT = path.join(HW, 'scripts', 'findings-summary.mjs');
const HEADER = 'slice,task,component,severity,finding,fixed,also_raised_by,source,quote';
const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function csv(...rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-find-'));
  made.push(dir);
  const file = path.join(dir, 'f.csv');
  fs.writeFileSync(file, `${[HEADER, ...rows].join('\n')}\n`);
  return file;
}
const run = (args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
};
const row = (task, component, severity, fixed, also) => `s1,${task},${component},${severity},"a problem, with a comma",${fixed},${also},progress.md:${task},"it said ""this"""`;

const ROWS = [
  row('1', 'task-reviewer', 'major', 'yes', 'none'),
  row('2', 'task-reviewer', 'major', 'yes', 'final-review'),
  row('3', 'task-reviewer', 'minor', 'deferred', 'unknown'),
  row('3', 'task-reviewer', 'blocker', 'yes', 'none'),
  row('branch', 'final-review', 'major', 'no', 'none'),
  row('plan', 'preflight', 'minor', 'yes', 'none'),
];

test('it totals findings per component, by severity, fixed, and sole catches', () => {
  const r = run(['--json', csv(...ROWS)]);
  assert.equal(r.code, 0, r.err);
  const rep = JSON.parse(r.out);
  const tr = rep.components.find((c) => c.component === 'task-reviewer');
  assert.equal(tr.findings, 4);
  assert.deepEqual([tr.blocker, tr.major, tr.minor], [1, 2, 1]);
  assert.equal(tr.fixed, 3);
  assert.equal(tr.sole_catch, 2, 'also_raised_by none');
  assert.equal(tr.sole_catch_serious, 2, 'blocker or major that no other stage raised');
  assert.equal(tr.also_unknown, 1);
  assert.equal(rep.total.findings, 6);
  assert.equal(rep.invalid.length, 0);
});

test('quoted fields with commas and doubled quotes parse as one field', () => {
  const rep = JSON.parse(run(['--json', csv(ROWS[0])]).out);
  assert.equal(rep.total.findings, 1);
});

test('--tasks gives serious sole catches per 10 tasks', () => {
  const rep = JSON.parse(run(['--json', '--tasks', '20', csv(...ROWS)]).out);
  const tr = rep.components.find((c) => c.component === 'task-reviewer');
  assert.equal(tr.sole_serious_per_10_tasks, 1);
});

test('several files are added together', () => {
  const rep = JSON.parse(run(['--json', csv(ROWS[0]), csv(ROWS[1])]).out);
  assert.equal(rep.total.findings, 2);
});

test('invalid rows are listed and make the run fail; valid rows are still counted', () => {
  const bad = [
    row('4', 'task-reviwer', 'major', 'yes', 'none'), // misspelt component
    row('5', 'task-reviewer', 'huge', 'yes', 'none'), // bad severity
    row('6', 'task-reviewer', 'major', 'maybe', 'none'), // bad fixed
    's1,7,task-reviewer,major', // too few columns
    's1,8,task-reviewer,major,"no quote",yes,none,progress.md:8,""', // empty quote
  ];
  const r = run(['--json', csv(ROWS[0], ...bad)]);
  assert.equal(r.code, 1);
  const rep = JSON.parse(r.out);
  assert.equal(rep.invalid.length, 5);
  assert.equal(rep.total.findings, 1);
  assert.match(JSON.stringify(rep.invalid), /component/);
  assert.match(JSON.stringify(rep.invalid), /severity/);
  assert.match(JSON.stringify(rep.invalid), /fixed/);
  assert.match(JSON.stringify(rep.invalid), /columns/);
  assert.match(JSON.stringify(rep.invalid), /quote/);
});

test('a wrong header is an error that names the expected one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-find-'));
  made.push(dir);
  const file = path.join(dir, 'f.csv');
  fs.writeFileSync(file, 'a,b,c\n1,2,3\n');
  const r = run([file]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(HEADER), r.err);
});

test('the text report lists each component with its counts', () => {
  const r = run([csv(...ROWS)]);
  assert.equal(r.code, 0, r.err);
  for (const s of ['task-reviewer', 'final-review', 'preflight', 'sole catch', 'unknown']) assert.ok(r.out.includes(s), `lacks ${s}:\n${r.out}`);
});

test('no file given is a usage error', () => {
  const r = run([]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Usage/);
});
