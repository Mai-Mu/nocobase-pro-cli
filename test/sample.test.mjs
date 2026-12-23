import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from '../dist/args.js';
import { pagePlan } from '../dist/create.js';
import { ensureSample } from '../dist/sample.js';
import { uid } from '../dist/tree.js';
import { fake, model, target } from './fixtures.mjs';

async function setup(t, options = { rowView: true }) {
  const m = structuredClone(model);
  if (options.collection) m.name = options.collection;
  const head = {
    name: 't_ai_test_head',
    template: 'order',
    fields: [
      { name: 'id', primaryKey: true },
      { name: 'code', interface: 'input' },
      { name: 'source', interface: 'input' },
      { name: 'approvalStatus', interface: 'select' },
      { name: 'lines', type: 'hasMany', target: m.name, foreignKey: 'headId', sourceKey: 'id' },
    ],
  };
  m.fields.push({
    name: 'head',
    type: 'belongsTo',
    interface: 'm2o',
    target: head.name,
    foreignKey: 'headId',
    targetKey: 'id',
  });
  const calls = [],
    writes = [];
  const api = {
    ...fake,
    plugins: async () => ['high-performance-table', 'block-table', 'action-export-pro'],
    target: { ...target },
    collection: async (k) => (k === m.name ? m : head),
    request: async (action, params) => {
      calls.push([action, params]);
      return writes.length ? [{ id: 33 }] : [];
    },
  };
  const { plan } = await pagePlan(api, {
    key: 'test-sample',
    view: 'readonly',
    title: '弹窗样例',
    collection: m.name,
    columns: [{ path: 'code', title: '编码' }],
    filters: [],
    ...options,
  });
  const dir = mkdtempSync(join(tmpdir(), 'orchisky-sample-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'sample.json');
  const input = { collection: m.name, marker: 'code', values: { code: 'TEST-A', name: '测试' } };
  const save = () => writeFileSync(file, JSON.stringify(input));
  save();
  const o = { env: target.alias, block: uid(plan.block), page: uid(plan.schema), file };
  const page = { route: { parentId: 101 }, schema: plan.schema };
  const run = async (flags) =>
    ensureSample(api, page, { ...o, ...flags }, async (name, data) => {
      writes.push([name, data]);
      return { id: 22 };
    });
  return { api, run, save, input, calls, writes, head, preview: () => run({ 'dry-run': 'true' }) };
}

test('无弹窗、列表已有数据、只读环境和未预览时不写入', async (t) => {
  const a = await setup(t, {});
  assert.equal((await a.preview()).status, 'skipped');
  assert.equal(a.calls.length, 0);
  const b = await setup(t);
  b.api.request = async () => [{ id: 99 }];
  assert.equal((await b.preview()).status, 'unchanged');
  b.api.target.mode = 'readonly';
  await assert.rejects(b.preview(), /沙箱/);
  assert.equal(b.writes.length, 0);
  assert.throws(
    () => parse('sample ensure --page abc --block def --env test --file private.json'.split(' ')),
    /预览/,
  );
});

test('有编码弹窗的空表只补一条，预览无写入，重复执行不再补', async (t) => {
  const a = await setup(t, { detailsLink: 'code' });
  assert.equal((await a.run({ 'dry-run': 'true', file: undefined })).status, 'needs-sample');
  const pre = await a.preview();
  assert.equal(pre.status, 'preview');
  assert.equal(a.writes.length, 0);
  a.input.values.name = '另一个名称';
  a.save();
  await assert.rejects(a.run({ expect: pre.before }), /变化/);
  const confirm = { expect: (await a.preview()).before };
  assert.equal((await a.run(confirm)).id, 33);
  assert.equal((await a.run(confirm)).status, 'unchanged');
  assert.deepEqual(a.writes, [[model.name, a.input.values]]);
});

test('按单头固定条件判断明细范围，单次创建待审核单头和唯一明细', async (t) => {
  const a = await setup(t, {
    rowView: true,
    dataScope: [
      { path: 'head.source', eq: 'MOBILE' },
      { path: 'head.code', notEmpty: true },
    ],
  });
  a.input.parent = {
    relation: 'head',
    children: 'lines',
    marker: 'code',
    values: { code: 'TEST-H', source: 'OTHER', approvalStatus: 'UNREVIEWED' },
  };
  a.save();
  await assert.rejects(a.preview(), /固定范围/);
  assert.deepEqual(a.calls[0][1].filter, {
    $and: [{ head: { source: { $eq: 'MOBILE' } } }, { head: { code: { $notEmpty: true } } }],
  });
  a.input.parent.values.source = 'MOBILE';
  a.save();
  const pre = await a.preview();
  const res = await a.run({ expect: pre.before });
  assert.equal(res.parentId, 22);
  assert.equal(res.id, 33);
  assert.deepEqual(a.writes, [[a.head.name, { ...a.input.parent.values, lines: [a.input.values] }]]);
});

test('随包记录蓝图与样例匹配，提交前已有数据时不再创建单头或明细', async (t) => {
  const blueprint = JSON.parse(readFileSync('examples/records/page.json', 'utf8'));
  const a = await setup(t, blueprint);
  const file = 'examples/records/sample.json';
  const pre = await a.run({ file, 'dry-run': 'true' });
  assert.equal(pre.status, 'preview');
  assert.equal(pre.withParent, true);
  assert.equal(pre.marker, 'TEST-LINE-001');
  const request = a.api.request;
  let scopeReads = 0;
  a.api.request = (action, params) => {
    if (params.filter.$and && ++scopeReads === 2) return [{ id: 42 }];
    return request(action, params);
  };
  assert.equal((await a.run({ file, expect: pre.before })).status, 'unchanged');
  assert.equal(scopeReads, 2);
  assert.deepEqual(a.writes, []);
});

test('拒绝已有标记、关联写入、缺失标记和范围外的单头', async (t) => {
  const a = await setup(t);
  for (const bad of [{ code: 'A' }, { code: 'TEST-A', head: [{}] }, { code: 'TEST-A', id: 1 }]) {
    a.input.values = bad;
    a.save();
    await assert.rejects(a.preview());
  }
  a.input.values = { code: 'TEST-A' };
  a.input.parent = {
    relation: 'head',
    children: 'lines',
    marker: 'code',
    values: { code: 'TEST-H', approvalStatus: 'REVIEWED' },
  };
  a.save();
  await assert.rejects(a.preview(), /待审核/);
  a.api.target.prefix = model.name;
  await assert.rejects(a.preview(), /prefix/);
  delete a.input.parent;
  a.save();
  a.api.request = async (_, p) => (p.filter.code ? [{ id: 7 }] : []);
  await assert.rejects(a.preview(), /已存在/);
  assert.equal(a.writes.length, 0);
});
