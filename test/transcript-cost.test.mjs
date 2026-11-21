// scripts/transcript-cost.mjs attributes the tokens of Claude Code sessions to the main
// thread and to each subagent type (Phase A of the component ablation protocol). It reads
// transcripts and writes nothing. These tests build small transcripts by hand.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HW } from './helpers.mjs';

const SCRIPT = path.join(HW, 'scripts', 'transcript-cost.mjs');
const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const usage = (input, write, read, output, write1h = 0) => ({
  input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output,
  cache_creation: { ephemeral_1h_input_tokens: write1h, ephemeral_5m_input_tokens: write - write1h },
});
const rec = (id, ts, u, extra = {}) => JSON.stringify({ type: 'assistant', uuid: `u-${id}-${Math.random()}`, timestamp: ts, message: { id, model: 'claude-x', usage: u }, ...extra });
const lines = (...ls) => `${ls.join('\n')}\n`;

// One session "s1": a main thread, two implementers' worth of subagents, one with no meta file.
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-cost-'));
  made.push(dir);
  const sub = path.join(dir, 's1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(dir, 's1.jsonl'), lines(
    JSON.stringify({ type: 'user', message: { content: 'hello' }, timestamp: '2026-11-20T10:00:00Z' }),
    // One API response written on three lines: it must count once.
    rec('m1', '2026-11-20T10:00:01Z', usage(10, 1000, 5000, 50, 1000)),
    rec('m1', '2026-11-20T10:00:01Z', usage(10, 1000, 5000, 50, 1000)),
    rec('m1', '2026-11-20T10:00:01Z', usage(10, 1000, 5000, 50, 1000)),
    rec('m2', '2026-11-20T10:01:00Z', usage(20, 0, 6000, 100)),
    'this line is not json',
    // A sidechain record inside the main file belongs to a subagent file; do not count it here.
    rec('side', '2026-11-20T10:02:00Z', usage(999, 999, 999, 999), { isSidechain: true }),
  ));
  fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), lines(
    rec('i1', '2026-11-20T10:05:00Z', usage(5, 2000, 0, 200, 2000)),
    rec('i1', '2026-11-20T10:05:00Z', usage(5, 2000, 0, 200, 2000)),
    rec('i2', '2026-11-20T10:15:00Z', usage(5, 0, 2000, 300)),
  ));
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'task-implementer', model: 'sonnet' }));
  fs.writeFileSync(path.join(sub, 'agent-a2.jsonl'), lines(
    rec('r1', '2026-11-20T10:20:00Z', usage(1, 500, 500, 40)),
    rec('r1', '2026-11-20T10:22:00Z', usage(1, 500, 500, 40)),
  ));
  fs.writeFileSync(path.join(sub, 'agent-a2.meta.json'), JSON.stringify({ agentType: 'task-reviewer', model: 'sonnet' }));
  fs.writeFileSync(path.join(sub, 'agent-a3.jsonl'), lines(rec('x1', '2026-11-20T10:30:00Z', usage(1, 100, 100, 10))));
  return dir;
}

function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
const json = (dir, extra = []) => {
  const r = run(['--dir', dir, '--json', ...extra]);
  assert.equal(r.code, 0, r.err);
  return JSON.parse(r.out);
};
const group = (report, name) => report.groups.find((g) => g.group === name);

test('it counts each API response once, however many lines carry it', () => {
  const main = group(json(fixture()), 'main');
  assert.equal(main.requests, 2);
  assert.equal(main.input, 30);
  assert.equal(main.cache_write, 1000);
  assert.equal(main.cache_read, 11000);
  assert.equal(main.output, 150);
  assert.equal(main.input_total, 30 + 1000 + 11000);
  assert.equal(main.cache_write_1h, 1000);
});

test('it ignores a sidechain record in the main file and a line that is not JSON', () => {
  const rep = json(fixture());
  assert.equal(group(rep, 'main').requests, 2);
  assert.ok(rep.total.input_total < 5000 + 1000 + 20000, 'the 999-token sidechain record leaked in');
});

test('it groups subagents by the agent type in their meta file', () => {
  const rep = json(fixture());
  const impl = group(rep, 'agent:task-implementer');
  assert.equal(impl.agents, 1);
  assert.equal(impl.requests, 2);
  assert.equal(impl.input_total, 5 + 2000 + 0 + 5 + 0 + 2000);
  assert.equal(impl.cache_write_1h, 2000);
  assert.equal(group(rep, 'agent:task-reviewer').requests, 1);
  assert.ok(group(rep, 'agent:unknown'), 'a subagent with no meta file is reported, not dropped');
});

