import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blank, preparePage } from '../dist/factory.js';
import { parse } from '../dist/args.js';
import { revision, inspect, uid, walk, verify, byId, formGrid, actionNodes, bindings } from '../dist/tree.js';
import { Draft } from '../dist/edit.js';
import { modify } from '../dist/widgets.js';
import { configureTable } from '../dist/configure.js';
import { model, blue, fixture, target, fake } from './fixtures.mjs';

test('物料页按蓝图生成列、两张表单、五项默认操作和导入导出', async () => {
  const t = fixture(),
    s = inspect(t.schema).tables[0];
  assert.equal(s.columns.length, 12);
  assert.equal(new Set(walk(t.schema).map(uid)).size, walk(t.schema).length);
  assert.equal(s.filters.length, 0);
  assert.deepEqual(s.missingDefaults, []);
  assert.deepEqual(s.actions.find((a) => a.type === 'filter').fields, Object.keys(blue.filters));
  const a = t.actions.properties;
  assert.equal(a.exportFile.title, '导出');
  assert.equal(a.formulaBlock.properties.block['x-component'], 'performanceBlock');
  assert.equal(a.columnSettings.properties.block['x-component'], 'PerformanceColumnSetting');
  assert.equal(a.defaultColumnOrder.properties.block['x-component'], 'PerformanceDefaultColumnOrder');
  assert.equal(a.refresh['x-use-component-props'], 'useRefreshActionProps');
  assert.equal(s.actions.find((a) => a.type === 'export').fields.length, 12);
  assert.deepEqual(s.actions.find((a) => a.type === 'importXlsx').unique, ['code']);
  for (const type of ['create', 'update'])
    assert.equal(s.actions.find((a) => a.type === type).form.length, 12);
  assert.equal((await verify(fake, t.schema)).valid, true);
  const original = revision(t.schema);
  t.schema.updatedAt = 'time';
  assert.equal(revision(t.schema), original);
  const legacy = fixture(true),
    before = revision(legacy.schema);
  legacy.search['x-filter-targets'] = [{ uid: 'other' }];
  assert.equal((await verify(fake, legacy.schema)).valid, false);
  assert.notEqual(revision(legacy.schema), before);
});
test('品牌常驻条件操作可逆、重复运行不产生变更、保留已有手改', async () => {
  const t = fixture(true);
  t.create.title = '手动';
  const d = new Draft(t.schema);
  const options = { block: uid(t.block), placement: 'form', field: 'brand', operator: 'includes' };
  await modify(fake, d, 'filter add', options);
  assert.equal(d.changes.length, 1);
  assert.equal(d.changes[0].kind, 'insert');
  assert.equal(byId(d.root, uid(t.create)).title, '手动');
  const second = new Draft(d.root);
  await modify(fake, second, 'filter add', options);
  assert.equal(second.changes.length, 0);
  for (const step of d.undo) second.replay(step);
  assert.equal(revision(second.root), revision(t.schema));
  await assert.rejects(modify(fake, d, 'filter add', { ...options, operator: 'eq' }), /操作符/);
  await assert.rejects(modify(fake, d, 'filter add', { ...options, field: 'status' }), /eq/);
  await modify(fake, d, 'filter add', { ...options, field: 'unknown' });
  assert.equal(d.missing[0].item, 'unknown');
});
test('蓝图只配置已存在字段，表单专用字段不变成列表列，缺项统一返回', async () => {
  const b = JSON.parse(readFileSync('examples/partial-page.json'));
  const before = structuredClone({ model, b });
  const { plan, missing } = preparePage(model, b, []);
  const s = inspect(plan.schema).tables[0];
  assert.deepEqual({ model, b }, before);
  assert.deepEqual(
    s.columns.map((x) => x.field),
    ['code', 'name'],
  );
  assert.equal(s.filters.length, 0);
  assert.deepEqual(s.missingDefaults, []);
  assert.deepEqual(s.actions.find((x) => x.type === 'filter').fields, ['code', 'brand']);
  assert.deepEqual(
    s.actions.find((x) => x.type === 'update').form.map((x) => x.field),
    ['name', 'brand'],
  );
  assert.equal(s.actions.length, 6);
  assert.deepEqual(
    missing.map((x) => x.item),
    ['supplierRating', 'supplierRating', 'supplierRating', '齐套分析', '同步生产订单'],
  );
  assert.ok(missing.every((x) => x.reason && x.section));
  assert.doesNotMatch(JSON.stringify(plan.schema), /supplierRating|齐套分析|同步生产订单/);
  assert.equal((await verify(fake, plan.schema)).valid, true);
  const none = preparePage(model, { ...b, columns: { unknown: 100 } }, []);
  assert.ok(!none.plan);
  assert.ok(none.missing.some((x) => x.item === '同步生产订单'));
});
test('缺插件、必填字段或查重键只跳过受影响的按钮，没有可用筛选字段时不擅自改用其他列', async () => {
  const { plan, missing } = preparePage(model, { ...blue, buttons: ['导入', '导出'] }, []);
  const s = inspect(plan.schema).tables[0];
  assert.deepEqual(
    missing.map((x) => x.item),
    ['import', 'export'],
  );
  assert.equal(s.actions.length, 7);
  const partial = preparePage(
    model,
    { ...blue, create: ['name'], unique: 'unavailable', filters: ['unavailable'] },
    await fake.plugins(),
  );
  assert.deepEqual(
    partial.missing.map((x) => x.item),
    ['unavailable', 'create', 'import'],
  );
  const actions = inspect(partial.plan.schema).tables[0].actions;
  assert.deepEqual(actions.find((x) => x.type === 'filter').fields, []);
  assert.ok(actions.some((x) => x.type === 'export'));
  assert.ok(!actions.some((x) => ['create', 'importXlsx'].includes(x.type)));
  const minimal = preparePage(
    model,
    { key: blue.key, title: blue.title, collection: blue.collection, columns: { name: 140 } },
    [],
  );
  const t = inspect(minimal.plan.schema).tables[0];
  assert.deepEqual(t.actions.find((x) => x.type === 'filter').fields, ['name']);
  assert.equal(t.actions.length, 5);
  assert.equal(t.filters.length, 0);
});
test('放表格默认只放五项，拉列自动填入筛选，未适配的操作不产生空按钮', async () => {
  const page = blank('blank-test', '演练').schema;
  const d = new Draft(page),
    add = { type: 'table', collection: model.name };
  await modify(fake, d, 'block add', add);
  await modify(fake, d, 'block add', add);
  assert.equal(d.changes.length, 1);
  const first = inspect(d.root).tables[0],
    o = { block: first.uid };
  assert.deepEqual(
    first.actions.map((x) => x.type).sort(),
    ['filter', 'formulaBlock', 'columnSettings', 'defaultColumnOrder', 'refresh'].sort(),
  );
  assert.equal(first.filters.length, 0);
  assert.doesNotMatch(JSON.stringify(d.root), /seed|模板/);
  await modify(fake, d, 'table columns add', { ...o, fields: 'name,notFound,code' });
  await modify(fake, d, 'action add', { ...o, action: 'edit', fields: 'code,notFound' });
  await modify(fake, d, 'form fields add', { ...o, form: 'edit', fields: 'name,missing' });
  await modify(fake, d, 'action add', { ...o, action: '齐套分析' });
  await modify(fake, d, 'action add', { ...o, action: 'create', fields: 'name' });
  await modify(fake, d, 'form fields add', { ...o, form: 'create', fields: 'name' });
  const t = inspect(d.root).tables[0];
  assert.deepEqual(
    t.columns.map((x) => x.field),
    ['name', 'code'],
  );
  assert.deepEqual(t.actions.find((x) => x.type === 'filter').fields, ['name', 'code']);
  assert.deepEqual(
    t.actions.find((x) => x.type === 'update').form.map((x) => x.field),
    ['code', 'name'],
  );
  assert.deepEqual(
    d.missing.map((x) => x.item),
    ['notFound', 'notFound', 'missing', '齐套分析', 'create'],
  );
  assert.match(d.missing.at(-1).reason, /缺少必填字段/);
  assert.equal(t.actions.length, 6);
  assert.equal((await verify(fake, d.root)).valid, true);
});
test('表内筛选同步两处配置，默认不碰旧查询区，重复添加无副作用', async () => {
  const t = fixture(true);
  const original = revision(t.search);
  const d = new Draft(t.schema),
    o = { block: uid(t.block), field: 'brand' };
  await modify(fake, d, 'filter remove', o);
  await modify(fake, d, 'filter add', o);
  await modify(fake, d, 'filter add', o);
  assert.equal(d.changes.length, 4);
  assert.deepEqual(
    d.changes.map((c) => c.kind),
    Array(4).fill('patch'),
  );
  assert.equal(revision(byId(d.root, uid(t.search))), original);
  assert.equal((await verify(fake, d.root)).valid, true);
  await modify(fake, d, 'filter add', { ...o, field: 'unknown' });
  assert.equal(d.missing[0].item, 'unknown');
  const prev = byId(d.root, uid(t.importFile))['x-action-settings'].importSettings;
  prev.uniqueField = ['brand'];
  await modify(fake, d, 'import configure', { ...o, fields: 'code,name,category,unit,status' });
  assert.match(d.missing.at(-1).reason, /查重/);
  assert.equal(d.changes.length, 4);
});
test('列表蓝图默认只用表内筛选，字段和按钮缺失时继续配置可用部分', async () => {
  const { plan } = preparePage(
    model,
    { key: blue.key, title: blue.title, collection: blue.collection, columns: { code: 140 } },
    [],
  );
  const d = new Draft(plan.schema),
    o = { block: uid(plan.block) };
  const spec = {
    collection: model.name,
    columns: [
      { path: 'code', title: '编码' },
      { path: 'name', title: '名称' },
      { path: 'unknown', title: '未定' },
    ],
    filters: [
      { path: 'brand', title: '品牌' },
      { path: 'other', title: '其他' },
    ],
    buttons: ['打印', '刷新'],
    exportTitle: '物料',
  };
  await configureTable(fake, d, o, spec);
  const s = inspect(d.root).tables[0];
  assert.equal(s.filters.length, 0);
  assert.deepEqual(
    s.columns.map((x) => x.field),
    ['code', 'name'],
  );
  assert.deepEqual(s.actions.find((x) => x.type === 'filter').fields, ['code', 'brand']);
  assert.deepEqual(d.missing.map((x) => x.item).sort(), ['打印', 'unknown', 'other', 'export'].sort());
  const repeat = new Draft(d.root);
  await configureTable(fake, repeat, o, spec);
  assert.equal(repeat.changes.length, 0);
  assert.deepEqual(repeat.missing, d.missing);
  assert.equal((await verify(fake, d.root)).valid, true);
});
test('Excel 表头有歧义时保留页面和表单，缺少独立筛选区时不自动补建', async () => {
  const m = structuredClone(model);
  m.fields.find((f) => f.name === 'code').uiSchema.title = m.fields.find(
    (f) => f.name === 'name',
  ).uiSchema.title;
  const { plan, missing } = preparePage(m, blue, await fake.plugins());
  assert.deepEqual(
    missing.map((x) => x.item),
    ['import', 'export'],
  );
  const s = inspect(plan.schema).tables[0];
  assert.equal(s.columns.length, 12);
  assert.equal(s.actions.length, 7);
  const d = new Draft(plan.schema);
  await modify(fake, d, 'filter add', { block: s.uid, field: 'code', placement: 'form' });
  assert.equal(d.changes.length, 0);
  assert.match(d.missing[0].reason, /独立查询区/);
  const empty = {
    ...fake,
    collection: async () => ({ ...m, fields: m.fields.filter((f) => f.name === 'id') }),
  };
  await modify(empty, d, 'action add', { block: s.uid, action: 'export' });
  assert.equal(d.missing[1].item, 'export');
  assert.equal(d.changes.length, 0);
});
test('删除区块须明确目标，拒绝错误 UID、越界、悬空筛选和无指纹直接写入', async () => {
  const t = fixture(true);
  const args = ['block', 'remove', '--env', 'test', '--page', uid(t.schema), '--block', uid(t.search)];
  assert.throws(() => parse(args), /expect/);
  assert.equal(parse([...args, '--dry-run']).cmd, 'block remove');
  for (const [block, message] of [
    [uid(t.block), /仍绑定/],
    [uid(t.search) + ',unknown', /不存在/],
    [uid(t.search) + ',' + uid(t.search), /重复/],
    [uid(t.create), /仅支持删除/],
    [uid(t.tab), /仅支持删除/],
    ['*', /无效/],
  ]) {
    const d = new Draft(t.schema);
    await assert.rejects(modify(fake, d, 'block remove', { block }), message);
    assert.equal(d.changes.length, 0);
    assert.equal(revision(d.root), revision(t.schema));
  }
  const outside = { ...fake, target: { ...target, prefix: 'other_' } };
  await assert.rejects(
    modify(outside, new Draft(t.schema), 'block remove', { block: uid(t.search) }),
    /prefix/,
  );
});
test('删除单个或多个区块仅清理对应布局，支持共行保留邻列和完整恢复', async () => {
  for (const shared of [false, true]) {
    const t = fixture(true);
    const { filters, list } = t.tab.properties;
    if (shared) {
      Object.assign(filters.properties, list.properties);
      delete t.tab.properties.list;
    }
    const before = revision(t.schema);
    for (const both of [false, true]) {
      const d = new Draft(t.schema),
        block = both ? [uid(t.block), uid(t.search)].join(',') : uid(t.search);
      await modify(fake, d, 'block remove', { block });
      assert.equal(d.removedBlocks.length, both ? 2 : 1);
      assert.equal(d.changes.length, both && !shared ? 2 : 1);
      assert.ok(d.changes.every((c) => c.kind === 'remove'));
      if (both) assert.equal(walk(d.root).length, 2);
      else assert.equal(revision(byId(d.root, uid(t.block))), revision(t.block));
      const restored = new Draft(d.root);
      for (const c of d.undo) restored.replay(c);
      assert.equal(revision(restored.root), before);
    }
  }
});

