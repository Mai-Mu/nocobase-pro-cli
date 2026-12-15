import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generate, blank, preparePage } from '../dist/factory.js';
import { Api } from '../dist/http.js';
import { configOf, protect, scope } from '../dist/config.js';
import { parse } from '../dist/args.js';
import { revision, inspect, uid, walk, verify, byId, actionType } from '../dist/tree.js';
import { Draft } from '../dist/edit.js';
import { modify } from '../dist/widgets.js';
import { configureTable } from '../dist/configure.js';
const model = JSON.parse(readFileSync('examples/material.json'));
const blue = JSON.parse(readFileSync('examples/page.json'));
const fixture = (top = false) =>
  generate(structuredClone(model), { ...structuredClone(blue), ...(top ? { filterPlacement: 'form' } : {}) });
const target = configOf({
  url: 'http://127.0.0.1',
  env: 'test',
  mode: 'sandbox',
  root: '101',
  prefix: 't_ai_test_',
});
const fake = {
  target,
  collection: async () => structuredClone(model),
  plugins: async () => ['high-performance-table', 'action-import-pro', 'action-export-pro'],
};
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
test('物料页按蓝图生成列、两张表单、五项默认操作和导入导出', async () => {
  const t = fixture(),
    s = inspect(t.schema).tables[0];
  assert.equal(s.columns.length, 12);
  assert.equal(new Set(walk(t.schema).map(uid)).size, walk(t.schema).length);
  assert.equal(s.filters.length, 0);
  assert.deepEqual(s.missingDefaults, []);
  assert.deepEqual(s.actions.find((a) => a.type === 'filter').fields, Object.keys(blue.filters));
  const a = t.actions.properties;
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
test('识别不同部署的工艺文件组件，保留显式动作', () => {
  const node = { 'x-component': 'DemoProcessDocumentsAction' };
  assert.equal(actionType(node), 'processDocuments');
  assert.equal(actionType({ ...node, 'x-action': 'custom' }), 'custom');
  assert.equal(actionType({ 'x-component': 'OtherAction' }), undefined);
});
test('拒绝意外参数、错误环境、遗漏必要列和无效字段', () => {
  assert.throws(() => parse(['filter', 'add', '--block', 'a', '--page', 'p', '--field', 'f']), /env/);
  assert.throws(() => parse(['env', 'login', '--env', 'a', '--password', 'a']), /参数错误/);
  assert.throws(() => parse(['env', 'show', '--env', 'a', '--env', 'b']), /重复/);
  assert.throws(() => configOf({ env: 'b', url: 'https://hello:world@example.com' }));
  assert.throws(() => generate(model, { ...blue, import: ['code'] }));
  assert.throws(() => generate(model, { ...blue, filters: { category: 'includes' } }));
  assert.throws(() => generate(model, { ...blue, columns: { ...blue.columns, unknown: 150 } }));
});
test('Windows 加密凭据与实例绑定', { skip: process.platform !== 'win32' }, () => {
  const blob = protect(target, 'only-for-test');
  assert.notEqual(blob, 'only-for-test');
  assert.equal(protect(target, blob, true), 'only-for-test');
  const other = configOf({ env: 'test', url: 'https://example.org' }, target);
  assert.notEqual(scope(target), scope(other));
  assert.throws(() => protect(other, blob, true));
});
async function service(t, id) {
  const seed = fixture(true);
  const state = { schema: seed.schema, writes: 0, version: '1.7.20', root: 101, authorized: true };
  const token = 'fake-' + id;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'),
      action = url.pathname.slice(5);
    const send = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    if (action === 'app:getInfo') return send({ version: state.version });
    if (action === 'auth:signIn') {
      let payload = '';
      for await (const bytes of req) payload += bytes;
      return send({
        token:
          req.headers['x-authenticator'] === 'basic' && JSON.parse(payload).account === 'local'
            ? token
            : undefined,
      });
    }
    if (!state.authorized || req.headers.authorization !== 'Bearer ' + token)
      return send({ message: 'private ' + token }, 401);
    if (action === 'auth:check') return send({ id, roles: [{ name: 'admin' }] });
    if (action === 'pm:listEnabled')
      return send([{ packageName: '@orchisky/plugin-high-performance-table' }]);
    if (action === 'collections:get') return send({ ...model, title: 'fixture-' + id });
    if (action === 'desktopRoutes:list') return send([{ ...seed.route, id: 1, parentId: state.root }]);
    if (action.startsWith('uiSchemas:getJsonSchema/')) return send(state.schema);
    if (action === 'uiSchemas:list') return send([]);
    if (req.method === 'POST') {
      state.writes++;
      let raw = '';
      for await (const buf of req) raw += buf;
      const target = byId(state.schema, action.split('/').at(-1));
      if (action.startsWith('uiSchemas:insertAdjacent/')) {
        const { name, ...value } = JSON.parse(raw);
        target.properties[name] = value;
        return send({});
      }
      if (action.startsWith('uiSchemas:remove/')) {
        for (const n of walk(state.schema))
          for (const [k, v] of Object.entries(n.properties || {})) if (v === target) delete n.properties[k];
        return send({});
      }
    }
    send(null, 404);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { state, token, url: 'http://127.0.0.1:' + server.address().port, seed };
}
test('两个独立服务的鉴权、隔离、只读限制、预览、冲突与恢复', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'orchisky-cli-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const A = await service(t, 1),
    B = await service(t, 2);
  const env = { ...process.env, ORCHISKY_HOME: home, ORCHISKY_TOKEN_A: A.token, ORCHISKY_TOKEN_B: B.token };
  const run = async (cmd) => {
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['dist/cli.js', ...cmd.split(' '), '--json'],
        { env, windowsHide: true },
      );
      assert.ok(!stdout.includes('fake-'));
      return JSON.parse(stdout);
    } catch (e) {
      if (e.stderr) {
        assert.ok(!e.stderr.includes('fake-'));
        throw Error(JSON.parse(e.stderr).error);
      }
      throw e;
    }
  };
  const local = configOf({ url: A.url, env: 'a' });
  assert.equal(await new Api(local).signIn('local', 'fake-only'), A.token);
  await run('env add --env a --mode sandbox --root 101 --prefix t_ai_test_ --url ' + A.url);
  await run('env add --env b --url ' + B.url);
  await run('env use --env b');
  const read = 'collection inspect --name ' + blue.collection;
  const [a, b] = await Promise.all([run(read + ' --env a'), run(read)]);
  assert.equal(a.result.title, 'fixture-1');
  assert.equal(b.result.title, 'fixture-2');
  const page = uid(A.seed.schema),
    args = ' --page ' + page + ' --block ' + uid(A.seed.block) + ' --field brand --placement form';
  const add = 'filter add' + args + ' --env a';
  await assert.rejects(run('filter add' + args), /env/);
  await assert.rejects(run('filter add' + args + ' --env b'), /只读/);
  await assert.rejects(run('page inspect --env a --page ' + B.url + '/admin/' + page), /不一致/);
  A.state.root = 2;
  await assert.rejects(run(add), /root/);
  A.state.root = 101;
  const skip = (
    await run('filter add --env a --page ' + page + ' --block ' + uid(A.seed.block) + ' --field notFound')
  ).result;
  assert.equal(skip.status, 'skipped');
  assert.equal(skip.missing[0].item, 'notFound');
  const preview = (await run(add + ' --dry-run')).result;
  assert.equal(A.state.writes, 0);
  assert.equal(preview.status, 'preview');
  A.state.schema.title = 'manual';
  await assert.rejects(run(add + ' --expect ' + preview.before), /指纹/);
  delete A.state.schema.title;
  assert.equal(A.state.writes, 0);
  const done = (await run(add + ' --expect ' + preview.before)).result;
  assert.equal(done.status, 'verified');
  assert.equal(A.state.writes, 1);
  assert.equal((await run(add)).result.status, 'unchanged');
  assert.equal(B.state.writes, 0);
  assert.equal(revision(B.state.schema), preview.before);
  const restore = 'page restore --env a --page ' + page + ' --backup ' + done.backup;
  A.state.schema.title = 'other';
  await assert.rejects(run(restore), /页面已变化/);
  delete A.state.schema.title;
  assert.equal((await run(restore)).result.after, preview.before);
  assert.equal(revision(A.state.schema), revision(B.state.schema));
  assert.equal(A.state.writes, 2);
  const remove = 'block remove --page ' + page + ' --block ' + uid(A.seed.search);
  const pre = (await run(remove + ' --env a --dry-run')).result;
  await assert.rejects(run(remove + ' --env b --expect ' + pre.before), /只读/);
  A.state.schema.title = 'changed after preview';
  await assert.rejects(run(remove + ' --env a --expect ' + pre.before), /指纹/);
  delete A.state.schema.title;
  assert.equal(A.state.writes, 2);
  A.state.authorized = false;
  await assert.rejects(run(add), /401/);
  assert.equal((await run(read)).userId, '2');
  A.state.version = '2.0.1';
  await assert.rejects(run(add), /1\.7/);
  assert.equal(B.state.writes, 0);
  await run('env update --env b --label 示例');
  await run('env logout --env b');
  await run('env remove --env b');
  await assert.rejects(run(read), /env/);
  assert.equal((await run('env list')).length, 1);
});
