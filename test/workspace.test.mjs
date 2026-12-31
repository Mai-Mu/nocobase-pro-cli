import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { parse } from '../dist/args.js';
import { pageProfile } from '../dist/config.js';
import { Draft } from '../dist/edit.js';
import { inspectSamples } from '../dist/sample.js';
import { blank } from '../dist/factory.js';
import { walk, uid, verify, tables, revision } from '../dist/tree.js';
import { recordChange } from '../dist/pages/changelog.js';
import { fillPage } from '../dist/pages/fill.js';
import { readPage, structure } from '../dist/pages/read.js';
import { initializedCopy } from '../dist/pages/upgrade.js';
import { workspacePage } from '../dist/pages/workspace.js';
import { matrixContent } from '../dist/pages/matrix.js';
import { summaryContent } from '../dist/pages/rollup.js';
import { models, data } from './workspace-fixture.mjs';

const opts = { file: fileURLToPath(new URL('../examples/workspace.json', import.meta.url)) };
test('整页弹窗检查只读主键且同范围只查一次，跳过行级和越界表', async () => {
  const { api, w, order } = models();
  Object.assign(api.target, { alias: 'demo', mode: 'sandbox' });
  const { plan } = await workspacePage(api, w);
  plan.route.parentId = 17;
  let queries = 0;
  api.request = async (cmd, params, body) => {
    queries++;
    assert.equal(body, undefined);
    assert.deepEqual(params.fields, ['id']);
    assert.equal(params.pageSize, 1);
    return cmd === order.name + ':list' ? [{ id: 987654321 }] : [];
  };
  const options = parse('sample inspect --page abc --env demo --root 17'.split(' ')).o;
  const first = await inspectSamples(api, plan, options);
  assert.equal(queries, 2);
  assert.deepEqual(
    first.blocks.map((n) => n.status),
    ['unchanged', 'needs-sample', 'skipped'],
  );
  assert.doesNotMatch(JSON.stringify(first), /987654321|nPopupRecord/);
  const all = tables(plan.schema);
  all[2]['x-decorator-props'].params.filter = {};
  assert.equal((await inspectSamples(api, plan, options)).queries, 2);
  all[2]['x-decorator-props'].collection = 'other';
  assert.equal((await inspectSamples(api, plan, options)).blocks[2].status, 'skipped');
  assert.throws(() => parse('sample inspect --page abc --env demo --file data'.split(' ')));
  api.target.root = '18';
  await assert.rejects(inspectSamples(api, plan, options), /父菜单/);
  assert.equal(queries, 6);
});
test('单次父菜单限制不能扩大已保存范围，升级需指纹', () => {
  const p = { alias: 'demo', mode: 'sandbox' };
  const scoped = pageProfile(p, '17');
  assert.equal(scoped.root, '17');
  assert.ok(Object.isFrozen(scoped));
  assert.equal(p.root, undefined);
  assert.throws(() => pageProfile(scoped, '18'), /父菜单/);
  for (const root of ['', '-1', '1.2', '1e9', '9007199254740992']) assert.throws(() => pageProfile(p, root));
  const base = [
    'page',
    'fill',
    '--page',
    'page',
    '--env',
    'demo',
    '--file',
    'file',
    '--root',
    '17',
    '--upgrade',
    'backup',
  ];
  assert.throws(() => parse(base), /expect/);
  assert.equal(parse([...base, '--dry-run']).o.upgrade, 'backup');
  assert.throws(() => parse(['page', 'verify', '--page', 'p', '--file', 'f', '--backup', 'b']), /分开/);
  assert.throws(() => parse(['env', 'check', '--plugins', '--public']), /登录/);
});

test('全量和行级列表各自绑定字段，关联只读一次，行级新建沿用父记录', async () => {
  const { w, api, calls, order, line } = models();
  const { plan, missing } = await workspacePage(api, w);
  assert.deepEqual(missing, []);
  assert.equal(Object.keys(calls).length, 4);
  assert.ok(Object.values(calls).every((n) => n === 1));
  const nodes = walk(plan.schema),
    blocks = tables(plan.schema);
  assert.equal(new Set(nodes.map(uid)).size, nodes.length);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[1]['x-decorator-props'].params.filter, undefined);
  assert.deepEqual(blocks[2]['x-decorator-props'].params.filter, {
    $and: [{ assocOrder: { id: { $eq: '{{$nPopupRecord.id}}' } } }],
  });
  const inherited = walk(blocks[2]).find((n) => n.default === '{{$nParentPopupRecord}}');
  assert.equal(inherited['x-collection-field'], line.name + '.assocOrder');
  const entries = nodes.filter((n) => n['x-action'] === 'customize:popup');
  assert.equal(entries.length, 2);
  assert.ok(entries.every((n) => n['x-action-context']?.collection === order.name));
  assert.deepEqual((await verify(api, plan.schema)).errors, []);
  inherited['x-collection-field'] = line.name + '.unknown';
  assert.ok((await verify(api, plan.schema)).errors.length > 0);
});

