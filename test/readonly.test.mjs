import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configOf } from '../dist/config.js';
import { pagePlan } from '../dist/create.js';
import { run } from '../dist/operations.js';
import { Draft } from '../dist/edit.js';
import { modify } from '../dist/widgets.js';
import { parse } from '../dist/args.js';
import { inspect, verify, walk, uid } from '../dist/tree.js';
import { model } from './fixtures.mjs';

const target = configOf({
  env: 'lab',
  url: 'http://127.0.0.1',
  mode: 'sandbox',
  prefix: 't_ai_test_',
  root: '101',
});

test('只读列表保留关联列和只读弹窗，不产生表单及写入动作', async () => {
  const m = structuredClone(model);
  m.fields.push({ name: 'group', type: 'belongsTo', interface: 'm2o', target: 'test_groups' });
  const api = {
    target,
    plugins: async () => ['high-performance-table', 'block-table', 'action-export-pro'],
    collection: async (key) =>
      key === m.name ? m : { name: 'test_groups', fields: [{ name: 'name', interface: 'input' }] },
  };
  const spec = {
    view: 'readonly',
    key: 'test-read-list',
    title: '资料',
    collection: m.name,
    pageSize: 10,
    detailsLink: 'code',
    columns: [
      { path: 'code', title: '编号' },
      { path: 'group.name', title: '分类' },
      { path: 'missing', title: '缺项' },
    ],
    filters: [{ path: 'code', title: '编号' }],
    exportTitle: '资料',
    buttons: ['同步'],
  };
  const { plan, missing } = await pagePlan(api, spec);
  assert.deepEqual(missing.map((x) => x.item).sort(), ['missing', '同步']);
  const { schema } = plan;
  const t = inspect(schema).tables[0];
  assert.deepEqual(t.missingDefaults, []);
  assert.deepEqual(t.filters, []);
  assert.deepEqual(t.columns[0].details, ['code', 'group.name']);
  assert.equal(t.actions.find((a) => a.type === 'export').title, '导出');
  assert.deepEqual(t.actions.find((a) => a.type === 'export').fields, ['code', 'group.name']);
  assert.equal(t.actions.length, 6);
  assert.equal(
    walk(schema).some((x) => ['create', 'destroy', 'update', 'importXlsx', 'submit'].includes(x['x-action'])),
    false,
  );
  assert.equal(new Set(walk(schema).map(uid)).size, walk(schema).length);
  assert.equal((await verify(api, schema)).valid, true);
  assert.equal(inspect((await pagePlan(api, spec)).plan.schema).fingerprint, inspect(schema).fingerprint);
  await assert.rejects(pagePlan(api, { ...spec, create: ['code'] }), /只读列表/);
  assert.equal((await pagePlan(api, { ...spec, columns: spec.columns.slice(-1) })).plan, undefined);
  const off = await pagePlan(
    { ...api, plugins: async () => ['high-performance-table', 'block-table'] },
    spec,
  );
  assert.ok(!inspect(off.plan.schema).tables[0].actions.some((a) => a.type === 'export'));
});

