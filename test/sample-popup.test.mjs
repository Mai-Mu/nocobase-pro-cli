import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workspacePage } from '../dist/pages/workspace.js';
import { ensureSample } from '../dist/sample.js';
import { tables, uid } from '../dist/tree.js';
import { models, col } from './workspace-fixture.mjs';

async function fixture(t, history = false) {
  const { api, w, order, line, material } = models();
  Object.assign(api.target, { alias: 'demo', mode: 'sandbox' });
  const ref = line.fields.find((f) => f.name === 'assocMaterial');
  const org = { ...ref, name: 'assocOrg', foreignKey: 'orgId' };
  const dept = { ...ref, name: 'assocDept', foreignKey: 'deptId', target: 'departments' };
  order.fields.push(org, dept, col('label', 'textarea', 'text'));
  line.fields.push(org, dept);
  material.fields.push(org);
  w.tables.lines.form.rows.push(['assocOrg', 'assocDept']);
  if (history) {
    w.tables.lines.create = false;
    w.tables.lines.edit = false;
  }
  const collection = api.collection;
  api.collection = async (name) => (name === 'departments' ? material : collection(name));
  const { plan, missing } = await workspacePage(api, w);
  assert.deepEqual(missing, []);
  plan.route.parentId = 17;
  const block = tables(plan.schema).find((n) => n['x-decorator-props'].params.filter?.$and);
  const input = {
    collection: line.name,
    group: 'assocOrg',
    current: 'assocOrder',
    references: { assocOrder: { field: 'label', value: 'TEST-ORDER' } },
    values: { title: 'TEST-LINE' },
    marker: 'title',
    ...(history ? { history: true } : { inherit: { assocDept: 'assocOrder.assocDept' } }),
  };
  const state = {
    queries: [],
    writes: [],
    row: { id: 11, label: 'TEST-ORDER', assocOrg: { id: 4 }, assocDept: { id: 21 } },
    saved: { id: 34, assocOrg: { id: 4 }, assocOrder: { id: 11 }, assocDept: { id: 21 } },
  };
  api.request = async (cmd, p, body) => {
    assert.equal(body, undefined);
    state.queries.push([cmd, p]);
    if (cmd === line.name + ':list') return state.writes.length || state.exists ? [state.saved] : [];
    if (cmd === material.name + ':list') return [{ id: 41, name: 'TEST-MAT', assocOrg: { id: 4 } }];
    assert.equal(cmd, order.name + ':list');
    return [state.row];
  };
  const dir = mkdtempSync(join(tmpdir(), 'orchisky-popup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'sample.json');
  const run = async (before) => {
    writeFileSync(file, JSON.stringify(input));
    return ensureSample(
      api,
      plan,
      { env: 'demo', file, block: uid(block), ...(before ? { expect: before } : { 'dry-run': 'true' }) },
      async (name, body) => {
        assert.equal(name, line.name);
        state.writes.push(body);
        return { id: 34 };
      },
    );
  };
  return { state, run, block, input, order, line };
}

test('当前行只在整表为空时补一条，继承来源部门并按来源 ID 复核', async (t) => {
  const { run, state } = await fixture(t);
  const pre = await run();
  assert.equal(pre.status, 'preview');
  state.row.id = 12;
  await assert.rejects(run(pre.before), /重新预览/);
  state.row.id = 11;
  assert.equal((await run(pre.before)).status, 'verified');
  assert.deepEqual(state.writes, [{ title: 'TEST-LINE', orderId: 11, orgId: 4, deptId: 21 }]);
  assert.deepEqual(state.queries.at(-1)[1].filter.$and[0], { $and: [{ assocOrder: { id: { $eq: 11 } } }] });
  assert.equal((await run()).status, 'unchanged');
  assert.deepEqual(state.queries.at(-1)[1].filter, {});
});

test('当前行必须使用精确 TEST- 引用和单一原生范围，拒绝未知表达式及伪造归属', async (t) => {
  const { run, state, block, input } = await fixture(t);
  input.references.assocOrder.value = '订单';
  await assert.rejects(run(), /TEST-/);
  input.references.assocOrder.value = 'TEST-ORDER';
  input.inherit.assocDept = 'assocOrder.assocOrg';
  await assert.rejects(run(), /继承/);
  delete input.inherit;
  block['x-decorator-props'].params.filter.$and[0].assocOrder.id.$eq = '{{$nPopupRecord.nested.id}}';
  await assert.rejects(run(), /直接关联/);
  assert.equal(state.writes.length, 0);
});

test('无可用单头文本时按唯一测试明细匹配，重复明细终止', async (t) => {
  const { run, state, input } = await fixture(t);
  input.references.assocOrder.field = 'assocItems.title';
  state.row.assocItems = [{ title: 'TEST-ORDER' }];
  const pre = await run();
  assert.equal(pre.status, 'preview');
  state.row.assocItems.push({ title: 'TEST-ORDER' });
  await assert.rejects(run(pre.before), /唯一/);
  assert.equal(state.writes.length, 0);
});

test('只读历史以当前记录详情为限，拒绝审批字段、自由写入及工作流', async (t) => {
  const { run, state, input, line } = await fixture(t, true);
  const pre = await run();
  assert.equal(pre.history, true);
  input.values.approvedAt = '2026-02-04';
  await assert.rejects(run(pre.before), /审核/);
  delete input.values.approvedAt;
  line.fields.push(col('approvalStatus'));
  await assert.rejects(run(pre.before), /审核/);
  line.fields.pop();
  assert.equal((await run(pre.before)).status, 'verified');
  assert.deepEqual(state.writes, [{ title: 'TEST-LINE', orgId: 4, orderId: 11 }]);
});

test('同组织多对多只追加一个已有测试资料主键，不提交更新目标对象', async (t) => {
  const { run, state, input, line, block } = await fixture(t);
  const ref = line.fields.find((f) => f.name === 'assocMaterial');
  Object.assign(ref, {
    type: 'belongsToMany',
    interface: 'm2m',
    through: 't_ai_test_junction',
    otherKey: 'materialId',
    foreignKey: 'itemId',
  });
  const change = (n) => {
    if (n['x-collection-field'] === line.name + '.assocMaterial' && n['x-component-props'])
      n['x-component-props'].multiple = true;
    Object.values(n.properties || {}).forEach(change);
  };
  change(block);
  input.references.assocMaterial = { field: 'name', value: 'TEST-MAT' };
  state.saved.assocMaterial = [{ id: 41 }];
  const pre = await run();
  ref.through = 'other';
  await assert.rejects(run(pre.before), /prefix/);
  ref.through = 't_ai_test_junction';
  assert.equal((await run(pre.before)).status, 'verified');
  assert.deepEqual(state.writes[0].assocMaterial, [41]);
});