test('原页填充可重放，日志末行不参与蓝图对比，嵌套变更可定位且不回显内容', async () => {
  const { api } = models(),
    { route, schema } = blank('my-order', '采购');
  route.parentId = '17';
  const d = new Draft(schema);
  await fillPage(api, d, opts);
  recordChange(d, 'page fill', '填入采购单');
  assert.equal(d.missing.length, 0);
  const page = { route, schema: d.root };
  const result = await readPage(api, page, 'page verify', opts);
  assert.deepEqual(result.errors, []);
  assert.equal(result.valid, true);
  assert.ok(result.changeLog.last && result.changeLog.hidden);
  const same = new Draft(d.root);
  await fillPage(api, same, opts);
  assert.equal(same.changes.length, 0);
  const node = walk(d.root).find((n) => n.default === '{{$nParentPopupRecord}}');
  node.default = 'private-change';
  const diff = await readPage(api, page, 'page verify', opts);
  assert.equal(diff.valid, false);
  assert.equal(diff.differences[0].key, 'workspace');
  assert.match(JSON.stringify(diff.differences), new RegExp(uid(node)));
  assert.doesNotMatch(JSON.stringify(diff.differences), /private-change/);
  await assert.rejects(fillPage(api, new Draft(d.root), opts), /非空/);
});

test('只兼容平台为同表补齐的动作上下文，保留人工变更和未知来源', () => {
  const schema = {
    'x-uid': 'root',
    'x-decorator-props': { collection: 'orders' },
    properties: { op: { 'x-uid': 'op', 'x-component': 'Action', 'x-action': 'customize:popup' } },
  };
  const live = structuredClone(schema),
    op = live.properties.op;
  op['x-action-context'] = { collection: 'orders', dataSource: 'main' };
  let result = initializedCopy(live, schema);
  assert.equal(result.initializations.length, 1);
  assert.equal(revision(result.copy), revision(schema));
  assert.ok(op['x-action-context']);
  op.title = '人工变更';
  assert.notEqual(revision(initializedCopy(live, schema).copy), revision(schema));
  op['x-action-context'].collection = 'other';
  assert.equal(initializedCopy(live, schema).initializations.length, 0);
});

test('结构检查保留引用和操作名，隐藏查询值、固定记录、正文和表达式', () => {
  const tree = structure({
    'x-uid': 'root',
    'x-component': 'Markdown.Void',
    'x-action': 'list',
    'x-disabled': '{{ $form.values.key === "private" }}',
    'x-component-props': {
      content: 'private',
      sourceId: 'private',
      params: { filterByTk: 432100, filter: { a: 'private', b: '{{$nPopupRecord.id}}' } },
    },
    default: 'private',
  });
  const body = JSON.stringify(tree);
  assert.match(body, /Markdown.Void/);
  assert.match(body, /nPopupRecord/);
  assert.doesNotMatch(body, /private|432100/);
});

test('错误范围、不可解析条件、越界表和循环都不会产生放宽范围的入口', async () => {
  for (const mutate of [
    (w) => (w.tables.orders.rowActions[0].via = 'assocMaterial'),
    (w) => (w.tables.orders.rowActions[0].via = 'assocOrder.id.code'),
    (w) => (w.tables.lines.form.rows[0][0].where = [{ path: 'review', ne: 'unknown' }]),
    (w) => (w.tables.lines.toolbar = [{ table: 'orders', title: '返回' }]),
    (w) => (w.tables.lines.collection = 'another_prefix'),
  ]) {
    const { api, w } = models();
    mutate(w);
    await assert.rejects(workspacePage(api, w));
  }
});