test('shares add up to 100 per column and the total is the sum of the groups', () => {
  const rep = json(fixture());
  const sum = (k) => rep.groups.reduce((a, g) => a + g[k], 0);
  assert.equal(rep.total.input_total, sum('input_total'));
  assert.equal(rep.total.output, sum('output'));
  assert.ok(Math.abs(sum('input_share') - 100) < 0.2);
  assert.ok(Math.abs(sum('output_share') - 100) < 0.2);
});

test('agent-minutes are the span from the first to the last record of each subagent', () => {
  const rep = json(fixture());
  assert.equal(group(rep, 'agent:task-implementer').agent_minutes, 10);
  assert.equal(group(rep, 'agent:task-reviewer').agent_minutes, 2);
  assert.equal(group(rep, 'agent:unknown').agent_minutes, 0);
});

test('--session limits the report to named sessions, --since to newer files', () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, 's2.jsonl'), lines(rec('o1', '2026-11-21T09:00:00Z', usage(7, 0, 700, 70))));
  assert.equal(json(dir).sessions, 2);
  const only = json(dir, ['--session', 's2']);
  assert.equal(only.sessions, 1);
  assert.equal(group(only, 'main').requests, 1);
  const old = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(path.join(dir, 's1.jsonl'), old, old);
  assert.equal(json(dir, ['--since', '2026-06-01']).sessions, 1);
});

test('the text report names each group with its share, and says how the counts were made', () => {
  const r = run(['--dir', fixture()]);
  assert.equal(r.code, 0, r.err);
  for (const s of ['main', 'agent:task-implementer', 'agent:task-reviewer', '%', 'counted once']) assert.ok(r.out.includes(s), `text report lacks ${s}:\n${r.out}`);
});

test('it writes nothing: the transcripts are unchanged after a run', () => {
  const dir = fixture();
  const before = fs.readFileSync(path.join(dir, 's1.jsonl'), 'utf8');
  const names = fs.readdirSync(dir).sort();
  run(['--dir', dir]);
  assert.equal(fs.readFileSync(path.join(dir, 's1.jsonl'), 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir).sort(), names);
});

test('a missing folder, or one with no transcripts, is an error that says so', () => {
  const none = run(['--dir', path.join(os.tmpdir(), 'hw-cost-does-not-exist')]);
  assert.notEqual(none.code, 0);
  assert.match(none.err, /not found|no such/i);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-cost-'));
  made.push(empty);
  const r = run(['--dir', empty]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /no transcripts/i);
});

test('--by-model splits each group by the model that answered, and the totals do not change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-cost-'));
  made.push(dir);
  const sub = path.join(dir, 's1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const withModel = (id, ts, u, model) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { id, model, usage: u } });
  fs.writeFileSync(path.join(dir, 's1.jsonl'), lines(withModel('m1', '2026-11-20T10:00:00Z', usage(1, 0, 100, 10), 'claude-fable-5-2')));
  fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), lines(
    withModel('i1', '2026-11-20T10:05:00Z', usage(1, 100, 0, 20), 'claude-opus-5-5'),
    withModel('i2', '2026-11-20T10:06:00Z', usage(1, 0, 200, 30), 'claude-opus-5-5'),
  ));
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'task-implementer' }));
  fs.writeFileSync(path.join(sub, 'agent-a2.jsonl'), lines(withModel('i3', '2026-11-20T10:07:00Z', usage(1, 0, 300, 40), 'claude-sonnet-5-5')));
  fs.writeFileSync(path.join(sub, 'agent-a2.meta.json'), JSON.stringify({ agentType: 'task-implementer' }));

  const plain = json(dir);
  assert.equal(group(plain, 'agent:task-implementer').requests, 3);
  const split = json(dir, ['--by-model']);
  assert.equal(group(split, 'agent:task-implementer [claude-opus-5-5]').requests, 2);
  assert.equal(group(split, 'agent:task-implementer [claude-sonnet-5-5]').requests, 1);
  assert.equal(group(split, 'agent:task-implementer [claude-opus-5-5]').agents, 1);
  assert.ok(group(split, 'main [claude-fable-5-2]'));
  assert.equal(split.total.input_total, plain.total.input_total);
  assert.equal(split.total.output, plain.total.output);
  assert.equal(split.total.agents, plain.total.agents);
});