test('只读记录按明细查单头，固定范围与交互筛选独立，行查看绑定本条明细', async (t) => {
  const lines = structuredClone(model);
  lines.fields.push({ name: 'order', type: 'belongsTo', interface: 'm2o', target: 'orders' });
  const orders = {
    name: 'orders',
    fields: [
      { name: 'number', interface: 'input' },
      { name: 'origin', interface: 'select', uiSchema: { enum: [{ value: 'mobile', label: '移动端' }] } },
    ],
  };
  const api = {
    target,
    plugins: async () => ['high-performance-table', 'block-table', 'action-export-pro'],
    collection: async (name) => (name === lines.name ? lines : orders),
  };
  const spec = {
    key: 'sample-history',
    view: 'readonly',
    title: '操作记录',
    collection: lines.name,
    pageSize: 15,
    sort: ['-createdAt', '-id'],
    dataScope: [
      { path: 'order.origin', eq: 'mobile' },
      { path: 'order.number', notEmpty: true },
    ],
    columns: [
      { path: 'order.number', title: '来源单号' },
      { path: 'name', title: '名称' },
    ],
    filters: [{ path: 'name', title: '名称' }],
    buttons: ['查看', '导出'],
    rowView: true,
    exportTitle: '操作记录',
  };
  const { plan, missing } = await pagePlan(api, spec);
  assert.deepEqual(missing, []);
  const params = plan.block['x-decorator-props'].params;
  assert.deepEqual(params.filter, {
    $and: [{ order: { origin: { $eq: 'mobile' } } }, { order: { number: { $notEmpty: true } } }],
  });
  assert.deepEqual(params.sort, ['-createdAt', '-id']);
  assert.equal(params.pageSize, 15);
  const table = inspect(plan.schema).tables[0];
  assert.deepEqual(table.filters, []);
  assert.deepEqual(table.actions.find((a) => a.type === 'filter').fields, ['name']);
  assert.deepEqual(table.actions.find((a) => a.type === 'export').fields, ['order.number', 'name']);
  const view = table.actions.find((a) => a.type === 'view');
  assert.equal(view.form.length, 2);
  const nodes = walk(plan.schema);
  assert.equal(
    nodes.find((n) => n['x-decorator'] === 'DetailsBlockProvider')['x-decorator-props'].collection,
    lines.name,
  );
  assert.equal(
    nodes.some((n) => ['create', 'update', 'destroy', 'submit'].includes(n['x-action'])),
    false,
  );
  const dir = mkdtempSync(join(tmpdir(), 'orchisky-record-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'page.json');
  writeFileSync(file, JSON.stringify(spec));
  const check = () =>
    run({ ...api, route: async () => plan.route, schema: async () => plan.schema }, 'page verify', {
      page: uid(plan.schema),
      file,
    });
  assert.equal((await check()).valid, true);
  delete params.filter;
  assert.equal((await check()).differences[0].key, 'dataScope');
  for (const bad of [
    { sort: ['invalid'] },
    { sort: ['id', '-id'] },
    { dataScope: [{ path: 'order.missing', notEmpty: true }] },
    { dataScope: [{ path: 'order.origin', eq: 'unknown' }] },
    { dataScope: [{ path: 'name', eq: '{{user}}' }] },
    { dataScope: [{ path: 'name', eq: { $ne: null } }] },
    { dataScope: [] },
    { rowView: 'true' },
  ])
    await assert.rejects(pagePlan(api, { ...spec, ...bad }));
});

test('只读操作时间按需显示到秒，详情沿用列表格式，不影响普通列', async () => {
  const api = {
    target,
    plugins: async () => ['high-performance-table', 'block-table'],
    collection: async () => model,
  };
  const build = (path, showTime) =>
    pagePlan(api, {
      key: 'timestamp-log',
      view: 'readonly',
      title: '操作记录',
      collection: model.name,
      columns: [{ path, title: '操作时间', showTime }],
      rowView: true,
      filters: [],
    });
  const fields = async (option) =>
    walk((await build('createdAt', option)).plan.schema)
      .filter((n) => n['x-collection-field'] === model.name + '.createdAt')
      .map((n) => n['x-component-props']);
  const found = await fields(true);
  assert.equal(found.length, 2);
  const format = { showTime: true, dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss' };
  assert.ok(
    found.some((p) => p.dataPickerFormat?.timeFormat === format.timeFormat && p.dataPickerFormat.showTime),
  );
  assert.ok(
    found.some((p) => p.showTime && p.timeFormat === format.timeFormat && p.dateFormat === format.dateFormat),
  );
  assert.ok((await fields(undefined)).every((p) => !p.showTime && !p.dataPickerFormat));
  await assert.rejects(build('name', true), /showTime/);
  await assert.rejects(build('createdAt', 'true'), /showTime/);
  const { plan } = await build('createdAt', undefined);
  const { cmd, o } = parse([
    'table',
    'columns',
    'update',
    '--env',
    'lab',
    '--page',
    uid(plan.schema),
    '--block',
    uid(plan.block),
    '--field',
    'createdAt',
    '--show-time',
  ]);
  const d = new Draft(plan.schema);
  await modify(api, d, cmd, o);
  assert.equal(d.changes.length, 2);
  assert.deepEqual(
    walk(d.root)
      .filter((n) => n['x-collection-field'] === model.name + '.createdAt')
      .map((n) => n['x-component-props']),
    found,
  );
  await modify(api, d, cmd, o);
  assert.equal(d.changes.length, 2);
  const ordinary = (await build('name', undefined)).plan;
  await assert.rejects(
    modify(api, new Draft(ordinary.schema), cmd, { ...o, field: 'name', block: uid(ordinary.block) }),
    /日期时间/,
  );
});

test('导出按钮直接显示标题，校验拦截旧翻译表达式并允许自定义纯文本', async () => {
  const file = 'examples/readonly.json';
  const api = {
    target,
    plugins: async () => ['high-performance-table', 'block-table', 'action-export-pro'],
    collection: async () => model,
  };
  const { plan } = await pagePlan(api, JSON.parse(readFileSync(file, 'utf8')));
  const server = { ...api, route: async () => plan.route, schema: async () => plan.schema };
  const options = { file, page: uid(plan.schema) };
  const button = walk(plan.schema).find((n) => n['x-component'] === 'ExportAttachmentAction');
  const settings = structuredClone(button['x-action-settings']);
  assert.equal(button.title, '导出');
  button.title = '{{ t("Export") }}';
  const failed = await run(server, 'page verify', options);
  assert.equal(failed.valid, false);
  assert.ok(failed.errors.some((s) => s.includes('导出按钮标题') && s.includes(uid(button))));
  button.title = '导出清单';
  assert.equal((await run(server, 'page verify', options)).valid, true);
  assert.deepEqual(button['x-action-settings'], settings);
});

test('使用只读蓝图核验时也检查编码弹窗内的操作', async () => {
  const file = 'examples/readonly.json',
    spec = JSON.parse(readFileSync(file, 'utf8'));
  const api = {
    target,
    plugins: async () => ['high-performance-table', 'block-table', 'action-export-pro'],
    collection: async () => model,
  };
  const { plan } = await pagePlan(api, spec);
  const options = { file, page: uid(plan.schema) };
  const server = { ...api, route: async () => plan.route, schema: async () => plan.schema };
  const initial = await run(server, 'page verify', options);
  assert.equal(initial.valid, true, JSON.stringify(initial.errors));
  const layout = walk(plan.schema).find((n) => n['x-decorator'] === 'DetailsBlockProvider')[
    'x-component-props'
  ];
  assert.deepEqual(layout, {
    layout: 'horizontal',
    labelWidth: 120,
    labelAlign: 'right',
    labelWrap: true,
    colon: true,
  });
  layout.labelWidth = 160;
  assert.ok((await run(server, 'page verify', options)).differences.some((d) => d.key === 'formLayouts'));
  layout.labelWidth = 120;
  const popup = walk(plan.schema).find((n) => n['x-action'] === 'view');
  popup.properties.edit = { 'x-uid': 'extraEditor', 'x-component': 'Action', 'x-action': 'update' };
  const after = await run(server, 'page verify', options);
  assert.equal(after.valid, false);
  assert.ok(after.errors.some((s) => s.includes('extraEditor')));
});