test('矩阵用原生列表加载授权内投影，详情链接绑定当前页面，蓝图不能注入自定义请求', async () => {
  const { api, matrix } = models();
  const { plan, missing } = await workspacePage(api, matrix, 'abc123');
  assert.deepEqual(missing, []);
  const nodes = walk(plan.schema);
  assert.ok(nodes.some((n) => n['x-decorator'] === 'List.Decorator'));
  const body = JSON.stringify(plan.schema);
  assert.match(body, /abc123\/popups\//);
  assert.doesNotMatch(body, /fetch\(|XMLHttpRequest|localStorage/);
  matrix.matrices[0].href = 'https://example.invalid';
  await assert.rejects(workspacePage(api, matrix, 'abc123'));
});

const render = (rows, overrides = {}) =>
  matrixContent(
    rows,
    { ...models().config, limit: 5001, href: '/admin/demo/', ...overrides },
    new Date(2026, 0, 15),
  );
const levelCount = (body, l) => body.split('>' + l + '</span>').length - 2; // 另有一处图例
test('按已生效的审核单选最新一张，失效、暂停不能退回旧授权', () => {
  const old = data(),
    latest = { id: 2, title: 'S-2', createdAt: '2025-10-12', level: 'assisted' };
  for (const change of [{ review: 'draft' }, { from: '2026-01-16' }])
    assert.equal(levelCount(render([old, data({ ...latest, ...change })]), 'full'), 1);
  for (const change of [{ enable: 'closed' }, { to: '2026-01-14' }, { to: '2026-02-30' }])
    assert.equal(levelCount(render([data({ ...latest, ...change }), old]), 'none'), 1);
  const active = render([data({ ...latest, from: '2026-01-15', to: '2026-01-15' }), old]);
  assert.equal(levelCount(active, 'assisted'), 1);
  assert.match(active, /href="\/admin\/demo\/2"/);
  assert.equal(levelCount(render([data({ review: 'draft' })]), 'none'), 1);
  assert.match(render([]), /暂无记录/);
});

test('矩阵不合并不同组织，过滤缺失与不一致的关联，超限不导出部分结果', () => {
  const group = { relation: 'org', label: 'name' },
    { row } = models().config;
  const a = data({ org: { id: 1, name: '一组' } }),
    b = data({ org: { id: 2, name: '二组' } });
  assert.equal(levelCount(render([a, b], { group }), 'full'), 2);
  assert.match(render([a], { group, row: { ...row, org: 'org' } }), /组织不一致/);
  assert.match(render([data({ assocOrder: null })]), /缺少关联信息/);
  assert.match(
    render([data({ assocOrder: { id: 1, review: 'draft' } })], { reviewedAxes: true }),
    /暂无记录/,
  );
  assert.equal(render([a, b], { limit: 2, download: true }), '');
  assert.match(render([a, b], { limit: 2 }), /停止汇总/);
});

test('矩阵转义名称和提示，导出 CSV 保留引号并阻止公式执行', () => {
  const record = data({ title: '<abc>{{xyz}}', assocMaterial: { id: 1, name: '=3+"2",<b>', code: 'X' } });
  const body = render([record]);
  assert.doesNotMatch(body, /<abc>|<b>|\{\{xyz\}\}/);
  assert.match(body, /&#60;abc&#62;/);
  const csv = decodeURIComponent(render([record], { download: true }).match(/charset=utf-8,([^"]+)/)[1]);
  assert.match(csv, /"'=3\+""2"",<b>/);
  assert.match(csv, /"full"/);
});

test('详情统计按组织与审批状态筛选，同一对象的多次记录按日期取最新，关联不可见时不报零', () => {
  const rule = {
    source: 'reports',
    where: { status: 'ok' },
    lines: 'items',
    key: 'person',
    date: 'date',
    time: 'createdAt',
    code: 'code',
    title: '参与',
    subset: { field: 'passed', value: true, title: '通过' },
  };
  const config = { group: 'org', rules: [rule], caption: '<统计>' };
  const doc = (id, date, passed, org = 1, status = 'ok') => ({
    org: { id: org },
    status,
    items: [{ person: { id }, date, passed }],
  });
  const row = {
    org: { id: 1 },
    reports: [
      doc(1, '2026-02-02', false),
      doc(1, '2026-01-01', true),
      doc(2, '2026-01-01', true),
      doc(3, '2026-01-01', true, 2),
      doc(4, '2026-01-01', true, 1, 'draft'),
    ],
  };
  const text = summaryContent([row], config);
  assert.deepEqual(
    [...text.matchAll(/>(\d+)<\/strong>/g)].map((m) => Number(m[1])),
    [2, 1],
  );
  assert.doesNotMatch(text, /<统计>/);
  assert.match(summaryContent([{ ...row, reports: undefined }], config), /—/);
  assert.equal(summaryContent([], config), '');
});
