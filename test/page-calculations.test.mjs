import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { formRows } from '../dist/pages/forms.js';
import { calculated } from '../dist/pages/calculations.js';
import { workspacePage } from '../dist/pages/workspace.js';
import { tables, walk, verify } from '../dist/tree.js';
import { models, col, choice } from './workspace-fixture.mjs';

function context() {
  const data = models();
  const target = data.order;
  const lookup = data.line.fields.find((f) => f.name === 'assocMaterial');
  target.fields.push({
    ...structuredClone(lookup),
    name: 'materials',
    type: 'belongsToMany',
    interface: 'm2m',
    foreignKey: 'orderId',
    otherKey: 'materialId',
    sourceKey: 'id',
    through: 'relations',
  });
  return data;
}
test('显式仅展示的多对多列不与明细导出展开，不能跳过普通列校验', async () => {
  const { api, w } = context();
  const main = w.tables.orders;
  main.columns.push({ path: 'materials', title: '适用物料', width: 150, labelField: 'name' });
  main.displayOnlyRelations = ['materials'];
  const { plan, missing } = await workspacePage(api, w);
  assert.equal(
    missing.some((x) => x.item === 'materials'),
    false,
  );
  const config = walk(plan.schema).find((n) => n['x-action-settings']?.exportSettings);
  assert.ok(
    config && !config['x-action-settings'].exportSettings.some((c) => c.dataIndex.includes('materials')),
  );
  main.displayOnlyRelations = ['code'];
  await assert.rejects(workspacePage(api, w), /多对多展示列/);
});
test('多对多单头、关联选择和行内正向来源查看按 id 过滤，工具栏仍可维护', async () => {
  const { api, w, order, line } = context();
  w.tables.orders.columns.push({ path: 'materials', title: '适用物料', width: 150, labelField: 'name' });
  w.tables.orders.form.rows.push([{ path: 'materials', required: true }]);
  w.tables.orders.toolbar = undefined;
  w.tables.orders.rowActions = undefined;
  w.tables.lines.form.rows[0][0].dependsOn = [{ form: 'assocMaterial', target: 'materials' }];
  w.tables.lines.toolbar = [{ title: '采购单', table: 'orders' }];
  w.tables.lines.rowActions = [{ title: '本行来源', table: 'orders', via: '@assocOrder' }];
  w.main = 'lines';
  w.collection = line.name;
  const { plan, missing } = await workspacePage(api, w);
  assert.equal(missing.length, 2);
  assert.ok(missing.every((x) => x.item === 'materials' && x.section.includes('导出')));
  assert.deepEqual((await verify(api, plan.schema)).errors, []);
  const [master, all, linked] = tables(plan.schema);
  const source = walk(master).find((n) => n.title === '本行来源' && n['x-action'] === 'customize:popup');
  assert.equal(source['x-disabled'], undefined);
  assert.deepEqual(source['x-linkage-rules'], [
    {
      conditionType: 'basic',
      condition: { $and: [{ orderId: { $empty: true } }] },
      actions: [{ operator: 'disabled' }],
    },
  ]);
  assert.deepEqual(linked['x-decorator-props'].params.filter, {
    $and: [{ id: { $eq: '{{$nPopupRecord.orderId}}' } }],
  });
  assert.equal(all['x-decorator-props'].params.filter, undefined);
  const items = walk(all).filter((n) => n['x-collection-field'] === order.name + '.materials');
  assert.equal(items.length, 4);
  assert.ok(items.every((n) => n['x-component-props'].multiple));
  assert.equal(walk(linked).filter((n) => ['create', 'update'].includes(n['x-action'])).length, 0);
  const chooser = walk(master).find(
    (n) => n['x-collection-field'] === line.name + '.assocOrder' && n['x-component-props'].service,
  );
  assert.deepEqual(chooser['x-component-props'].service.params.filter, {
    $and: [{ materials: { id: { $eq: '{{$nForm.assocMaterial.id}}' } } }],
  });
  w.tables.lines.rowActions[0].via = '@assocMaterial';
  await assert.rejects(workspacePage(api, w), /指向目标表/);
});
test('编辑入口使用高性能表格原生逐行联动，暂存稿和已驳回均可用', async () => {
  const { api, w, order } = models();
  order.fields.push(choice('state', '暂存稿', '已驳回', '审批中', '已审核', '已作废'));
  w.tables.orders.toolbar = undefined;
  w.tables.orders.editableWhen = { field: 'state', values: ['暂存稿', '已驳回'] };
  const { plan } = await workspacePage(api, w);
  const edit = walk(plan.schema).find((n) => n['x-action'] === 'update');
  assert.equal(edit['x-disabled'], undefined);
  assert.deepEqual(edit['x-linkage-rules'], [
    {
      conditionType: 'basic',
      condition: { $and: [{ state: { $ne: '暂存稿' } }, { state: { $ne: '已驳回' } }] },
      actions: [{ operator: 'disabled' }],
    },
  ]);
  const [rule] = edit['x-linkage-rules'];
  for (const state of ['暂存稿', '已驳回', '审批中', '已审核', '已作废', null, undefined]) {
    assert.equal(
      rule.condition.$and.every((c) => state !== c.state.$ne),
      !['暂存稿', '已驳回'].includes(state),
    );
  }
});
const decimal = (name) => col(name, 'decimal', 'decimal');
const compute = (x, ...args) => runInNewContext(x.fulfill.state.value.slice(2, -2), { $deps: args });
test('金额与日期、按设备去重及逐行判定汇总均为只读内建配置', async () => {
  const { api, order, line } = models();
  order.fields.push(decimal('price'), decimal('amount'), choice('result', 'yes', 'no'));
  line.fields.push(choice('result', 'yes', 'no'));
  const settings = {
    amount: { kind: 'product', quantity: 'total', price: 'price' },
    year: { kind: 'year', date: 'date' },
    total: { kind: 'distinct', lines: 'assocItems', field: 'assocMaterial' },
    result: { kind: 'verdict', lines: 'assocItems', field: 'result', pass: 'yes', fail: 'no' },
  };
  const form = await formRows(
    { api, plugins: [], missing: [] },
    order,
    { rows: [['price', 'date'], Object.entries(settings).map(([path, calculate]) => ({ path, calculate }))] },
    'update',
  );
  const reaction = (name) => {
    const item = walk({ properties: form }).find((x) => x['x-collection-field'] === order.name + '.' + name);
    assert.equal(item['x-disabled'], true);
    return item['x-reactions'];
  };
  assert.equal(compute(reaction('amount'), 3, '0.10'), 0.3);
  assert.equal(compute(reaction('amount'), 5, ''), null);
  assert.equal(compute(reaction('year'), '2027-05-02'), 2027);
  assert.equal(
    compute(reaction('total'), [
      { assocMaterial: { id: 1 } },
      { assocMaterial: { id: '1' } },
      { assocMaterial: { id: 2 } },
      {},
    ]),
    2,
  );
  assert.equal(compute(reaction('result'), [{ result: 'yes' }, {}]), null);
  assert.equal(compute(reaction('result'), [{ result: 'no' }, {}]), 'no');
  assert.equal(compute(reaction('result'), [{ result: 'yes' }]), 'yes');
  await assert.rejects(
    calculated(api, order, decimal('amount'), { ...settings.amount, expression: 'arbitrary' }, false),
    /未知属性/,
  );
  await assert.rejects(calculated(api, order, decimal('price'), settings.amount, false), /自身/);
  const out = col('snap', 'json', 'json');
  const snapshot = await calculated(
    api,
    line,
    out,
    { kind: 'snapshot', source: 'assocOrder', fields: ['date'] },
    false,
  );
  assert.equal(compute(snapshot, { id: 1, date: '2020-01-01', other: 'untouched' }).other, undefined);
  await assert.rejects(
    calculated(api, line, out, { kind: 'snapshot', source: 'assocOrder', fields: ['assocItems'] }, false),
    /普通字段/,
  );
});
test('实测计算缺少数据保持空值，按核查方式计算边界允差与差方向', async () => {
  const { api, line, order, material } = models();
  const modes = {
    H: 'ratio',
    diff: 'difference',
    scale: 'scale',
    resolution: 'resolution',
    voltage: 'voltage',
    manual: 'manual',
  };
  order.fields.push(
    { ...structuredClone(line.fields.find((f) => f.name === 'assocMaterial')), name: 'guide' },
    choice('method', ...Object.keys(modes)),
    decimal('limit'),
  );
  line.fields.push(decimal('a'), decimal('b'), decimal('extra'), choice('manual', 'pass', 'fail'));
  const config = {
    kind: 'measurement',
    rule: 'assocOrder',
    method: 'method',
    limit: 'limit',
    guide: 'guide',
    key: 'name',
    reverseKeys: ['rev'],
    modes,
    manual: 'manual',
    pass: 'pass',
    fail: 'fail',
    indicated: 'a',
    measured: 'b',
    extra: 'extra',
  };
  const result = await calculated(
    api,
    line,
    choice('result', 'pass', 'fail'),
    { ...config, output: 'result' },
    true,
  );
  const delta = await calculated(api, line, decimal('delta'), { ...config, output: 'delta' }, true);
  for (const [mode, limit, a, b, e, manual, d, res] of [
    ['H', 0.3, 0.1, 0.4, null, null, 1, 'pass'],
    ['scale', 1, 10, 12, 100, null, 2, 'fail'],
    ['resolution', 0.1, 10, 10.2, 0.1, null, 1, 'pass'],
    ['voltage', 1, 100, 95, null, null, 5, 'pass'],
    ['diff', 2, 5, 7, null, null, -2, 'pass'],
    ['manual', null, 4, 5, null, 'pass', null, 'pass'],
    ['scale', 1, 10, 12, 0, null, null, null],
    ['diff', 10, '', 5, null, null, null, null],
  ]) {
    const args = [{ method: mode, limit, guide: { name: 'rev' } }, a, b, e, manual];
    assert.equal(compute(delta, ...args), d);
    assert.equal(compute(result, ...args), res);
  }
});
