import assert from 'node:assert/strict';
import test from 'node:test';
import { parse, isWrite } from '../dist/args.js';
import { Api, ApiError } from '../dist/http.js';
import { run } from '../dist/operations.js';
import { workspacePage } from '../dist/pages/workspace.js';
import { models } from './workspace-fixture.mjs';

const page = (id) => ({ id, title: '采购登记' + id, type: 'page', parentId: 17, schemaUid: 'p' + id });
const opts = parse('page list --parent 17 --with-tables'.split(' ')).o;
const schema = (properties) => ({ 'x-component': 'Page', properties });

test('真实 Api 保留私有请求方法的接收者，只用 GET 读取路由、页面和 V2 定义', async (t) => {
  const api = new Api({ url: 'http://localhost', api: '/api/', app: 'main', mode: 'readonly' });
  const reads = [];
  const responses = {
    '/api/desktopRoutes:list': [page(1), page(2)],
    '/api/uiSchemas:getJsonSchema/p1': {
      'x-uid': 'p1',
      ...schema({
        detail: {
          'x-component': 'CollectionField',
          'x-collection-field': 't_ai_test_order.lines',
          'x-component-props': { mode: 'SubTableV2' },
        },
      }),
    },
    '/api/uiSchemas:getJsonSchema/p2': { 'x-uid': 'p2', ...schema({}) },
    '/api/collections:get': {
      name: 't_ai_test_order',
      fields: [{ name: 'lines', type: 'hasMany', target: 't_ai_test_order_line' }],
    },
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    reads.push([url.pathname, init.method, init.body]);
    return Response.json({ data: responses[url.pathname] });
  });
  const result = await run(api, 'page list', opts);
  assert.deepEqual(
    result.routes.map((r) => r.status),
    ['configured', 'empty'],
  );
  assert.deepEqual(result.summary.uniqueCollections, ['t_ai_test_order_line']);
  assert.deepEqual(
    reads,
    Object.keys(responses).map((path) => [path, 'GET', undefined]),
  );
});

test('按 ID 列菜单时保留原结果，不抓取页面或子级内容', async () => {
  const { cmd, o, help } = parse(['page', 'list', '--parent', '17']);
  assert.equal(isWrite(cmd), false);
  assert.equal(help, '');
  const api = {
    async routes(f) {
      assert.deepEqual(f, { parentId: '17' });
      return [{ ...page(1), children: [page(2)] }];
    },
  };
  assert.deepEqual(await run(api, cmd, o), { routes: [page(1)], possiblyTruncated: false });
  for (const args of [[], ['--group', '采购管理', '--parent', '17'], ['--group', '采购管理', '--dry-run']])
    assert.throws(() => parse(['page', 'list', ...args]));
  await assert.rejects(run(api, cmd, { parent: 'abc' }), /父菜单 ID/);
});

test('按分组全名盘点主列表、嵌套列表及重复 V2 绑定，跨页面复用定义', async () => {
  const { api, w, order, line, calls } = models();
  const { plan } = await workspacePage(api, w);
  const before = { ...calls };
  const title = '采购管理';
  const { cmd, o } = parse(['page', 'list', '--group', title, '--with-tables', '--json']);
  const filters = [];
  api.routes = async (filter) => {
    filters.push(filter);
    return filter.title
      ? [
          { type: 'group', title, id: 17 },
          { type: 'page', title, id: 18 },
          { type: 'group', title: title + '二', id: 19 },
        ]
      : [page(1), page(2)];
  };
  api.schema = async () => plan.schema;
  const result = await run(api, cmd, o);
  assert.deepEqual(filters, [{ type: 'group', title }, { parentId: '17' }]);
  assert.deepEqual(calls, { ...before, [order.name]: before[order.name] + 1 });
  assert.deepEqual(
    result.routes[0].tables.map((t) => t.nested),
    [false, true, true],
  );
  assert.deepEqual(result.routes[0].details, [
    { binding: order.name + '.assocItems', count: 3, target: line.name },
  ]);
  assert.deepEqual(result.summary, {
    pages: 2,
    configured: 2,
    empty: 0,
    partial: 0,
    unreadable: 0,
    other: 0,
    skipped: 0,
    tableBlocks: 6,
    collections: [order.name, line.name],
    detailCollections: [line.name],
    uniqueCollections: [order.name, line.name],
    uniqueCount: 2,
    complete: true,
  });
});

