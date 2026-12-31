import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '../dist/args.js';
import { Draft } from '../dist/edit.js';
import { workspacePage } from '../dist/pages/workspace.js';
import { ensureSample, inspectSamples, sampleReminder } from '../dist/sample.js';
import { modify } from '../dist/widgets.js';
import { tables, walk, uid, revision } from '../dist/tree.js';
import { models, choice, col } from './workspace-fixture.mjs';

async function fixture(t) {
  const { api, w, order, line, material, plugins } = models();
  Object.assign(api.target, { alias: 'demo', mode: 'sandbox' });
  const draft = { ...choice('approvalStatus', '暂存稿', '已审核'), defaultValue: '暂存稿' };
  const ref = line.fields.find((f) => f.name === 'assocMaterial');
  const org = { ...ref, name: 'assocOrg', foreignKey: 'orgId' };
  order.fields.push(
    draft,
    org,
    { ...ref, name: 'assocProduct', foreignKey: 'productId' },
    col('orgId', 'integer', 'bigInt'),
  );
  material.fields.push(org);
  line.fields.push(col('materialId', 'integer', 'bigInt'));
  const form = w.tables.orders.form;
  form.rows.push([
    'approvalStatus',
    { path: 'assocOrg', required: true },
    {
      path: 'assocProduct',
      dependsOn: { form: 'assocOrg', target: 'assocOrg' },
      where: [{ path: 'category', eq: 'raw' }],
    },
  ]);
  form.lines[0].required = true;
  const { plan, missing } = await workspacePage(api, w);
  assert.deepEqual(missing, []);
  plan.route.parentId = 17;
  const input = {
    collection: order.name,
    group: 'assocOrg',
    marker: 'assocItems.title',
    values: { date: '2026-06-28', approvalStatus: '暂存稿' },
    references: { assocProduct: { field: 'name', value: '模拟原料（TEST-RAW-1）' } },
    detail: {
      relation: 'assocItems',
      values: { title: 'TEST-LINE-1' },
      references: { assocMaterial: { field: 'code', value: 'TEST-RAW-2' } },
    },
  };
  const path = mkdtempSync(join(tmpdir(), 'orchisky-sample-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const opts = { env: 'demo', block: uid(tables(plan.schema)[0]), file: join(path, 'sample.json') };
  const state = { writes: [], calls: [], flows: [], id: 7, org: 11, missing: false, duplicate: false };
  const stored = {
    id: 91,
    code: 'PO-91',
    approvalStatus: '暂存稿',
    assocProduct: { id: 7 },
    assocOrg: { id: 11 },
    assocItems: [{ id: 92, assocMaterial: { id: 8 } }],
  };
  api.request = async (cmd, params, values) => {
    assert.equal(values, undefined);
    state.calls.push([cmd, params]);
    if (cmd === 'workflows:list') return state.flows;
    if (cmd === order.name + ':list') return state.writes.length ? [stored] : [];
    assert.equal(cmd, material.name + ':list');
    assert.equal(params.pageSize, 2);
    const first = params.filter.$and[0].name;
    const row = first
      ? { id: state.id, name: input.references.assocProduct.value, assocOrg: { id: 11 } }
      : { id: 8, code: 'TEST-RAW-2', assocOrg: { id: state.org } };
    return state.missing ? [] : state.duplicate ? [row, row] : [row];
  };
  const run = async (before) => {
    writeFileSync(opts.file, JSON.stringify(input));
    return ensureSample(
      api,
      plan,
      { ...opts, ...(before ? { expect: before } : { 'dry-run': 'true' }) },
      async (name, body) => {
        assert.equal(name, order.name);
        state.writes.push(body);
        return { id: 91 };
      },
    );
  };
  return { api, plugins, plan, order, line, material, draft, input, stored, state, run };
}

test('自动编号、同组织测试资料与一行 V2 明细只发一次创建，精确回读且重复执行不补第二条', async (t) => {
  const { state, input, run, material } = await fixture(t);
  const pre = await run();
  assert.equal(pre.status, 'preview');
  assert.equal(pre.marker, 'TEST-LINE-1');
  assert.equal(state.writes.length, 0);
  const params = state.calls.find(([cmd]) => cmd === material.name + ':list')[1];
  assert.deepEqual(params.filter.$and, [
    { name: { $eq: input.references.assocProduct.value } },
    { category: { $eq: 'raw' } },
  ]);
  assert.deepEqual(params.fields, ['id', 'name', 'assocOrg.id']);
  const done = await run(pre.before);
  assert.equal(done.status, 'verified');
  assert.equal(done.detailId, 92);
  assert.equal(done.code, 'PO-91');
  assert.equal(done.approval, '暂存稿');
  assert.deepEqual(state.writes, [
    {
      date: input.values.date,
      approvalStatus: '暂存稿',
      productId: 7,
      orgId: 11,
      assocItems: [{ title: 'TEST-LINE-1', materialId: 8 }],
    },
  ]);
  assert.equal((await run(pre.before)).status, 'unchanged');
  assert.equal(state.writes.length, 1);
});
test('关联展示名称保留完整等值筛选，只向预览输出单个 TEST- 标记', async (t) => {
  const { state, input, run, order } = await fixture(t);
  input.marker = 'assocProduct.name';
  const pre = await run();
  assert.equal(pre.marker, 'TEST-RAW-1');
  assert.doesNotMatch(JSON.stringify(pre), /模拟原料/);
  assert.deepEqual(state.calls.filter(([cmd]) => cmd === order.name + ':list').at(-1)[1].filter, {
    assocProduct: { name: { $eq: input.references.assocProduct.value } },
  });
  input.references.assocProduct.value = 'TEST-RAW-1 TEST-OTHER-1';
  await assert.rejects(run(), /TEST-/);
  input.references.assocProduct.value = '正常物料';
  await assert.rejects(run(), /TEST-/);
  assert.equal(state.writes.length, 0);
});
test('受限选择无数据、结果不唯一、跨组织、同一名称切换了主键时阻止创建', async (t) => {
  const { state, run } = await fixture(t);
  const pre = await run();
  state.missing = true;
  await assert.rejects(run(pre.before), /选择范围/);
  state.missing = false;
  state.duplicate = true;
  await assert.rejects(run(pre.before), /唯一/);
  state.duplicate = false;
  state.org = 9;
  await assert.rejects(run(pre.before), /组织不一致/);
  state.org = 11;
  state.id = 10;
  await assert.rejects(run(pre.before), /重新预览/);
  assert.deepEqual(state.writes, []);
});
test('拒绝手填外键、伪造默认审批状态、明细套明细和缺少表单必填项', async (t) => {
  const { draft, state, input, run } = await fixture(t);
  const pre = await run();
  input.values.orgId = 11;
  await assert.rejects(run(pre.before), /普通业务字段/);
  delete input.values.orgId;
  input.detail.values.materialId = 8;
  await assert.rejects(run(pre.before), /普通业务字段/);
  delete input.detail.values.materialId;
  input.values.approvalStatus = '已审核';
  await assert.rejects(run(pre.before), /默认暂存稿/);
  input.values.approvalStatus = '暂存稿';
  draft.defaultValue = '已审核';
  await assert.rejects(run(pre.before), /默认暂存稿/);
  draft.defaultValue = '暂存稿';
  input.detail.detail = {};
  await assert.rejects(run(pre.before), /一行明细/);
  delete input.detail.detail;
  delete input.values.date;
  await assert.rejects(run(pre.before), /必填项/);
  assert.equal(state.writes.length, 0);
});
test('提交前重新核对单头与明细启用流程，回读异常时保留单次写入', async (t) => {
  const { order, line, plugins, state, run, stored } = await fixture(t);
  plugins.push('@nocobase/plugin-workflow');
  const pre = await run();
  for (const collection of [order.name, 'main:' + line.name]) {
    state.flows = [{ type: 'collection', enabled: true, config: { collection } }];
    await assert.rejects(run(pre.before), /工作流/);
  }
  assert.equal(state.writes.length, 0);
  state.flows = [];
  stored.assocItems[0].assocMaterial.id = 9;
  await assert.rejects(run(pre.before), /勿重复创建/);
  assert.equal((await run(pre.before)).status, 'unchanged');
  assert.equal(state.writes.length, 1);
});
test('验收同时列出待补和跳过的列表，配置提示仅在指定沙箱写入成功后给出', async () => {
  const { api, w } = models();
  const { plan } = await workspacePage(api, w);
  Object.assign(api.target, { alias: 'demo', mode: 'sandbox' });
  plan.route.parentId = 17;
  const { o } = parse('page verify --env demo --page abc --root 17 --samples'.split(' '));
  assert.throws(() => parse('page verify --page abc --samples'.split(' ')), /指定/);
  api.request = async () => [];
  const s = await inspectSamples(api, plan, o);
  assert.deepEqual([s.needsSample, s.skipped, s.queries], [2, 1, 2]);
  assert.equal(sampleReminder(api, { page: 'abc', status: 'preview' }).nextCheck, undefined);
  const saved = { page: 'abc', status: 'verified' };
  assert.equal(sampleReminder(api, saved).nextCheck.root, '17');
  api.target.mode = 'readonly';
  assert.equal(sampleReminder(api, saved).nextCheck, undefined);
  await assert.rejects(inspectSamples(api, plan, o), /沙箱/);
});
test('整数列不分组仅更改同表只读列与当前详情，增量可恢复并与蓝图一致', async () => {
  const { api, w, order } = models(),
    spec = w.tables.orders;
  spec.columns.push({ path: 'year', title: '年度', width: 100 });
  spec.form.rows.push(['year']);
  const { plan } = await workspacePage(api, w);
  const d = new Draft(plan.schema);
  const { cmd, o } = parse(
    (
      'table columns update --env demo --page abc --root 17 --block ' +
      uid(tables(d.root)[0]) +
      ' --field year --no-grouping'
    ).split(' '),
  );
  await modify(api, d, cmd, o);
  const controls = walk(d.root).filter((n) => n['x-collection-field'] === order.name + '.year');
  assert.equal(controls.length, 4);
  for (const n of controls)
    assert.equal(n['x-component-props']?.separator, n['x-read-pretty'] ? '0.00' : undefined);
  assert.equal(d.changes.length, 2);
  await modify(api, d, cmd, o);
  assert.equal(d.changes.length, 2);
  spec.columns.at(-1).noGrouping = true;
  const built = await workspacePage(api, w);
  assert.equal(revision(built.plan.schema), revision(d.root));
  const restore = new Draft(d.root);
  for (const op of d.undo) restore.replay(op);
  assert.equal(revision(restore.root), revision(plan.schema));
  await assert.rejects(modify(api, d, cmd, { ...o, field: 'date' }), /整数列/);
  spec.columns.at(-1).noGrouping = 'yes';
  await assert.rejects(workspacePage(api, w), /布尔值/);
});