// --cost prices each API response at the model that answered it, from a prices file in USD per
// million tokens. The default file ships with the script; --prices names another.
const PRICES = {
  _source: 'test', _date: '2026-01-01',
  models: {
    opus: { input: 4, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.2, output: 20 },
    sonnet: { input: 2, cache_write_5m: 2.5, cache_write_1h: 4, cache_read: 0.1, output: 10 },
  },
};
function pricedFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-cost-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
  const withModel = (id, u, model) => JSON.stringify({ type: 'assistant', timestamp: '2026-11-20T10:00:00Z', message: { id, model, usage: u } });
  // opus: 1M input, 1M 5m-write + 1M 1h-write, 10M read, 0.5M output  ->  4 + 5 + 8 + 2 + 10 = 29
  fs.writeFileSync(path.join(dir, 's1.jsonl'), lines(
    withModel('a', usage(1e6, 2e6, 10e6, 0.5e6, 1e6), 'claude-opus-5-5'),
    // sonnet: 1M input, 10M read, 1M output  ->  2 + 1 + 10 = 13
    withModel('b', usage(1e6, 0, 10e6, 1e6), 'claude-sonnet-5-5'),
    // a model with no price: counted, flagged, priced at 0
    withModel('c', usage(1e6, 0, 0, 0), 'claude-mystery-1'),
    withModel('z', usage(0, 0, 0, 0), '<synthetic>'),
  ));
  const prices = path.join(dir, 'prices.json');
  fs.writeFileSync(prices, JSON.stringify(PRICES));
  return { dir, prices };
}

test('--cost prices each response at the model that answered it, with the 5m and 1h cache writes apart', () => {
  const { dir, prices } = pricedFixture();
  const rep = json(dir, ['--cost', '--prices', prices, '--by-model']);
  assert.equal(group(rep, 'main [claude-opus-5-5]').cost_usd, 29);
  assert.equal(group(rep, 'main [claude-sonnet-5-5]').cost_usd, 13);
  assert.equal(rep.total.cost_usd, 42);
  assert.deepEqual(rep.unpriced_models, ['claude-mystery-1']);
});

test('without --by-model a group that mixes models is priced response by response', () => {
  const { dir, prices } = pricedFixture();
  const rep = json(dir, ['--cost', '--prices', prices]);
  assert.equal(group(rep, 'main').cost_usd, 42);
  assert.equal(group(rep, 'main').cost_share, 100);
});

test('a synthetic model is not reported as unpriced', () => {
  const { dir, prices } = pricedFixture();
  assert.ok(!json(dir, ['--cost', '--prices', prices]).unpriced_models.includes('<synthetic>'));
});

test('without --cost there are no cost fields', () => {
  const { dir } = pricedFixture();
  const rep = json(dir);
  assert.ok(!('cost_usd' in rep.total));
  assert.ok(!('unpriced_models' in rep));
});

test('the text report shows the cost column and says the prices are list prices with their date', () => {
  const { dir, prices } = pricedFixture();
  const r = run(['--dir', dir, '--cost', '--prices', prices]);
  assert.equal(r.code, 0, r.err);
  for (const s of ['est $', 'cost share', 'list price', '2026-01-01', 'claude-mystery-1']) assert.ok(r.out.includes(s), `lacks ${s}:\n${r.out}`);
});

test('the shipped prices file names its source and date and covers all four families', () => {
  const p = JSON.parse(fs.readFileSync(path.join(HW, 'scripts', 'model-prices.json'), 'utf8'));
  assert.match(p._source, /^https:\/\/platform\.claude\.com\//);
  assert.match(p._date, /^\d{4}-\d{2}-\d{2}$/);
  for (const fam of ['opus', 'sonnet', 'haiku', 'fable']) {
    for (const k of ['input', 'cache_write_5m', 'cache_write_1h', 'cache_read', 'output']) assert.equal(typeof p.models[fam][k], 'number', `${fam}.${k}`);
  }
});

test('a missing or malformed prices file is an error that says so', () => {
  const { dir } = pricedFixture();
  const none = run(['--dir', dir, '--cost', '--prices', path.join(dir, 'nope.json')]);
  assert.notEqual(none.code, 0);
  assert.match(none.err, /prices/i);
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{"models":{"opus":{"input":"x"}}}');
  const r = run(['--dir', dir, '--cost', '--prices', bad]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /opus/);
});
