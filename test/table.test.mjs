import test from 'node:test';
import assert from 'node:assert/strict';
import { revision, inspect, uid, walk, verify, byId, formGrid } from '../dist/tree.js';
import { Draft } from '../dist/edit.js';
import { modify } from '../dist/widgets.js';
import { configureTable } from '../dist/configure.js';
import { model, blue, fixture, fake } from './fixtures.mjs';

test('已有表格可从关联表补列，按关联路径验证，重跑不覆盖人工配置', async () => {
  const t = fixture();
  delete t.tab.properties.filters;
  delete t.block['x-component-props'].configColumns;
  delete t.filter['x-component-props'].configColumns;
  delete t.exportFile['x-action-settings'];
  const main = structuredClone(model);
  main.fields.push({
    name: 'group',
    interface: 'm2o',
    type: 'belongsTo',
    target: 'groups',
    targetKey: 'code',
    foreignKey: 'groupCode',
  });
  main.fields.push({
    name: 'groupCode',
    interface: 'input',
    type: 'string',
    uiSchema: { 'x-display': 'hidden' },
  });
  main.fields.push({ name: 'start', interface: 'datetimeNoTz', type: 'datetimeNoTz' });
  const here = {
    ...fake,
    collection: async (name) =>
      name === main.name
        ? main
        : {
            name: 'groups',
            fields: [
              { name: 'name', interface: 'input' },
              { name: 'code', interface: 'input' },
            ],
          },
  };
  const o = { block: uid(t.block) };
  const plan = {
    collection: main.name,
    columns: Object.keys(blue.columns).map((path) => ({ path, title: path })),
    filters: [
      { path: 'group.name', title: '分组' },
      { path: 'start', title: '开始日期' },
      { path: 'groupCode', title: '分组编码' },
    ],
    filterPlacement: 'form',
    advanced: true,
    exportTitle: '清单',
  };
  plan.columns.splice(1, 0, { path: 'group.name', title: '分组' });
  plan.columns.push({ path: 'group.code', title: '分组编码' });
  const d = new Draft(t.schema);
  await configureTable(here, d, o, plan);
  const page = inspect(d.root).tables[0];
  assert.equal(page.columns[1].field, 'group.name');
  assert.equal(page.columns[0].uid, uid(t.table.properties.column_code));
  assert.equal(page.actions.find((x) => x.type === 'export').fields[1], 'group.name');
  assert.deepEqual(
    page.filters[0].fields.map((f) => f.operator),
    ['$includes', '$dateOn', '$includes'],
  );
  const search = byId(d.root, page.filters[0].uid);
  assert.deepEqual(
    walk(search)
      .filter((n) => n['x-collection-field'])
      .map((n) => n['x-component']),
    ['CollectionField', 'DatePicker', 'Input'],
  );
  const previous = new Draft(d.root);
  walk(byId(previous.root, page.filters[0].uid))
    .filter((n) => n['x-collection-field'])
    .forEach((n) => (n['x-component'] = 'CollectionField'));
  await configureTable(here, previous, o, plan);
  assert.equal(previous.changes.length, 2);
  assert.equal(revision(previous.root), revision(d.root));
  assert.equal((await verify(here, d.root)).valid, true);
  const second = new Draft(d.root);
  await configureTable(here, second, o, plan);
  assert.equal(second.changes.length, 0);
  await assert.rejects(
    configureTable(here, new Draft(t.schema), o, { ...plan, columns: plan.columns.slice(1) }),
    /未覆盖/,
  );
  const missing = new Draft(t.schema);
  await configureTable(here, missing, o, { ...plan, filters: [{ path: 'group.none', title: '不存在' }] });
  assert.equal(missing.missing[0].item, 'group.none');
  assert.equal(inspect(missing.root).tables[0].filters.length, 0);
});
test('表内筛选支持一层明细，表单按真实子表校验同名字段，列表不展开多值关联', async () => {
  const t = fixture(),
    main = structuredClone(model);
  main.fields.push({ name: 'lines', type: 'hasMany', interface: 'o2m', target: 'test_lines' });
  const lines = {
    name: 'test_lines',
    fields: [
      { name: 'name', interface: 'input' },
      { name: 'code', interface: 'input' },
    ],
  };
  const here = { ...fake, collection: async (key) => (key === main.name ? main : lines) };
  formGrid(t.create).properties.lines = {
    'x-uid': 'lines',
    'x-collection-field': main.name + '.lines',
    'x-component': 'CollectionField',
    properties: {
      sub: {
        'x-uid': 'subGrid',
        'x-component': 'AssociationField.SubTableV2',
        properties: {
          name: {
            'x-uid': 'childName',
            'x-component': 'CollectionField',
            'x-collection-field': 'test_lines.name',
          },
        },
      },
    },
  };
  const d = new Draft(t.schema),
    o = { block: uid(t.block) };
  await modify(here, d, 'filter add', { ...o, field: 'lines.code' });
  await configureTable(here, d, o, {
    collection: main.name,
    columns: [...Object.keys(blue.columns), 'lines.name'].map((path) => ({ path, title: path })),
    filters: [{ path: 'lines.name', title: '明细名称' }],
  });
  const table = inspect(d.root).tables[0];
  assert.deepEqual(table.actions.find((a) => a.type === 'filter').fields.slice(-2), [
    'lines.code',
    'lines.name',
  ]);
  assert.ok(!table.columns.some((c) => c.field === 'lines.name'));
  assert.deepEqual(
    d.missing.map((i) => i.item),
    ['lines.name'],
  );
  assert.equal((await verify(here, d.root)).valid, true);
  const n = byId(d.root, 'childName');
  n['x-collection-field'] = main.name + '.name';
  assert.ok((await verify(here, d.root)).errors.some((e) => e.includes('字段绑定错误 lines.name')));
  n['x-collection-field'] = 'test_lines.name';
  byId(d.root, 'subGrid').properties.copy = { ...n, 'x-uid': 'copyName' };
  assert.ok((await verify(here, d.root)).errors.some((e) => e.includes('字段重复')));
});
test('列表跨四层关联并展示所属单据的多值明细，筛选和导出各自检查可用范围', async () => {
  const t = fixture(),
    main = structuredClone(model);
  delete t.exportFile['x-action-settings'];
  main.fields.push({ name: 'source', type: 'belongsTo', target: 'orders' });
  const orders = {
    name: 'orders',
    fields: [
      { name: 'parent', type: 'belongsTo', target: 'orders' },
      { name: 'lines', type: 'hasMany', interface: 'o2m', target: 'parts' },
      { name: 'code', interface: 'input' },
    ],
  };
  const parts = {
    name: 'parts',
    fields: [
      { name: 'id', primaryKey: true },
      { name: 'itemCode', interface: 'input' },
      { name: 'more', type: 'hasMany', interface: 'o2m', target: 'parts' },
    ],
  };
  const api = { ...fake, collection: async (key) => ({ [main.name]: main, orders, parts })[key] };
  const long = { path: 'source.parent.parent.parent.code', title: '上游单号' };
  const plan = {
    collection: main.name,
    columns: [
      ...Object.keys(blue.columns).map((path) => ({ path, title: path })),
      long,
      { path: 'source.lines', labelField: 'itemCode', title: '明细编码' },
      { path: 'source.parent.lines', labelField: 'more.itemCode', title: '跨多组明细' },
      { path: 'source.parent.parent.parent.parent.code', title: '过深' },
    ],
    filters: [long, { path: 'source.lines.itemCode', title: '明细编码' }],
    exportTitle: '清单',
    detailsLink: 'code',
    linkExisting: true,
  };
  const o = { block: uid(t.block) },
    d = new Draft(t.schema);
  await configureTable(api, d, o, plan);
  const table = inspect(d.root).tables[0];
  assert.deepEqual(
    table.columns.slice(-2).map((c) => c.field),
    [long.path, 'source.lines'],
  );
  assert.deepEqual(table.actions.find((a) => a.type === 'export').fields, [
    ...Object.keys(blue.columns),
    long.path,
  ]);
  assert.equal(table.actions.find((a) => a.type === 'filter').fields.at(-1), 'source.lines.itemCode');
  assert.deepEqual(
    d.missing.map((x) => [x.section, x.item]),
    [
      ['列表', 'source.parent.lines'],
      ['列表', 'source.parent.parent.parent.parent.code'],
      ['筛选', long.path],
      ['导出', 'source.lines'],
    ],
  );
  assert.deepEqual((await verify(api, d.root)).errors, []);
  const again = new Draft(d.root);
  await configureTable(api, again, o, plan);
  assert.deepEqual(again.changes, []);
});
test('保留已有多对一显示字段，表格排序变更不能夹带其他设置', async () => {
  const t = fixture(),
    main = structuredClone(model);
  main.fields.push({ name: 'group', type: 'belongsTo', interface: 'm2o', target: 'test_groups' });
  const col = t.table.properties.column_code;
  col.properties = {
    group: {
      ...col.properties.code,
      'x-collection-field': main.name + '.group',
      'x-component-props': { fieldNames: { label: 'name', value: 'id' } },
    },
  };
  const d = new Draft(t.schema);
  await configureTable(
    { ...fake, collection: async () => main },
    d,
    { block: uid(t.block) },
    {
      collection: main.name,
      columns: Object.keys(blue.columns).map((k) => ({ path: k === 'code' ? 'group' : k, title: k })),
      filters: [{ path: 'name', title: '名称' }],
    },
  );
  assert.equal(byId(d.root, uid(col)).properties.group['x-component-props'].fieldNames.label, 'name');
  const b = byId(d.root, uid(t.block)),
    old = b['x-decorator-props'];
  const next = { ...old, params: { ...old.params, sort: ['code'] } };
  d.patch(b, { 'x-decorator-props': next });
  assert.throws(() => d.patch(b, { 'x-decorator-props': { ...next, collection: 'other' } }), /不允许/);
  assert.throws(() => d.patch(b, { 'x-disabled': true }), /不允许/);
  const input = walk(formGrid(byId(d.root, uid(t.create)))).find((n) => n['x-decorator'] === 'FormItem');
  d.patch(input, { 'x-disabled': true });
  assert.equal(input['x-disabled'], true);
});
test('已有列表可按需补齐默认操作和导出，保留人工表单、关联名称和其他请求参数', async () => {
  const t = fixture(),
    main = structuredClone(model);
  for (const key of ['formulaBlock', 'columnSettings', 'exportFile', 'filter'])
    delete t.actions.properties[key];
  delete t.block['x-component-props'].configColumns;
  const originalForm = revision(t.create);
  main.fields.push({ name: 'group', type: 'belongsTo', interface: 'm2o', target: 'test_groups' });
  const col = t.table.properties.column_code;
  col.properties = {
    group: {
      ...col.properties.code,
      'x-collection-field': main.name + '.group',
      'x-component-props': { fieldNames: { label: 'name', value: 'id' } },
    },
  };
  const here = {
    ...fake,
    collection: async (name) =>
      name === main.name ? main : { name, fields: [{ name: 'name', interface: 'input' }] },
  };
  const o = { block: uid(t.block) };
  const spec = {
    collection: main.name,
    defaults: true,
    pageSize: 10,
    exportTitle: '物料',
    ensureExport: true,
    columns: Object.keys(blue.columns).map((k) =>
      k === 'code' ? { path: 'group', title: '分类名称', labelField: 'name' } : { path: k, title: k },
    ),
    filters: [
      { path: 'group', title: '分类名称', labelField: 'name' },
      { path: 'name', title: '名称' },
    ],
    buttons: ['筛选', '方案筛选', '列设置', '字段排序', '刷新', '导出'],
  };
  const d = new Draft(t.schema);
  await configureTable(here, d, o, spec);
  const table = inspect(d.root).tables[0],
    block = byId(d.root, o.block);
  assert.deepEqual(d.missing, []);
  assert.deepEqual(table.missingDefaults, []);
  assert.deepEqual(table.filters, []);
  assert.deepEqual(block['x-decorator-props'].params, {
    ...t.block['x-decorator-props'].params,
    pageSize: 10,
  });
  assert.equal(revision(byId(d.root, uid(t.create))), originalForm);
  assert.deepEqual(table.actions.find((a) => a.type === 'filter').fields, ['group.name', 'name']);
  const output = table.actions.find((a) => a.type === 'export');
  assert.equal(output.title, '导出');
  assert.deepEqual(output.fields, ['group.name', ...Object.keys(blue.columns).slice(1)]);
  assert.equal((await verify(here, d.root)).valid, true);
  const next = new Draft(d.root);
  await configureTable(here, next, o, spec);
  assert.deepEqual(next.changes, []);
  await assert.rejects(
    configureTable(here, new Draft(d.root), o, { ...spec, exportTitle: '改名' }),
    /导出配置存在差异/,
  );
  await assert.rejects(
    configureTable(here, new Draft(t.schema), o, {
      ...spec,
      columns: [{ ...spec.columns[0], labelField: 'id' }, ...spec.columns.slice(1)],
    }),
    /显示字段/,
  );
  for (const pageSize of [0, 201, 1.5, '10'])
    await assert.rejects(configureTable(here, new Draft(t.schema), o, { ...spec, pageSize }), /每页条数/);
  const provider = block['x-decorator-props'];
  assert.throws(
    () =>
      d.patch(block, {
        'x-decorator-props': { ...provider, params: { ...provider.params, pageSize: 12, filter: {} } },
      }),
    /不允许/,
  );
  const legacy = new Draft(t.schema);
  await configureTable(here, legacy, o, {
    ...spec,
    ensureExport: false,
    defaults: false,
    pageSize: undefined,
  });
  assert.ok(!inspect(legacy.root).tables[0].actions.some((a) => a.type === 'export'));
  assert.equal(inspect(legacy.root).tables[0].missingDefaults.length, 3);
  assert.equal(byId(legacy.root, o.block)['x-decorator-props'].params.pageSize, blue.pageSize);
  const partial = new Draft(t.schema);
  await configureTable({ ...here, plugins: async () => ['high-performance-table'] }, partial, o, spec);
  assert.deepEqual(
    partial.missing.map((m) => m.item),
    ['export'],
  );
  assert.ok(!inspect(partial.root).tables[0].actions.some((a) => a.type === 'export'));
});
