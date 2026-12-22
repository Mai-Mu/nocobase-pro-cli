import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configOf } from '../dist/config.js';
import { pagePlan } from '../dist/create.js';
import { run } from '../dist/operations.js';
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
