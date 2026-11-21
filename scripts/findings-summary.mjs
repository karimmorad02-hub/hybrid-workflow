#!/usr/bin/env node
// scripts/findings-summary.mjs: validate findings CSVs and total them per review stage.
// Phase B of docs/2026-11-21-component-ablation-protocol.md. Read-only.
//
//   node scripts/findings-summary.mjs [--json] [--tasks <n>] <findings.csv>...
//
// Columns: slice,task,component,severity,finding,fixed,also_raised_by,source,quote
//   component       preflight | task-reviewer | re-review | final-review | ml-reviewer |
//                   security-reviewer | gate-or-tests | other-stage | unknown
//   severity        blocker | major | minor | unknown
//   fixed           yes | no | deferred | unknown
//   also_raised_by  none | unknown | a comma-separated list of components
//
// "sole catch" = no other stage raised the same finding (also_raised_by = none).
// "sole catch serious" = a blocker or major that was also a sole catch: the protocol's measure
// of what a stage found that nothing else did. Rows marked unknown are counted separately and
// never folded into either side. --tasks <n> is the number of tasks the files cover, so the
// serious sole catches can be given per 10 tasks (a task with no findings has no row).
import fs from 'node:fs';

const HEADER = ['slice', 'task', 'component', 'severity', 'finding', 'fixed', 'also_raised_by', 'source', 'quote'];
const COMPONENTS = ['preflight', 'task-reviewer', 're-review', 'final-review', 'ml-reviewer', 'security-reviewer', 'gate-or-tests', 'other-stage', 'unknown'];
const SEVERITIES = ['blocker', 'major', 'minor', 'unknown'];
const FIXED = ['yes', 'no', 'deferred', 'unknown'];

const USAGE = `Usage: node scripts/findings-summary.mjs [--json] [--tasks <n>] <findings.csv>...`;
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) { console.log(USAGE); process.exit(0); }
const fail = (msg) => { console.error(msg); process.exit(1); };

const json = argv.includes('--json');
const ti = argv.indexOf('--tasks');
const tasks = ti >= 0 ? Number(argv[ti + 1]) : null;
if (ti >= 0 && !(tasks > 0)) fail('--tasks needs a positive number');
const files = argv.filter((a, i) => !a.startsWith('--') && !(ti >= 0 && i === ti + 1));
if (!files.length) fail(USAGE);

// CSV with quoted fields: commas and doubled quotes inside quotes; no newlines inside a field.
function splitLine(line) {
  const out = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(field); field = ''; } else field += c;
  }
  out.push(field);
  return out;
}

const rows = [];
const invalid = [];
for (const file of files) {
  if (!fs.existsSync(file)) fail(`File not found: ${file}`);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines[0] !== HEADER.join(',')) fail(`${file}: the header must be exactly\n${HEADER.join(',')}`);
  lines.slice(1).forEach((line, n) => {
    const at = `${file}:${n + 2}`;
    const cells = splitLine(line);
    if (cells.length !== HEADER.length) { invalid.push({ at, problem: `expected ${HEADER.length} columns, found ${cells.length}` }); return; }
    const r = Object.fromEntries(HEADER.map((h, i) => [h, cells[i].trim()]));
    const problems = [];
    if (!COMPONENTS.includes(r.component)) problems.push(`component "${r.component}" is not one of ${COMPONENTS.join(', ')}`);
    if (!SEVERITIES.includes(r.severity)) problems.push(`severity "${r.severity}" is not one of ${SEVERITIES.join(', ')}`);
    if (!FIXED.includes(r.fixed)) problems.push(`fixed "${r.fixed}" is not one of ${FIXED.join(', ')}`);
    const also = r.also_raised_by.split(',').map((s) => s.trim());
    if (!r.also_raised_by || (!['none', 'unknown'].includes(r.also_raised_by) && !also.every((s) => COMPONENTS.includes(s)))) problems.push(`also_raised_by "${r.also_raised_by}" must be none, unknown, or components`);
    if (!r.quote) problems.push('quote is empty: a finding needs the verbatim line that states it');
    if (!r.source) problems.push('source is empty');
    if (problems.length) invalid.push({ at, problem: problems.join('; ') });
    else rows.push(r);
  });
}

const blank = () => ({ findings: 0, blocker: 0, major: 0, minor: 0, severity_unknown: 0, fixed: 0, deferred: 0, fixed_unknown: 0, sole_catch: 0, sole_catch_serious: 0, also_unknown: 0 });
const byComponent = new Map();
const total = blank();
for (const r of rows) {
  for (const t of [byComponent.get(r.component) || byComponent.set(r.component, blank()).get(r.component), total]) {
    t.findings += 1;
    if (r.severity === 'unknown') t.severity_unknown += 1; else t[r.severity] += 1;
    if (r.fixed === 'yes') t.fixed += 1;
    if (r.fixed === 'deferred') t.deferred += 1;
    if (r.fixed === 'unknown') t.fixed_unknown += 1;
    if (r.also_raised_by === 'none') { t.sole_catch += 1; if (r.severity === 'blocker' || r.severity === 'major') t.sole_catch_serious += 1; }
    if (r.also_raised_by === 'unknown') t.also_unknown += 1;
  }
}
const components = COMPONENTS.filter((c) => byComponent.has(c)).map((c) => {
  const t = { component: c, ...byComponent.get(c) };
  if (tasks) t.sole_serious_per_10_tasks = Math.round((t.sole_catch_serious / tasks) * 100) / 10;
  return t;
});
if (tasks) total.sole_serious_per_10_tasks = Math.round((total.sole_catch_serious / tasks) * 100) / 10;

if (json) {
  console.log(JSON.stringify({ files, tasks, components, total, invalid }, null, 2));
} else {
  const cols = ['component', 'findings', 'blocker', 'major', 'minor', 'fixed', 'sole catch', 'sole serious', 'also unknown', ...(tasks ? ['serious/10 tasks'] : [])];
  const table = [...components, { component: 'TOTAL', ...total, sole_serious_per_10_tasks: total.sole_serious_per_10_tasks }].map((c) => [
    c.component, c.findings, c.blocker, c.major, c.minor, c.fixed, c.sole_catch, c.sole_catch_serious, c.also_unknown, ...(tasks ? [c.sole_serious_per_10_tasks] : []),
  ].map(String));
  const w = cols.map((c, i) => Math.max(c.length, ...table.map((r) => r[i].length)));
  const fmt = (r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ');
  console.log(`${rows.length} finding(s) from ${files.length} file(s)\n`);
  console.log(fmt(cols));
  console.log(w.map((x) => '-'.repeat(x)).join('  '));
  for (const r of table) console.log(fmt(r));
  console.log(`
"sole catch": no other stage raised the same finding. "sole serious": a blocker or major that was a
sole catch. "also unknown": the sources did not settle it; those rows are in neither count above.
Severity unknown: ${total.severity_unknown}. Fixed unknown: ${total.fixed_unknown}. Deferred: ${total.deferred}.`);
  if (invalid.length) {
    console.log(`\n${invalid.length} invalid row(s), not counted:`);
    for (const i of invalid.slice(0, 20)) console.log(`  ${i.at}: ${i.problem}`);
    if (invalid.length > 20) console.log(`  ... and ${invalid.length - 20} more`);
  }
}
process.exit(invalid.length ? 1 : 0);