test('分组重名、无精确结果或候选可能截断时停止，给出可核对的 ID', async () => {
  const group = { id: 17, type: 'group', title: '采购管理' };
  for (const [rows, pattern] of [
    [[group, { ...group, id: 18 }], /17、18/],
    [[{ ...group, title: '采购管理二' }], /没有找到/],
    [Array(100).fill(group), /不完整/],
  ]) {
    let reads = 0;
    await assert.rejects(
      run(
        {
          routes: async () => {
            reads++;
            return rows;
          },
        },
        'page list',
        { group: group.title },
      ),
      pattern,
    );
    assert.equal(reads, 1);
  }
});

test('纯 Markdown、其他组件、缺失 UID、无权限及子分组分开处理，不回显内容', async () => {
  const reads = [];
  const api = {
    routes: async () => [
      page(1),
      page(2),
      page(3),
      { ...page(4), schemaUid: '' },
      { ...page(5), type: 'group' },
    ],
    async schema(uid) {
      reads.push(uid);
      if (uid === 'p1')
        return schema({
          grid: {
            'x-component': 'Grid',
            properties: {
              log: {
                'x-component': 'Markdown.Void',
                'x-decorator': 'CardItem',
                'x-component-props': { content: 'private-text' },
              },
            },
          },
        });
      if (uid === 'p2') return schema({ custom: { 'x-component': 'CustomForm' } });
      throw new ApiError(403, 'schema', 'private-reason');
    },
  };
  const { routes, summary } = await run(api, 'page list', opts);
  assert.deepEqual(reads, ['p1', 'p2', 'p3']);
  assert.deepEqual(
    routes.map((r) => r.status),
    ['empty', 'other', 'unreadable', 'unreadable', 'skipped'],
  );
  assert.match(routes[2].reason, /403/);
  assert.match(routes[3].reason, /UID/);
  assert.doesNotMatch(JSON.stringify(routes), /private/);
  assert.equal(summary.pages, 4);
  assert.equal(summary.configured, 0);
  assert.equal(summary.complete, false);
});

test('未解析的 V2 关联、其他数据源、列表截断均不推断缺表', async () => {
  const detail = {
    'x-component': 'CollectionField',
    'x-collection-field': 't_ai_test_order.lines',
    'x-component-props': { mode: 'SubTableV2' },
  };
  let reads = 0;
  const api = {
    routes: async () => [page(1), page(2)],
    schema: async (uid) =>
      schema({
        detail,
        extra:
          uid === 'p1'
            ? {
                ...detail,
                'x-collection-field': 'remote.lines',
                'x-decorator-props': { dataSource: 'remote' },
              }
            : { ...detail, 'x-collection-field': 'INVALID' },
      }),
    async collection(name) {
      assert.equal(name, 't_ai_test_order');
      reads++;
      throw new ApiError(403, 'collections:get', 'private-metadata');
    },
  };
  const { routes, summary } = await run(api, 'page list', opts);
  assert.equal(reads, 1);
  assert.equal(summary.partial, 2);
  assert.equal(summary.complete, false);
  assert.equal(summary.uniqueCount, 0);
  assert.match(routes[0].details[0].reason, /403/);
  assert.match(routes[0].issues[0], /数据源/);
  assert.match(routes[1].issues[0], /绑定/);
  assert.doesNotMatch(JSON.stringify(routes), /private/);
  const full = await run(
    { routes: async () => Array.from({ length: 100 }, (_, i) => page(i)), schema: async () => schema({}) },
    'page list',
    opts,
  );
  assert.equal(full.possiblyTruncated, true);
  assert.equal(full.summary.empty, 100);
  assert.equal(full.summary.complete, false);
});