test('可输入序列与字段别名仅影响页面，行详情只读，带确认的批量删除必须显式启用', async () => {
  const m = structuredClone(model);
  const code = m.fields.find((f) => f.name === 'code');
  code.interface = 'sequencev2';
  code.inputable = true;
  code.uiSchema.title = '{{t("Code")}}';
  const saved = structuredClone(m);
  const spec = {
    key: 'sample-files',
    title: '档案',
    collection: m.name,
    columns: { code: 150, name: 180, spec: 180 },
    filters: ['code', 'name'],
    titles: { code: '档案编码' },
    create: ['code', 'name', 'spec', 'category', 'unit'],
    edit: ['code', 'name', 'spec'],
    formRequired: ['spec'],
    editReadOnly: ['code'],
    detailsLink: 'code',
    rowView: true,
  };
  const { plan, missing } = preparePage(m, spec, []);
  assert.deepEqual(missing, []);
  assert.equal(plan.table.properties.column_code.title, '档案编码');
  assert.equal(bindings(formGrid(plan.create))[0]['x-disabled'], undefined);
  assert.equal(bindings(formGrid(plan.edit))[0]['x-disabled'], true);
  assert.equal(
    bindings(formGrid(plan.create)).find((f) => f['x-collection-field'].endsWith('.spec')).required,
    true,
  );
  assert.equal(plan.actions.properties.bulkDelete, undefined);
  const view = actionNodes(plan.block).find((n) => n['x-action'] === 'view');
  assert.equal(bindings(view).length, 3);
  assert.ok(bindings(view).every((n) => n['x-read-pretty']));
  assert.equal(new Set(walk(plan.schema).map(uid)).size, walk(plan.schema).length);
  assert.equal((await verify({ collection: async () => m }, plan.schema)).valid, true);
  const del = preparePage(m, { ...spec, bulkDelete: true }, []).plan.actions.properties.bulkDelete;
  assert.equal(del['x-use-component-props'], 'useBulkDestroyActionProps');
  assert.ok(del['x-component-props'].confirm.content);
  assert.throws(() => preparePage(m, { ...spec, bulkDelete: 'false' }, []), /布尔/);
  assert.deepEqual(m, saved);
  code.inputable = false;
  assert.ok(preparePage(m, spec, []).missing.some((x) => x.item === 'code'));
});
