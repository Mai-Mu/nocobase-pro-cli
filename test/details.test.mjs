import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../dist/args.js';
import { revision, inspect, uid, walk, verify, byId, formGrid } from '../dist/tree.js';
import { Draft } from '../dist/edit.js';
import { modify } from '../dist/widgets.js';
import { configureTable, configureSubtables, completeCurrentDetails } from '../dist/configure.js';
import { model, blue, fixture, fake } from './fixtures.mjs';

const expectedFormLayout = {
  layout: 'horizontal',
  labelAlign: 'right',
  labelWidth: 120,
  labelWrap: true,
  colon: true,
};
test('新建及单独追加的表单采用标准布局，旧表单只有显式指定才套用', async () => {
  const t = fixture(),
    o = { block: uid(t.block), form: 'create' };
  assert.deepEqual(
    inspect(t.schema).formLayouts.map((x) => x.settings),
    [expectedFormLayout, expectedFormLayout],
  );
  const original = walk(t.create).find((n) => n['x-decorator'] === 'FormBlockProvider');
  original['x-component-props'] = { layout: 'vertical', size: 'large', colon: false };
  const d = new Draft(t.schema);
  await modify(fake, d, 'form layout', { ...o, columns: '1' });
  const provider = byId(d.root, uid(original));
  assert.deepEqual(provider['x-component-props'], original['x-component-props']);
  const grid = formGrid(byId(d.root, uid(t.create))),
    before = revision(grid);
  const argv = [
    'form',
    'layout',
    '--env',
    'test',
    '--form',
    'create',
    '--page',
    uid(t.schema),
    '--block',
    o.block,
  ];
  assert.throws(() => parse(argv), /columns/);
  await modify(fake, d, 'form layout', parse([...argv, '--standard']).o);
  assert.deepEqual(provider['x-component-props'], { size: 'large', ...expectedFormLayout });
  assert.equal(revision(grid), before);
  const again = new Draft(d.root);
  await modify(fake, again, 'form layout', { ...o, standard: 'true' });
  assert.deepEqual(again.changes, []);
  delete t.actions.properties.create;
  delete t.table.properties.rowActions;
  const add = new Draft(t.schema);
  for (const action of ['create', 'edit'])
    await modify(fake, add, 'action add', { block: o.block, action, fields: blue.create.join(',') });
  assert.deepEqual(
    inspect(add.root).formLayouts.map((x) => x.settings),
    [expectedFormLayout, expectedFormLayout],
  );
});
test('为已有表格的新编号列补只读详情抽屉，保留 URL 联动和业务按钮', async () => {
  const t = fixture(),
    o = { block: uid(t.block) };
  delete t.table.properties.column_code;
  const mappings = [{ field: ['group', 'id'], parameter: 'groupIds', operator: '$eq' }];
  t.block['x-decorator-props'].urlFilterMappings = mappings;
  t.actions.properties.dispatch = { 'x-component': 'DemoOperationDispatchAction', 'x-uid': 'demoDispatch' };
  const plan = {
    collection: model.name,
    columns: Object.keys(blue.columns).map((path) => ({ path, title: path })),
    buttons: ['工序派工'],
    detailsLink: 'code',
    detailsTitle: '编号详情',
    pageSize: 15,
  };
  const d = new Draft(t.schema);
  await configureTable(fake, d, o, plan);
  assert.deepEqual(d.missing, []);
  const info = inspect(d.root);
  assert.equal(info.tables[0].actions.filter((x) => x.type === 'operationDispatch').length, 1);
  assert.deepEqual(byId(d.root, o.block)['x-decorator-props'].urlFilterMappings, mappings);
  assert.deepEqual(info.tables[0].columns[0].details, Object.keys(blue.columns));
  const col = byId(d.root, info.tables[0].columns[0].uid);
  assert.equal(col.properties.code['x-component-props'].openMode, 'drawer');
  assert.equal(col.properties.code.properties.view.title, '编号详情');
  assert.equal(
    walk(col).some((n) => ['submit', 'create', 'update', 'destroy'].includes(n['x-action'])),
    false,
  );
  assert.deepEqual(
    info.formLayouts.find((x) => x.type === 'DetailsBlockProvider').settings,
    expectedFormLayout,
  );
  assert.equal((await verify(fake, d.root)).valid, true);
  const again = new Draft(d.root);
  await configureTable(fake, again, o, plan);
  assert.deepEqual(again.changes, []);
  assert.deepEqual(again.missing, []);
  const keep = new Draft(d.root);
  await configureTable(fake, keep, o, { ...plan, detailsLink: 'name' });
  assert.deepEqual(keep.changes, []);
  assert.equal(keep.missing[0].section, '详情入口');
});
test('已有普通列按需追加详情，多值关联展示与查询，行操作只读查看本条明细', async () => {
  const t = fixture(),
    main = structuredClone(model);
  delete t.table.properties.rowActions;
  delete t.exportFile['x-action-settings'];
  t.actions.properties.report = { 'x-uid': 'report', 'x-component': 'DemoDispatchReportAction' };
  main.fields.push({ name: 'lines', target: 'parts', type: 'hasMany', interface: 'o2m' });
  const parts = {
    name: 'parts',
    fields: [
      { name: 'id', primaryKey: true },
      { name: 'count', interface: 'integer' },
      { name: 'item', type: 'belongsTo', target: 'items' },
    ],
  };
  const items = {
    name: 'items',
    fields: [
      { name: 'name', interface: 'input' },
      { name: 'parent', type: 'belongsTo', target: 'items' },
    ],
  };
  const here = { ...fake, collection: async (key) => ({ [main.name]: main, parts, items })[key] };
  const o = { block: uid(t.block) },
    plan = {
      collection: main.name,
      columns: [
        { path: 'lines', title: '明细名称', labelField: 'item.name' },
        ...Object.keys(blue.columns).map((path) => ({ path, title: path })),
      ],
      filters: [
        { path: 'lines.item.name', title: '名称' },
        { path: 'lines.item.parent.name', title: '上级名称' },
      ],
      buttons: ['派工单汇报', '查看明细'],
      exportTitle: '资料',
      linkExisting: true,
      detailsLink: 'code',
      relatedView: {
        path: 'lines',
        title: '查看明细',
        columns: [
          { path: 'count', title: '数量' },
          { path: 'unknown', title: '缺少字段' },
        ],
      },
    };
  const d = new Draft(t.schema);
  await configureTable(here, d, o, plan);
  const result = inspect(d.root),
    table = result.tables[0];
  assert.deepEqual(
    d.missing.map((m) => m.item),
    ['unknown', 'lines.item.parent.name', 'lines'],
  );
  assert.deepEqual(table.actions.find((a) => a.type === 'export').fields, Object.keys(blue.columns));
  assert.equal(table.actions.find((a) => a.type === 'filter').fields.at(-1), 'lines.item.name');
  const codeColumn = byId(d.root, uid(t.table.properties.column_code));
  const detail = walk(codeColumn).find((n) => n['x-collection-field'] === main.name + '.lines');
  assert.equal(detail['x-component-props'].mode, 'SubTableV2');
  assert.equal(detail['x-decorator-props'].showTitle, false);
  assert.equal(detail.properties.table['x-component'], 'AssociationField.SubTableV2');
  assert.ok(walk(detail).some((n) => n['x-collection-field'] === 'items.name' && n['x-read-pretty']));
  assert.deepEqual(table.columns.find((c) => c.field === 'code').details, [
    ...Object.keys(blue.columns),
    'lines',
  ]);
  assert.equal(table.columns.find((c) => c.field === 'code').uid, uid(t.table.properties.column_code));
  assert.equal(result.formLayouts.filter((n) => n.type === 'DetailsBlockProvider').length, 2);
  const row = byId(d.root, table.actions.find((a) => a.title === '查看明细').uid);
  assert.equal(result.detailSubtables.length, 2);
  for (const { provider, uid: fieldId, mode, showTitle } of result.detailSubtables) {
    const card = byId(d.root, provider);
    assert.equal(card['x-use-decorator-props'], 'useDetailsDecoratorProps');
    assert.equal(card['x-decorator-props'].collection, main.name);
    const detailBody = card.properties.details;
    assert.deepEqual(Object.keys(detailBody.properties), ['grid', 'actions']);
    assert.equal(detailBody.properties.actions['x-initializer'], 'details:configureActions');
    assert.equal(detailBody.properties.actions['x-component-props'].layout, 'one-column');
    assert.equal(detailBody.properties.actions['x-component'], 'ActionBar');
    assert.equal(mode, 'SubTableV2');
    assert.equal(showTitle, false);
    const nodes = walk(byId(d.root, provider));
    const heading = nodes.filter((n) => n['x-component'] === 'Divider');
    assert.equal(heading.length, 1);
    assert.equal(heading[0]['x-component-props'].children, '明细');
    assert.ok(nodes.indexOf(heading[0]) < nodes.indexOf(byId(d.root, fieldId)));
  }
  assert.ok(walk(row).some((n) => n['x-collection-field'] === 'parts.count'));
  assert.ok(!walk(row).some((n) => ['submit', 'create', 'destroy', 'update'].includes(n['x-action'])));
  assert.deepEqual((await verify(here, d.root)).errors, []);
  const next = new Draft(d.root);
  await configureTable(here, next, o, plan);
  assert.deepEqual(next.changes, []);
  const custom = new Draft(t.schema),
    src = byId(custom.root, uid(t.table.properties.column_code.properties.code));
  src['x-component-props'].enableLink = false;
  await configureTable(here, custom, o, plan);
  assert.equal(src['x-component-props'].enableLink, false);
  assert.ok(custom.missing.some((x) => x.section === '详情入口'));
  assert.throws(
    () => custom.patch(src, { 'x-action-context': { collection: 'unrelated', dataSource: 'main' } }),
    /不允许/,
  );
});
test('当前记录详情仅补齐原生操作配置区，保留网格并拒绝关联记录', async () => {
  const t = fixture(),
    d = new Draft(t.schema);
  await configureTable(
    fake,
    d,
    { block: uid(t.block) },
    {
      collection: model.name,
      columns: Object.keys(blue.columns).map((path) => ({ path, title: path })),
      detailsLink: 'code',
      linkExisting: true,
    },
  );
  const card = walk(d.root).find((n) => n['x-decorator'] === 'DetailsBlockProvider');
  const o = { block: uid(card) },
    body = card.properties.details;
  const grid = revision(body.properties.grid);
  delete body.properties.actions;
  const legacy = revision(d.root);
  const fix = new Draft(d.root);
  completeCurrentDetails(fake, fix, o);
  assert.deepEqual(
    fix.changes.map((c) => [c.kind, c.dest]),
    [['insert', uid(body)]],
  );
  assert.equal(revision(byId(fix.root, uid(body)).properties.grid), grid);
  const repeat = new Draft(fix.root);
  completeCurrentDetails(fake, repeat, o);
  assert.deepEqual(repeat.changes, []);
  fix.undo.forEach((step) => repeat.replay(step));
  assert.equal(revision(repeat.root), legacy);
  card['x-decorator-props'].association = 'other.lines';
  assert.throws(() => completeCurrentDetails(fake, new Draft(d.root), o), /当前记录详情/);
  assert.throws(
    () => parse(['details', 'current', '--env', 'test', '--block', o.block, '--page', 'p']),
    /expect/,
  );
});
test('已有详情子表升级 V2，复用人工分组，保留旧列并只补缺列', async () => {
  const t = fixture(),
    main = structuredClone(model);
  main.fields.push({ name: 'lines', type: 'hasMany', interface: 'o2m', target: 'parts' });
  const parts = {
    name: 'parts',
    fields: [
      { name: 'name', interface: 'input' },
      { name: 'count', interface: 'integer' },
    ],
  };
  const here = { ...fake, collection: async (k) => (k === main.name ? main : parts) };
  const o = { block: uid(t.block) },
    d = new Draft(t.schema);
  const columns = [
    { path: 'name', title: '名称' },
    { path: 'count', title: '数量' },
  ];
  await configureTable(here, d, o, {
    collection: main.name,
    columns: Object.keys(blue.columns).map((path) => ({ path, title: path })),
    relatedView: { path: 'lines', title: '查看明细', columns },
  });
  const info = inspect(d.root).detailSubtables[0],
    target = byId(d.root, info.uid);
  const grid = byId(d.root, info.provider).properties.details.properties.grid;
  const groupId = uid(grid.properties.heading);
  const table = target.properties.table;
  const input = { collection: main.name, subtables: [{ uid: info.uid, path: 'lines', columns }] };
  delete table.properties;
  await configureSubtables(here, d, o, input);
  assert.equal(uid(grid.properties.heading), groupId);
  assert.equal(Object.keys(table.properties).length, 2);
  assert.equal(walk(grid).filter((n) => n['x-component'] === 'Divider').length, 1);
  const saved = revision(table);
  const again = new Draft(d.root);
  await configureSubtables(here, again, o, input);
  assert.deepEqual(again.changes, []);
  delete grid.properties.heading;
  table['x-component'] = 'AssociationField.SubTable';
  target['x-component-props'].mode = 'SubTable';
  target['x-decorator-props'] = { showTitle: true };
  const old = revision(d.root);
  const upgrade = new Draft(d.root);
  await configureSubtables(here, upgrade, o, input);
  assert.equal(revision(byId(upgrade.root, uid(table))), saved);
  assert.equal(byId(upgrade.root, info.uid)['x-decorator-props'].showTitle, false);
  assert.equal(walk(upgrade.root).filter((n) => n['x-component'] === 'Divider').length, 1);
  assert.deepEqual((await verify(here, upgrade.root)).errors, []);
  const restored = new Draft(upgrade.root);
  upgrade.undo.forEach((step) => restored.replay(step));
  assert.equal(revision(restored.root), old);
  await assert.rejects(
    configureSubtables(here, new Draft(d.root), o, {
      ...input,
      subtables: [{ uid: info.uid, path: 'other' }],
    }),
    /路径不符/,
  );
  assert.throws(
    () =>
      parse(['details', 'subtables', '--env', 'lab', '--page', 'p', '--block', 't', '--file', 'test.json']),
    /expect/,
  );
});
