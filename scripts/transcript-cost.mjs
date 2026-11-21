#!/usr/bin/env node
// scripts/transcript-cost.mjs: attribute the tokens of Claude Code sessions to the main thread
// and to each subagent type. Phase A of docs/2026-11-21-component-ablation-protocol.md.
//
//   node scripts/transcript-cost.mjs [--dir <transcript folder>] [--session <id>]...
//                                    [--since YYYY-MM-DD] [--by-model] [--cost [--prices <file>]] [--json]
//
// Read-only: it opens transcripts and prints. Not installed into other repositories; run it from
// this folder against any project's transcripts. The default folder is the one Claude Code uses
// for the current directory (~/.claude/projects/<path with non-alphanumerics as "-">); pass --dir
// when that guess is wrong.
//
// What it reads: <dir>/<session>.jsonl is the main thread; <dir>/<session>/subagents/agent-<id>.jsonl
// is one subagent, with agent-<id>.meta.json naming its agentType.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage: node scripts/transcript-cost.mjs [--dir <folder>] [--session <id>]... [--since YYYY-MM-DD] [--by-model] [--cost [--prices <file>]] [--json]

  --dir <folder>      Transcript folder (default: the folder Claude Code uses for the current directory)
  --session <id>      Only this session (repeatable)
  --since <date>      Only sessions whose transcript changed on or after this date
  --by-model          Split each group by the model that answered (an opus dispatch shows up here)
  --cost              Add an estimated cost in USD at list prices, from scripts/model-prices.json
  --prices <file>     Use another prices file (same shape; USD per million tokens)
  --json              Machine-readable output
  -h, --help          Show this help`;

const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) { console.log(USAGE); process.exit(0); }
const fail = (msg) => { console.error(msg); process.exit(1); };
const has = (f) => argv.includes(f);
const vals = (f) => argv.flatMap((a, i) => (a === f && argv[i + 1] ? [argv[i + 1]] : []));

const BY_MODEL = has('--by-model');
const COST = has('--cost');

// Prices in USD per million tokens, by model family. Validated up front: a wrong price file
// would otherwise give plausible-looking nonsense.
const PRICE_KEYS = ['input', 'cache_write_5m', 'cache_write_1h', 'cache_read', 'output'];
let prices = null;
if (COST) {
  const file = vals('--prices')[0] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'model-prices.json');
  try { prices = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`Cannot read the prices file ${file}: ${e.message}`); }
  if (!prices.models || typeof prices.models !== 'object') fail(`Prices file ${file}: needs a "models" object`);
  for (const [fam, p] of Object.entries(prices.models)) {
    for (const k of PRICE_KEYS) if (typeof p?.[k] !== 'number') fail(`Prices file ${file}: ${fam}.${k} must be a number`);
  }
}
const unpriced = new Set();
const priceOf = (model) => {
  const fam = /opus|sonnet|haiku|fable/.exec(String(model).toLowerCase())?.[0];
  const p = fam ? prices.models[fam] : null;
  if (!p && model !== '<synthetic>') unpriced.add(model);
  return p;
};
const responseCost = (r) => {
  const p = priceOf(r.model);
  if (!p) return 0;
  return (r.input * p.input + (r.write - r.write1h) * p.cache_write_5m + r.write1h * p.cache_write_1h + r.read * p.cache_read + r.output * p.output) / 1e6;
};
const defaultDir = path.join(os.homedir(), '.claude', 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
const dir = path.resolve(vals('--dir')[0] || defaultDir);
const wanted = vals('--session');
const sinceArg = vals('--since')[0];
const since = sinceArg ? new Date(sinceArg) : null;
if (since && Number.isNaN(since.getTime())) fail(`--since needs a date like 2026-11-01, got "${sinceArg}"`);

if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  fail(`Transcript folder not found: ${dir}\nPass --dir, or run from the project folder. Folders that exist: ${path.dirname(dir)}`);
}

const sessions = fs.readdirSync(dir)
  .filter((f) => f.endsWith('.jsonl'))
  .map((f) => ({ id: f.slice(0, -'.jsonl'.length), file: path.join(dir, f) }))
  .filter((s) => (wanted.length ? wanted.includes(s.id) : true))
  .filter((s) => (since ? fs.statSync(s.file).mtime >= since : true));
if (!sessions.length) fail(`No transcripts found in ${dir}${wanted.length || since ? ' for that --session / --since' : ''}.`);

// One API response is written on several lines that repeat the same usage. Count each response
// once, keyed by its message id, taking the largest value of each field.
function readUsage(file, { skipSidechain }) {
  const byId = new Map();
  let first = null;
  let last = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; } // a cut or damaged line
    const t = Date.parse(r.timestamp);
    if (!Number.isNaN(t)) { first = first === null ? t : Math.min(first, t); last = last === null ? t : Math.max(last, t); }
    const u = r.message?.usage;
    if (r.type !== 'assistant' || !u) continue;
    if (skipSidechain && r.isSidechain) continue; // belongs to a subagent's own file
    const key = r.message.id || r.requestId || r.uuid;
    const cur = byId.get(key) || { input: 0, write: 0, read: 0, output: 0, write1h: 0 };
    byId.set(key, {
      model: r.message.model || 'unknown',
      input: Math.max(cur.input, u.input_tokens || 0),
      write: Math.max(cur.write, u.cache_creation_input_tokens || 0),
      read: Math.max(cur.read, u.cache_read_input_tokens || 0),
      output: Math.max(cur.output, u.output_tokens || 0),
      write1h: Math.max(cur.write1h, u.cache_creation?.ephemeral_1h_input_tokens || 0),
    });
  }
  return { responses: [...byId.values()], minutes: first !== null && last !== null ? (last - first) / 60000 : 0 };
}

const groups = new Map();
function add(base, { responses, minutes }, isAgent) {
  const slot = (name) => {
    if (!groups.has(name)) groups.set(name, { group: name, agents: 0, requests: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, cache_write_1h: 0, agent_minutes: 0, cost: 0 });
    return groups.get(name);
  };
  // With --by-model an agent is counted once, under the model of its first response.
  if (isAgent) {
    const g = slot(BY_MODEL ? `${base} [${responses[0]?.model ?? 'unknown'}]` : base);
    g.agents += 1; g.agent_minutes += minutes;
  }
  for (const r of responses) {
    const g = slot(BY_MODEL ? `${base} [${r.model}]` : base);
    g.requests += 1; g.input += r.input; g.cache_write += r.write; g.cache_read += r.read; g.output += r.output; g.cache_write_1h += r.write1h;
    if (COST) g.cost += responseCost(r);
  }
}

for (const s of sessions) {
  add('main', readUsage(s.file, { skipSidechain: true }), false);
  const subDir = path.join(dir, s.id, 'subagents');
  if (!fs.existsSync(subDir)) continue;
  for (const f of fs.readdirSync(subDir).filter((n) => /^agent-.*\.jsonl$/.test(n))) {
    let type = 'unknown';
    try { type = JSON.parse(fs.readFileSync(path.join(subDir, f.replace(/\.jsonl$/, '.meta.json')), 'utf8')).agentType || 'unknown'; } catch { /* no meta file */ }
    add(`agent:${type}`, readUsage(path.join(subDir, f), { skipSidechain: false }), true);
  }
}

const list = [...groups.values()].map((g) => ({ ...g, input_total: g.input + g.cache_write + g.cache_read }));
const total = list.reduce((t, g) => {
  for (const k of ['agents', 'requests', 'input', 'cache_write', 'cache_read', 'output', 'cache_write_1h', 'input_total', 'agent_minutes', 'cost']) t[k] = (t[k] || 0) + g[k];
  return t;
}, {});
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
for (const g of list) {
  g.input_share = pct(g.input_total, total.input_total);
  g.output_share = pct(g.output, total.output);
  g.agent_minutes = Math.round(g.agent_minutes * 10) / 10;
}
total.agent_minutes = Math.round(total.agent_minutes * 10) / 10;
const usd = (x) => Math.round(x * 100) / 100;
for (const g of list) {
  if (COST) { g.cost_share = pct(g.cost, total.cost); g.cost_usd = usd(g.cost); }
  delete g.cost;
}
if (COST) total.cost_usd = usd(total.cost);
delete total.cost;
const isMain = (g) => g.group === 'main' || g.group.startsWith('main [');
list.sort((a, b) => (isMain(a) && !isMain(b) ? -1 : isMain(b) && !isMain(a) ? 1 : b.input_total - a.input_total));

if (has('--json')) {
  console.log(JSON.stringify({ dir, sessions: sessions.length, groups: list, total, ...(COST ? { unpriced_models: [...unpriced].sort(), prices: { source: prices._source, date: prices._date } } : {}) }, null, 2));
  process.exit(0);
}

const n = (x) => Math.round(x).toLocaleString('en-US');
const cols = ['group', 'agents', 'requests', 'input', 'cache write', 'cache read', 'output', 'input share', 'output share', 'agent min', ...(COST ? ['est $', 'cost share'] : [])];
const rows = list.map((g) => [g.group, n(g.agents), n(g.requests), n(g.input), n(g.cache_write), n(g.cache_read), n(g.output), `${g.input_share}%`, `${g.output_share}%`, String(g.agent_minutes), ...(COST ? [n(g.cost_usd), `${g.cost_share}%`] : [])]);
rows.push(['TOTAL', n(total.agents), n(total.requests), n(total.input), n(total.cache_write), n(total.cache_read), n(total.output), '100%', '100%', String(total.agent_minutes), ...(COST ? [n(total.cost_usd), '100%'] : [])]);
const w = cols.map((c, i) => Math.max(c.length, ...rows.map((r) => r[i].length)));
const fmt = (r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ');
console.log(`Transcripts: ${dir} (${sessions.length} session${sessions.length === 1 ? '' : 's'})\n`);
console.log(fmt(cols));
console.log(w.map((x) => '-'.repeat(x)).join('  '));
for (const r of rows) console.log(fmt(r));
console.log(`
Each API response is counted once (transcripts repeat it across lines). "input share" is the group's
share of input-side tokens: uncached input + cache write + cache read. It is not cost: cache reads
are billed far below the other two, and models differ in price. "agent min" is first to last record
per subagent; subagents run in parallel, so it does not add up to elapsed time.`);
if (COST) {
  console.log(`\n"est $" is the list price of the tokens counted, from ${prices._source} as of ${prices._date}. A subscription is not billed this way,\nso treat it as a relative measure. ${prices._note || ''}`);
  if (unpriced.size) console.log(`Not priced (no price for this model, counted as $0): ${[...unpriced].sort().join(', ')}`);
}
